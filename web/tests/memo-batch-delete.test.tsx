import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoSelectionBar } from "@/components/MemoBatchExport/MemoBatchExport";
import { memoSelection } from "@/lib/memo-selection";

const mocks = vi.hoisted(() => ({
  deleteMemo: vi.fn(),
  showErrorToast: vi.fn(),
  toastAdd: vi.fn(),
}));

vi.mock("@/hooks/useMemoQueries", () => ({
  useDeleteMemo: () => ({ mutateAsync: mocks.deleteMemo }),
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ userGeneralSetting: { timezone: "UTC" } }),
}));

vi.mock("@/lib/toast", () => ({
  showErrorToast: mocks.showErrorToast,
  toast: { add: mocks.toastAdd },
}));

vi.mock("@/utils/i18n", () => ({
  useTranslate: () => (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key),
}));

const renderBar = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoSelectionBar />
    </QueryClientProvider>,
  );
};

const deleteButton = () => screen.getByRole("button", { name: "common.delete" });

describe("MemoSelectionBar batch delete", () => {
  beforeEach(() => {
    memoSelection.exit();
    memoSelection.start();
    memoSelection.setVisible(["memos/a", "memos/b", "memos/c"], ["memos/a", "memos/b"]);
    mocks.deleteMemo.mockImplementation(async (name: string) => name);
  });

  it("places the delete button with a trash icon between Select all and Export", () => {
    renderBar();
    const buttons = screen.getAllByRole("button").map((b) => b.textContent);
    const selectAll = buttons.indexOf("memo.batch-export.select-all");
    expect(buttons[selectAll + 1]).toBe("common.delete");
    expect(buttons[selectAll + 2]).toBe("memo.batch-export.export");
    expect(deleteButton().querySelector("svg.lucide-trash")).not.toBeNull();
    expect(deleteButton()).toBeDisabled();
  });

  it("asks for confirmation, then deletes the selected memos and leaves multi-select", async () => {
    act(() => {
      memoSelection.toggle("memos/a");
      memoSelection.toggle("memos/b");
    });
    renderBar();
    expect(deleteButton()).toBeEnabled();
    fireEvent.click(deleteButton());
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText('memo.batch-export.delete-confirm:{"count":2}')).toBeInTheDocument();
    expect(mocks.deleteMemo).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "common.delete" }));
    await waitFor(() => expect(mocks.deleteMemo).toHaveBeenCalledTimes(2));
    expect(mocks.deleteMemo.mock.calls.map(([name]) => name).sort()).toEqual(["memos/a", "memos/b"]);
    await waitFor(() => expect(mocks.toastAdd).toHaveBeenCalled());
    expect(memoSelection.selectedCount()).toBe(0);
  });

  it("does not delete when the confirmation is cancelled", async () => {
    act(() => memoSelection.toggle("memos/a"));
    renderBar();
    fireEvent.click(deleteButton());
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "common.cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mocks.deleteMemo).not.toHaveBeenCalled();
    expect(memoSelection.selectedCount()).toBe(1);
  });

  it("skips selected memos the user cannot delete and says so in the confirmation", async () => {
    act(() => {
      memoSelection.toggle("memos/a");
      memoSelection.toggle("memos/c");
    });
    renderBar();
    fireEvent.click(deleteButton());
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText('memo.batch-export.delete-confirm:{"count":1}')).toBeInTheDocument();
    expect(within(dialog).getByText(/memo\.batch-export\.delete-skip:\{"count":1\}/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "common.delete" }));
    await waitFor(() => expect(mocks.deleteMemo).toHaveBeenCalledTimes(1));
    expect(mocks.deleteMemo).toHaveBeenCalledWith("memos/a");
    // The memo the user cannot delete stays selected, and multi-select stays on.
    await waitFor(() => expect(memoSelection.selectedCount()).toBe(1));
  });

  it("deletes nothing when none of the selected memos can be deleted", async () => {
    act(() => memoSelection.toggle("memos/c"));
    renderBar();
    fireEvent.click(deleteButton());
    expect(mocks.showErrorToast).toHaveBeenCalledWith("memo.batch-export.delete-none-allowed");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(mocks.deleteMemo).not.toHaveBeenCalled();
  });

  it("reports a failed delete instead of claiming success, and keeps the failed memo selected", async () => {
    mocks.deleteMemo.mockImplementation(async (name: string) => {
      if (name === "memos/b") throw new Error("boom");
      return name;
    });
    act(() => {
      memoSelection.toggle("memos/a");
      memoSelection.toggle("memos/b");
    });
    renderBar();
    fireEvent.click(deleteButton());
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "common.delete" }));
    await waitFor(() => expect(mocks.showErrorToast).toHaveBeenCalled());
    expect(mocks.showErrorToast.mock.calls[0][0]).toContain('memo.batch-export.delete-failed:{"failed":1,"deleted":1}');
    expect(mocks.toastAdd).not.toHaveBeenCalled();
    expect(memoSelection.selectedCount()).toBe(1);
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  });
});
