import { create } from "@bufbuild/protobuf";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { forwardRef, type ReactNode } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveMemoDetailEscapeTarget } from "@/components/MemoView/navigation";
import MemoDetail from "@/pages/MemoDetail";
import { MemoSchema } from "@/types/proto/api/memo_service_pb";

const state = vi.hoisted(() => ({
  getMemo: vi.fn(),
  listMemoComments: vi.fn(),
  getSharedMemo: vi.fn(),
}));
vi.mock("@/connect", () => ({ memoServiceClient: state }));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ currentUser: { name: "users/alice" }, isInitialized: true }),
}));
vi.mock("@/contexts/InstanceContext", () => ({ useInstance: () => ({ isInitialized: true }) }));
vi.mock("@/contexts/AppSidebarContext", () => ({ useAppSidebar: () => ({ setMemoDetail: vi.fn() }) }));
vi.mock("@/components/MemoView", () => ({ default: forwardRef(() => <article>memo</article>) }));
vi.mock("@/components/MemoView/MemoViewContext", () => ({ computeCommentAmount: () => 0 }));
vi.mock("@/components/MemoCommentSection", () => ({
  default: forwardRef(() => <div data-testid="comments" />),
}));
vi.mock("@/contexts/MentionResolutionContext", () => ({
  MentionResolutionProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/utils/i18n", () => ({ useTranslate: () => (key: string) => key }));
vi.mock("@/lib/toast", () => ({ toast: { add: vi.fn(), close: vi.fn() }, showErrorToast: vi.fn() }));

const LocationProbe = () => {
  const location = useLocation();
  return <output data-testid="path">{location.pathname + location.search + location.hash}</output>;
};

const renderDetail = async (entry: string | { pathname: string; state?: unknown }) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <LocationProbe />
        <Routes>
          <Route path="/memos/:uid" element={<MemoDetail />} />
          <Route path="*" element={<div>elsewhere</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByTestId("comments");
};

const press = (init: KeyboardEventInit, target: Element | Document = document.body) => fireEvent.keyDown(target, init);
const path = () => screen.getByTestId("path");
const fromSpace = (from: string) => ({ pathname: "/memos/abc", state: { from } });

describe("Escape on a memo detail page opened from a Space page", () => {
  beforeEach(() => {
    state.getMemo.mockResolvedValue(create(MemoSchema, { name: "memos/abc", content: "Detail memo", creator: "users/alice" }));
    state.listMemoComments.mockResolvedValue({ comments: [], nextPageToken: "" });
  });

  it.each([
    "/spaces/team",
    "/spaces/team?creator=alice&filter=tagSearch%3Awork",
    "/spaces/team/explore",
    "/spaces/team/calendar/2026/12",
  ])("returns to %s", async (from) => {
    await renderDetail(fromSpace(from));
    press({ key: "Escape" });
    await waitFor(() => expect(path()).toHaveTextContent(from));
    expect(path().textContent).toBe(from);
  });

  it("still goes home on h even when opened from a Space page", async () => {
    await renderDetail(fromSpace("/spaces/team?creator=alice"));
    press({ key: "h" });
    await waitFor(() => expect(path()).toHaveTextContent(/^\/$/));
  });

  it.each([
    ["the home page", { from: "/" }],
    ["a filtered home page", { from: "/?creator=alice" }],
    ["Explore", { from: "/explore" }],
    ["the archive", { from: "/archived" }],
    ["no origin (direct visit)", undefined],
    ["an external URL", { from: "https://evil.example/spaces/team" }],
    ["a protocol-relative URL", { from: "//evil.example/spaces/team" }],
    ["a backslash trick", { from: "/\\evil.example/spaces/team" }],
    ["a non-string origin", { from: 42 }],
  ])("goes home on Escape when opened from %s", async (_label, routerState) => {
    await renderDetail({ pathname: "/memos/abc", state: routerState });
    press({ key: "Escape" });
    await waitFor(() => expect(path()).toHaveTextContent(/^\/$/));
  });

  it("goes home on Escape for a direct visit", async () => {
    await renderDetail("/memos/abc");
    press({ key: "Escape" });
    await waitFor(() => expect(path()).toHaveTextContent(/^\/$/));
  });

  it("does not leave while a memo is being edited", async () => {
    await renderDetail(fromSpace("/spaces/team"));
    const session = document.createElement("div");
    session.setAttribute("data-memo-editing-session", "");
    document.body.appendChild(session);
    press({ key: "Escape" });
    expect(path()).toHaveTextContent("/memos/abc");
    session.remove();
  });

  it("only blurs a focused field", async () => {
    await renderDetail(fromSpace("/spaces/team"));
    const input = document.createElement("textarea");
    document.body.appendChild(input);
    input.focus();
    press({ key: "Escape" }, input);
    expect(path()).toHaveTextContent("/memos/abc");
    input.remove();
  });

  describe("resolveMemoDetailEscapeTarget", () => {
    it.each(["/spaces/team", "/spaces/team/", "/spaces/team?x=1#y", "/Spaces/team"])("accepts the Space page %s", (from) => {
      expect(resolveMemoDetailEscapeTarget({ from })).toBe(from);
    });

    it.each([
      "/spaces",
      "/spaces/",
      "/",
      "/explore",
      "/memos/abc",
      "spaces/team",
      "/spaces\\team",
      undefined,
    ])("falls back home for %s", (from) => {
      expect(resolveMemoDetailEscapeTarget(from === undefined ? undefined : { from })).toBe("/");
    });
  });
});
