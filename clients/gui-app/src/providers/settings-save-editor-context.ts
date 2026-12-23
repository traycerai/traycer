import { createContext, useContext, useState } from "react";

/** A delete is ordered as a put: an absent row says nothing of which save removed it. */
export interface SaveLedger {
  readonly take: () => number;
  readonly publish: (address: string, order: number) => boolean;
}

function createSaveLedger(): SaveLedger {
  let next = 0;
  const published = new Map<string, number>();
  return {
    take: () => next++,
    publish: (address, order) => {
      if ((published.get(address) ?? -1) > order) return false;
      published.set(address, order);
      return true;
    },
  };
}

/**
 * One editor: the rows its saves edit over, read when it opened and moved only
 * by its own saves, in the order they were taken.
 */
export interface SettingsSaveEditor {
  readonly session: string;
  readonly ledger: SaveLedger;
}

export function newSettingsSaveEditor(): SettingsSaveEditor {
  return { session: crypto.randomUUID(), ledger: createSaveLedger() };
}

export const SettingsSaveEditorContext =
  createContext<SettingsSaveEditor | null>(null);

/**
 * The editor a save hook saves in: the one around it, so each save edits over
 * the row the one before it wrote, else the hook's own.
 */
export function useSettingsSaveEditor(): SettingsSaveEditor {
  const [own] = useState(newSettingsSaveEditor);
  return useContext(SettingsSaveEditorContext) ?? own;
}
