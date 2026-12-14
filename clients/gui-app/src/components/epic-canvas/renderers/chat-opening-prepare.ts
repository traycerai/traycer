import { z } from "zod";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { ChatBoundAtRestClient } from "@traycer-clients/shared/host-transport/chat-bound-at-rest-client";
import { ChatStreamClient } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type {
  OpenViewCut,
  OpenViewConfirmation,
} from "@traycer/protocol/host/open-view";
import {
  markChatOpenExpectationChecked,
  markChatOpenInstanceMatched,
  readChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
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

/** The payload is the very reducer that consumed this subscriber, never a
 * second acquisition of the chat or a lookup by its unqualified id. */
export class AppliedChat {
  constructor(
    readonly handle: ChatSessionStoreHandle,
    readonly pool: ChatBoundAtRestClient | null,
    readonly opening: ChatTileOpening,
  ) {}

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
    return coversPosition(window, cut, this.handle.readOnlyPool === true);
  }
}

export function coversPosition(
  window: TranscriptWindow,
  cut: OpenViewCut,
  pool: boolean,
): boolean {
  const ordinal = cut.anchorOrdinal;
  if (!pool && !matchesHostRevision(window, cut)) return false;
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
  try {
    const version = hostRevision.parse(JSON.parse(cut.revision));
    return (
      version.epoch === window.epoch &&
      version.rowCount === window.rowCount &&
      window.skeletonComplete &&
      !window.invalidated &&
      (window.indexRevisionRebuilding ||
        version.indexRevision === window.indexRevision)
    );
  } catch {
    return false;
  }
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
  let pendingCut: { cut: OpenViewCut; epoch: number } | null = null;
  const canSeatInitialRange = () =>
    appliedWindow !== opening.openingWindow && current();
  const apply = (cut: OpenViewCut) => {
    if (!current()) return false;
    if (!applied.covers(cut, ownerUserId)) {
      pendingCut = {
        cut,
        epoch: handle.store.getState().transcriptWindow.epoch,
      };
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
    apply(pendingCut.cut);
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
