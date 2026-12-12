import { absolutifyLink } from "@/lib/browser";
import { ROUTES } from "@/router/routes";
import { IdentityProvider, IdentityProvider_Type } from "@/types/proto/api/idp_service_pb";
import {
  buildAlipayAuthorizeURL,
  shouldUseAlipayMobileLaunch,
  startAlipayMobileFlow,
} from "@/utils/alipay-mobile";
import { getSafeRedirectPath } from "@/utils/auth-redirect";
import { storeOAuthState } from "@/utils/oauth";

export function getOAuth2SSOConfig(identityProvider: IdentityProvider) {
  if (identityProvider.type !== IdentityProvider_Type.OAUTH2 || identityProvider.config?.config.case !== "oauth2Config") {
    return undefined;
  }
  const config = identityProvider.config.config.value;
  return config.authUrl && config.clientId ? config : undefined;
}

export function getAlipaySSOConfig(identityProvider: IdentityProvider) {
  if (identityProvider.type !== IdentityProvider_Type.ALIPAY || identityProvider.config?.config.case !== "alipayConfig") {
    return undefined;
  }
  const config = identityProvider.config.config.value;
  return config.appId ? config : undefined;
}

/** True when the provider can start a browser sign-in or link flow. */
export function canStartSSO(identityProvider: IdentityProvider): boolean {
  return Boolean(getOAuth2SSOConfig(identityProvider) || getAlipaySSOConfig(identityProvider));
}

/** Returns OAuth2 config when present. Prefer canStartSSO for Alipay-aware checks. */
export function getSSOConfig(identityProvider: IdentityProvider) {
  return getOAuth2SSOConfig(identityProvider);
}

async function buildAuthorizeURL(
  identityProvider: IdentityProvider,
  state: string,
  codeChallenge: string | undefined,
  redirectUri: string,
): Promise<string> {
  const alipayConfig = getAlipaySSOConfig(identityProvider);
  if (alipayConfig) {
    return buildAlipayAuthorizeURL(alipayConfig.appId, alipayConfig.scope, redirectUri, state);
  }

  const config = getOAuth2SSOConfig(identityProvider);
  if (!config) {
    throw new Error("Identity provider configuration is invalid.");
  }
  const authUrl = new URL(config.authUrl);
  if (authUrl.protocol !== "https:" && authUrl.protocol !== "http:") {
    throw new Error("Identity provider configuration is invalid.");
  }
  authUrl.searchParams.set("client_id", config.clientId);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", config.scopes.join(" "));
  if (codeChallenge) {
    authUrl.searchParams.set("code_challenge", codeChallenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
  }
  return authUrl.toString();
}

/** Prepares OAuth/Alipay state and returns the provider authorize URL (or Alipay wait page on mobile). */
export async function prepareSSOSignIn(identityProvider: IdentityProvider, redirectTarget?: string): Promise<string> {
  if (!canStartSSO(identityProvider)) {
    throw new Error("Identity provider configuration is invalid.");
  }
  if (getAlipaySSOConfig(identityProvider) && shouldUseAlipayMobileLaunch()) {
    return startAlipayMobileFlow(identityProvider, "signin", { redirectTarget });
  }
  const redirectUri = absolutifyLink(ROUTES.AUTH_CALLBACK);
  const { state, codeChallenge } = await storeOAuthState(identityProvider.name, "signin", getSafeRedirectPath(redirectTarget));
  return buildAuthorizeURL(identityProvider, state, codeChallenge, redirectUri);
}

export async function prepareSSOLink(identityProvider: IdentityProvider, linkingUserName: string, returnUrl?: string): Promise<string> {
  if (!canStartSSO(identityProvider)) {
    throw new Error("Identity provider configuration is invalid.");
  }
  if (getAlipaySSOConfig(identityProvider) && shouldUseAlipayMobileLaunch()) {
    return startAlipayMobileFlow(identityProvider, "link", { redirectTarget: returnUrl, linkingUserName });
  }
  const redirectUri = absolutifyLink(ROUTES.AUTH_CALLBACK);
  const { state, codeChallenge } = await storeOAuthState(identityProvider.name, "link", returnUrl, linkingUserName);
  return buildAuthorizeURL(identityProvider, state, codeChallenge, redirectUri);
}

export async function signInWithSSO(identityProvider: IdentityProvider, redirectTarget?: string): Promise<void> {
  window.location.assign(await prepareSSOSignIn(identityProvider, redirectTarget));
}
