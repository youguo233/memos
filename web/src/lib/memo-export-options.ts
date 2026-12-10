// What the Word/Markdown export includes besides the memo body. The time and
// visibility options default to on, which is the historical export;
// includeAttachments defaults to off, so downloads stay plain .docx/.md files
// unless the user asks for a zip with the attachment files. Remembered in
// localStorage.
export interface MemoExportOptions {
  includeTime: boolean;
  includeVisibility: boolean;
  includeAttachments: boolean;
}

export const DEFAULT_MEMO_EXPORT_OPTIONS: MemoExportOptions = { includeTime: true, includeVisibility: true, includeAttachments: false };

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
      includeAttachments: typeof parsed?.includeAttachments === "boolean" ? parsed.includeAttachments : false,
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

// Adds includeTime / includeVisibility / includeAttachments to a query.
// Defaults are sent explicitly too; the server treats missing includeTime /
// includeVisibility as true and missing includeAttachments as false.
export function appendMemoExportOptions(query: URLSearchParams, options?: MemoExportOptions): void {
  if (!options) return;
  query.set("includeTime", String(options.includeTime));
  query.set("includeVisibility", String(options.includeVisibility));
  query.set("includeAttachments", String(options.includeAttachments));
}
