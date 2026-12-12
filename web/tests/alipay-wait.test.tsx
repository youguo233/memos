import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AlipayWait from "@/pages/AlipayWait";
import { saveAlipayMobileAttempt } from "@/utils/alipay-mobile";

const mocks = vi.hoisted(() => ({
  initialize: vi.fn(),
  navigateTo: vi.fn(),
}));

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ initialize: mocks.initialize, isInitialized: true }) }));
vi.mock("@/auth-state", () => ({ clearAccessToken: vi.fn(), setAccessToken: vi.fn() }));
vi.mock("@/hooks/useNavigateTo", () => ({ default: () => mocks.navigateTo }));
vi.mock("@/utils/i18n", () => ({ useTranslate: () => (key: string) => key }));

const launchUrl = "https://ds.alipay.com/?scheme=alipays%3A%2F%2Fplatformapi%2Fstartapp";

function storeAttempt(overrides: Partial<Parameters<typeof saveAlipayMobileAttempt>[0]> = {}) {
  saveAlipayMobileAttempt({
    attemptId: "attempt-1",
    claimSecret: "secret-1",
    confirmationCode: "AB12CD",
    authorizeUrl: "https://openauth.alipay.com/oauth2/publicAppAuthorize.htm",
    launchUrl,
    flowMode: "signin",
    identityProviderName: "identity-providers/alipay",
    createdAt: Date.now(),
    ...overrides,
  });
}

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

describe("Alipay mobile waiting page", () => {
  let assign: ReturnType<typeof vi.fn>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    assign = vi.fn();
    // jsdom's location.assign is not configurable, so swap the whole location object.
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...window.location, assign, href: window.location.href, replace: vi.fn() },
    });
    fetchMock = vi.fn(async () => jsonResponse({ attemptId: "attempt-1", status: "pending", confirmationCode: "AB12CD" }));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const renderWait = () =>
    render(
      <MemoryRouter initialEntries={["/auth/alipay-wait"]}>
        <AlipayWait />
      </MemoryRouter>,
    );

  it("keeps the waiting page and offers the alipays:// scheme as the primary open link", async () => {
    const authorizeUrl = "https://openauth.alipay.com/oauth2/publicAppAuthorize.htm?app_id=1&state=attempt-1";
    storeAttempt({ authorizeUrl });
    renderWait();

    const link = await screen.findByTestId("alipay-open-link");
    expect(link.tagName).toBe("A");
    expect(link.getAttribute("href")).toBe(`alipays://platformapi/startapp?appId=20000067&url=${encodeURIComponent(authorizeUrl)}`);
    expect(link).not.toHaveAttribute("target", "_blank");
    expect(link).not.toHaveAttribute("target");
    expect(screen.getByTestId("alipay-confirmation-code")).toHaveTextContent("AB12CD");

    // The https ds.alipay.com link is only a secondary fallback, opened in a new tab.
    const fallback = screen.getByTestId("alipay-open-fallback-link");
    expect(fallback).toHaveAttribute("href", launchUrl);
    expect(fallback).toHaveAttribute("target", "_blank");
    expect(fallback.getAttribute("rel")).toContain("noopener");

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(assign).not.toHaveBeenCalled();
    expect(window.location.replace).not.toHaveBeenCalled();
  });

  it("polls immediately when the tab becomes visible again", async () => {
    storeAttempt();
    renderWait();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const before = fetchMock.mock.calls.length;

    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("pageshow"));
      window.dispatchEvent(new Event("focus"));
    });
    expect(fetchMock.mock.calls.length).toBeGreaterThan(before);
    expect(assign).not.toHaveBeenCalled();
  });

  it("claims and finishes once the attempt is confirmed", async () => {
    storeAttempt();
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).endsWith("/claim")) {
        return jsonResponse({ status: "claimed", returnUrl: "" });
      }
      return jsonResponse({ attemptId: "attempt-1", status: "confirmed", confirmationCode: "AB12CD" });
    });
    renderWait();
    await waitFor(() => expect(mocks.navigateTo).toHaveBeenCalled());
    expect(localStorage.getItem("alipay_mobile_attempt")).toBeNull();
    expect(assign).not.toHaveBeenCalled();
  });
  it("navigates after a delayed claim, even though the page switches to finishing", async () => {
    storeAttempt();
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).endsWith("/claim")) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        return jsonResponse({ status: "claimed", accessToken: "tok", returnUrl: "" });
      }
      return jsonResponse({ attemptId: "attempt-1", status: "confirmed", confirmationCode: "AB12CD" });
    });
    renderWait();
    await waitFor(() => expect(screen.getByText("auth.alipay-wait-claiming")).toBeTruthy());
    await waitFor(() => expect(mocks.navigateTo).toHaveBeenCalled());
    expect(localStorage.getItem("alipay_mobile_attempt")).toBeNull();
  });
});
