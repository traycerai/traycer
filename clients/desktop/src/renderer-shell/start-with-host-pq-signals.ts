import { applyHostPqKeySignal } from "@traycer-clients/shared/host-client/host-key-pin";

import type { HostPqKeySignal } from "../ipc-contracts/platform-types";
import { mirrorRegistrations } from "@traycer-clients/shared/host-client/host-registration";

export function applyMainSignal(signal: HostPqKeySignal) {
  if (signal.kind === "registrations") mirrorRegistrations(signal.changes);
  else applyHostPqKeySignal(signal);
}

/** Keeps live observations flowing while the initial snapshot and app start. */
export async function startWithHostPqSignals(
  bridge: {
    onPqSignal(handler: (signal: HostPqKeySignal) => void): {
      dispose(): void;
    };
    snapshotPqSignals(): Promise<readonly HostPqKeySignal[]>;
  },
  start: () => Promise<void>,
): Promise<void> {
  let snapshotApplied = false;
  const pending: HostPqKeySignal[] = [];
  const live = bridge.onPqSignal((signal) => {
    if (snapshotApplied) applyMainSignal(signal);
    else pending.push(signal);
  });
  try {
    const snapshot = await bridge.snapshotPqSignals();
    for (const signal of snapshot) applyMainSignal(signal);
    snapshotApplied = true;
    for (const signal of pending) applyMainSignal(signal);
    await start();
  } finally {
    live.dispose();
  }
}
