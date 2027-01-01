import { directoryLogin, readDesktopDirectory } from "./registered-host-list";
import { fetchRegisteredHostsUnpinned } from "@traycer-clients/shared/host-client/remote-fetcher";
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
  auth: DesktopAuthSession,
  authnBaseUrl: string,
  layout: HostFsLayout,
): AutomaticUpdatePermission {
  const caller = {};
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
    const login = directoryLogin(auth);
    if (!login) return false;
    const result = await readDesktopDirectory({
      service: authnBaseUrl,
      login,
      caller,
      current,
      read: "desktop-fleet:reconcile",
      check: undefined,
      changed: null,
      blocked: [],
      rawIds: new Set(),
      transport: (url, token, read, check, attempt, projection) =>
        fetchRegisteredHostsUnpinned(
          url,
          token,
          read,
          check,
          AbortSignal.any([attempt, signal]),
          projection,
        ),
    });
    if (!current() || result.kind === "failed" || result.kind === "discarded")
      return false;
    const after = await local();
    const decision = result.lookup(before.id);
    return (
      current() &&
      after?.id === before.id &&
      after.generation === before.generation &&
      decision.kind === "present" &&
      decision.row.kind !== "sandbox" &&
      decision.row.updatePolicy === "auto"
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
