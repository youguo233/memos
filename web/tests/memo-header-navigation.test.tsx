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
    parentPage: "/explore?filter=tagSearch%3Awork",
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
      ["the memo's own page", () => {}, "/memos/123"],
    ])("adds no hover button on %s", (_label, arrange, path) => {
      state.doubleClickAction = "open";
      arrange();
      renderHeader(path);

      expect(screen.queryByRole("button", { name: "common.edit" })).not.toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "common.open" })).not.toBeInTheDocument();
    });
  });
});
