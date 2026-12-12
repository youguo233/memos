import { Separator } from "@usememos/ui";
import { ArrowRightIcon, LockIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import AuthPageLayout, { AuthEmptyState, AuthLinkPrompt, AuthOptionsLoading } from "@/components/AuthPageLayout";
import IdentityProviderButtons from "@/components/IdentityProviderButtons";
import PasskeySignInButton from "@/components/PasskeySignInButton";
import PasswordSignInForm from "@/components/PasswordSignInForm";
import { useInstance } from "@/contexts/InstanceContext";
import { useIdentityProviderList } from "@/hooks/useIdentityProviderQueries";
import { passkeySupported } from "@/lib/passkey";
import { ROUTES } from "@/router/routes";
import { loadAlipayMobileAttempt } from "@/utils/alipay-mobile";
import { AUTH_REDIRECT_PARAM, appendSearchParams, getSafeRedirectPath } from "@/utils/auth-redirect";
import { useTranslate } from "@/utils/i18n";

const SignIn = () => {
  const t = useTranslate();
  const { generalSetting: instanceGeneralSetting, profile, profileLoaded, isInitialized } = useInstance();
  const [searchParams] = useSearchParams();
  const { identityProviderList, isLoading: identityProvidersLoading, isSuccess: identityProvidersLoaded } = useIdentityProviderList();
  const redirectTarget = getSafeRedirectPath(searchParams.get(AUTH_REDIRECT_PARAM));
  const signUpPath = appendSearchParams(ROUTES.AUTH_SIGNUP, searchParams);
  // A mobile Alipay sign-in that was started but not finished (for example the user pressed Back
  // from the waiting page). Offer to resume it; never redirect automatically, which would fight Back.
  const [hasPendingAlipayAttempt, setHasPendingAlipayAttempt] = useState(false);
  useEffect(() => {
    const check = () => setHasPendingAlipayAttempt(loadAlipayMobileAttempt()?.flowMode === "signin");
    check();
    window.addEventListener("pageshow", check);
    return () => window.removeEventListener("pageshow", check);
  }, []);

  const passwordAuthAllowed = !instanceGeneralSetting.disallowPasswordAuth;
  const hasIdentityProviders = identityProviderList.length > 0;

  // Passkeys are an alternative sign-in method, so password sign-in being off with no
  // identity provider is not a dead end when the browser supports passkeys.
  const passkeyAvailable = passkeySupported();
  const passwordOffWithoutProvider = !passwordAuthAllowed && !hasIdentityProviders;

  // Shared by the subtitle and the body branch so they can't disagree.
  const showAuthOptions = identityProvidersLoading || passwordAuthAllowed || hasIdentityProviders || passkeyAvailable;

  return (
    <AuthPageLayout title={t("common.sign-in")} subtitle={showAuthOptions ? t("auth.welcome-back") : undefined}>
      {hasPendingAlipayAttempt && (
        <div className="mb-4 rounded-lg border border-mu-border bg-mu-bg-soft px-4 py-3 text-center" data-testid="alipay-pending-attempt">
          <Link to={ROUTES.AUTH_ALIPAY_WAIT} className="mu-body text-mu-accent hover:underline">
            {t("auth.alipay-continue-pending")}
          </Link>
        </div>
      )}
      {identityProvidersLoading ? (
        <AuthOptionsLoading />
      ) : showAuthOptions ? (
        <>
          {hasIdentityProviders && (
            <IdentityProviderButtons
              identityProviderList={identityProviderList}
              redirectTarget={redirectTarget}
              autoSignIn={isInitialized && profileLoaded && !profile.needsSetup && !passwordAuthAllowed && identityProvidersLoaded}
            />
          )}
          {hasIdentityProviders && passwordAuthAllowed && (
            <div className="my-4 flex items-center gap-3 mu-caption uppercase tracking-wider text-mu-ink-muted">
              <div className="flex-1">
                <Separator />
              </div>
              {t("common.or")}
              <div className="flex-1">
                <Separator />
              </div>
            </div>
          )}
          {passwordAuthAllowed && <PasswordSignInForm redirectPath={redirectTarget} />}
          <div className="mt-3">
            <PasskeySignInButton redirectPath={redirectTarget} />
          </div>
          {passwordOffWithoutProvider && !identityProvidersLoading && <AdminSignInLink />}
          {passwordAuthAllowed && !instanceGeneralSetting.disallowUserRegistration && (
            <AuthLinkPrompt prompt={t("auth.sign-up-tip")} to={signUpPath} label={t("common.sign-up")} />
          )}
        </>
      ) : (
        <AuthEmptyState
          icon={<LockIcon />}
          title={t("auth.signin-unavailable-title")}
          description={t("auth.signin-unavailable-description")}
        >
          <AdminSignInLink />
        </AuthEmptyState>
      )}
    </AuthPageLayout>
  );
};

export default SignIn;

// Password sign-in for administrators stays available at /auth/admin even when password sign-in is off.
const AdminSignInLink = () => {
  const t = useTranslate();
  return (
    <div className="mt-3 text-center">
      <Link to={ROUTES.AUTH_ADMIN} className="inline-flex items-center gap-1 mu-body text-mu-accent hover:underline" viewTransition>
        {t("auth.admin-sign-in")}
        <ArrowRightIcon className="mu-icon-sm rtl:rotate-180" />
      </Link>
    </div>
  );
};
