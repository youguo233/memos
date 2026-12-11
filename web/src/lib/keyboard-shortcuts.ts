import { isTypingTarget } from "@/lib/hotkeys";

/** Marks the container of a mounted memo editing session (composer, edit, comment). */
export const MEMO_EDITING_SESSION_ATTRIBUTE = "data-memo-editing-session";
export const MEMO_EDITING_SESSION_SELECTOR = `[${MEMO_EDITING_SESSION_ATTRIBUTE}]`;

/** True while a keystroke belongs to an IME composition (including the key that ends it). */
export function isComposingKey(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

/** Keys without Ctrl/Cmd/Alt, the only ones the single-key shortcuts react to. */
export function isPlainKey(event: KeyboardEvent): boolean {
  return !event.altKey && !event.ctrlKey && !event.metaKey;
}

/** The platform-agnostic Mod key: Cmd or Ctrl, as for the editor's Mod+Enter save. */
export function isModKey(event: KeyboardEvent): boolean {
  return (event.metaKey || event.ctrlKey) && !event.altKey;
}

export { isTypingTarget };

// Popups the Markdown editor opens inside itself. Each is hidden while closed and takes
// Escape for itself while open.
const EDITOR_POPUP_SELECTOR = [".mbe-menu", ".mbe-toolbar", ".mbe-image-toolbar", ".mbe-input-popover", ".mbe-link-card"]
  .map((cls) => `${cls}:not([hidden])`)
  .join(", ");

// Open dialogs, alert dialogs, menus, selects and popovers of the app's UI kit (base-ui
// marks an open popup with data-open), plus native modal dialogs.
const APP_OVERLAY_SELECTOR = [
  '[role="dialog"][data-open]',
  '[role="alertdialog"][data-open]',
  '[role="menu"][data-open]',
  '[role="listbox"][data-open]',
  "dialog[open]",
].join(", ");

const isVisible = (element: Element): boolean => !(element instanceof HTMLElement) || !element.closest("[hidden]");

/**
 * Whether a dialog, menu, popover, image preview or in-editor popup is open, so Escape
 * belongs to it. `host` is the editing session asking: a dialog that contains the host is
 * the frame the session is shown in (the global composer dialog), not an overlay above it.
 */
export function hasOpenOverlay(host?: Element | null): boolean {
  for (const overlay of document.querySelectorAll(APP_OVERLAY_SELECTOR)) {
    if (host && overlay.contains(host)) continue;
    if (!isVisible(overlay)) continue;
    return true;
  }
  return Array.from(document.querySelectorAll(EDITOR_POPUP_SELECTOR)).some(isVisible);
}

/** The mounted editing session that contains `node`, if any. */
export function editingSessionOf(node: EventTarget | Node | null): HTMLElement | null {
  if (!(node instanceof Node)) return null;
  const element = node instanceof Element ? node : node.parentElement;
  return element?.closest<HTMLElement>(MEMO_EDITING_SESSION_SELECTOR) ?? null;
}

/** Whether any memo editing session is mounted on the page. */
export function hasEditingSession(): boolean {
  return document.querySelector(MEMO_EDITING_SESSION_SELECTOR) !== null;
}
