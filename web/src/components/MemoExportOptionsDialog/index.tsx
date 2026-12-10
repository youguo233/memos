import { Button, Checkbox, Dialog, Field } from "@usememos/ui";
import { useEffect, useState } from "react";
import { loadMemoExportOptions, type MemoExportOptions, saveMemoExportOptions } from "@/lib/memo-export-options";
import { useTranslate } from "@/utils/i18n";

export interface MemoExportOptionsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Runs the download with the chosen options. The dialog closes once it settles. */
  onConfirm: (options: MemoExportOptions) => Promise<void> | void;
}

/**
 * Small confirmation shown before a Word/Markdown export: three independent
 * checkboxes for the created/updated time, the PRIVATE/PROTECTED/PUBLIC
 * label, and whether to pack the memos' attachments into a zip. The last choice is remembered in localStorage.
 */
const MemoExportOptionsDialog = ({ open, onOpenChange, onConfirm }: MemoExportOptionsDialogProps) => {
  const t = useTranslate();
  const [options, setOptions] = useState<MemoExportOptions>(loadMemoExportOptions);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) setOptions(loadMemoExportOptions());
  }, [open]);

  const handleConfirm = async () => {
    saveMemoExportOptions(options);
    setBusy(true);
    try {
      await onConfirm(options);
    } finally {
      setBusy(false);
      onOpenChange(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(o: boolean) => !busy && onOpenChange(o)}>
      <Dialog.Popup closeLabel={t("common.close")} className="w-sm">
        <Dialog.Title>{t("memo.export-options.title")}</Dialog.Title>
        <Dialog.Description>{t("memo.export-options.description")}</Dialog.Description>
        <div className="flex flex-col gap-3 py-2 text-mu-ink">
          <Field.Root>
            <Field.Label>
              <Checkbox
                checked={options.includeTime}
                onCheckedChange={(checked) => setOptions((current) => ({ ...current, includeTime: checked === true }))}
              />
              {t("memo.export-options.include-time")}
            </Field.Label>
          </Field.Root>
          <Field.Root>
            <Field.Label>
              <Checkbox
                checked={options.includeVisibility}
                onCheckedChange={(checked) => setOptions((current) => ({ ...current, includeVisibility: checked === true }))}
              />
              {t("memo.export-options.include-visibility")}
            </Field.Label>
          </Field.Root>
          <Field.Root>
            <Field.Label>
              <Checkbox
                checked={options.includeAttachments}
                onCheckedChange={(checked) => setOptions((current) => ({ ...current, includeAttachments: checked === true }))}
              />
              {t("memo.export-options.include-attachments")}
            </Field.Label>
          </Field.Root>
        </div>
        <Dialog.Footer>
          <Button variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" loading={busy} loadingLabel={t("memo.export-options.export")} onClick={handleConfirm}>
            {t("memo.export-options.export")}
          </Button>
        </Dialog.Footer>
      </Dialog.Popup>
    </Dialog.Root>
  );
};

export default MemoExportOptionsDialog;
