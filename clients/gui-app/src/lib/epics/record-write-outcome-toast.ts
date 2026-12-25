import { toast } from "sonner";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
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
 * The names of the owners that still have an archive to finish: each one the
 * directory still lists and that cannot serve now, named once. A host that
 * left the directory, such as a deleted sandbox, never comes back to finish
 * anything, and one that is up again has nothing left to wait for.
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
    .filter((hostId) => !serving.has(hostId))
    .map((hostId) => recordOwnerHostLabel(binding, hostId))
    .filter((label) => label !== null);
}

function requestedArchiveMessage(
  write: RequestedArchiveWrite,
  name: string | null,
  awaited: ReadonlyArray<string>,
): string {
  const verb = write === "archive" ? "Archived" : "Unarchived";
  const done = name === null ? verb : `${verb} ${name}`;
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

/**
 * The one toast of an archive or unarchive, however many records and owner
 * hosts it covered. `ownerHostIds` are the owners of the records whose write
 * ended as a request; with none there is nothing to tell. The message is also
 * the toast's id, so the same line is never stacked on itself.
 */
export function toastRequestedArchive(args: {
  readonly write: RequestedArchiveWrite;
  /** What was archived, or `null` for a line that does not name it. */
  readonly name: string | null;
  readonly ownerHostIds: ReadonlyArray<string>;
  readonly binding: RecordOwnerDirectory;
}): void {
  if (args.ownerHostIds.length === 0) return;
  const message = requestedArchiveMessage(
    args.write,
    args.name,
    awaitedOwnerHostLabels(args.binding, args.ownerHostIds),
  );
  toast.success(message, { id: `record-write-requested:${message}` });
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
