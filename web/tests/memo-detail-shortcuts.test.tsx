import { create } from "@bufbuild/protobuf";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { forwardRef, type ReactNode, useImperativeHandle } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import MemoDetail from "@/pages/MemoDetail";
import { type Memo, MemoSchema } from "@/types/proto/api/memo_service_pb";

const state = vi.hoisted(() => ({
  getMemo: vi.fn(),
  listMemoComments: vi.fn(),
  getSharedMemo: vi.fn(),
  openEditor: vi.fn(),
  editMemo: vi.fn(),
  scrollIntoView: vi.fn(),
  currentUser: { name: "users/alice" } as { name: string; role?: number } | undefined,
}));
vi.mock("@/connect", () => ({ memoServiceClient: state }));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ currentUser: state.currentUser, isInitialized: true }),
}));
vi.mock("@/contexts/InstanceContext", () => ({ useInstance: () => ({ isInitialized: true }) }));
vi.mock("@/contexts/AppSidebarContext", () => ({ useAppSidebar: () => ({ setMemoDetail: vi.fn() }) }));
vi.mock("@/components/MemoView", () => ({
  default: forwardRef(({ memo }: { memo: Memo }, ref) => {
    useImperativeHandle(ref, () => ({ openEditor: state.editMemo }));
    return <article>{memo.content}</article>;
  }),
}));
vi.mock("@/components/MemoView/MemoViewContext", () => ({ computeCommentAmount: () => 0 }));
vi.mock("@/components/MemoCommentSection", () => ({
  default: forwardRef((_props, ref) => {
    useImperativeHandle(ref, () => ({ openEditor: state.openEditor, scrollIntoView: state.scrollIntoView }));
    return <div data-testid="comments" />;
  }),
}));
vi.mock("@/contexts/MentionResolutionContext", () => ({
  MentionResolutionProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/utils/i18n", () => ({ useTranslate: () => (key: string) => key }));
vi.mock("@/lib/toast", () => ({ toast: { add: vi.fn(), close: vi.fn() }, showErrorToast: vi.fn() }));

const LocationProbe = () => <output data-testid="path">{useLocation().pathname}</output>;

const renderDetail = async (path = "/memos/abc") => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <LocationProbe />
        <Routes>
          <Route path="/memos/:uid" element={<MemoDetail />} />
          <Route path="/memos/shares/:token" element={<MemoDetail />} />
          <Route path="/" element={<div>home</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByText("Detail memo");
};

const press = (init: KeyboardEventInit, target: Element | Document = document.body) => fireEvent.keyDown(target, init);

describe("memo detail shortcuts", () => {
  beforeEach(() => {
    state.getMemo.mockResolvedValue(create(MemoSchema, { name: "memos/abc", content: "Detail memo", creator: "users/alice" }));
    state.listMemoComments.mockResolvedValue({ comments: [], nextPageToken: "" });
    state.getSharedMemo.mockResolvedValue(create(MemoSchema, { name: "memos/abc", content: "Detail memo", creator: "users/alice" }));
  });

  it.each(["Escape", "h"])("goes home on %s", async (key) => {
    await renderDetail();
    press({ key });
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent(/^\/$/));
  });

  it("opens the comment box on r", async () => {
    await renderDetail();
    press({ key: "r" });
    expect(state.scrollIntoView).toHaveBeenCalled();
    expect(state.openEditor).toHaveBeenCalled();
  });

  it("ignores keys typed into a field, and Escape there only blurs it", async () => {
    await renderDetail();
    const input = document.createElement("textarea");
    document.body.appendChild(input);
    input.focus();
    press({ key: "h" }, input);
    press({ key: "r" }, input);
    expect(screen.getByTestId("path")).toHaveTextContent("/memos/abc");
    expect(state.openEditor).not.toHaveBeenCalled();
    press({ key: "Escape" }, input);
    expect(screen.getByTestId("path")).toHaveTextContent("/memos/abc");
    expect(document.activeElement).not.toBe(input);
    input.remove();
  });

  it("ignores keys during IME composition", async () => {
    await renderDetail();
    press({ key: "h", isComposing: true });
    press({ key: "r", keyCode: 229 });
    expect(screen.getByTestId("path")).toHaveTextContent("/memos/abc");
    expect(state.openEditor).not.toHaveBeenCalled();
  });

  it("lets an open dialog take Escape, and leaves h and r alone while it is open", async () => {
    await renderDetail();
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("data-open", "");
    document.body.appendChild(dialog);
    press({ key: "Escape" });
    press({ key: "h" });
    press({ key: "r" });
    expect(screen.getByTestId("path")).toHaveTextContent("/memos/abc");
    expect(state.openEditor).not.toHaveBeenCalled();
    dialog.remove();
  });

  it("does nothing while a memo or comment is being edited", async () => {
    await renderDetail();
    const session = document.createElement("div");
    session.setAttribute("data-memo-editing-session", "");
    document.body.appendChild(session);
    press({ key: "h" });
    press({ key: "r" });
    expect(screen.getByTestId("path")).toHaveTextContent("/memos/abc");
    expect(state.openEditor).not.toHaveBeenCalled();
    session.remove();
  });

  describe("e starts editing the memo", () => {
    beforeEach(() => {
      state.currentUser = { name: "users/alice" };
      state.editMemo.mockReset();
    });

    it("opens the memo editor", async () => {
      await renderDetail();
      press({ key: "e" });
      expect(state.editMemo).toHaveBeenCalledOnce();
      expect(screen.getByTestId("path")).toHaveTextContent("/memos/abc");
    });

    it("does nothing on a memo the viewer cannot edit", async () => {
      state.currentUser = { name: "users/bob" };
      await renderDetail();
      press({ key: "e" });
      expect(state.editMemo).not.toHaveBeenCalled();
    });

    it("does nothing for a signed-out viewer", async () => {
      state.currentUser = undefined;
      await renderDetail();
      press({ key: "e" });
      expect(state.editMemo).not.toHaveBeenCalled();
    });

    it("does nothing on an archived memo", async () => {
      state.getMemo.mockResolvedValue(create(MemoSchema, { name: "memos/abc", content: "Detail memo", creator: "users/alice", state: 2 }));
      await renderDetail();
      press({ key: "e" });
      expect(state.editMemo).not.toHaveBeenCalled();
    });

    it("does nothing with a modifier, Shift, or during IME composition", async () => {
      await renderDetail();
      press({ key: "e", ctrlKey: true });
      press({ key: "e", metaKey: true });
      press({ key: "E", shiftKey: true });
      press({ key: "e", isComposing: true });
      expect(state.editMemo).not.toHaveBeenCalled();
    });

    it("ignores e typed into a field", async () => {
      await renderDetail();
      const input = document.createElement("textarea");
      document.body.appendChild(input);
      input.focus();
      press({ key: "e" }, input);
      expect(state.editMemo).not.toHaveBeenCalled();
      input.remove();
    });

    it("does nothing while a dialog is open", async () => {
      await renderDetail();
      const dialog = document.createElement("div");
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("data-open", "");
      document.body.appendChild(dialog);
      press({ key: "e" });
      expect(state.editMemo).not.toHaveBeenCalled();
      dialog.remove();
    });

    it("does nothing while a memo or comment is being edited", async () => {
      await renderDetail();
      const session = document.createElement("div");
      session.setAttribute("data-memo-editing-session", "");
      document.body.appendChild(session);
      press({ key: "e" });
      expect(state.editMemo).not.toHaveBeenCalled();
      session.remove();
    });

    it("is not enabled on a share page", async () => {
      await renderDetail("/memos/shares/tok");
      press({ key: "e" });
      expect(state.editMemo).not.toHaveBeenCalled();
    });
  });
});
