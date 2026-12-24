import type { VersionedHostRequester } from "@traycer-clients/shared/host-client/host-client";
import type {
  DraftWrite,
  DraftsDeleteResponse,
  DraftsRetractResponse,
  DraftsUpsertResponse,
} from "@traycer/protocol/host";
import type { DraftsListResponseV22 } from "@traycer/protocol/host/drafts/schemas";
import type { HostRpcRegistry } from "@/lib/host";
import {
  sendCheckedDraftDelete,
  type CheckedDeleteResult,
  type CheckedDraftCommand,
} from "./checked-draft-delete";
import {
  DRAFT_LIST_OPTIONS,
  RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS,
  RELEASED_DRAFT_UPSERT_OPTIONS,
} from "./draft-capability";
import { draftMirrorRequestLifetime } from "./draft-mirror-write-lifetime";

type DraftPlaceClient = VersionedHostRequester<HostRpcRegistry>;

/** Where the drafts for one computer are kept, and the calls that reach them. */
export interface DraftPlace {
  /** The peer that keeps the drafts, and the id their images are confirmed under. */
  readonly hostId: string;
  /** For the bytes of those images, which `draft-blob-transport` moves. */
  readonly client: DraftPlaceClient;
  /** `null` names no draft, which lists every tombstone too. */
  readonly list: (
    draftIds: Iterable<string> | null,
  ) => Promise<DraftsListResponseV22>;
  /**
   * For `upsertMirroredDraft` alone: it first checks that the desktop did not
   * send the draft meanwhile.
   */
  readonly save: (
    draft: DraftWrite,
    lifetime: {
      readonly signal: AbortSignal;
      readonly dispatchSignal: AbortSignal;
    },
  ) => Promise<DraftsUpsertResponse>;
  readonly delete: (
    draftId: string,
    signal: AbortSignal,
  ) => Promise<DraftsDeleteResponse>;
  readonly deleteChecked: (
    command: CheckedDraftCommand,
    signal: AbortSignal,
  ) => Promise<CheckedDeleteResult>;
  readonly retract: (
    draftId: string,
    signal: AbortSignal,
  ) => Promise<DraftsRetractResponse>;
}

/**
 * The place of the drafts for computer `hostId`: that computer, on `client`,
 * the caller's own client for it. `null` when the place can't be asked now.
 *
 * Every list, save, delete and retract of a computer's drafts goes through here,
 * so where they are kept is decided once. A test holds the source to that.
 */
export function draftPlace(
  hostId: string,
  client: DraftPlaceClient,
): DraftPlace;
export function draftPlace(
  hostId: string,
  client: DraftPlaceClient | null,
): DraftPlace | null;
export function draftPlace(
  hostId: string,
  client: DraftPlaceClient | null,
): DraftPlace | null {
  if (client === null) return null;
  return {
    hostId,
    client,
    list: (draftIds) =>
      client.requestAsVersion(
        "drafts.list",
        draftIds === null ? {} : { draftIds: [...draftIds] },
        DRAFT_LIST_OPTIONS,
      ),
    save: (draft, lifetime) =>
      client.requestAsVersion(
        "drafts.upsert",
        { draft },
        { ...RELEASED_DRAFT_UPSERT_OPTIONS, ...lifetime },
      ),
    delete: (draftId, signal) =>
      client.requestAsVersion(
        "drafts.delete",
        { draftId },
        removalOptions(signal),
      ),
    deleteChecked: (command, signal) =>
      sendCheckedDraftDelete(client, command, signal),
    retract: (draftId, signal) =>
      client.requestAsVersion(
        "drafts.retract",
        { draftId },
        removalOptions(signal),
      ),
  };
}

function removalOptions(signal: AbortSignal) {
  return {
    ...RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS,
    ...draftMirrorRequestLifetime(signal),
  };
}
