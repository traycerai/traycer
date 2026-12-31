import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { LEGACY_COMPOSER_DRAFT_ID_PREFIX } from "@traycer-clients/shared/legacy-composer-draft-id";
import { getNegotiatedHostMethodVersion } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  draftsDeleteCheckedResponseSchema,
  type DraftsDeleteCheckedRequestV11,
} from "@traycer/protocol/host/drafts/schemas";
import {
  currentDraftOwner,
  type DraftOwnerLifetime,
} from "../persist/draft-owner";
import type { VersionedHostRequester } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import { RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS } from "./draft-capability";
import { draftMirrorRequestLifetime } from "./draft-mirror-write-lifetime";
import { draftPlaceKind } from "./draft-place-kind";

export type CheckedDraftCommand = DraftsDeleteCheckedRequestV11;
export type DraftDeleteSelection =
  | DraftDeleteWitness
  | {
      readonly verify: () => Promise<DraftDeleteWitness | null>;
    };
export type DraftDeleteWitness = {
  readonly current?: () => boolean;
  readonly lifetime: DraftOwnerLifetime;
  readonly hostId: string;
  readonly draftId: string;
  readonly storeId: string;
  readonly expectedRevision: number;
};

// Local evidence only. A store change must never be sent as a wire outcome.
export type ReplacedDraftStore = { readonly replacementStoreId: string };
export type CheckedDeleteResult =
  | "deleted"
  | "conflict"
  | "failed"
  | ReplacedDraftStore;

export function canCheckDraftDelete(hostId: string, draftId: string): boolean {
  if (
    hostId === POOL_HOST_ID ||
    !hostId ||
    hostId.trim() !== hostId ||
    !draftId ||
    draftId.trim() !== draftId ||
    draftId.startsWith(LEGACY_COMPOSER_DRAFT_ID_PREFIX)
  )
    return false;
  // The cloud compares the revision itself.
  if (draftPlaceKind(hostId) === "cloud") return true;
  const list = getNegotiatedHostMethodVersion(hostId, "drafts.list");
  const checked = getNegotiatedHostMethodVersion(
    hostId,
    "drafts.deleteChecked",
  );
  return list?.major === 2 && list.minor >= 2 && checked?.major === 1;
}

export function supportsLandingDelete(hostId: string): boolean {
  const list = getNegotiatedHostMethodVersion(hostId, "drafts.list");
  const method = getNegotiatedHostMethodVersion(hostId, "drafts.deleteChecked");
  return (
    list?.major === 2 &&
    list.minor >= 2 &&
    method?.major === 1 &&
    method.minor >= 1
  );
}

export async function sendCheckedDraftDelete(
  client: VersionedHostRequester<HostRpcRegistry>,
  command: CheckedDraftCommand,
  signal: AbortSignal,
): Promise<CheckedDeleteResult> {
  try {
    const owner = currentDraftOwner();
    if (
      !owner ||
      client.getRequestContextUserId() !== owner ||
      client.getActiveHostId() !== command.hostId ||
      !canCheckDraftDelete(command.hostId, command.draftId)
    )
      return "failed";
    const landing = "kind" in command;
    if (landing && !supportsLandingDelete(command.hostId)) return "failed";
    const version = landing
      ? ({ major: 1, minor: 1 } as const)
      : RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS.callerVersion;
    const reply = await client.requestAsVersion(
      "drafts.deleteChecked",
      command,
      {
        ...RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS,
        callerVersion: version,
        requiredHostMethodVersion: {
          method: "drafts.deleteChecked",
          version,
        },
        ...draftMirrorRequestLifetime(signal),
      },
    );
    const answer = draftsDeleteCheckedResponseSchema.safeParse(reply);
    if (
      !answer.success ||
      answer.data.operationId !== command.operationId ||
      answer.data.status === "unavailable"
    )
      return "failed";
    return answer.data.status;
  } catch {
    // Never replay an uncertain checked delete through the ID-only method.
    return "failed";
  }
}

// A document can object to takeover while it still owns a request.
// Silence only permits presenting the identical conditional command.
// Host-side deduplication is what makes a delayed response harmless.
const delivering = new Set<string>();
export async function checkedDeleteBusy(attempt: string): Promise<boolean> {
  if (delivering.has(attempt)) return true;
  if (typeof BroadcastChannel === "undefined") return true;
  const channel = new BroadcastChannel("traycer-draft-issue-" + attempt);
  try {
    return await new Promise<boolean>((resolve) => {
      const expiry = setTimeout(() => resolve(false), 350);
      channel.onmessage = (event) => {
        if (event.data !== "delivering") return;
        clearTimeout(expiry);
        resolve(true);
      };
      channel.postMessage("busy?");
    });
  } finally {
    channel.close();
  }
}

export async function deliverChecked(
  attempt: string,
  send: () => Promise<CheckedDeleteResult>,
): Promise<CheckedDeleteResult> {
  let channel: BroadcastChannel;
  try {
    channel = new BroadcastChannel("traycer-draft-issue-" + attempt);
  } catch {
    return "failed";
  }
  delivering.add(attempt);
  channel.onmessage = (event) => {
    if (event.data === "busy?") channel.postMessage("delivering");
  };
  try {
    return await send();
  } finally {
    channel.close();
    delivering.delete(attempt);
  }
}
