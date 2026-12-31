import { applyHostKeyPinsGuarded } from "@traycer-clients/shared/host-client/host-key-pin";
import { fetchRegisteredHostsUnpinnedWithSignal } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { DesktopAuthSession } from "../auth/desktop-auth-session";
import type { HostFsLayout } from "./host-paths";
import { readLastKnownLocalHostId } from "./local-host-identity";
import {
  attestedInstallGenerationFromDisk,
  readDesktopHostInstallRecord,
} from "./host-state";

// A Settings write from any window invalidates overlapping decisions. A
// later decision always reads the registry again, even after a failed save.
let revision = 0;
let pendingWrites = 0;

export async function duringHostPolicyWrite<T>(
  write: () => Promise<T>,
): Promise<T> {
  revision++;
  pendingWrites++;
  try {
    return await write();
  } finally {
    pendingWrites--;
  }
}

export type AutomaticUpdatePermission = (
  expectedGeneration: string | null,
) => Promise<boolean>;

export function automaticUpdatePermission(
  auth: Pick<DesktopAuthSession, "get">,
  authnBaseUrl: string,
  layout: HostFsLayout,
): AutomaticUpdatePermission {
  async function local() {
    const [id, record] = await Promise.all([
      readLastKnownLocalHostId(layout),
      readDesktopHostInstallRecord(layout, null),
    ]);
    return id === null || record === null
      ? null
      : {
          id,
          generation: attestedInstallGenerationFromDisk(record),
        };
  }

  async function allowed(
    expected: string | null,
    signal: AbortSignal,
  ): Promise<boolean> {
    const session = auth.get();
    if (!session.verified || session.token === null || pendingWrites !== 0)
      return false;
    const start = revision;
    const current = () =>
      !signal.aborted && auth.get() === session && revision === start;
    const before = await local();
    if (
      !current() ||
      before === null ||
      (expected !== null && before.generation !== expected)
    )
      return false;
    const result = await fetchRegisteredHostsUnpinnedWithSignal(
      authnBaseUrl,
      session.token,
      signal,
      "desktop-fleet:reconcile",
      "include-machines",
    );
    if (!current() || result.kind !== "ok") return false;
    const rows = result.response.hosts.filter(
      (row) => row.hostId === before.id,
    );
    const row = rows[0];
    if (
      rows.length !== 1 ||
      !row ||
      row.kind === "sandbox" ||
      row.updatePolicy !== "auto"
    )
      return false;
    const pinned = await applyHostKeyPinsGuarded(rows, current);
    pinned.notify();
    if (!current() || pinned.hosts.length !== 1) return false;
    const after = await local();
    return (
      current() &&
      after?.id === before.id &&
      after.generation === before.generation
    );
  }

  return async (expected) => {
    // Bound the entire decision, including local reads. A late answer has
    // no authority and cannot prevent startup on the installed bytes.
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), 3000);
    try {
      return await Promise.race([
        allowed(expected, controller.signal),
        new Promise<false>((resolve) =>
          controller.signal.addEventListener("abort", () => resolve(false), {
            once: true,
          }),
        ),
      ]);
    } catch {
      return false;
    } finally {
      clearTimeout(deadline);
    }
  };
}
