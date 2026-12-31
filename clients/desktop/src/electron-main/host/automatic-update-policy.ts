import { applyHostKeyPinsGuarded } from "@traycer-clients/shared/host-client/host-key-pin";
import { fetchRegisteredHostsUnpinnedWithSignal } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { DesktopAuthSession } from "../auth/desktop-auth-session";
import type { HostFsLayout } from "./host-paths";
import { readLastKnownLocalHostId } from "./local-host-identity";
import {
  attestedInstallGenerationFromDisk,
  readDesktopHostInstallRecord,
} from "./host-state";

// Remember only writes overlapping each lookup, including saves that
// finish while the local identity or the registry is still being read.
type PolicyWrite = { readonly hostId: string };
const pendingWrites = new Set<PolicyWrite>();
const activeReads = new Set<Set<PolicyWrite>>();

export async function duringHostPolicyWrite<T>(
  hostId: string,
  write: () => Promise<T>,
): Promise<T> {
  const request = { hostId };
  pendingWrites.add(request);
  for (const overlaps of activeReads) overlaps.add(request);
  try {
    return await write();
  } finally {
    pendingWrites.delete(request);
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
    overlaps: ReadonlySet<PolicyWrite>,
  ): Promise<boolean> {
    const session = auth.get();
    if (!session.verified || session.token === null) return false;
    const before = await local();
    if (before === null) return false;
    const current = () =>
      !signal.aborted &&
      auth.get() === session &&
      ![...overlaps].some((write) => write.hostId === before.id);
    if (!current() || (expected !== null && before.generation !== expected))
      return false;
    const result = await fetchRegisteredHostsUnpinnedWithSignal(
      authnBaseUrl,
      session.token,
      signal,
      "desktop-fleet:reconcile",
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
    const overlaps = new Set(pendingWrites);
    activeReads.add(overlaps);
    const deadline = setTimeout(() => controller.abort(), 3000);
    try {
      return await Promise.race([
        allowed(expected, controller.signal, overlaps),
        new Promise<false>((resolve) =>
          controller.signal.addEventListener("abort", () => resolve(false), {
            once: true,
          }),
        ),
      ]);
    } catch {
      return false;
    } finally {
      activeReads.delete(overlaps);
      clearTimeout(deadline);
    }
  };
}
