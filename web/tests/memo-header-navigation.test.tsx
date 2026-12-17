import { fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import MemoHeader from "@/components/MemoView/components/MemoHeader";

const state = vi.hoisted(() => ({
  creator: undefined as { username: string; displayName: string; avatarUrl: string } | undefined,
  currentUser: undefined as { name: string } | undefined,
  isEditing: false,
  readonly: false,
  parent: undefined as string | undefined,
  isArchived: false,
  doubleClickAction: "none" as "none" | "edit" | "open",
  openEditor: vi.fn(),
  parentPage: "/explore?filter=tagSearch%3Awork",
}));

vi.mock("@/components/RelativeTime", () => ({
  default: () => <>time</>,
}));

// The menu owns its trigger's look now (see memo-action-menu.test.tsx); the header only places it.
vi.mock("@/components/MemoActionMenu", () => ({
  default: () => (
    <button type="button" aria-label="memo-actions">
      Memo actions
    </button>
  ),
}));

vi.mock("@/components/MemoReactionListView", () => ({
  // The header supplies the picker's trigger; the mock renders it with the picker's label.
  ReactionSelector: ({ trigger }: { trigger: React.ReactElement<{ "aria-label"?: string }> }) =>
    React.cloneElement(trigger, { "aria-label": "add-reaction" }),
}));

vi.mock("@/components/UserAvatar", () => ({
  default: () => <span>avatar</span>,
}));

vi.mock("@/components/MemoView/components/MemoSpaceBadge", () => ({
  default: ({ spaceName }: { spaceName?: string }) => <span data-testid="memo-space">{spaceName}</span>,
}));

vi.mock("@/contexts/NewMemoContext", () => ({
  useNewMemo: () => ({ newMemoName: undefined }),
}));

vi.mock("@/i18n", () => ({
  default: { language: "en" },
}));

vi.mock("@/components/MemoView/MemoViewContext", () => ({
  useMemoViewContext: () => ({
    memo: { name: "memos/123", visibility: 1, pinned: false, space: "spaces/product", parent: state.parent },
    creator: state.creator,
    currentUser: state.currentUser,
    parentPage: state.parentPage,
    isArchived: state.isArchived,
    readonly: state.readonly,
    isEditing: state.isEditing,
    openEditor: state.openEditor,
  }),
  useMemoViewDerived: () => ({
    createTime: new Date("2026-08-26T00:00:00Z"),
    updateTime: undefined,
    displayTime: new Date("2026-08-26T00:00:00Z"),
    isDisplayingUpdatedTime: false,
    relativeTimeFormat: "auto",
  }),
}));

vi.mock("@/utils/i18n", () => ({
  useTranslate: () => (key: string) => key,
}));

vi.mock("@/hooks/useDevicePreferences", () => ({
  useDevicePreferences: () => ({ linkPreview: true, doubleClickAction: state.doubleClickAction }),
}));

const LocationProbe = () => {
  const location = useLocation();
  return (
    <output data-testid="location">
      {location.pathname}|{JSON.stringify(location.state)}
    </output>
  );
};

describe("MemoHeader navigation", () => {
  beforeEach(() => {
    state.creator = undefined;
    state.currentUser = undefined;
    state.isEditing = false;
    state.readonly = false;
    state.parent = undefined;
    state.isArchived = false;
    state.doubleClickAction = "none";
    state.openEditor.mockReset();
    state.parentPage = "/explore?filter=tagSearch%3Awork";
  });

  it("steps aside while the card edits in place", () => {
    state.currentUser = { name: "users/alice" };
    state.creator = { username: "alice", displayName: "Alice", avatarUrl: "" };
    state.isEditing = true;

    const { container } = render(
      <MemoryRouter>
        <MemoHeader showCreator showVisibility showSpace />
      </MemoryRouter>,
    );

    // The session's timestamp row is the header now: it leads with the creator and shows
    // the editable time, visibility and Space; reacting and the menu wait.
    expect(container).toBeEmptyDOMElement();
  });

  it("uses one compact interaction surface for memo header actions", () => {
    state.currentUser = { name: "users/alice" };

    render(
      <MemoryRouter>
        <MemoHeader />
      </MemoryRouter>,
    );

    const reaction = screen.getByRole("button", { name: "add-reaction" });
    const actions = screen.getByRole("button", { name: "memo-actions" });
    const actionRail = actions.closest('[data-slot="memo-header-actions"]');

    expect(actionRail).toHaveClass("items-center", "gap-1");
    // The header shows the picker only while the card is engaged or the picker is open, and its
    // trigger is the same 24px quiet square as the other header actions.
    expect(reaction.parentElement).toHaveClass("sm:group-focus-within:flex", "sm:has-[[data-popup-open]]:flex");
    expect(reaction).toHaveClass("mu-button", "mu-button-ghost", "mu-button-icon", "mu-s-sm");
    expect(reaction.className).not.toMatch(/border-none|rounded-full|ring-/);
  });

  it.each([false, true])("links the timestamp to the memo and preserves origin when showCreator=%s", (showCreator) => {
    if (showCreator) {
      state.creator = { username: "alice", displayName: "Alice", avatarUrl: "" };
    }

    render(
      <MemoryRouter initialEntries={["/explore?filter=tagSearch%3Awork"]}>
        <MemoHeader showCreator={showCreator} />
        <LocationProbe />
      </MemoryRouter>,
    );

    const timestamp = screen.getByRole("link", { name: "time" });
    expect(timestamp).toHaveAttribute("href", "/memos/123");
    if (showCreator) expect(screen.getByRole("link", { name: /Alice/ })).toHaveAttribute("href", "/?creator=alice");
    timestamp.focus();
    expect(timestamp).toHaveFocus();

    fireEvent.click(timestamp);
    expect(screen.getByTestId("location")).toHaveTextContent('/memos/123|{"from":"/explore?filter=tagSearch%3Awork"}');
  });

  it("shows the time as plain text on the memo's own page", () => {
    render(
      <MemoryRouter initialEntries={["/memos/123"]}>
        <MemoHeader />
      </MemoryRouter>,
    );

    expect(screen.queryByRole("link", { name: "time" })).not.toBeInTheDocument();
    expect(screen.getByText("time").closest("a, button")).toBeNull();
  });

  it.each([false, true])("keeps the Space pill beside the timestamp when showCreator=%s", (showCreator) => {
    if (showCreator) {
      state.creator = { username: "alice", displayName: "Alice", avatarUrl: "" };
    }

    render(
      <MemoryRouter>
        <MemoHeader showCreator={showCreator} showSpace />
      </MemoryRouter>,
    );

    const timestamp = screen.getByRole("link", { name: "time" });
    const space = screen.getByTestId("memo-space");
    const metadata = space.closest('[data-slot="memo-header-meta"]');

    expect(metadata).toContainElement(timestamp);
    expect(space.closest("a, button")).toBeNull();
  });

  describe("hover action when double-clicking opens the memo", () => {
    const renderHeader = (path = "/") =>
      render(
        <MemoryRouter initialEntries={[path]}>
          <MemoHeader />
          <LocationProbe />
        </MemoryRouter>,
      );

    // The detail page now shows its own pencil; see "detail page hover pencil" below.
    it.each(["none", "edit"] as const)("keeps the open link when double-click is %s", (action) => {
      state.doubleClickAction = action;
      renderHeader();

      const open = screen.getByRole("link", { name: "common.open" });
      expect(open).toHaveAttribute("href", "/memos/123");
      expect(open.parentElement).toHaveClass("sm:hidden", "sm:group-hover:flex", "sm:group-focus-within:flex");
      expect(screen.queryByRole("button", { name: "common.edit" })).not.toBeInTheDocument();
    });

    it("turns the hover square into an edit button that opens the editor", () => {
      state.doubleClickAction = "open";
      renderHeader();

      expect(screen.queryByRole("link", { name: "common.open" })).not.toBeInTheDocument();
      const edit = screen.getByRole("button", { name: "common.edit" });
      expect(edit).toHaveAttribute("type", "button");
      expect(edit.parentElement).toHaveClass("sm:hidden", "sm:group-hover:flex", "sm:group-focus-within:flex");
      expect(edit.querySelector(".lucide-pencil")).toBeInTheDocument();

      fireEvent.click(edit);
      expect(state.openEditor).toHaveBeenCalledOnce();
      expect(screen.getByTestId("location")).toHaveTextContent("/|null");
    });

    it("keeps the open link on a memo the viewer cannot edit", () => {
      state.doubleClickAction = "open";
      state.readonly = true;
      renderHeader();

      expect(screen.getByRole("link", { name: "common.open" })).toHaveAttribute("href", "/memos/123");
      expect(screen.queryByRole("button", { name: "common.edit" })).not.toBeInTheDocument();
    });

    it.each([
      ["a comment", () => (state.parent = "memos/1"), "/"],
      ["an archived memo", () => (state.isArchived = true), "/"],
    ])("adds no hover button on %s", (_label, arrange, path) => {
      state.doubleClickAction = "open";
      arrange();
      renderHeader(path);

      expect(screen.queryByRole("button", { name: "common.edit" })).not.toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "common.open" })).not.toBeInTheDocument();
    });
  });

  describe("double-clicking the blank space beside the time", () => {
    const renderHeader = (path = "/", { selecting = false } = {}) =>
      render(
        <MemoryRouter initialEntries={[path]}>
          <article data-selecting={selecting || undefined}>
            <MemoHeader />
          </article>
          <LocationProbe />
        </MemoryRouter>,
      );
    const leading = (container: HTMLElement) => container.querySelector('[data-slot="memo-header-leading"]') as HTMLElement;
    const row = (container: HTMLElement) => leading(container).parentElement as HTMLElement;

    it("does nothing while double-click is off", () => {
      const { container } = renderHeader();
      fireEvent.doubleClick(leading(container));
      fireEvent.doubleClick(row(container));
      expect(state.openEditor).not.toHaveBeenCalled();
      expect(screen.getByTestId("location")).toHaveTextContent("/|null");
    });

    it.each(["leading", "row"] as const)("opens the memo page with the list as origin when set to open (%s)", (where) => {
      state.doubleClickAction = "open";
      const { container } = renderHeader("/explore?filter=tagSearch%3Awork");
      fireEvent.doubleClick(where === "leading" ? leading(container) : row(container));
      expect(state.openEditor).not.toHaveBeenCalled();
      expect(screen.getByTestId("location")).toHaveTextContent('/memos/123|{"from":"/explore?filter=tagSearch%3Awork"}');
    });

    it("opens a read-only memo's page too when set to open", () => {
      state.doubleClickAction = "open";
      state.readonly = true;
      const { container } = renderHeader();
      fireEvent.doubleClick(leading(container));
      expect(screen.getByTestId("location")).toHaveTextContent('/memos/123|{"from":"/explore?filter=tagSearch%3Awork"}');
    });

    it("stays put on the memo's own page when set to open", () => {
      state.doubleClickAction = "open";
      const { container } = renderHeader("/memos/123");
      fireEvent.doubleClick(leading(container));
      expect(screen.getByTestId("location")).toHaveTextContent("/memos/123|null");
    });

    it("does not leave the list while picking memos for a batch action", () => {
      state.doubleClickAction = "open";
      const { container } = renderHeader("/", { selecting: true });
      fireEvent.doubleClick(leading(container));
      expect(screen.getByTestId("location")).toHaveTextContent("/|null");
    });

    it("opens the editor when set to edit, but not on a read-only memo", () => {
      state.doubleClickAction = "edit";
      const { container, unmount } = renderHeader();
      fireEvent.doubleClick(leading(container));
      expect(state.openEditor).toHaveBeenCalledOnce();
      unmount();

      state.openEditor.mockReset();
      state.readonly = true;
      const readonlyRender = renderHeader();
      fireEvent.doubleClick(leading(readonlyRender.container));
      expect(state.openEditor).not.toHaveBeenCalled();
    });

    it.each(["open", "edit"] as const)("leaves the timestamp alone when set to %s", (action) => {
      state.doubleClickAction = action;
      renderHeader();
      fireEvent.doubleClick(screen.getByRole("link", { name: "time" }));
      expect(state.openEditor).not.toHaveBeenCalled();
      expect(screen.getByTestId("location")).toHaveTextContent("/|null");
    });
  });

  describe("header actions keep their clicks", () => {
    const renderHeader = () => {
      state.currentUser = { name: "users/alice" };
      return render(
        <MemoryRouter>
          <MemoHeader />
          <LocationProbe />
        </MemoryRouter>,
      );
    };

    it("opens the editor from the hover pencil by click when double-click opens", () => {
      state.doubleClickAction = "open";
      renderHeader();
      const edit = screen.getByRole("button", { name: "common.edit" });
      fireEvent.click(edit);
      expect(state.openEditor).toHaveBeenCalledOnce();
      expect(screen.getByTestId("location")).toHaveTextContent("/|null");
    });

    it.each(["none", "edit"] as const)("follows the hover open link by click (double-click %s)", (action) => {
      state.doubleClickAction = action;
      renderHeader();
      fireEvent.click(screen.getByRole("link", { name: "common.open" }));
      expect(state.openEditor).not.toHaveBeenCalled();
      expect(screen.getByTestId("location")).toHaveTextContent('/memos/123|{"from":"/explore?filter=tagSearch%3Awork"}');
    });

    it.each(["none", "edit", "open"] as const)("does not open or edit from a double-click on the actions (double-click %s)", (action) => {
      state.doubleClickAction = action;
      renderHeader();
      const hover =
        action === "open" ? screen.getByRole("button", { name: "common.edit" }) : screen.getByRole("link", { name: "common.open" });
      const reaction = screen.getByRole("button", { name: "add-reaction" });
      const menu = screen.getByRole("button", { name: "memo-actions" });
      const rail = menu.closest('[data-slot="memo-header-actions"]') as HTMLElement;

      for (const target of [hover, hover.querySelector("svg") as Element, reaction, menu, rail]) {
        fireEvent.doubleClick(target);
      }
      // A double-click on an action never navigates and never starts editing by itself.
      expect(state.openEditor).not.toHaveBeenCalled();
      expect(screen.getByTestId("location")).toHaveTextContent("/|null");

      // Clicks on the actions still do what they did.
      fireEvent.click(menu);
      fireEvent.click(reaction);
      expect(screen.getByTestId("location")).toHaveTextContent("/|null");
      fireEvent.click(hover);
      if (action === "open") {
        expect(state.openEditor).toHaveBeenCalledOnce();
        expect(screen.getByTestId("location")).toHaveTextContent("/|null");
      } else {
        expect(state.openEditor).not.toHaveBeenCalled();
        expect(screen.getByTestId("location")).toHaveTextContent('/memos/123|{"from":"/explore?filter=tagSearch%3Awork"}');
      }
    });

    it.each(["none", "edit", "open"] as const)("keeps the timestamp link's click (double-click %s)", (action) => {
      state.doubleClickAction = action;
      renderHeader();
      fireEvent.click(screen.getByRole("link", { name: "time" }));
      expect(state.openEditor).not.toHaveBeenCalled();
      expect(screen.getByTestId("location")).toHaveTextContent('/memos/123|{"from":"/explore?filter=tagSearch%3Awork"}');
    });
  });

  describe("detail page hover pencil", () => {
    const renderHeader = (path = "/memos/123") => {
      state.currentUser = { name: "users/alice" };
      return render(
        <MemoryRouter initialEntries={[path]}>
          <MemoHeader />
          <LocationProbe />
        </MemoryRouter>,
      );
    };

    it.each(["none", "edit", "open"] as const)("shows a pencil that starts editing (double-click %s)", (action) => {
      state.doubleClickAction = action;
      const { container } = renderHeader();
      const edit = screen.getByRole("button", { name: "common.edit" });
      expect(edit.querySelector(".lucide-pencil")).toBeInTheDocument();
      expect(edit.parentElement).toHaveClass("sm:hidden", "sm:group-hover:flex", "sm:group-focus-within:flex");
      const rail = container.querySelector('[data-slot="memo-header-actions"]');
      expect(rail?.firstElementChild).toContainElement(edit);

      fireEvent.click(edit);
      expect(state.openEditor).toHaveBeenCalledOnce();
      expect(screen.getByTestId("location")).toHaveTextContent("/memos/123|null");

      // The reaction picker and the menu are still there and still take their clicks.
      fireEvent.click(screen.getByRole("button", { name: "add-reaction" }));
      fireEvent.click(screen.getByRole("button", { name: "memo-actions" }));
      expect(state.openEditor).toHaveBeenCalledOnce();
    });

    it("shows no pencil on a memo the viewer cannot edit", () => {
      state.readonly = true;
      renderHeader();
      expect(screen.queryByRole("button", { name: "common.edit" })).not.toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "common.open" })).not.toBeInTheDocument();
    });

    it.each([
      ["an archived memo", () => (state.isArchived = true), "/memos/123"],
      ["a comment", () => (state.parent = "memos/1"), "/memos/123"],
      ["a share page", () => {}, "/memos/shares/tok"],
    ])("shows no pencil on %s", (_label, arrange, path) => {
      arrange();
      renderHeader(path);
      expect(screen.queryByRole("button", { name: "common.edit" })).not.toBeInTheDocument();
    });

    it.each(["none", "edit", "open"] as const)("ignores a double-click on the header blank (double-click %s)", (action) => {
      state.doubleClickAction = action;
      const { container } = renderHeader();
      fireEvent.doubleClick(container.querySelector('[data-slot="memo-header-leading"]') as HTMLElement);
      expect(state.openEditor).not.toHaveBeenCalled();
      expect(screen.getByTestId("location")).toHaveTextContent("/memos/123|null");
    });
  });
});
