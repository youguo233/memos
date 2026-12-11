import { useCallback } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useDevicePreferences } from "@/hooks/useDevicePreferences";
import type { PreviewMediaItem } from "@/utils/media-item";
import { createMemoNavigationState, isMemoDetailPath } from "../navigation";

interface UseMemoHandlersOptions {
  readonly: boolean;
  memoName: string;
  parentPage: string;
  openEditor: () => void;
  openPreview: (items: string | string[] | PreviewMediaItem[], index?: number) => void;
}

/** Elements whose own double-click meaning (following, toggling, selecting) wins over the memo's. */
const INTERACTIVE_TARGET_SELECTOR = 'a, button, input, textarea, select, label, summary, [role="button"], [role="link"], [role="checkbox"]';

export const useMemoHandlers = (options: UseMemoHandlersOptions) => {
  const { readonly, memoName, parentPage, openEditor, openPreview } = options;
  const { doubleClickAction } = useDevicePreferences();
  const navigate = useNavigate();
  const location = useLocation();

  const handleMemoContentClick = useCallback(
    (e: React.MouseEvent) => {
      const targetEl = e.target as HTMLElement;
      if (targetEl.tagName === "IMG") {
        const linkElement = targetEl.closest("a");
        if (linkElement) return; // If image is inside a link, don't show preview
        const imgUrl = targetEl.getAttribute("src");
        if (imgUrl) openPreview(imgUrl);
      }
    },
    [openPreview],
  );

  const handleMemoContentDoubleClick = useCallback(
    (e: React.MouseEvent) => {
      // The detail page (and a share page) never acts on a double-click, whatever the preference:
      // editing there starts from E, the header pencil or the action menu.
      if (isMemoDetailPath(location.pathname, memoName)) return;
      if (doubleClickAction === "edit") {
        if (readonly) return;
        e.preventDefault();
        openEditor();
        return;
      }
      if (doubleClickAction !== "open") return;
      // Opening works for read-only memos too; the memo's own page has nowhere to go.
      if (isMemoDetailPath(location.pathname, memoName)) return;
      const targetEl = e.target instanceof Element ? e.target : null;
      // While picking memos for a batch action, a double-click should not leave the list.
      if (targetEl?.closest("[data-selecting]")) return;
      if (targetEl?.closest(INTERACTIVE_TARGET_SELECTOR)) return;
      navigate(`/${memoName}`, { state: createMemoNavigationState(parentPage), viewTransition: true });
    },
    [readonly, openEditor, doubleClickAction, location.pathname, memoName, parentPage, navigate],
  );

  return { handleMemoContentClick, handleMemoContentDoubleClick };
};
