import { useSyncExternalStore } from "react";

/** Multi-select state for batch export, shared by the filter row and memo cards. */
interface SelectionState {
  active: boolean;
  selected: ReadonlySet<string>;
  /** Names of the memos currently loaded in the list, for "select all". */
  visible: readonly string[];
  /**
   * Names of listed memos the current user may delete. A selected memo that is
   * not listed here (for example filtered out later) counts as not deletable.
   */
  deletable: ReadonlySet<string>;
}

let state: SelectionState = { active: false, selected: new Set(), visible: [], deletable: new Set() };
const listeners = new Set<() => void>();

function set(next: Partial<SelectionState>) {
  state = { ...state, ...next };
  for (const l of listeners) l();
}

export const memoSelection = {
  start(initial?: string) {
    set({ active: true, selected: new Set(initial ? [initial] : []) });
  },
  exit() {
    if (state.active || state.selected.size) set({ active: false, selected: new Set() });
  },
  toggle(name: string) {
    const selected = new Set(state.selected);
    if (selected.has(name)) selected.delete(name);
    else selected.add(name);
    set({ selected });
  },
  selectAll() {
    set({ selected: new Set(state.visible) });
  },
  clear() {
    set({ selected: new Set() });
  },
  setVisible(visible: readonly string[], deletable: readonly string[] = []) {
    const sameVisible = visible.length === state.visible.length && visible.every((v, i) => v === state.visible[i]);
    const sameDeletable = deletable.length === state.deletable.size && deletable.every((n) => state.deletable.has(n));
    if (sameVisible && sameDeletable) return;
    set({ visible, deletable: new Set(deletable) });
  },
  selectedCount() {
    return state.selected.size;
  },
  /** Drops the given memos from the selection, for memos that were deleted. */
  deselect(names: readonly string[]) {
    const selected = new Set(state.selected);
    for (const n of names) selected.delete(n);
    if (selected.size !== state.selected.size) set({ selected });
  },
};

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useMemoSelection<T>(selector: (s: SelectionState) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state));
}
