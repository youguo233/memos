import { useEffect, useRef } from "react";
import { hasEditingSession, hasOpenOverlay, isComposingKey, isPlainKey, isTypingTarget } from "@/lib/keyboard-shortcuts";

interface MemoDetailShortcutOptions {
  enabled: boolean;
  /** h, while nothing is being edited. */
  onBackHome: () => void;
  /** Escape, while nothing is being edited. Goes back home when omitted. */
  onEscape?: () => void;
  /** r, while nothing is being edited. */
  onReply: () => void;
  /** e, while nothing is being edited and the viewer may edit the memo. */
  onEdit: () => void;
  /** Whether the viewer may edit this memo; e does nothing otherwise. */
  canEdit: boolean;
}

/**
 * Detail-page keys: Escape goes back to the Space page that opened the memo, or home,
 * h goes back home, r opens the comment box, e starts editing
 * the memo. None of them
 * fires while typing, while an IME composes, while a dialog, menu or preview is open, or
 * while a memo or comment is being edited; there Escape belongs to the editing session.
 */
export function useMemoDetailShortcuts({ enabled, onBackHome, onEscape, onReply, onEdit, canEdit }: MemoDetailShortcutOptions) {
  const handlers = useRef({ onBackHome, onEscape, onReply, onEdit, canEdit });
  handlers.current = { onBackHome, onEscape, onReply, onEdit, canEdit };

  useEffect(() => {
    if (!enabled) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isPlainKey(event) || event.shiftKey || isComposingKey(event)) return;
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      const isEscape = key === "Escape";
      if (!isEscape && key !== "h" && key !== "r" && key !== "e") return;
      if (hasOpenOverlay()) return;

      if (isTypingTarget(event.target) || isTypingTarget(document.activeElement)) {
        // Escape while typing in a comment or another field only leaves that field.
        const active = document.activeElement;
        if (isEscape && active instanceof HTMLElement && isTypingTarget(active)) {
          event.preventDefault();
          active.blur();
        }
        return;
      }

      // An open editing session owns Escape; h and r would navigate away from unsaved edits.
      if (hasEditingSession()) return;

      event.preventDefault();
      if (key === "e") {
        if (handlers.current.canEdit) handlers.current.onEdit();
        return;
      }
      if (key === "r") handlers.current.onReply();
      else if (isEscape && handlers.current.onEscape) handlers.current.onEscape();
      else handlers.current.onBackHome();
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled]);
}
