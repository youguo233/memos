// What the Word/Markdown export prints besides the memo body. Both default to
// on, which is the historical export. Remembered in localStorage.
export interface MemoExportOptions {
  includeTime: boolean;
  includeVisibility: boolean;
}

export const DEFAULT_MEMO_EXPORT_OPTIONS: MemoExportOptions = { includeTime: true, includeVisibility: true };

const STORAGE_KEY = "memos-export-options";

export function loadMemoExportOptions(): MemoExportOptions {
  if (typeof window === "undefined") return { ...DEFAULT_MEMO_EXPORT_OPTIONS };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_MEMO_EXPORT_OPTIONS };
    const parsed = JSON.parse(raw) as Partial<MemoExportOptions> | null;
    return {
      includeTime: typeof parsed?.includeTime === "boolean" ? parsed.includeTime : true,
      includeVisibility: typeof parsed?.includeVisibility === "boolean" ? parsed.includeVisibility : true,
    };
  } catch {
    return { ...DEFAULT_MEMO_EXPORT_OPTIONS };
  }
}

export function saveMemoExportOptions(options: MemoExportOptions): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(options));
  } catch {
    // Storage unavailable (private mode, quota): the choice just isn't remembered.
  }
}

// Adds includeTime / includeVisibility to a query. Defaults are sent
// explicitly too; the server treats missing as true either way.
export function appendMemoExportOptions(query: URLSearchParams, options?: MemoExportOptions): void {
  if (!options) return;
  query.set("includeTime", String(options.includeTime));
  query.set("includeVisibility", String(options.includeVisibility));
}
