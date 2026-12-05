/** Windows over one desktop main process, for tests of what two of them save. */
import { vi } from "vitest";
import type { DesktopStateRecordValue } from "../../../../../desktop/src/ipc-contracts/desktop-state-types";
import { DesktopStateTestMain } from "./desktop-state-test-bridge";

/** The one record saved as itself, not as a store's `{ state, version }`. */
export const THEME_KEY = "traycer-gui-app:theme-library";

const mains: DesktopStateTestMain[] = [];

export async function createMain(): Promise<DesktopStateTestMain> {
  const main = await DesktopStateTestMain.create();
  mains.push(main);
  return main;
}

/** A window: its own module graph, opened on its own bridge to `main`. */
export async function openWindow(
  main: DesktopStateTestMain,
  windowId: string,
): Promise<void> {
  vi.resetModules();
  const storage = await import("@/lib/persist/preference-storage");
  await storage.openDesktopPreferences(
    windowId === "window-1" ? main.bridge : main.openWindow(windowId),
  );
}

export async function seed(
  main: DesktopStateTestMain,
  key: string,
  value: DesktopStateRecordValue,
): Promise<void> {
  await main.service.open({
    requestId: "seed-open",
    importReport: { kind: "complete", values: {} },
  });
  await main.service.setItem({
    requestId: `seed-${key}`,
    id: { key, accountId: null },
    value,
  });
  await main.flush();
}

/** Closes every main this test file created; call it after each test. */
export async function closeMains(): Promise<void> {
  for (const main of mains.splice(0)) await main.close();
}

/** What a fresh main process reads from disk for `key`. */
export async function reopenedState(
  main: DesktopStateTestMain,
  key: string,
): Promise<Record<string, unknown>> {
  await main.flush();
  const fresh = await main.reopen();
  const snapshot = await fresh.open({
    requestId: "reopen",
    importReport: { kind: "complete", values: {} },
  });
  const value = snapshot.records[key]?.value ?? null;
  if (value === null) throw new Error(`no record for ${key}`);
  const state = key === THEME_KEY ? value : value.state;
  if (typeof state !== "object" || state === null || Array.isArray(state)) {
    throw new Error(`record for ${key} has no state`);
  }
  return { ...state };
}
