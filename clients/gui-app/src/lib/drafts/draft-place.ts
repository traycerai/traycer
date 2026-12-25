import {
  HostRpcError,
  isTransientHostRpcFailure,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { VersionedHostRequester } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type {
  DraftDocument,
  DraftWrite,
  DraftsDeleteResponse,
  DraftsListForHostRequest,
  DraftsListForHostResponse,
  DraftsRetractResponse,
  DraftsUpsertResponse,
} from "@traycer/protocol/host";
import type { DraftsListResponseV22 } from "@traycer/protocol/host/drafts/schemas";
import type { HostRpcRegistry } from "@/lib/host";
import { resolvePoolTierHostClient } from "@/lib/host/binding-host-client";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { currentDraftOwner } from "@/lib/persist/draft-owner";
import {
  sendCheckedDraftDelete,
  type CheckedDeleteResult,
  type CheckedDraftCommand,
} from "./checked-draft-delete";
import {
  CLOUD_DRAFT_OPTIONS,
  DRAFT_LIST_OPTIONS,
  RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS,
  RELEASED_DRAFT_UPSERT_OPTIONS,
  isDraftsCapabilityMissing,
} from "./draft-capability";
import { draftMirrorRequestLifetime } from "./draft-mirror-write-lifetime";
import type { DraftNumbering } from "./draft-numbering";
import {
  cloudCanHoldDrafts,
  draftPlaceKind,
  type DraftPlaceKind,
} from "./draft-place-kind";

type DraftPlaceClient = VersionedHostRequester<HostRpcRegistry>;

/** Where the drafts for one computer are kept, and the calls that reach them. */
export interface DraftPlace {
  readonly kind: DraftPlaceKind;
  /** The peer that keeps the drafts, and the id their images are confirmed under. */
  readonly hostId: string;
  /** For the bytes of those images, which `draft-blob-transport` moves. */
  readonly client: DraftPlaceClient;
  /** Resolves once this place may be sent drafts, before any of their bytes. */
  readonly admit: () => Promise<void>;
  /** `null` names no draft, which lists every tombstone too. */
  readonly list: (
    draftIds: Iterable<string> | null,
  ) => Promise<DraftsListResponseV22>;
  /**
   * For `upsertMirroredDraft` alone: it first checks that the desktop did not
   * send the draft meanwhile. The cloud can answer {@link cloudSaveRefusal}.
   */
  readonly save: (
    draft: DraftWrite,
    lifetime: {
      readonly signal: AbortSignal;
      readonly dispatchSignal: AbortSignal;
    },
    /** The cloud's revision of `draft.supersedes` that was copied, if known. */
    supersedesRevision: number | null,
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
 * the caller's own client for it, or the person's cloud drafts, whatever that
 * client can reach. `null` when the place can't be asked now.
 *
 * Every list, save, delete and retract of a computer's drafts goes through here,
 * so where they are kept is decided once. A test holds the source to that.
 */
export function draftPlace(
  hostId: string,
  client: DraftPlaceClient | null,
): DraftPlace | null {
  const kind = draftPlaceKind(hostId);
  if (kind === "cloud") return cloudDraftPlace(hostId);
  if (client === null) return null;
  const own = hostDraftPlace(hostId, client);
  const place = kind === "host" ? own : unconfirmedDraftPlace(own);
  return cloudCanHoldDrafts(hostId) ? deletedInCloudToo(place) : place;
}

/**
 * For a computer whose drafts the cloud can hold as well. A draft deleted on
 * the computer alone would come back with the next listing of the cloud.
 */
function deletedInCloudToo(place: DraftPlace): DraftPlace {
  const inBoth = async <Answer>(
    request: Promise<Answer>,
    draftId: string,
    signal: AbortSignal,
  ): Promise<Answer> => {
    const [answer] = await Promise.all([
      request,
      deleteCloudDraft(draftId, signal),
    ]);
    return answer;
  };
  return {
    ...place,
    delete: (draftId, signal) =>
      inBoth(place.delete(draftId, signal), draftId, signal),
    deleteChecked: async (command, signal) => {
      const result = await place.deleteChecked(command, signal);
      if (result !== "deleted") return result;
      try {
        await deleteCloudDraft(command.draftId, signal);
        return result;
      } catch {
        return "failed";
      }
    },
    retract: (draftId, signal) =>
      inBoth(place.retract(draftId, signal), draftId, signal),
  };
}

function hostDraftPlace(hostId: string, client: DraftPlaceClient): DraftPlace {
  return {
    kind: "host",
    hostId,
    client,
    admit: () => Promise.resolve(),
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

/**
 * For a peer that may turn out not to be the one that keeps the drafts. That it
 * does not serve them is then no answer to a delete that is still owed.
 */
async function refusalIsNoAnswer<Answer>(
  request: () => Promise<Answer>,
): Promise<Answer> {
  try {
    return await request();
  } catch (error: unknown) {
    if (!isDraftsCapabilityMissing(error)) throw error;
    throw new Error("Drafts are not served here for now", { cause: error });
  }
}

/**
 * A computer whose owner is not known. It is sent nothing until it has listed
 * drafts, which a team's refuses.
 */
function unconfirmedDraftPlace(place: DraftPlace): DraftPlace {
  let admitted = false;
  let admission: Promise<unknown> | null = null;
  const list: DraftPlace["list"] = async (draftIds) => {
    const listed = await refusalIsNoAnswer(() => place.list(draftIds));
    admitted = true;
    return listed;
  };
  const admit = async (): Promise<void> => {
    if (admitted) return;
    admission ??= list([]).finally(() => {
      admission = null;
    });
    await admission;
  };
  const send = async <Answer>(
    request: () => Promise<Answer>,
  ): Promise<Answer> => {
    await admit();
    return refusalIsNoAnswer(request);
  };
  return {
    ...place,
    kind: "unconfirmed-host",
    admit,
    list,
    save: (draft, lifetime, supersedesRevision) =>
      send(() => place.save(draft, lifetime, supersedesRevision)),
    delete: (draftId, signal) => send(() => place.delete(draftId, signal)),
    deleteChecked: (command, signal) =>
      send(() => place.deleteChecked(command, signal)),
    retract: (draftId, signal) => send(() => place.retract(draftId, signal)),
  };
}

/** Names the cloud where a listing of a computer names its draft store. */
export const CLOUD_DRAFT_STORE_ID = "5c0d1f5e-6d0b-4f0e-9a53-6b1d2f7c8e41";

function cloudDraftPlace(hostId: string): DraftPlace | null {
  const client = cloudDraftClient();
  if (client === null) return null;
  return {
    kind: "cloud",
    hostId: POOL_HOST_ID,
    client,
    admit: () => Promise.resolve(),
    list: async (draftIds) => {
      const listed = await listCloudDraftsWith(
        client,
        hostId,
        [...(draftIds ?? [])].map((draftId) => ({ draftId, revision: 0 })),
      );
      return {
        scopeId: listed.scopeId,
        storeId: CLOUD_DRAFT_STORE_ID,
        drafts: listed.drafts,
        tombstones: listed.tombstones,
        snapshotSeq: 0,
      };
    },
    save: async (draft, lifetime, supersedesRevision) => {
      const answer = await refusalIsNoAnswer(() =>
        client.requestAsVersion(
          "drafts.saveForHost",
          { hostId, draft, supersedesRevision },
          { ...CLOUD_DRAFT_OPTIONS, ...lifetime },
        ),
      );
      const stored = numberedByCloud(answer.draft);
      if (answer.outcome === "conflict") throw new CloudDraftConflict(stored);
      return { draft: stored };
    },
    delete: async (draftId, signal) => ({
      deleted:
        (await deleteCloudDraftWith(client, draftId, null, signal)) ===
        "deleted",
    }),
    deleteChecked: async (command, signal) => {
      const owner = currentDraftOwner();
      if (
        !owner ||
        client.getRequestContextUserId() !== owner ||
        command.storeId !== CLOUD_DRAFT_STORE_ID
      )
        return "failed";
      try {
        // A deleted id is never live again, so repeating this is safe.
        return await deleteCloudDraftWith(
          client,
          command.draftId,
          command.expectedRevision,
          signal,
        );
      } catch {
        return "failed";
      }
    },
    retract: async (draftId, signal) => ({
      retracted:
        (await deleteCloudDraftWith(client, draftId, null, signal)) ===
        "deleted",
    }),
  };
}

/** The client that reaches the person's cloud drafts, `null` without a pool. */
export function cloudDraftClient(): DraftPlaceClient | null {
  if (readProcessHostRpcTierPlan().pool === null) return null;
  const binding = getHostBindingSnapshot();
  return binding === null
    ? null
    : resolvePoolTierHostClient(binding.hostClient);
}

export type HeldCloudDrafts = DraftsListForHostRequest["held"];

/**
 * The person's cloud drafts for computer `hostId`, wherever its drafts are
 * kept. `null` without a pool.
 */
export function listCloudDrafts(
  hostId: string,
  held: HeldCloudDrafts,
): Promise<DraftsListForHostResponse> | null {
  const client = cloudDraftClient();
  return client === null ? null : listCloudDraftsWith(client, hostId, held);
}

async function listCloudDraftsWith(
  client: DraftPlaceClient,
  hostId: string,
  held: HeldCloudDrafts,
): Promise<DraftsListForHostResponse> {
  const listed = await refusalIsNoAnswer(() =>
    client.requestAsVersion(
      "drafts.listForHost",
      { hostId, held },
      CLOUD_DRAFT_OPTIONS,
    ),
  );
  return { ...listed, drafts: listed.drafts.map(numberedByCloud) };
}

/** Deletes one of the person's cloud drafts. `null` without a pool. */
export function deleteCloudDraft(
  draftId: string,
  signal: AbortSignal,
): Promise<"deleted" | "conflict"> | null {
  const client = cloudDraftClient();
  return client === null
    ? null
    : deleteCloudDraftWith(client, draftId, null, signal);
}

async function deleteCloudDraftWith(
  client: DraftPlaceClient,
  draftId: string,
  expectedRevision: number | null,
  signal: AbortSignal,
): Promise<"deleted" | "conflict"> {
  const answer = await refusalIsNoAnswer(() =>
    client.requestAsVersion(
      "drafts.deleteForHost",
      { draftId, expectedRevision },
      { ...CLOUD_DRAFT_OPTIONS, ...draftMirrorRequestLifetime(signal) },
    ),
  );
  return answer.outcome;
}

function numberedByCloud(
  document: DraftDocument,
): DraftDocument & DraftNumbering {
  return { ...document, numberedBy: "cloud" };
}

/** A save made on an older revision than the stored one. Nothing was written. */
class CloudDraftConflict extends Error {
  constructor(readonly stored: DraftDocument) {
    super("The draft was saved elsewhere since");
  }
}

/** Why the cloud did not take a save, or `null` when sending it again may do. */
export type CloudSaveRefusal =
  | { readonly kind: "conflict"; readonly storedRevision: number }
  /** The id can take no save any more: the draft was deleted, above all. */
  | { readonly kind: "spent" }
  /** The same content is refused again. */
  | { readonly kind: "invalid" }
  | { readonly kind: "image-missing" };

export function cloudSaveRefusal(error: unknown): CloudSaveRefusal | null {
  if (error instanceof CloudDraftConflict)
    return { kind: "conflict", storedRevision: error.stored.revision };
  if (!(error instanceof HostRpcError) || isTransientHostRpcFailure(error))
    return null;
  switch (error.code) {
    case "DRAFT_ID_SPENT":
      return { kind: "spent" };
    case "E_INVALID_ARGUMENT":
      return { kind: "invalid" };
    case "NOT_FOUND":
      return { kind: "image-missing" };
    default:
      return null;
  }
}

function removalOptions(signal: AbortSignal) {
  return {
    ...RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS,
    ...draftMirrorRequestLifetime(signal),
  };
}
