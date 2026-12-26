import { toast } from "sonner";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { toastFromHostError } from "@/lib/host-error-toast";
import {
  isLeaseServing,
  readSelectionFleetSnapshot,
} from "@/lib/host/owner-gone-write-routing";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";

/**
 * What a person is told when an archive or delete of an agent ended as a
 * REQUEST: the host that runs the agent was not reachable, so another host
 * wrote the change to the cloud and the owner finishes it when it is back
 * (`outcome: "requested"`). An `applied` write keeps the app's ordinary
 * behaviour and says nothing here.
 *
 * Only the host the call was sent to knows which branch it took, so these read
 * the response, never where the call was routed.
 */

export type RequestedArchiveWrite = "archive" | "unarchive";

type RecordOwnerDirectory = Pick<
  HostRuntimeBinding<HostRpcRegistry>,
  "hostClient"
> | null;

/**
 * The owner's display name from the live directory, or `null` when the
 * directory has no usable label for it.
 */
export function recordOwnerHostLabel(
  binding: RecordOwnerDirectory,
  ownerHostId: string,
): string | null {
  if (binding === null) return null;
  const label =
    binding.hostClient.resolveHostById(ownerHostId)?.label.trim() ?? "";
  return label.length > 0 ? label : null;
}

/**
 * What the records of one archive have to tell, collected so that the gesture
 * raises one toast at its end instead of one per record.
 */
export interface ArchiveNotices {
  /** The owners whose archive another host wrote for them. */
  readonly requestedOwnerHostIds: string[];
  /** Why a record that was archived could not be read back. */
  readonly refreshErrors: HostRpcError[];
}

/**
 * Whether the directory still holds the host's row only because its sandbox
 * was destroyed a moment ago: the row outlives the machine.
 */
function isDestroyedSandbox(
  binding: RecordOwnerDirectory,
  hostId: string,
): boolean {
  const entry = binding?.hostClient.resolveHostById(hostId) ?? null;
  if (entry === null || !isRemoteHostDirectoryEntry(entry)) return false;
  const state = entry.sandbox?.state;
  return state === "destroying" || state === "destroyed";
}

/**
 * The names of the owners that still have an archive to finish: each one that
 * still exists and cannot serve now, named once. A host that left the
 * directory or whose sandbox is destroyed never comes back to finish anything,
 * and one that is up again has nothing left to wait for.
 */
function awaitedOwnerHostLabels(
  binding: RecordOwnerDirectory,
  ownerHostIds: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const serving = new Set(
    readSelectionFleetSnapshot()
      .leases.filter(isLeaseServing)
      .map((lease) => lease.hostId),
  );
  return [...new Set(ownerHostIds)]
    .filter(
      (hostId) => !serving.has(hostId) && !isDestroyedSandbox(binding, hostId),
    )
    .map((hostId) => recordOwnerHostLabel(binding, hostId))
    .filter((label) => label !== null);
}

function archiveMessage(done: string, awaited: ReadonlyArray<string>): string {
  switch (awaited.length) {
    case 0:
      return done;
    case 1:
      return `${done}. ${awaited[0]} will finish when it is back`;
    case 2:
      return `${done}. ${awaited[0]} and ${awaited[1]} will finish when they are back`;
    default:
      return `${done}. ${String(awaited.length)} computers will finish when they are back`;
  }
}

/** The toast for one record whose archive or unarchive ended as a request. */
export function toastRequestedArchive(args: {
  readonly write: RequestedArchiveWrite;
  readonly ownerHostId: string;
  /**
   * What tells this gesture's toast from another's. `null` for one record of
   * several in a gesture, whose identical lines replace each other.
   */
  readonly gestureKey: string | null;
  readonly binding: RecordOwnerDirectory;
}): void {
  const message = archiveMessage(
    args.write === "archive" ? "Archived" : "Unarchived",
    awaitedOwnerHostLabels(args.binding, [args.ownerHostId]),
  );
  toast.success(message, {
    id: `record-write-requested:${args.write}:${args.gestureKey ?? message}`,
  });
}

/**
 * The one toast of an archive of several records, however many owner hosts it
 * covered. An archive that every owner applied and that read back says nothing.
 */
export function toastArchiveNotices(args: {
  /** What was archived, by its name and by its id. */
  readonly name: string;
  readonly gestureKey: string;
  readonly notices: ArchiveNotices;
  readonly binding: RecordOwnerDirectory;
}): void {
  const { requestedOwnerHostIds, refreshErrors } = args.notices;
  const awaited = awaitedOwnerHostLabels(args.binding, requestedOwnerHostIds);
  if (refreshErrors.length > 0) {
    toastFromHostError(
      refreshErrors[0],
      archiveMessage(
        `Archived ${args.name}, but couldn't refresh its status`,
        awaited,
      ),
    );
    return;
  }
  if (requestedOwnerHostIds.length === 0) return;
  toast.success(archiveMessage(`Archived ${args.name}`, awaited), {
    id: `record-write-requested:archive:${args.gestureKey}`,
  });
}

/** One toast per owner host for deletes that ended as a request. */
export function toastRequestedRemoval(args: {
  readonly ownerHostId: string;
  readonly hostLabel: string | null;
}): void {
  toast.success(
    `Removed. Files on ${args.hostLabel ?? "its host"} are untouched`,
    { id: `record-write-requested:remove:${args.ownerHostId}` },
  );
}
