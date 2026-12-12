import { render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AuthCallback from "@/pages/AuthCallback";

const mocks = vi.hoisted(() => ({
  initialize: vi.fn(),
  signIn: vi.fn(),
  navigateTo: vi.fn(),
  authorize: vi.fn(),
  confirm: vi.fn(),
}));

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ initialize: mocks.initialize, isInitialized: true }) }));
vi.mock("@/connect", () => ({ authServiceClient: { signIn: mocks.signIn }, userServiceClient: {} }));
vi.mock("@/auth-state", () => ({ clearAccessToken: vi.fn(), setAccessToken: vi.fn() }));
vi.mock("@/hooks/useNavigateTo", () => ({ default: () => mocks.navigateTo }));
vi.mock("@/utils/i18n", () => ({ useTranslate: () => (key: string) => key }));
vi.mock("@/utils/alipay-mobile", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/alipay-mobile")>();
  return {
    ...actual,
    authorizeAlipayMobileAttempt: (...args: unknown[]) => mocks.authorize(...args),
    confirmAlipayMobileAttempt: (...args: unknown[]) => mocks.confirm(...args),
    getStoredClaimSecretForAttempt: () => undefined,
  };
});

describe("SSO callback mobile Alipay attempt", () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    mocks.authorize.mockReset();
    mocks.confirm.mockReset();
    mocks.signIn.mockReset();
    mocks.navigateTo.mockReset();
    mocks.initialize.mockReset();
  });

  it("does not fail only because sessionStorage is empty for a mobile attempt", async () => {
    mocks.authorize.mockResolvedValue({
      needsConfirmation: true,
      confirmationCode: "XY34ZT",
      status: "authorized",
      flowMode: "signin",
    });
    render(
      <StrictMode>
        <MemoryRouter initialEntries={["/auth/callback?auth_code=alipay-code&state=attempt-mobile-1"]}>
          <AuthCallback />
        </MemoryRouter>
      </StrictMode>,
    );
    await waitFor(() => expect(screen.getByTestId("alipay-confirmation-code")).toHaveTextContent("XY34ZT"));
    expect(mocks.signIn).not.toHaveBeenCalled();
    expect(mocks.authorize).toHaveBeenCalledWith("attempt-mobile-1", "alipay-code", expect.any(String), undefined);
    expect(screen.queryByText(/Invalid or expired state/i)).toBeNull();
  });
});
