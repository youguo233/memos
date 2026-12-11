import { Button, Menu, Tooltip } from "@usememos/ui";
import { CheckSquareIcon, DownloadIcon, FileArchiveIcon, FileDownIcon, TrashIcon, XIcon } from "lucide-react";
import { useState } from "react";
import ConfirmDialog from "@/components/ConfirmDialog";
import MemoExportOptionsDialog from "@/components/MemoExportOptionsDialog";
import { useAuth } from "@/contexts/AuthContext";
import { useDeleteMemo } from "@/hooks/useMemoQueries";
import { getErrorMessage } from "@/lib/error";
import { type BatchExportFormat, exportMemosBatch } from "@/lib/memo-docx";
import type { MemoExportOptions } from "@/lib/memo-export-options";
import { memoSelection, useMemoSelection } from "@/lib/memo-selection";
import { showErrorToast, toast } from "@/lib/toast";
import { useTranslate } from "@/utils/i18n";

type Choice = { format: BatchExportFormat; merge: boolean; label: string; icon: typeof FileDownIcon };

function useChoices(): Choice[] {
  const t = useTranslate();
  return [
    { format: "md", merge: false, label: t("memo.batch-export.md-zip"), icon: FileArchiveIcon },
    { format: "docx", merge: false, label: t("memo.batch-export.docx-zip"), icon: FileArchiveIcon },
    { format: "md", merge: true, label: t("memo.batch-export.md-merged"), icon: FileDownIcon },
    { format: "docx", merge: true, label: t("memo.batch-export.docx-merged"), icon: FileDownIcon },
  ];
}

type Pending = { target: { names: string[] } | { tag: string }; choice: Choice; onDone?: () => void };

function useRunExport() {
  const t = useTranslate();
  const { userGeneralSetting } = useAuth();
  const [busy, setBusy] = useState(false);
  // The export waiting in the options dialog (null = closed).
  const [pending, setPending] = useState<Pending | null>(null);
  const request = (target: Pending["target"], choice: Choice, onDone?: () => void) => setPending({ target, choice, onDone });
  const run = async (content: MemoExportOptions) => {
    if (!pending) return;
    setBusy(true);
    try {
      await exportMemosBatch(pending.target, pending.choice.format, {
        merge: pending.choice.merge,
        tz: userGeneralSetting?.timezone,
        content,
      });
      pending.onDone?.();
    } catch (error) {
      showErrorToast(getErrorMessage(error, t("memo.batch-export.failed")));
    } finally {
      setBusy(false);
    }
  };
  const dialog = <MemoExportOptionsDialog open={pending !== null} onOpenChange={(open) => !open && setPending(null)} onConfirm={run} />;
  return { busy, request, dialog };
}

/**
 * The export control at the right end of the filter row: exports everything
 * under the active tag, or switches the list into multi-select mode.
 */
export const MemoBatchExportButton = ({ tag }: { tag?: string }) => {
  const t = useTranslate();
  const choices = useChoices();
  const { busy, request, dialog } = useRunExport();
  const label = t("memo.batch-export.title");
  return (
    <>
      <Menu.Root modal={false} size="sm">
        <Tooltip.Root>
          <Tooltip.Trigger
            render={
              <Menu.Trigger render={<Button variant="ghost" size="sm" disabled={busy} aria-label={label} icon={<DownloadIcon />} />} />
            }
          />
          <Tooltip.Popup>{label}</Tooltip.Popup>
        </Tooltip.Root>
        <Menu.Popup align="end" className="w-60">
          {tag && (
            <>
              <Menu.Group>
                <Menu.GroupLabel>{t("memo.batch-export.tag-heading", { tag })}</Menu.GroupLabel>
                {choices.map((choice) => (
                  <Menu.Item key={choice.format + String(choice.merge)} onClick={() => request({ tag }, choice)} icon={<choice.icon />}>
                    {choice.label}
                  </Menu.Item>
                ))}
              </Menu.Group>
              <Menu.Separator />
            </>
          )}
          <Menu.Item onClick={() => memoSelection.start()} icon={<CheckSquareIcon />}>
            {t("memo.batch-export.select")}
          </Menu.Item>
        </Menu.Popup>
      </Menu.Root>
      {dialog}
    </>
  );
};

/**
 * Batch delete for the selected memos. Only memos the current user may delete
 * are removed; any others in the selection are named in the confirmation and
 * skipped. The confirmation states how many memos will be deleted.
 */
function useBatchDelete() {
  const t = useTranslate();
  const { mutateAsync: deleteMemo } = useDeleteMemo();
  const selected = useMemoSelection((s) => s.selected);
  const deletable = useMemoSelection((s) => s.deletable);
  const [targets, setTargets] = useState<string[] | null>(null);
  const skipped = targets ? selected.size - targets.filter((name) => selected.has(name)).length : 0;

  const open = () => {
    const allowed = [...selected].filter((name) => deletable.has(name));
    if (allowed.length === 0) {
      showErrorToast(t("memo.batch-export.delete-none-allowed"));
      return;
    }
    setTargets(allowed);
  };

  const confirm = async () => {
    if (!targets) return;
    const names = targets.filter((name) => selected.has(name));
    const results = await Promise.allSettled(names.map((name) => deleteMemo(name)));
    const deleted = names.filter((_, i) => results[i].status === "fulfilled");
    const failed = results.length - deleted.length;
    if (deleted.length > 0) memoSelection.deselect(deleted);
    if (failed > 0) {
      const firstError = results.find((r) => r.status === "rejected") as PromiseRejectedResult | undefined;
      const reason = firstError ? getErrorMessage(firstError.reason, "") : "";
      showErrorToast([t("memo.batch-export.delete-failed", { failed, deleted: deleted.length }), reason].filter(Boolean).join(" "));
      // Keep the dialog open so the user can retry the memos that are still selected.
      throw firstError?.reason ?? new Error("batch delete failed");
    }
    toast.add({ title: t("memo.batch-export.deleted", { count: deleted.length }), type: "success" });
    if (memoSelection.selectedCount() === 0) memoSelection.exit();
  };

  const dialog = (
    <ConfirmDialog
      open={targets !== null}
      onOpenChange={(o) => !o && setTargets(null)}
      title={t("memo.batch-export.delete-confirm", { count: targets?.length ?? 0 })}
      description={
        <>
          {t("memo.delete-confirm-description")}
          {skipped > 0 && <> {t("memo.batch-export.delete-skip", { count: skipped })}</>}
        </>
      }
      confirmLabel={t("common.delete")}
      cancelLabel={t("common.cancel")}
      onConfirm={confirm}
      confirmVariant="danger"
    />
  );
  return { open, dialog };
}

/** Shown above the list while multi-select is on: count, select all, delete, export, cancel. */
export const MemoSelectionBar = () => {
  const t = useTranslate();
  const choices = useChoices();
  const { busy, request, dialog } = useRunExport();
  const batchDelete = useBatchDelete();
  const selected = useMemoSelection((s) => s.selected);
  const visibleCount = useMemoSelection((s) => s.visible.length);
  const allSelected = visibleCount > 0 && selected.size >= visibleCount;
  return (
    <div className="flex w-full min-w-0 flex-row flex-wrap items-center gap-1 text-sm text-mu-ink-muted">
      <span className="me-auto tabular-nums">{t("memo.batch-export.selected-count", { count: selected.size })}</span>
      <Button variant="ghost" size="sm" onClick={() => (allSelected ? memoSelection.clear() : memoSelection.selectAll())}>
        {allSelected ? t("memo.batch-export.select-none") : t("memo.batch-export.select-all")}
      </Button>
      <Button variant="ghost" size="sm" disabled={selected.size === 0} onClick={batchDelete.open} icon={<TrashIcon />}>
        {t("common.delete")}
      </Button>
      <Menu.Root modal={false} size="sm">
        <Menu.Trigger render={<Button variant="ghost" size="sm" disabled={busy || selected.size === 0} icon={<DownloadIcon />} />}>
          {t("memo.batch-export.export")}
        </Menu.Trigger>
        <Menu.Popup align="end" className="w-60">
          {choices.map((choice) => (
            <Menu.Item
              key={choice.format + String(choice.merge)}
              onClick={() => request({ names: [...selected] }, choice, () => memoSelection.exit())}
              icon={<choice.icon />}
            >
              {choice.label}
            </Menu.Item>
          ))}
        </Menu.Popup>
      </Menu.Root>
      <Button variant="ghost" size="sm" onClick={() => memoSelection.exit()} aria-label={t("common.cancel")} icon={<XIcon />} />
      {dialog}
      {batchDelete.dialog}
    </div>
  );
};
