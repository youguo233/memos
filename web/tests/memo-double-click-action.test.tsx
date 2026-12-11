import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useMemoHandlers } from "@/components/MemoView/hooks/useMemoHandlers";

const state = vi.hoisted(() => ({
  doubleClickAction: "none" as "none" | "edit" | "open",
}));

vi.mock("@/hooks/useDevicePreferences", () => ({
  useDevicePreferences: () => ({ linkPreview: true, doubleClickAction: state.doubleClickAction }),
}));

const openEditor = vi.fn();

const Harness = ({ readonly = false, selecting = false }: { readonly?: boolean; selecting?: boolean }) => {
  const { handleMemoContentDoubleClick } = useMemoHandlers({
    readonly,
    memoName: "memos/123",
    parentPage: "/explore?tag=work",
    openEditor,
    openPreview: vi.fn(),
  });
  return (
    <article data-selecting={selecting || undefined}>
      <div data-testid="content" onDoubleClick={handleMemoContentDoubleClick}>
        <p>Some memo text</p>
        <a href="https://example.com">a link</a>
        <input type="checkbox" aria-label="task" />
      </div>
    </article>
  );
};

const LocationProbe = () => {
  const location = useLocation();
  return (
    <output data-testid="location">
      {location.pathname}|{JSON.stringify(location.state)}
    </output>
  );
};

const renderHarness = (path = "/", props: { readonly?: boolean; selecting?: boolean } = {}) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Harness {...props} />
      <LocationProbe />
    </MemoryRouter>,
  );

describe("double-clicking a memo", () => {
  beforeEach(() => {
    state.doubleClickAction = "none";
    openEditor.mockReset();
  });

  it("does nothing by default", () => {
    renderHarness();
    fireEvent.doubleClick(screen.getByText("Some memo text"));
    expect(openEditor).not.toHaveBeenCalled();
    expect(screen.getByTestId("location")).toHaveTextContent("/|null");
  });

  it("opens the editor when set to edit, but not on a read-only memo", () => {
    state.doubleClickAction = "edit";
    const { unmount } = renderHarness();
    fireEvent.doubleClick(screen.getByText("Some memo text"));
    expect(openEditor).toHaveBeenCalledOnce();
    unmount();

    openEditor.mockReset();
    renderHarness("/", { readonly: true });
    fireEvent.doubleClick(screen.getByText("Some memo text"));
    expect(openEditor).not.toHaveBeenCalled();
  });

  it.each([false, true])("opens the memo page with the list as origin when set to open (readonly=%s)", (readonly) => {
    state.doubleClickAction = "open";
    renderHarness("/explore?tag=work", { readonly });
    fireEvent.doubleClick(screen.getByText("Some memo text"));
    expect(openEditor).not.toHaveBeenCalled();
    expect(screen.getByTestId("location")).toHaveTextContent('/memos/123|{"from":"/explore?tag=work"}');
  });

  it("stays put on the memo's own page", () => {
    state.doubleClickAction = "open";
    renderHarness("/memos/123");
    fireEvent.doubleClick(screen.getByText("Some memo text"));
    expect(screen.getByTestId("location")).toHaveTextContent("/memos/123|null");
  });

  it.each(["a link", "task"])("leaves %s its own double-click", (target) => {
    state.doubleClickAction = "open";
    renderHarness();
    const element = target === "task" ? screen.getByRole("checkbox", { name: "task" }) : screen.getByText(target);
    fireEvent.doubleClick(element);
    expect(screen.getByTestId("location")).toHaveTextContent("/|null");
  });

  it("does not leave the list while picking memos for a batch action", () => {
    state.doubleClickAction = "open";
    renderHarness("/", { selecting: true });
    fireEvent.doubleClick(screen.getByText("Some memo text"));
    expect(screen.getByTestId("location")).toHaveTextContent("/|null");
  });

  it.each(["none", "edit", "open"] as const)("never edits or navigates on the memo's own page (double-click %s)", (action) => {
    state.doubleClickAction = action;
    renderHarness("/memos/123");
    fireEvent.doubleClick(screen.getByText("Some memo text"));
    expect(openEditor).not.toHaveBeenCalled();
    expect(screen.getByTestId("location")).toHaveTextContent("/memos/123|null");
  });

  it("never edits on a share page", () => {
    state.doubleClickAction = "edit";
    renderHarness("/memos/shares/tok");
    fireEvent.doubleClick(screen.getByText("Some memo text"));
    expect(openEditor).not.toHaveBeenCalled();
  });
});
