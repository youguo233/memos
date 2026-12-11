import { type RefObject, useEffect, useRef } from "react";
import { editingSessionOf, hasOpenOverlay, isComposingKey, isModKey, isPlainKey, isTypingTarget } from "@/lib/keyboard-shortcuts";

export interface EditingSessionShortcuts {
  containerRef: RefObject<HTMLElement | null>;
  /** Mod+S: saves the session. */
  onSave: () => void;
  /** Escape: leaves the session, asking first when there are unsaved changes. */
  onEscape: () => void;
  /** While the session's own unsaved-changes dialog is open, keys belong to it. */
  suspended: boolean;
}

interface RegisteredSession extends EditingSessionShortcuts {
  lastActive: number;
}

// Every mounted editing session, so one window listener can pick which one a key is for.
const sessions = new Set<RegisteredSession>();
let listening = false;
let activationCounter = 0;

const latest = (candidates: RegisteredSession[]) =>
  candidates.reduce<RegisteredSession | undefined>(
    (best, candidate) => (!best || candidate.lastActive > best.lastActive ? candidate : best),
    undefined,
  );

const mountedSessions = () => Array.from(sessions).filter((session) => session.containerRef.current?.isConnected);

/** The session a key pressed at `target` is meant for, or undefined when it is meant for something else. */
const sessionForKey = (target: EventTarget | null): RegisteredSession | undefined => {
  const mounted = mountedSessions();
  if (mounted.length === 0) return undefined;
  const owner = editingSessionOf(target);
  if (owner) return mounted.find((session) => session.containerRef.current === owner);
  // Typing somewhere else, such as a search box or a dialog's field, keeps its own keys.
  if (isTypingTarget(target)) return undefined;
  const active = editingSessionOf(document.activeElement);
  if (active) {
    const focused = mounted.find((session) => session.containerRef.current === active);
    if (focused) return focused;
  }
  if (mounted.length === 1) return mounted[0];
  return latest(mounted);
};

const handleKeyDown = (event: KeyboardEvent) => {
  if (event.defaultPrevented || isComposingKey(event)) return;

  const modSave = isModKey(event) && !event.shiftKey && event.key.toLowerCase() === "s";
  const escapeKey = event.key === "Escape" && isPlainKey(event) && !event.shiftKey;
  if (!modSave && !escapeKey) return;

  const session = sessionForKey(event.target);
  if (!session || session.suspended) return;
  const container = session.containerRef.current;

  if (modSave) {
    // Even when the save itself is refused, the browser must not offer to save the page.
    event.preventDefault();
    session.onSave();
    return;
  }

  // Escape first closes whatever is open above the editor: a dialog, menu, popover,
  // image preview, or the editor's own suggestion, slash or link popup.
  if (hasOpenOverlay(container)) return;
  // A block selection is the editor's own Escape to drop.
  if (container?.querySelector(".mbe-block-selected")) return;
  event.preventDefault();
  event.stopPropagation();
  session.onEscape();
};

const startListening = () => {
  if (listening) return;
  listening = true;
  // Capture, so Escape is claimed before the editor turns it into a block selection and
  // before a host dialog closes on it.
  window.addEventListener("keydown", handleKeyDown, true);
};

const stopListening = () => {
  if (!listening || sessions.size > 0) return;
  listening = false;
  window.removeEventListener("keydown", handleKeyDown, true);
};

/** Registers an editing session for Mod+S (save) and Escape (leave editing). */
export function useEditorShortcuts(shortcuts: EditingSessionShortcuts) {
  const latestRef = useRef(shortcuts);
  latestRef.current = shortcuts;
  const { containerRef } = shortcuts;

  useEffect(() => {
    const session: RegisteredSession = {
      containerRef,
      get onSave() {
        return latestRef.current.onSave;
      },
      get onEscape() {
        return latestRef.current.onEscape;
      },
      get suspended() {
        return latestRef.current.suspended;
      },
      lastActive: ++activationCounter,
    };
    sessions.add(session);
    startListening();

    const container = containerRef.current;
    const markActive = () => {
      session.lastActive = ++activationCounter;
    };
    container?.addEventListener("focusin", markActive);
    container?.addEventListener("pointerdown", markActive);
    return () => {
      container?.removeEventListener("focusin", markActive);
      container?.removeEventListener("pointerdown", markActive);
      sessions.delete(session);
      stopListening();
    };
  }, [containerRef]);
}
