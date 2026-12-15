import { z } from "zod";
import { TranscriptWireFingerprints } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { ChatBoundAtRestClient } from "@traycer-clients/shared/host-transport/chat-bound-at-rest-client";
import {
  ChatStreamClient,
  type ChatStreamCallbacks,
} from "@traycer-clients/shared/host-transport/chat-stream-client";
import type {
  OpenViewCut,
  OpenViewConfirmation,
} from "@traycer/protocol/host/open-view";
import {
  markChatOpenExpectationChecked,
  markChatOpenInstanceMatched,
  readChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";
import {
  indexedRowMatchesHydratedBody,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import { freshSpanNamesRow } from "@/components/chat/chat-follow-window-proof";
import type { ChatTileOpening } from "@/lib/chats/chat-tile-surface-owner";
import { STREAM_FLUSH_COORDINATOR } from "@/lib/registries/chat-session-registry";
import { purgeOpeningDrafts } from "@/lib/persist/opening-chat-drafts";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { createRendererRuntimeEnvironment } from "@/stores/epics/open-epic/runtime/runtime-environment";
import type {
  EpicArtifactRef,
  PublishedChatTileRef,
} from "@/stores/epics/canvas/types";
import type { PanePreparation } from "../opening/selected-pane";

export type ChatOpeningNode = EpicArtifactRef | PublishedChatTileRef;

const hostRevision = z.object({
  epoch: z.number().int(),
  indexRevision: z.number().int().nonnegative(),
  rowCount: z.number().int(),
  generation: z.string(),
  throughSeq: z.number().int(),
});

interface OpeningAppendPrefix {
  readonly cut: OpenViewCut;
  readonly epoch: number;
  readonly revision: number;
  readonly rowCount: number;
  readonly anchorOrdinal: number;
  readonly rowId: string;
  readonly bodyDigest: string;
  readonly advanced: boolean;
}

function readHostRevision(cut: OpenViewCut) {
  try {
    return hostRevision.parse(JSON.parse(cut.revision));
  } catch {
    return null;
  }
}

function openingAppendPrefix(
  window: TranscriptWindow,
  cut: OpenViewCut,
): OpeningAppendPrefix | null {
  const revision = readHostRevision(cut);
  const ordinal = cut.anchorOrdinal;
  if (
    revision === null ||
    cut.empty ||
    ordinal === undefined ||
    !matchesHostRevision(window, cut)
  )
    return null;
  const row = window.skeleton[ordinal];
  if (row === undefined || ordinal >= window.rowCount) return null;
  return {
    cut,
    epoch: window.epoch,
    revision: revision.indexRevision,
    rowCount: window.rowCount,
    anchorOrdinal: ordinal,
    rowId: row.rowId,
    bodyDigest: row.bodyDigest,
    advanced: false,
  };
}

function advanceOpeningAppendPrefix(
  prefix: OpeningAppendPrefix,
  frame: Parameters<ChatStreamCallbacks["onIndexChanged"]>[0],
): OpeningAppendPrefix | null {
  if (
    frame.epoch !== prefix.epoch ||
    frame.indexRevision !== prefix.revision + 1
  )
    return null;
  let appended = 0;
  for (const change of frame.changes) {
    if (change.type !== "appended") return null;
    appended += change.entries.length;
  }
  if (appended === 0 || frame.rowCount !== prefix.rowCount + appended)
    return null;
  return {
    ...prefix,
    revision: frame.indexRevision,
    rowCount: frame.rowCount,
    advanced: true,
  };
}

function openingAppendedAnchor(
  window: TranscriptWindow,
  prefix: OpeningAppendPrefix | null,
): number | null {
  if (
    prefix === null ||
    !prefix.advanced ||
    window.epoch !== prefix.epoch ||
    window.indexRevision !== prefix.revision ||
    window.rowCount !== prefix.rowCount ||
    !window.skeletonComplete ||
    window.invalidated ||
    window.indexRevisionRebuilding
  )
    return null;
  const row = window.skeleton[prefix.anchorOrdinal];
  return row?.rowId === prefix.rowId && row.bodyDigest === prefix.bodyDigest
    ? prefix.anchorOrdinal
    : null;
}

function isSameOpeningCut(a: OpenViewCut, b: OpenViewCut): boolean {
  return (
    a.revision === b.revision &&
    a.window === b.window &&
    a.anchor === b.anchor &&
    a.anchorOrdinal === b.anchorOrdinal &&
    a.empty === b.empty
  );
}

/** The payload is the very reducer that consumed this subscriber, never a
 * second acquisition of the chat or a lookup by its unqualified id. */
export class AppliedChat {
  private appendProof: {
    readonly prefix: OpeningAppendPrefix;
    readonly bodyFingerprints: TranscriptWireFingerprints;
  } | null = null;

  constructor(
    readonly handle: ChatSessionStoreHandle,
    readonly pool: ChatBoundAtRestClient | null,
    readonly opening: ChatTileOpening,
  ) {}

  rememberAppendPrefix(
    prefix: OpeningAppendPrefix | null,
    bodyFingerprints: TranscriptWireFingerprints,
  ): void {
    this.appendProof = prefix === null ? null : { prefix, bodyFingerprints };
  }

  covers(cut: OpenViewCut, owner: string): boolean {
    const state = this.handle.store.getState();
    const window = state.transcriptWindow;
    if (
      state.connectionStatus !== "open" ||
      !state.snapshotLoaded ||
      state.transcriptBaselineEpoch !== state.connectionEpoch ||
      state.access?.ownerUserId !== owner ||
      state.chat?.userId !== owner ||
      state.chat.id !== this.handle.chatId ||
      state.poolChatIdentityMismatch ||
      !window.skeletonComplete ||
      window.invalidated ||
      cut.empty !== (window.rowCount === 0)
    )
      return false;
    return this.coversAnchoredPosition(window, cut);
  }

  private coversAnchoredPosition(
    window: TranscriptWindow,
    cut: OpenViewCut,
  ): boolean {
    const append = this.appendProof;
    if (append !== null && isSameOpeningCut(append.prefix.cut, cut)) {
      const ordinal = openingAppendedAnchor(window, append.prefix);
      if (ordinal !== null)
        return (
          coversPosition(window, cut, true) &&
          indexedRowMatchesHydratedBody(
            window,
            ordinal,
            append.bodyFingerprints,
          )
        );
    }
    return coversPosition(window, cut, this.handle.readOnlyPool === true);
  }
}

export function coversPosition(
  window: TranscriptWindow,
  cut: OpenViewCut,
  revisionVerified: boolean,
): boolean {
  const ordinal = cut.anchorOrdinal;
  if (!revisionVerified && !matchesHostRevision(window, cut)) return false;
  if (cut.empty) return ordinal === undefined;
  if (ordinal === undefined || ordinal >= window.rowCount) return false;
  const row = window.skeleton[ordinal];
  return (
    row !== undefined &&
    !window.unavailableRowOrdinals.includes(ordinal) &&
    freshSpanNamesRow(window, ordinal, row.rowId)
  );
}

export function matchesHostRevision(
  window: TranscriptWindow,
  cut: OpenViewCut,
) {
  const version = readHostRevision(cut);
  return (
    version !== null &&
    version.epoch === window.epoch &&
    version.rowCount === window.rowCount &&
    window.skeletonComplete &&
    !window.invalidated &&
    (window.indexRevisionRebuilding ||
      version.indexRevision === window.indexRevision)
  );
}

function matchesDestination({
  request,
  epicId,
  node,
  readId,
}: PanePreparation<ChatOpeningNode>) {
  const { resource } = request;
  return (
    node.type === "chat" &&
    resource.kind === "chat" &&
    readId === null &&
    request.epicId === epicId &&
    node.id === resource.chatId &&
    (resource.ownerHostId === undefined ||
      resource.ownerHostId === node.hostId) &&
    (node.ownerUserId === undefined ||
      node.ownerUserId === resource.ownerUserId) &&
    (request.hostId !== null
      ? node.hostId === request.hostId
      : request.home.kind === "cloud" && resource.publicId === null)
  );
}

export function prepareChatOpening(
  props: PanePreparation<ChatOpeningNode>,
): void {
  const { request, client, opening, signal, epicId, node, subscriberId, fail } =
    props;
  const { resource } = request;
  const userId = useAuthStore.getState().profile?.userId;
  const pool = request.hostId === null;
  if (
    !userId ||
    node.type !== "chat" ||
    resource.kind !== "chat" ||
    !matchesDestination(props)
  )
    return fail();
  const { chatId, ownerUserId, publicId } = resource;
  const address = { hostId: node.hostId, epicId, chatId };
  signal.addEventListener(
    "abort",
    () => {
      if (
        signal.reason === "withdrawn" &&
        userId === ownerUserId &&
        useAuthStore.getState().profile?.userId === userId
      )
        void purgeOpeningDrafts(epicId, { hostId: node.hostId, chatId }).catch(
          () => undefined,
        );
    },
    { once: true },
  );
  const held = readChatOpenExpectation(address);
  if (held !== null) {
    if (
      held.expected.ownerUserId !== ownerUserId ||
      held.expected.publicId !== publicId
    )
      return fail();
  } else if (
    pool &&
    node.hostId !== POOL_HOST_ID &&
    node.ownerUserId !== ownerUserId
  )
    return fail();
  const current = () =>
    !signal.aborted &&
    opening.permits() &&
    useAuthStore.getState().profile?.userId === userId;
  const canAct = () => current() && opening.canAct();
  let appliedWindow: number | null = null;
  let pendingCut: {
    cut: OpenViewCut;
    epoch: number;
    prefix: OpeningAppendPrefix | null;
  } | null = null;
  let acceptingOpeningIndex = true;
  const canSeatInitialRange = () =>
    appliedWindow !== opening.openingWindow && current();
  const pendingOpeningPrefix = () =>
    pendingCut !== null && opening.hasCurrentConfirmation(pendingCut.cut)
      ? pendingCut.prefix
      : null;
  const pendingAppendAnchor = (window: TranscriptWindow) =>
    openingAppendedAnchor(window, pendingOpeningPrefix());
  const openingBodyFingerprints = new TranscriptWireFingerprints();
  const apply = (cut: OpenViewCut) => {
    if (!current()) return false;
    const window = handle.store.getState().transcriptWindow;
    const existing = pendingCut?.cut === cut ? pendingCut : null;
    const prefix =
      existing?.prefix ?? (pool ? null : openingAppendPrefix(window, cut));
    applied.rememberAppendPrefix(prefix, openingBodyFingerprints);
    if (!applied.covers(cut, ownerUserId)) {
      if (existing === null) pendingCut = { cut, epoch: window.epoch, prefix };
      else existing.prefix = prefix;
      return false;
    }
    pendingCut = null;
    appliedWindow = opening.openingWindow;
    props.apply(subscriberId, cut, applied);
    return true;
  };
  let attached = false;
  let reader: ChatBoundAtRestClient | null = null;
  const handle: ChatSessionStoreHandle = createChatSessionStore({
    ...address,
    userId,
    servingHostId: pool ? POOL_HOST_ID : node.hostId,
    ...(pool ? { poolRead: { expectedOwnerUserId: ownerUserId } } : {}),
    environment: createRendererRuntimeEnvironment(),
    streamFlushCoordinator: STREAM_FLUSH_COORDINATOR,
    onAuthError: fail,
    onProviderAuthError: null,
    wakeTransport: null,
    backgroundRecovery: true,
    opening: {
      canAct,
      canSeatInitialRange,
      window: () => opening.openingWindow,
      pendingAppendAnchor,
      pendingOpeningPrefix,
    },
    streamClientFactory: (_epic, _chat, callbacks) => {
      // A replacement always needs a new reservation and proof.
      if (attached || signal.aborted)
        throw new Error("Chat needs a fresh opening");
      attached = true;
      const bound = {
        ...callbacks,
        onConnectionStatus(
          ...args: Parameters<typeof callbacks.onConnectionStatus>
        ) {
          if (signal.aborted) return;
          if (args[0] === "closed" || args[0] === "reconnecting") return fail();
          callbacks.onConnectionStatus(...args);
        },
      };
      if (pool) {
        reader = new ChatBoundAtRestClient({
          client,
          opening,
          subscriberId,
          epicId,
          chatId,
          ownerUserId,
          callbacks: bound,
          isApplied: apply,
        });
        return reader;
      }
      return new ChatStreamClient({
        wsStreamClient: client,
        epicId,
        chatId,
        opening,
        openingBodyFingerprints,
        expected: { ownerUserId, publicId },
        expectationChecked: false,
        onExpectationChecked: () => {
          if (
            current() &&
            held?.expected.ownerUserId === ownerUserId &&
            held.expected.publicId === publicId
          )
            markChatOpenExpectationChecked(address, held.token);
        },
        callbacks: {
          ...bound,
          onIndexChanged(frame) {
            const pending = pendingCut;
            if (
              pending === null ||
              !opening.hasCurrentConfirmation(pending.cut)
            ) {
              callbacks.onIndexChanged(frame);
              return;
            }
            const before = handle.store.getState().transcriptWindow;
            const original = pending.prefix;
            const successor =
              original === null
                ? null
                : advanceOpeningAppendPrefix(original, frame);
            pending.prefix = successor;
            acceptingOpeningIndex = successor !== null;
            try {
              callbacks.onIndexChanged(frame);
            } finally {
              acceptingOpeningIndex = true;
            }
            const after = handle.store.getState().transcriptWindow;
            if (pendingCut !== pending) return;
            if (before === after) {
              pending.prefix = original;
            } else if (openingAppendedAnchor(after, successor) === null) {
              fail();
            }
          },
          onWindowedSnapshot(frame) {
            const pending = pendingCut;
            if (
              pending === null ||
              !opening.hasCurrentConfirmation(pending.cut)
            ) {
              callbacks.onWindowedSnapshot(frame);
              return;
            }
            const before = handle.store.getState().transcriptWindow;
            callbacks.onWindowedSnapshot(frame);
            const after = handle.store.getState().transcriptWindow;
            if (
              pendingCut?.cut === pending.cut &&
              opening.hasCurrentConfirmation(pending.cut) &&
              after !== before &&
              (frame.snapshot.indexRevision === null ||
                (pending.prefix !== null &&
                  after.rowCount < pending.prefix.rowCount))
            ) {
              fail();
            }
          },
          onOpeningConfirmed(frame: OpenViewConfirmation) {
            if (
              frame.subscriberId === subscriberId &&
              frame.readId === null &&
              frame.binding.attemptId === props.binding.attemptId &&
              frame.binding.viewId === props.binding.viewId
            )
              apply(frame.cut);
          },
        },
      });
    },
  });
  const applied = new AppliedChat(handle, reader, {
    hostId: node.hostId,
    instanceId: node.instanceId,
    ownerUserId,
    expectationToken: held === null ? null : held.token,
    permits: current,
    canAct,
  });
  let matched = false;
  const resumePendingCut = (epoch: number): boolean => {
    if (pendingCut === null) return true;
    if (!opening.hasCurrentConfirmation(pendingCut.cut)) {
      pendingCut = null;
      return false;
    }
    if (pendingCut.epoch !== epoch) {
      fail();
      return false;
    }
    if (acceptingOpeningIndex) apply(pendingCut.cut);
    return true;
  };
  const stop = handle.store.subscribe((state) => {
    if (!state.snapshotLoaded || signal.aborted) return;
    if (
      !current() ||
      state.chat?.userId !== ownerUserId ||
      state.access?.ownerUserId !== ownerUserId
    )
      return fail();
    if (!resumePendingCut(state.transcriptWindow.epoch)) return;
    if (
      !matched &&
      pool &&
      held?.expected.ownerUserId === ownerUserId &&
      held.expected.publicId === null &&
      state.poolSnapshotSubscriptionId !== null &&
      !state.poolChatIdentityMismatch
    ) {
      matched = true;
      markChatOpenInstanceMatched(address, held.token, node.instanceId);
    }
  });
  const dispose = () => {
    stop();
    handle.dispose();
  };
  if (signal.aborted) dispose();
  else signal.addEventListener("abort", dispose, { once: true });
}
