import { useSyncExternalStore } from "react";

/**
 * Presentation choices kept in this browser only. Nothing here reaches the server, so they
 * differ from account settings (locale, theme, default visibility) that follow the user across
 * devices, and from the Timeline view options, which only shape the feed.
 */
/** What double-clicking a memo's content does: nothing, edit it in place, or open its page. */
export type DoubleClickAction = "none" | "edit" | "open";

export const DOUBLE_CLICK_ACTIONS: readonly DoubleClickAction[] = ["none", "edit", "open"];

export interface DevicePreferences {
  /** Render bare links as preview cards wherever a memo is shown. */
  linkPreview: boolean;
  /** What double-clicking a memo does. */
  doubleClickAction: DoubleClickAction;
}

/** The shape written to storage, including the legacy boolean for builds that still read it. */
interface StoredDevicePreferences extends DevicePreferences {
  /** Legacy switch: true meant double-click editing. Kept in sync with `doubleClickAction === "edit"`. */
  doubleClickEdit: boolean;
}

export const DEVICE_PREFERENCES_KEY = "memos-device-preferences";

const DEFAULT_DEVICE_PREFERENCES: DevicePreferences = { linkPreview: true, doubleClickAction: "none" };

const readBoolean = (value: unknown, fallback: boolean) => (typeof value === "boolean" ? value : fallback);

export const isDoubleClickAction = (value: unknown): value is DoubleClickAction =>
  typeof value === "string" && (DOUBLE_CLICK_ACTIONS as readonly string[]).includes(value);

// A saved choice wins. Older builds only stored the boolean switch: on meant double-click editing,
// off or missing meant double-clicking did nothing. Double-clicking to open is never inferred.
const readDoubleClickAction = (data: { doubleClickAction?: unknown; doubleClickEdit?: unknown }): DoubleClickAction => {
  if (isDoubleClickAction(data.doubleClickAction)) return data.doubleClickAction;
  return data.doubleClickEdit === true ? "edit" : "none";
};

const serialize = (preferences: DevicePreferences): string =>
  JSON.stringify({
    linkPreview: preferences.linkPreview,
    doubleClickAction: preferences.doubleClickAction,
    doubleClickEdit: preferences.doubleClickAction === "edit",
  } satisfies StoredDevicePreferences);

const parse = (raw: string | null): DevicePreferences => {
  if (raw === null) return DEFAULT_DEVICE_PREFERENCES;
  try {
    const data = JSON.parse(raw) as Partial<Record<keyof StoredDevicePreferences, unknown>>;
    return {
      linkPreview: readBoolean(data.linkPreview, DEFAULT_DEVICE_PREFERENCES.linkPreview),
      doubleClickAction: readDoubleClickAction(data),
    };
  } catch (error) {
    console.warn("Failed to load device preferences from localStorage:", error);
    return DEFAULT_DEVICE_PREFERENCES;
  }
};

// The snapshot is re-read from storage on every read but only re-created when the stored text
// changes, so React sees a stable object while nothing moved and picks up writes from other
// tabs or a cleared storage without a reset hook.
let lastRaw: string | null = null;
let snapshot = DEFAULT_DEVICE_PREFERENCES;

const getSnapshot = (): DevicePreferences => {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(DEVICE_PREFERENCES_KEY);
  } catch {
    raw = null;
  }
  if (raw !== lastRaw) {
    lastRaw = raw;
    snapshot = parse(raw);
  }
  return snapshot;
};

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === null || event.key === DEVICE_PREFERENCES_KEY) notify();
  });
}

export function updateDevicePreferences(patch: Partial<DevicePreferences>): void {
  const next = { ...getSnapshot(), ...patch };
  try {
    localStorage.setItem(DEVICE_PREFERENCES_KEY, serialize(next));
  } catch (error) {
    // Keep the choice for this page even when it cannot be persisted.
    console.warn("Failed to persist device preferences:", error);
    snapshot = next;
  }
  notify();
}

export function useDevicePreferences(): DevicePreferences {
  return useSyncExternalStore(subscribe, getSnapshot, () => DEFAULT_DEVICE_PREFERENCES);
}
