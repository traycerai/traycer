import type {
  DesktopOwnershipClaimResult,
  DesktopOwnershipReleaseResult,
  DesktopWindowsBridge,
} from "@/lib/windows/types";

let desktopWindowsBridge: DesktopWindowsBridge | null = null;
let readAdmission: (() => number | undefined) | undefined;

export function setDesktopEpicOwnershipBridge(
  bridge: DesktopWindowsBridge | null,
): void {
  desktopWindowsBridge = bridge;
  readAdmission = undefined;
}

export function setOwnershipAdmission(read: () => number | undefined): void {
  readAdmission = read;
}

/** The admission a claim or release from this window is sent with now. */
export function currentOwnershipAdmission(): number | undefined {
  return readAdmission?.();
}

export function getDesktopEpicOwnershipBridge(): DesktopWindowsBridge | null {
  return desktopWindowsBridge;
}

export async function claimDesktopEpicOwnership(
  tabId: string,
  epicId: string,
): Promise<DesktopOwnershipClaimResult & { admission?: number | undefined }> {
  if (desktopWindowsBridge === null) return { ok: true };
  const admission = readAdmission?.();
  const { ownership } = desktopWindowsBridge;
  return { ...(await ownership.claim(tabId, epicId, admission)), admission };
}

export async function releaseDesktopEpicOwnership(
  tabId: string,
  admission: number | undefined,
): Promise<DesktopOwnershipReleaseResult | void> {
  if (desktopWindowsBridge === null) return;
  return desktopWindowsBridge.ownership.release(tabId, admission);
}

/**
 * The tasks open in other windows, or `null` when main does not answer for the
 * account this window asked under.
 */
export async function epicsOpenInOtherWindows(): Promise<ReadonlySet<string> | null> {
  if (desktopWindowsBridge === null) return new Set();
  const bridge = desktopWindowsBridge;
  const admission = readAdmission?.();
  const entries = await bridge.ownership.snapshot(admission);
  if (
    entries === null ||
    bridge !== desktopWindowsBridge ||
    admission !== readAdmission?.()
  )
    return null;
  return new Set(
    entries.flatMap(({ windowId, epicId }) =>
      windowId === bridge.windowId ? [] : [epicId],
    ),
  );
}

export async function releaseDesktopEpicOwnershipForEpic(
  epicId: string,
): Promise<void> {
  if (desktopWindowsBridge === null) return;
  const bridge = desktopWindowsBridge;
  const token = readAdmission?.();
  const entries = await bridge.ownership.snapshot(token);
  if (
    entries === null ||
    bridge !== desktopWindowsBridge ||
    token !== readAdmission?.()
  )
    return;
  const { ownership } = bridge;
  await Promise.all(
    entries.flatMap((entry) =>
      entry.epicId === epicId ? [ownership.release(entry.tabId, token)] : [],
    ),
  );
}
