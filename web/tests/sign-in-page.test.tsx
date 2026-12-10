import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SignIn from "@/pages/SignIn";

const state = vi.hoisted(() => ({
  passkeySupported: false,
  generalSetting: {
    disallowPasswordAuth: true,
  },
  identityProviders: {
    identityProviderList: [] as { name: string; title: string }[],
    isLoading: true,
  },
}));

vi.mock("@/contexts/InstanceContext", () => ({
  useInstance: () => ({
    generalSetting: state.generalSetting,
    profile: { accessMode: 1 },
  }),
}));

vi.mock("@/hooks/useIdentityProviderQueries", () => ({
  useIdentityProviderList: () => state.identityProviders,
}));

vi.mock("@/components/AuthFooter", () => ({ default: () => null }));

vi.mock("@/components/IdentityProviderButtons", () => ({
  default: ({ identityProviderList }: { identityProviderList: { title: string }[] }) => (
    <div data-testid="identity-providers">{identityProviderList.map((provider) => provider.title).join(", ")}</div>
  ),
}));

vi.mock("@/components/PasswordSignInForm", () => ({
  default: () => <div data-testid="password-sign-in" />,
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ initialize: vi.fn() }),
}));

vi.mock("@/lib/passkey", () => ({
  passkeySupported: () => state.passkeySupported,
  signInWithPasskey: vi.fn(),
}));

vi.mock("@/utils/i18n", () => ({
  useTranslate: () => (key: string) => key,
}));

const renderPage = () =>
  render(
    <MemoryRouter>
      <SignIn />
    </MemoryRouter>,
  );

describe("<SignIn>", () => {
  beforeEach(() => {
    state.generalSetting.disallowPasswordAuth = true;
    state.identityProviders.identityProviderList = [];
    state.identityProviders.isLoading = true;
    state.passkeySupported = false;
  });

  it("waits for identity providers before choosing the sign-in method", () => {
    const { container, rerender } = renderPage();

    expect(container.querySelector(".mu-skeleton")).toBeInTheDocument();
    expect(screen.queryByText("auth.signin-unavailable-title")).not.toBeInTheDocument();
    expect(screen.queryByTestId("password-sign-in")).not.toBeInTheDocument();
    expect(screen.queryByTestId("identity-providers")).not.toBeInTheDocument();

    state.identityProviders.identityProviderList = [{ name: "identityProviders/acme", title: "Acme SSO" }];
    state.identityProviders.isLoading = false;
    rerender(
      <MemoryRouter>
        <SignIn />
      </MemoryRouter>,
    );

    expect(screen.getByTestId("identity-providers")).toHaveTextContent("Acme SSO");
    expect(screen.queryByText("auth.signin-unavailable-title")).not.toBeInTheDocument();
  });

  it("shows the unavailable state only after an empty provider response", () => {
    state.identityProviders.isLoading = false;
    renderPage();

    expect(screen.getByText("auth.signin-unavailable-title")).toBeInTheDocument();
  });

  it("offers passkey sign-in and the administrator sign-in link when password sign-in is off and there is no provider", () => {
    state.identityProviders.isLoading = false;
    state.passkeySupported = true;
    renderPage();

    expect(screen.getByRole("button", { name: "auth.sign-in-with-passkey" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /auth.admin-sign-in/ })).toHaveAttribute("href", "/auth/admin");
    expect(screen.queryByText("auth.signin-unavailable-title")).not.toBeInTheDocument();
    expect(screen.queryByTestId("password-sign-in")).not.toBeInTheDocument();
  });

  it("keeps the unavailable state with the administrator sign-in link when the browser has no passkey support", () => {
    state.identityProviders.isLoading = false;
    state.passkeySupported = false;
    renderPage();

    expect(screen.getByText("auth.signin-unavailable-title")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /auth.admin-sign-in/ })).toHaveAttribute("href", "/auth/admin");
    expect(screen.queryByRole("button", { name: "auth.sign-in-with-passkey" })).not.toBeInTheDocument();
  });
});
