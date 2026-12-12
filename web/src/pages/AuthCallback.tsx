import { timestampDate } from "@bufbuild/protobuf/wkt";
import { Button } from "@usememos/ui";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { setAccessToken } from "@/auth-state";
import { authServiceClient, userServiceClient } from "@/connect";
import { useAuth } from "@/contexts/AuthContext";
import useNavigateTo from "@/hooks/useNavigateTo";
import { absolutifyLink } from "@/lib/browser";
import { handleError } from "@/lib/error";
import { ROUTES } from "@/router/routes";
import {
  authorizeAlipayMobileAttempt,
  clearAlipayMobileAttempt,
  confirmAlipayMobileAttempt,
  getStoredClaimSecretForAttempt,
} from "@/utils/alipay-mobile";
import { buildAuthRoute, getSafeRedirectPath } from "@/utils/auth-redirect";
import { useTranslate } from "@/utils/i18n";
import { validateOAuthState } from "@/utils/oauth";

interface State {
  loading: boolean;
  errorMessage: string;
  returnUrl?: string;
  confirmCode?: string;
  attemptId?: string;
  confirming?: boolean;
  confirmed?: boolean;
}

const AuthCallback = () => {
  const t = useTranslate();
  const navigateTo = useNavigateTo();
  const { currentUser, initialize, isInitialized } = useAuth();
  const [searchParams] = useSearchParams();
  const handledRef = useRef(false);
  const [state, setState] = useState<State>({
    loading: true,
    errorMessage: "",
  });

  useEffect(() => {
    if (!isInitialized) {
      return;
    }
    if (handledRef.current) {
      return;
    }
    handledRef.current = true;
    // Check for OAuth error response first (e.g., user denied access)
    const error = searchParams.get("error");
    const errorDescription = searchParams.get("error_description");
    const errorUri = searchParams.get("error_uri");

    if (error) {
      const oauthState = searchParams.get("state");
      const validatedState = oauthState ? validateOAuthState(oauthState) : null;
      // OAuth provider returned an error
      let errorMessage = `OAuth error: ${error}`;
      if (errorDescription) {
        errorMessage += `\n${decodeURIComponent(errorDescription)}`;
      }
      if (errorUri) {
        errorMessage += `\nMore info: ${errorUri}`;
      }

      setState({
        loading: false,
        errorMessage,
        returnUrl: validatedState?.returnUrl,
      });
      return;
    }

    // OAuth2 returns `code`; Alipay website login returns `auth_code`.
    const code = searchParams.get("code") || searchParams.get("auth_code");
    const stateParam = searchParams.get("state");

    if (!code || !stateParam) {
      setState({
        loading: false,
        errorMessage: "Failed to authorize. Missing authorization code or state parameter.",
      });
      return;
    }

    // Validate OAuth state (CSRF protection) and retrieve PKCE code_verifier
    const validatedState = validateOAuthState(stateParam);
    if (validatedState) {
      const { flowMode, identityProviderName, returnUrl, linkingUserName, codeVerifier } = validatedState;
      const redirectUri = absolutifyLink("/auth/callback");
      (async () => {
        try {
          if (flowMode === "link") {
            if (!currentUser?.name) {
              throw new Error("Failed to link account. Please sign in to Memos again and retry.");
            }
            if (linkingUserName && currentUser.name !== linkingUserName) {
              throw new Error("The signed-in user changed before the OAuth callback completed. Please retry linking from account settings.");
            }
            await userServiceClient.createLinkedIdentity({
              parent: currentUser.name,
              identityProvider: identityProviderName,
              code,
              redirectUri,
              codeVerifier: codeVerifier || "",
            });
          } else {
            const response = await authServiceClient.signIn({
              credentials: {
                case: "ssoCredentials",
                value: {
                  identityProvider: identityProviderName,
                  code,
                  redirectUri,
                  codeVerifier: codeVerifier || "",
                },
              },
            });
            if (response.accessToken) {
              setAccessToken(
                response.accessToken,
                response.accessTokenExpireTime ? timestampDate(response.accessTokenExpireTime) : undefined,
              );
            }
          }
          setState({
            loading: false,
            errorMessage: "",
          });
          await initialize();
          navigateTo(getSafeRedirectPath(returnUrl) ?? ROUTES.HOME);
        } catch (error: unknown) {
          handleError(error, () => {}, {
            fallbackMessage: t("error.authenticate-failed"),
            onError: (err) => {
              const message = err instanceof Error ? err.message : t("error.authenticate-failed");
              setState({
                loading: false,
                errorMessage: message,
                returnUrl,
              });
            },
          });
        }
      })();
      return;
    }

    // Mobile Alipay attempt: state is the attempt id and sessionStorage may be empty
    // because the callback opened inside Alipay's webview.
    const redirectUri = absolutifyLink("/auth/callback");
    const claimSecret = getStoredClaimSecretForAttempt(stateParam);
    (async () => {
      try {
        const result = await authorizeAlipayMobileAttempt(stateParam, code, redirectUri, claimSecret);
        if (result.accessToken) {
          setAccessToken(result.accessToken, result.accessTokenExpireTime ? new Date(result.accessTokenExpireTime) : undefined);
          clearAlipayMobileAttempt();
          setState({ loading: false, errorMessage: "" });
          await initialize();
          navigateTo(getSafeRedirectPath(result.returnUrl) ?? ROUTES.HOME);
          return;
        }
        if (result.needsConfirmation || result.confirmationCode) {
          setState({
            loading: false,
            errorMessage: "",
            confirmCode: result.confirmationCode,
            attemptId: stateParam,
          });
          return;
        }
        setState({
          loading: false,
          errorMessage: t("error.authenticate-failed"),
        });
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : t("error.authenticate-failed");
        // If the state was neither a valid sessionStorage OAuth state nor a mobile attempt,
        // surface the usual CSRF-style error when the attempt is missing.
        const csrfLike = /not found|expired/i.test(message)
          ? "Failed to authorize. Invalid or expired state parameter. This may indicate a CSRF attack attempt."
          : message;
        setState({
          loading: false,
          errorMessage: csrfLike,
        });
      }
    })();
  }, [currentUser?.name, initialize, isInitialized, navigateTo, searchParams, t]);

  const handleConfirm = async () => {
    if (!state.attemptId || state.confirming || state.confirmed) {
      return;
    }
    setState((prev) => ({ ...prev, confirming: true }));
    try {
      await confirmAlipayMobileAttempt(state.attemptId);
      setState((prev) => ({ ...prev, confirming: false, confirmed: true }));
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : t("error.authenticate-failed");
      setState((prev) => ({ ...prev, confirming: false, errorMessage: message }));
    }
  };

  if (state.loading) return null;

  if (state.confirmCode && state.attemptId) {
    return (
      <div className="p-4 py-24 w-full h-full flex flex-col justify-center items-center gap-4">
        <div className="max-w-lg w-full flex flex-col items-center gap-3 text-center">
          <h1 className="mu-title text-mu-ink">{t("auth.alipay-confirm-title")}</h1>
          <p className="mu-body text-mu-ink-muted whitespace-pre-wrap">{t("auth.alipay-confirm-description")}</p>
          <div className="rounded-lg border border-mu-border bg-mu-bg-soft px-6 py-4">
            <div className="mu-caption text-mu-ink-muted mb-1">{t("auth.alipay-wait-code-label")}</div>
            <div className="font-mono text-2xl tracking-[0.3em] text-mu-ink" data-testid="alipay-confirmation-code">
              {state.confirmCode}
            </div>
          </div>
          <p className="mu-caption text-mu-ink-muted whitespace-pre-wrap">{t("auth.alipay-confirm-warning")}</p>
          {state.errorMessage ? (
            <div className="mu-body text-mu-danger whitespace-pre-wrap" role="alert">
              {state.errorMessage}
            </div>
          ) : null}
          {state.confirmed ? (
            <p className="mu-body text-mu-ink">{t("auth.alipay-confirm-done")}</p>
          ) : (
            <Button variant="primary" loading={state.confirming} onClick={() => void handleConfirm()}>
              {t("auth.alipay-confirm-button")}
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 py-24 w-full h-full flex flex-col justify-center items-center gap-4">
      <div className="max-w-lg font-mono whitespace-pre-wrap break-words opacity-80" role="alert">
        {state.errorMessage}
      </div>
      {state.errorMessage && (
        <Link to={buildAuthRoute({ autoSignIn: false, redirect: state.returnUrl })} className="mu-body text-mu-accent hover:underline">
          {t("auth.back-to-sign-in")}
        </Link>
      )}
    </div>
  );
};

export default AuthCallback;
