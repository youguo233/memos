import dayjs from "dayjs";
import { getRequestToken } from "@/connect";
import { downloadFileFromUrl } from "@/lib/browser";
import { appendMemoExportOptions, type MemoExportOptions } from "@/lib/memo-export-options";
import { extractMemoIdFromName } from "@/lib/resource-names";
import { effectiveTimeZone } from "@/lib/timezone";

async function downloadDocx(
  path: string,
  params: Record<string, string>,
  fallbackName: string,
  tz?: string,
  options?: MemoExportOptions,
): Promise<void> {
  const query = new URLSearchParams({ tz: effectiveTimeZone(tz), ...params });
  appendMemoExportOptions(query, options);
  const token = await getRequestToken();
  const response = await fetch(`${path}?${query.toString()}`, {
    credentials: "include",
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  });
  if (!response.ok) {
    throw new Error((await response.text()) || response.statusText);
  }
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const match = /filename\*=UTF-8''([^;]+)/.exec(disposition);
  const filename = match ? decodeURIComponent(match[1]) : options?.includeAttachments ? withZipExtension(fallbackName) : fallbackName;
  const url = URL.createObjectURL(await response.blob());
  downloadFileFromUrl(url, filename);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// exportMemoDocx downloads one memo as a Word document.
export async function exportMemoDocx(memoName: string, tz?: string, options?: MemoExportOptions): Promise<void> {
  const uid = extractMemoIdFromName(memoName);
  await downloadDocx(`/file/memos/${encodeURIComponent(uid)}/docx`, {}, `memo-${uid}.docx`, tz, options);
}

// exportAllMemosDocx downloads the caller's memos as one Word document,
// optionally limited to memos created between two local dates (inclusive).
export async function exportAllMemosDocx(startDate?: string, endDate?: string, tz?: string, options?: MemoExportOptions): Promise<void> {
  const params: Record<string, string> = {};
  // Day boundaries in the export zone (the custom zone, or the browser's).
  const zone = effectiveTimeZone(tz);
  if (startDate) params.start = String(dayjs.tz(`${startDate} 00:00:00`, zone).unix());
  if (endDate) params.end = String(dayjs.tz(`${endDate} 00:00:00`, zone).add(1, "day").unix());
  await downloadDocx("/file/users/me/memos.docx", params, "memos.docx", tz, options);
}

// exportMemoMarkdown downloads one memo as a raw Markdown file.
export async function exportMemoMarkdown(memoName: string, tz?: string, options?: MemoExportOptions): Promise<void> {
  const uid = extractMemoIdFromName(memoName);
  await downloadDocx(`/file/memos/${encodeURIComponent(uid)}/md`, {}, `memo-${uid}.md`, tz, options);
}

// withZipExtension swaps a download name's extension for .zip.
function withZipExtension(name: string): string {
  return `${name.replace(/\.[^./]+$/, "")}.zip`;
}

export type BatchExportFormat = "md" | "docx";

// exportMemosBatch downloads several memos at once: a zip with one file per
// memo, or one merged file. Pass either memo names or a tag.
export async function exportMemosBatch(
  target: { names: string[] } | { tag: string },
  format: BatchExportFormat,
  options: { merge?: boolean; tz?: string; content?: MemoExportOptions } = {},
): Promise<void> {
  const query = new URLSearchParams({ tz: effectiveTimeZone(options.tz) });
  appendMemoExportOptions(query, options.content);
  const token = await getRequestToken();
  const response = await fetch(`/file/memos/export?${query.toString()}`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ ...target, format, merge: !!options.merge }),
  });
  if (!response.ok) {
    throw new Error((await response.text()) || response.statusText);
  }
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const match = /filename\*=UTF-8''([^;]+)/.exec(disposition);
  // With attachments the server always answers with a zip, merged or not.
  const zipped = !options.merge || !!options.content?.includeAttachments;
  const filename = match ? decodeURIComponent(match[1]) : `memos.${zipped ? "zip" : format}`;
  const url = URL.createObjectURL(await response.blob());
  downloadFileFromUrl(url, filename);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
