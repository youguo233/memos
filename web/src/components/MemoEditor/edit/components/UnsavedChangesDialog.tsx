import { AlertDialog, Button } from "@usememos/ui";
import { useTranslate } from "@/utils/i18n";

interface UnsavedChangesDialogProps {
  open: boolean;
  /** Offers "Save and exit"; off while a save could not succeed yet. */
  canSave: boolean;
  saving: boolean;
  onContinue: () => void;
  onDiscard: () => void;
  onSave: () => void;
}

/** Asks what to do with unsaved changes when Escape tries to leave an editing session. */
export const UnsavedChangesDialog = ({ open, canSave, saving, onContinue, onDiscard, onSave }: UnsavedChangesDialogProps) => {
  const t = useTranslate();
  return (
    <AlertDialog.Root open={open} onOpenChange={(next: boolean) => !next && !saving && onContinue()}>
      <AlertDialog.Popup>
        <AlertDialog.Title>{t("editor.unsaved-changes.title")}</AlertDialog.Title>
        <AlertDialog.Description>{t("editor.unsaved-changes.description")}</AlertDialog.Description>
        <AlertDialog.Footer>
          <Button variant="ghost" disabled={saving} onClick={onContinue}>
            {t("editor.unsaved-changes.continue-editing")}
          </Button>
          <Button variant="danger" disabled={saving} onClick={onDiscard}>
            {t("editor.unsaved-changes.discard")}
          </Button>
          <Button
            variant="primary"
            disabled={!canSave}
            loading={saving}
            loadingLabel={t("editor.unsaved-changes.save-and-exit")}
            onClick={onSave}
          >
            {t("editor.unsaved-changes.save-and-exit")}
          </Button>
        </AlertDialog.Footer>
      </AlertDialog.Popup>
    </AlertDialog.Root>
  );
};
