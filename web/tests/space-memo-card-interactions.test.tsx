import { fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import MemoHeader from "@/components/MemoView/components/MemoHeader";
import { useMemoHandlers } from "@/components/MemoView/hooks/useMemoHandlers";
import { resolveMemoParentPage } from "@/components/MemoView/navigation";

const state = vi.hoisted(() => ({
  currentUser: { name: "users/alice" } as { name: string } | undefined,
  readonly: false,
  parentPage: "/spaces/team",
  doubleClickAction: "none" as "none" | "edit" | "open",
  openEditor: vi.fn(),
}));

vi.mock("@/components/RelativeTime", () => ({ default: () => <>time</> }));
vi.mock("@/components/MemoActionMenu", () => ({
  default: () => (
    <button type="button" aria-label="memo-actions">
      Memo actions
    </button>
  ),
}));
vi.mock("@/components/MemoReactionListView", () => ({
  ReactionSelector: ({ trigger }: { trigger: React.ReactElement<{ "aria-label"?: string }> }) =>
    React.cloneElement(trigger, { "aria-label": "add-reaction" }),
}));
vi.mock("@/components/UserAvatar", () => ({ default: () => <span>avatar</span> }));
vi.mock("@/components/MemoView/components/MemoSpaceBadge", () => ({ default: () => <span>space</span> }));
vi.mock("@/contexts/NewMemoContext", () => ({ useNewMemo: () => ({ newMemoName: undefined }) }));
vi.mock("@/i18n", () => ({ default: { language: "en" } }));
vi.mock("@/utils/i18n", () => ({ useTranslate: () => (key: string) => key }));
vi.mock("@/hooks/useDevicePreferences", () => ({
  useDevicePreferences: () => ({ linkPreview: true, doubleClickAction: state.doubleClickAction }),
}));
vi.mock("@/components/MemoView/MemoViewContext", () => ({
  useMemoViewContext: () => ({
    memo: { name: "memos/123", visibility: 1, pinned: false, space: "spaces/team" },
    creator: undefined,
    currentUser: state.currentUser,
    parentPage: state.parentPage,
    isArchived: false,
    readonly: state.readonly,
    isEditing: false,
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

const LocationProbe = () => {
  const location = useLocation();
  return (
    <output data-testid="location">
      {location.pathname}
      {location.search}|{JSON.stringify(location.state)}
    </output>
  );
};

/** The card body, driven by the same hook MemoBody uses. */
const Body = ({ readonly }: { readonly: boolean }) => {
  const { handleMemoContentDoubleClick } = useMemoHandlers({
    readonly,
    memoName: "memos/123",
    parentPage: state.parentPage,
    openEditor: state.openEditor,
    openPreview: vi.fn(),
  });
  return (
    <div onDoubleClick={handleMemoContentDoubleClick}>
      <p>Space memo text</p>
    </div>
  );
};

const SPACE_PAGES = ["/spaces/team", "/spaces/team?creator=alice&filter=tagSearch%3Awork", "/spaces/team/explore"];

const renderCard = (path: string) => {
  const [pathname, search = ""] = [path.split("?")[0], path.includes("?") ? path.slice(path.indexOf("?") + 1) : ""];
  state.parentPage = resolveMemoParentPage({ pathname, search: search ? "?" + search : "", memoName: "memos/123" });
  return render(
    <MemoryRouter initialEntries={[path]}>
      <article>
        <MemoHeader />
        <Body readonly={state.readonly} />
      </article>
      <LocationProbe />
    </MemoryRouter>,
  );
};

const leading = (container: HTMLElement) => container.querySelector('[data-slot="memo-header-leading"]') as HTMLElement;
const location = () => screen.getByTestId("location").textContent;

describe("memo cards on a Space page", () => {
  beforeEach(() => {
    state.currentUser = { name: "users/alice" };
    state.readonly = false;
    state.doubleClickAction = "none";
    state.openEditor.mockReset();
  });

  it.each(SPACE_PAGES)("records %s as the origin page", (path) => {
    renderCard(path);
    expect(state.parentPage).toBe(path);
  });

  describe("double-clicking the content", () => {
    it.each(SPACE_PAGES)("does nothing while double-click is off (%s)", (path) => {
      renderCard(path);
      fireEvent.doubleClick(screen.getByText("Space memo text"));
      expect(state.openEditor).not.toHaveBeenCalled();
      expect(location()).toBe(path + "|null");
    });

    it.each(SPACE_PAGES)("opens the editor when set to edit (%s)", (path) => {
      state.doubleClickAction = "edit";
      renderCard(path);
      fireEvent.doubleClick(screen.getByText("Space memo text"));
      expect(state.openEditor).toHaveBeenCalledOnce();
      expect(location()).toBe(path + "|null");
    });

    it("does not edit a read-only memo when set to edit", () => {
      state.doubleClickAction = "edit";
      state.readonly = true;
      renderCard("/spaces/team");
      fireEvent.doubleClick(screen.getByText("Space memo text"));
      expect(state.openEditor).not.toHaveBeenCalled();
    });

    it.each(SPACE_PAGES)("opens the memo with the Space page as origin when set to open (%s)", (path) => {
      state.doubleClickAction = "open";
      renderCard(path);
      fireEvent.doubleClick(screen.getByText("Space memo text"));
      expect(state.openEditor).not.toHaveBeenCalled();
      expect(location()).toBe("/memos/123|" + JSON.stringify({ from: path }));
    });

    it("opens a read-only memo's page too when set to open", () => {
      state.doubleClickAction = "open";
      state.readonly = true;
      renderCard("/spaces/team");
      fireEvent.doubleClick(screen.getByText("Space memo text"));
      expect(location()).toBe('/memos/123|{"from":"/spaces/team"}');
    });
  });

  describe("double-clicking the blank header space", () => {
    it.each(["none", "edit", "open"] as const)("matches the content behavior (double-click %s)", (action) => {
      state.doubleClickAction = action;
      const { container } = renderCard("/spaces/team?creator=alice");
      fireEvent.doubleClick(leading(container));
      if (action === "edit") {
        expect(state.openEditor).toHaveBeenCalledOnce();
        expect(location()).toBe("/spaces/team?creator=alice|null");
      } else if (action === "open") {
        expect(state.openEditor).not.toHaveBeenCalled();
        expect(location()).toBe('/memos/123|{"from":"/spaces/team?creator=alice"}');
      } else {
        expect(state.openEditor).not.toHaveBeenCalled();
        expect(location()).toBe("/spaces/team?creator=alice|null");
      }
    });

    it("does not edit a read-only memo from the blank header when set to edit", () => {
      state.doubleClickAction = "edit";
      state.readonly = true;
      const { container } = renderCard("/spaces/team");
      fireEvent.doubleClick(leading(container));
      expect(state.openEditor).not.toHaveBeenCalled();
    });

    it.each(["none", "edit", "open"] as const)("leaves the header actions and timestamp their own clicks (double-click %s)", (action) => {
      state.doubleClickAction = action;
      const { container } = renderCard("/spaces/team");
      const rail = container.querySelector('[data-slot="memo-header-actions"]') as HTMLElement;
      fireEvent.doubleClick(rail);
      fireEvent.doubleClick(screen.getByRole("button", { name: "memo-actions" }));
      fireEvent.doubleClick(screen.getByRole("link", { name: "time" }));
      expect(state.openEditor).not.toHaveBeenCalled();
      expect(location()).toBe("/spaces/team|null");
    });
  });

  describe("top-right hover button", () => {
    it.each(["none", "edit"] as const)("is the open link carrying the Space page as origin (double-click %s)", (action) => {
      state.doubleClickAction = action;
      renderCard("/spaces/team?creator=alice");
      const open = screen.getByRole("link", { name: "common.open" });
      expect(open).toHaveAttribute("href", "/memos/123");
      expect(open.parentElement).toHaveClass("sm:group-hover:flex");
      expect(screen.queryByRole("button", { name: "common.edit" })).not.toBeInTheDocument();
      fireEvent.click(open);
      expect(location()).toBe('/memos/123|{"from":"/spaces/team?creator=alice"}');
    });

    it("turns into an edit pencil when double-click opens", () => {
      state.doubleClickAction = "open";
      renderCard("/spaces/team");
      expect(screen.queryByRole("link", { name: "common.open" })).not.toBeInTheDocument();
      const edit = screen.getByRole("button", { name: "common.edit" });
      expect(edit.querySelector(".lucide-pencil")).toBeInTheDocument();
      fireEvent.click(edit);
      expect(state.openEditor).toHaveBeenCalledOnce();
      expect(location()).toBe("/spaces/team|null");
    });

    it("keeps the open link on a read-only memo when double-click opens", () => {
      state.doubleClickAction = "open";
      state.readonly = true;
      renderCard("/spaces/team");
      expect(screen.getByRole("link", { name: "common.open" })).toHaveAttribute("href", "/memos/123");
      expect(screen.queryByRole("button", { name: "common.edit" })).not.toBeInTheDocument();
    });
  });

  it("links the timestamp to the memo with the Space page as origin", () => {
    renderCard("/spaces/team/explore");
    fireEvent.click(screen.getByRole("link", { name: "time" }));
    expect(location()).toBe('/memos/123|{"from":"/spaces/team/explore"}');
  });
});
