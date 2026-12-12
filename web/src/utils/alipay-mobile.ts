import { getAccessToken } from "@/auth-state";
import { getRequestToken } from "@/connect";
import { absolutifyLink } from "@/lib/browser";
import { ROUTES } from "@/router/routes";
import { IdentityProvider, IdentityProvider_Type } from "@/types/proto/api/idp_service_pb";
import { getSafeRedirectPath } from "@/utils/auth-redirect";

const STORAGE_KEY = "alipay_mobile_attempt";

export type AlipayMobileFlowMode = "signin" | "link";

export interface AlipayMobileStoredAttempt {
  attemptId: string;
  claimSecret: string;
  confirmationCode: string;
  authorizeUrl: string;
  launchUrl: string;
  flowMode: AlipayMobileFlowMode;
  returnUrl?: string;
  identityProviderName: string;
  createdAt: number;
}

export interface AlipayMobileCreateResponse {
  attemptId: string;
  claimSecret: string;
  confirmationCode: string;
  authorizeUrl: string;
  launchUrl: string;
  flowMode: AlipayMobileFlowMode;
  returnUrl?: string;
  expiresAt: string;
}

export interface AlipayMobileAttemptStatus {
  attemptId: string;
  status: "pending" | "authorized" | "confirmed" | "claimed";
  confirmationCode: string;
  flowMode: AlipayMobileFlowMode;
  returnUrl?: string;
  expiresAt: string;
}

export interface AlipayMobileAuthorizeResponse {
  status: string;
  confirmationCode?: string;
  needsConfirmation?: boolean;
  flowMode?: AlipayMobileFlowMode;
  accessToken?: string;
  accessTokenExpireTime?: string;
  returnUrl?: string;
}

export interface AlipayMobileClaimResponse {
  status: string;
  accessToken?: string;
  accessTokenExpireTime?: string;
  flowMode?: AlipayMobileFlowMode;
  returnUrl?: string;
}

/** True for phone browsers (and iPadOS desktop-UA with touch) that are not already inside Alipay. */
export function shouldUseAlipayMobileLaunch(
  userAgent: string = typeof navigator !== "undefined" ? navigator.userAgent : "",
  maxTouchPoints: number = typeof navigator !== "undefined" ? navigator.maxTouchPoints : 0,
): boolean {
  if (/AlipayClient/i.test(userAgent)) {
    return false;
  }
  if (/iPhone|iPod|Android|Windows Phone|webOS|BlackBerry|IEMobile/i.test(userAgent)) {
    return true;
  }
  if (/iPad/i.test(userAgent)) {
    return true;
  }
  // iPadOS 13+ can report a desktop Mac UA while still being a touch device.
  if (/Macintosh/i.test(userAgent) && maxTouchPoints > 1) {
    return true;
  }
  return false;
}

/** Alipay app scheme that opens the website authorize URL inside the Alipay app. */
export function buildAlipayAppSchemeURL(authorizeURL: string): string {
  return `alipays://platformapi/startapp?appId=20000067&url=${encodeURIComponent(authorizeURL)}`;
}

/** Wraps the website authorize URL so mobile browsers open it inside the Alipay app. */
export function wrapAlipayMobileLaunchURL(authorizeURL: string): string {
  return `https://ds.alipay.com/?scheme=${encodeURIComponent(buildAlipayAppSchemeURL(authorizeURL))}`;
}

export function buildAlipayAuthorizeURL(appId: string, scope: string | undefined, redirectUri: string, state: string): string {
  const authUrl = new URL("https://openauth.alipay.com/oauth2/publicAppAuthorize.htm");
  authUrl.searchParams.set("app_id", appId);
  authUrl.searchParams.set("scope", scope?.trim() || "auth_user");
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("state", state);
  return authUrl.toString();
}

async function callAlipayMobile<T>(path: string, init: RequestInit = {}, authed = false): Promise<T> {
  const headers = new Headers(init.headers);
  if (authed) {
    const token = (await getRequestToken()) || getAccessToken();
    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
    }
  }
  if (init.body) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(path, { ...init, headers, credentials: "include" });
  const data = (await response.json().catch(() => ({}))) as { message?: string };
  if (!response.ok) {
    throw new Error(data.message || response.statusText);
  }
  return data as T;
}

export async function createAlipayMobileAttempt(input: {
  identityProvider: string;
  flowMode: AlipayMobileFlowMode;
  returnUrl?: string;
  linkingUserName?: string;
  redirectUri?: string;
}): Promise<AlipayMobileCreateResponse> {
  return callAlipayMobile<AlipayMobileCreateResponse>(
    "/api/v1/alipay-mobile/attempts",
    {
      method: "POST",
      body: JSON.stringify({
        identityProvider: input.identityProvider,
        flowMode: input.flowMode,
        redirectUri: input.redirectUri || "",
        returnUrl: input.returnUrl || "",
        linkingUserName: input.linkingUserName || "",
      }),
    },
    input.flowMode === "link",
  );
}

export async function getAlipayMobileAttemptStatus(attemptId: string): Promise<AlipayMobileAttemptStatus> {
  return callAlipayMobile<AlipayMobileAttemptStatus>(`/api/v1/alipay-mobile/attempts/${encodeURIComponent(attemptId)}`);
}

export async function authorizeAlipayMobileAttempt(
  attemptId: string,
  code: string,
  redirectUri: string,
  claimSecret?: string,
): Promise<AlipayMobileAuthorizeResponse> {
  return callAlipayMobile<AlipayMobileAuthorizeResponse>(`/api/v1/alipay-mobile/attempts/${encodeURIComponent(attemptId)}/authorize`, {
    method: "POST",
    body: JSON.stringify({ code, redirectUri, claimSecret: claimSecret || "" }),
  });
}

export async function confirmAlipayMobileAttempt(attemptId: string): Promise<AlipayMobileAttemptStatus> {
  return callAlipayMobile<AlipayMobileAttemptStatus>(`/api/v1/alipay-mobile/attempts/${encodeURIComponent(attemptId)}/confirm`, {
    method: "POST",
    body: "{}",
  });
}

export async function claimAlipayMobileAttempt(
  attemptId: string,
  claimSecret: string,
  authed = false,
): Promise<AlipayMobileClaimResponse> {
  return callAlipayMobile<AlipayMobileClaimResponse>(
    `/api/v1/alipay-mobile/attempts/${encodeURIComponent(attemptId)}/claim`,
    {
      method: "POST",
      body: JSON.stringify({ claimSecret }),
    },
    authed,
  );
}

export function saveAlipayMobileAttempt(attempt: AlipayMobileStoredAttempt): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(attempt));
}

export function loadAlipayMobileAttempt(): AlipayMobileStoredAttempt | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as AlipayMobileStoredAttempt;
    if (!parsed?.attemptId || !parsed?.claimSecret) {
      return null;
    }
    // Drop attempts older than 10 minutes.
    if (parsed.createdAt && Date.now() - parsed.createdAt > 10 * 60 * 1000) {
      clearAlipayMobileAttempt();
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function getStoredClaimSecretForAttempt(attemptId: string): string | undefined {
  const stored = loadAlipayMobileAttempt();
  if (stored?.attemptId === attemptId) {
    return stored.claimSecret;
  }
  return undefined;
}

export function clearAlipayMobileAttempt(): void {
  localStorage.removeItem(STORAGE_KEY);
}

/** Starts a mobile Alipay sign-in/link attempt and returns the waiting-page URL. */
export async function startAlipayMobileFlow(
  identityProvider: IdentityProvider,
  flowMode: AlipayMobileFlowMode,
  options?: { redirectTarget?: string; linkingUserName?: string },
): Promise<string> {
  if (identityProvider.type !== IdentityProvider_Type.ALIPAY || identityProvider.config?.config.case !== "alipayConfig" || !identityProvider.config.config.value.appId) {
    throw new Error("Identity provider configuration is invalid.");
  }
  const returnUrl = flowMode === "signin" ? getSafeRedirectPath(options?.redirectTarget) : options?.redirectTarget;
  const created = await createAlipayMobileAttempt({
    identityProvider: identityProvider.name,
    flowMode,
    returnUrl,
    linkingUserName: options?.linkingUserName,
    // Use the browser's own callback URL. The server sits behind TLS termination,
    // so guessing the scheme from the request can produce http:// and Alipay rejects it.
    redirectUri: absolutifyLink("/auth/callback"),
  });
  saveAlipayMobileAttempt({
    attemptId: created.attemptId,
    claimSecret: created.claimSecret,
    confirmationCode: created.confirmationCode,
    authorizeUrl: created.authorizeUrl,
    launchUrl: created.launchUrl || wrapAlipayMobileLaunchURL(created.authorizeUrl),
    flowMode: created.flowMode || flowMode,
    returnUrl: created.returnUrl || returnUrl,
    identityProviderName: identityProvider.name,
    createdAt: Date.now(),
  });
  return absolutifyLink(ROUTES.AUTH_ALIPAY_WAIT);
}
