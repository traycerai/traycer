import { CLIENT_CAPABILITY_HOST_RECOVERY } from "@traycer/protocol/framework/host-registration";
import { applyHostPqKeySignal } from "@traycer-clients/shared/host-client/host-key-pin";
import { mirrorRegistration } from "@traycer-clients/shared/host-client/host-registration";
import type { DesktopKeySignal } from "../ipc-contracts/platform-types";

export function applyDirectorySignal(signal: DesktopKeySignal): boolean {
  if (signal.kind === "registration") return mirrorRegistration(signal);
  applyHostPqKeySignal(signal);
  return true;
}

/** Keeps live observations flowing while the initial snapshot and app start. */
export async function startWithHostPqSignals(
  bridge: {
    onPqSignal(handler: (signal: DesktopKeySignal) => void): {
      dispose(): void;
    };
    snapshotPqSignals(
      capability: string | void,
    ): Promise<readonly DesktopKeySignal[]>;
  },
  start: () => Promise<void>,
): Promise<void> {
  let snapshotApplied = false;
  const pending: DesktopKeySignal[] = [];
  const live = bridge.onPqSignal((signal) => {
    if (snapshotApplied) applyDirectorySignal(signal);
    else pending.push(signal);
  });
  try {
    const snapshot = await bridge.snapshotPqSignals(
      CLIENT_CAPABILITY_HOST_RECOVERY,
    );
    for (const signal of snapshot) applyDirectorySignal(signal);
    snapshotApplied = true;
    for (const signal of pending) applyDirectorySignal(signal);
    await start();
  } finally {
    live.dispose();
  }
}
