import type {
  DesktopOwnershipClaimResult,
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
): Promise<void> {
  if (desktopWindowsBridge === null) return;
  await desktopWindowsBridge.ownership.release(tabId, admission);
}

export async function releaseDesktopEpicOwnershipForEpic(
  epicId: string,
): Promise<void> {
  if (desktopWindowsBridge === null) return;
  const bridge = desktopWindowsBridge;
  const token = readAdmission?.();
  const entries = await bridge.ownership.snapshot();
  if (bridge !== desktopWindowsBridge || token !== readAdmission?.()) return;
  const { ownership } = bridge;
  await Promise.all(
    entries.flatMap((entry) =>
      entry.epicId === epicId ? [ownership.release(entry.tabId, token)] : [],
    ),
  );
}
