import { create } from "@bufbuild/protobuf";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IdentityProvider_Type, IdentityProviderSchema } from "@/types/proto/api/idp_service_pb";
import {
  buildAlipayAuthorizeURL,
  shouldUseAlipayMobileLaunch,
  wrapAlipayMobileLaunchURL,
} from "@/utils/alipay-mobile";
import { prepareSSOSignIn } from "@/utils/sso";

vi.mock("@/auth-state", () => ({ clearAccessToken: vi.fn(), setAccessToken: vi.fn() }));

const alipayProvider = create(IdentityProviderSchema, {
  name: "identity-providers/alipay",
  type: IdentityProvider_Type.ALIPAY,
  config: {
    config: {
      case: "alipayConfig",
      value: { appId: "2021000111111111", scope: "auth_user" },
    },
  },
});

describe("Alipay mobile launch helpers", () => {
  it("uses ds.alipay.com for mobile browsers outside Alipay", () => {
    expect(shouldUseAlipayMobileLaunch("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)", 5)).toBe(true);
    expect(shouldUseAlipayMobileLaunch("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile", 5)).toBe(true);
    expect(shouldUseAlipayMobileLaunch("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 5)).toBe(true);
    const authorize = buildAlipayAuthorizeURL("2021000111111111", "auth_user", "https://log.hiyyg.com/auth/callback", "state-1");
    const launch = wrapAlipayMobileLaunchURL(authorize);
    expect(launch.startsWith("https://ds.alipay.com/?scheme=")).toBe(true);
    expect(decodeURIComponent(launch)).toContain("alipays://platformapi/startapp?appId=20000067");
  });

  it("keeps publicAppAuthorize for desktop browsers", () => {
    expect(shouldUseAlipayMobileLaunch("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36", 0)).toBe(false);
    expect(shouldUseAlipayMobileLaunch("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0", 0)).toBe(false);
  });

  it("keeps publicAppAuthorize inside AlipayClient", () => {
    expect(shouldUseAlipayMobileLaunch("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AlipayClient/10.0.0", 5)).toBe(false);
  });
});

describe("prepareSSOSignIn Alipay mobile", () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it("starts a mobile attempt and returns the wait page with a ds.alipay.com launch URL", async () => {
    vi.stubGlobal("navigator", {
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)",
      maxTouchPoints: 5,
    });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        attemptId: "attempt-mobile-1",
        claimSecret: "secret-1",
        confirmationCode: "AB12CD",
        authorizeUrl: "https://openauth.alipay.com/oauth2/publicAppAuthorize.htm?app_id=2021000111111111&state=attempt-mobile-1",
        launchUrl: wrapAlipayMobileLaunchURL(
          "https://openauth.alipay.com/oauth2/publicAppAuthorize.htm?app_id=2021000111111111&state=attempt-mobile-1",
        ),
        flowMode: "signin",
        returnUrl: "/memos/home",
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const url = await prepareSSOSignIn(alipayProvider, "/memos/home");
    expect(url).toBe(`${window.location.origin}/auth/alipay-wait`);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/alipay-mobile/attempts",
      expect.objectContaining({ method: "POST", credentials: "include" }),
    );
    const stored = JSON.parse(localStorage.getItem("alipay_mobile_attempt")!);
    expect(stored.attemptId).toBe("attempt-mobile-1");
    expect(stored.claimSecret).toBe("secret-1");
    expect(stored.launchUrl.startsWith("https://ds.alipay.com/?scheme=")).toBe(true);
    expect(sessionStorage.getItem("oauth_state")).toBeNull();
  });

  it("still uses publicAppAuthorize on desktop", async () => {
    vi.stubGlobal("navigator", {
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
      maxTouchPoints: 0,
    });
    const url = new URL(await prepareSSOSignIn(alipayProvider, "/memos/home"));
    expect(url.origin + url.pathname).toBe("https://openauth.alipay.com/oauth2/publicAppAuthorize.htm");
    expect(url.searchParams.get("app_id")).toBe("2021000111111111");
  });

  it("still uses publicAppAuthorize inside AlipayClient", async () => {
    vi.stubGlobal("navigator", {
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AlipayClient/10.5.0",
      maxTouchPoints: 5,
    });
    const url = new URL(await prepareSSOSignIn(alipayProvider, "/memos/home"));
    expect(url.origin + url.pathname).toBe("https://openauth.alipay.com/oauth2/publicAppAuthorize.htm");
  });
});
