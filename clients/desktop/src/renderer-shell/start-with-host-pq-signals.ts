import {
  applyHostPqKeySignal,
  type HostPqKeySignal,
} from "@traycer-clients/shared/host-client/host-key-pin";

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
    if (snapshotApplied) applyHostPqKeySignal(signal);
    else pending.push(signal);
  });
  try {
    const snapshot = await bridge.snapshotPqSignals();
    for (const signal of snapshot) applyHostPqKeySignal(signal);
    snapshotApplied = true;
    for (const signal of pending) applyHostPqKeySignal(signal);
    await start();
  } finally {
    live.dispose();
  }
}
