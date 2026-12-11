import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MemoEditor, preloadMemoEditing } from "@/components/MemoEditor";
import { cacheService } from "@/components/MemoEditor/edit/services";

vi.mock("@/utils/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/i18n")>()),
  useTranslate: () => (key: string) => key,
}));
vi.mock("@/hooks/useUserQueries", () => ({
  useTagCounts: () => ({ data: {} }),
  useUsersByUsernames: () => ({ data: undefined }),
  useUpdateUserEditorSetting: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/hooks/useCurrentUser", () => ({ default: () => ({ name: "users/1" }) }));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ userGeneralSetting: {}, userEditorSetting: undefined, setUserEditorSetting: vi.fn() }),
}));
vi.mock("@/lib/toast", () => ({ toast: { add: vi.fn(), close: vi.fn() }, showErrorToast: vi.fn() }));
vi.mock("@/contexts/InstanceContext", () => ({
  useInstance: () => ({ aiSetting: { providers: [], transcription: undefined }, fetchSetting: vi.fn().mockResolvedValue(undefined) }),
}));
vi.mock("@/contexts/NewMemoContext", () => ({ useNewMemo: () => ({ markNewMemo: vi.fn() }) }));
vi.mock("@/hooks/useSpaceQueries", () => ({ useSpaces: () => ({ data: [] }) }));
vi.mock("@/contexts/SpaceContext", () => ({ useSpaceContext: () => ({ selectedSpaceName: undefined }) }));
vi.mock("@/connect", () => ({ attachmentServiceClient: {}, memoServiceClient: {}, userServiceClient: {} }));
vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));

const createMemo = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/useMemoQueries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useMemoQueries")>()),
  useCreateMemo: () => ({ mutateAsync: createMemo }),
}));

beforeAll(async () => {
  await preloadMemoEditing();
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn(() => false);
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
});

afterEach(() => {
  cacheService.clearAll();
});

/** A composer that its host can close, like a comment box or the global composer. */
const ClosableComposer = ({ onCancel }: { onCancel: () => void }) => {
  const [open, setOpen] = useState(true);
  if (!open) return <p>closed</p>;
  return (
    <MemoEditor
      draft={{ scope: "shortcut-test" }}
      autoFocus
      onConfirm={() => {
        onCancel();
        setOpen(false);
      }}
      onCancel={() => {
        onCancel();
        setOpen(false);
      }}
    />
  );
};

const withClient = (node: React.ReactNode) => <QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>;

const editorRoot = (container: HTMLElement) => container.querySelector<HTMLElement>(".memo-editor-root")!;

const typeInto = async (container: HTMLElement, text: string) => {
  const root = editorRoot(container);
  root.focus();
  for (const ch of text) {
    fireEvent.keyDown(root, { key: ch });
    fireEvent(root, new InputEvent("beforeinput", { inputType: "insertText", data: ch, bubbles: true, cancelable: true, composed: true }));
    fireEvent.keyUp(root, { key: ch });
  }
  await waitFor(() => expect(root.textContent).toContain(text));
  // The save button turns enabled once the draft store has the typed text.
  await waitFor(() => expect(saveButton()).not.toHaveAttribute("aria-disabled", "true"));
};

const saveButton = () =>
  screen.getAllByRole("button").find((button) => /^(editor\.save|editor\.comment|common\.update)$/.test(button.textContent ?? ""))!;

const press = (target: Element | Document | Window, init: KeyboardEventInit) => fireEvent.keyDown(target, init);

describe("editor Escape", () => {
  it("leaves an unchanged closable session", async () => {
    const onCancel = vi.fn();
    const { container } = render(withClient(<ClosableComposer onCancel={onCancel} />));
    await waitFor(() => expect(editorRoot(container)).not.toBeNull());
    press(editorRoot(container), { key: "Escape" });
    await waitFor(() => expect(onCancel).toHaveBeenCalled());
  });

  it("asks before dropping changes", async () => {
    const onCancel = vi.fn();
    const { container } = render(withClient(<ClosableComposer onCancel={onCancel} />));
    await waitFor(() => expect(editorRoot(container)).not.toBeNull());
    await typeInto(container, "hello");
    press(editorRoot(container), { key: "Escape" });
    expect(await screen.findByText("editor.unsaved-changes.title")).toBeInTheDocument();
    expect(onCancel).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "editor.unsaved-changes.continue-editing" }));
    await waitFor(() => expect(screen.queryByText("editor.unsaved-changes.title")).not.toBeInTheDocument());
    expect(editorRoot(container).textContent).toContain("hello");

    press(editorRoot(container), { key: "Escape" });
    fireEvent.click(await screen.findByRole("button", { name: "editor.unsaved-changes.discard" }));
    await waitFor(() => expect(onCancel).toHaveBeenCalled());
  });

  it("saves and leaves from the unsaved-changes dialog", async () => {
    createMemo.mockResolvedValue({ name: "memos/new" });
    const onCancel = vi.fn();
    const { container } = render(withClient(<ClosableComposer onCancel={onCancel} />));
    await waitFor(() => expect(editorRoot(container)).not.toBeNull());
    await typeInto(container, "keep me");
    press(editorRoot(container), { key: "Escape" });
    fireEvent.click(await screen.findByRole("button", { name: "editor.unsaved-changes.save-and-exit" }));
    await waitFor(() => expect(createMemo).toHaveBeenCalled());
    await waitFor(() => expect(onCancel).toHaveBeenCalled());
  });

  it("leaves an open dialog, popup or block selection to handle Escape first", async () => {
    const onCancel = vi.fn();
    const { container } = render(withClient(<ClosableComposer onCancel={onCancel} />));
    await waitFor(() => expect(editorRoot(container)).not.toBeNull());
    const popup = document.createElement("div");
    popup.className = "mbe-ui mbe-menu";
    document.body.appendChild(popup);
    press(editorRoot(container), { key: "Escape" });
    expect(onCancel).not.toHaveBeenCalled();
    popup.remove();

    const block = editorRoot(container).querySelector(".mbe-block")!;
    block.classList.add("mbe-block-selected");
    press(editorRoot(container), { key: "Escape" });
    expect(onCancel).not.toHaveBeenCalled();
    block.classList.remove("mbe-block-selected");

    press(editorRoot(container), { key: "Escape", isComposing: true });
    expect(onCancel).not.toHaveBeenCalled();

    press(editorRoot(container), { key: "Escape" });
    await waitFor(() => expect(onCancel).toHaveBeenCalled());
  });

  it("blurs the always-open Home composer on Escape, and asks first when it changed", async () => {
    const { container } = render(withClient(<MemoEditor draft={{ scope: "shortcut-home" }} />));
    await waitFor(() => expect(editorRoot(container)).not.toBeNull());
    const root = editorRoot(container);
    root.focus();
    expect(root.contains(document.activeElement) || document.activeElement === root).toBe(true);
    press(root, { key: "Escape" });
    await waitFor(() => expect(root.contains(document.activeElement)).toBe(false));
    expect(screen.queryByText("editor.unsaved-changes.title")).not.toBeInTheDocument();

    await typeInto(container, "draft text");
    press(root, { key: "Escape" });
    expect(await screen.findByText("editor.unsaved-changes.title")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "editor.unsaved-changes.discard" }));
    await waitFor(() => expect(editorRoot(container).textContent).not.toContain("draft text"));
    expect(editorRoot(container)).toBeInTheDocument();
  });
});

describe("editor Mod+S", () => {
  it("saves and prevents the browser save dialog", async () => {
    createMemo.mockResolvedValue({ name: "memos/new" });
    const { container } = render(withClient(<MemoEditor draft={{ scope: "shortcut-save" }} />));
    await waitFor(() => expect(editorRoot(container)).not.toBeNull());
    await typeInto(container, "saved by shortcut");
    const event = new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true });
    editorRoot(container).dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => expect(createMemo).toHaveBeenCalled());
  });

  it("also saves with Cmd+S, but not while typing elsewhere", async () => {
    createMemo.mockResolvedValue({ name: "memos/new" });
    const { container } = render(withClient(<MemoEditor draft={{ scope: "shortcut-save-meta" }} />));
    await waitFor(() => expect(editorRoot(container)).not.toBeNull());
    await typeInto(container, "meta save");

    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    const elsewhere = new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true, cancelable: true });
    input.dispatchEvent(elsewhere);
    expect(elsewhere.defaultPrevented).toBe(false);
    expect(createMemo).not.toHaveBeenCalled();
    input.remove();

    editorRoot(container).focus();
    const event = new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true, cancelable: true });
    editorRoot(container).dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => expect(createMemo).toHaveBeenCalled());
  });
});
