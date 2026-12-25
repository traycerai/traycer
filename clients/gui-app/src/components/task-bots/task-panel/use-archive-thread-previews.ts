import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type { BotPreview } from "./archive-bot-session";
import type { ChatRecordDelta } from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import { CHAT_RECORD_SELECT_LIST_MINOR } from "@traycer/protocol/host/epic/chat-records";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { subscribeScopedChatChanges } from "@/stores/epics/open-epic/scoped-chat-records";
import { useMemo, useSyncExternalStore } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  ArchivedThreadPreviewParent as Parent,
  ArchivedThreadPreviewRow as Row,
} from "@traycer/protocol/host/epic/archived-thread-preview";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import {
  hostQueryOptions,
  type HostRequestSpec,
} from "@/hooks/host/use-host-queries";
import {
  readHostMethodSchemaVersion,
  useHostMethodSchemaVersion,
  readHostMethodSupport,
  useHostSupportsMethod,
} from "@/hooks/host/use-host-supports-method";
import {
  readHostReadiness,
  useReactiveHostReadiness,
} from "@/hooks/host/use-reactive-host-readiness";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  chatLookupVerdict,
  subscribeChatLookupVerdicts,
} from "@/lib/chats/ensure-chats-held";
import type { HostRpcRegistry } from "@/lib/host";
import { useServedByCloud } from "@/lib/host/serving-decision";
import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  currentViewerGeneration,
  subscribeViewerGeneration,
} from "@/stores/auth/viewer-generation";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import { chatRetractionReason } from "@/stores/epics/open-epic/chat-retraction";
import { isProvisionalRecordRow } from "@/stores/epics/open-epic/record-stand-ins";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { chatRow, taskChatRole } from "../chat-rows";
import {
  createArchiveThreadSession,
  type ArchiveThreadSession,
  type ThreadPreview,
  type ThreadPreviewSurface,
} from "./archive-thread-session";

const ROOT_METHOD = "epic.previewArchivedBots";
const METHOD = "epic.previewArchivedThreads";
const EMPTY: ReadonlyMap<string, ThreadPreview> = new Map();
const idle: ThreadPreviewSurface = {
  bots: null,
  subscribe: () => () => {},
  getSnapshot: () => EMPTY,
  setDemand: () => {},
};

interface Connection {
  readonly rootsSupported: boolean;
  readonly runner: IRunnerHost | null;
  readonly handle: OpenEpicStoreHandle;
  readonly client: HostClient<HostRpcRegistry>;
  readonly queryClient: QueryClient;
  readonly servedByCloud: boolean;
  readonly servingHostId: string;
  readonly viewerUserId: string;
  readonly generation: number;
  readonly epoch: string;
}

function archiveEpoch(state: OpenEpicState): string | null {
  if (
    state.chatListCoverage !== "unarchived" ||
    state.requestedChatListCoverage !== "unarchived" ||
    !state.chatRecordListAuthoritative ||
    state.scopedChatSnapshotReplacing ||
    state.writeSessionEnded ||
    state.accessLost ||
    state.epicDeleted !== null ||
    state.hostTransportStatus !== "open"
  )
    return null;
  // A new stream row can lack a document home. Its delta completeness
  // counter fences list stamps, but the preview still has continuous coverage.
  return JSON.stringify([
    state.chatListCoverageEpoch,
    state.chatRecordRefs.viewerGeneration,
    state.absentIdsGeneration,
    state.chatSnapshotIncompleteSeq,
  ]);
}

const LIST = "epic.listChatRecords";

function scopedReads(
  version: { major: number; minor: number } | null,
): boolean {
  return version?.major === 1 && version.minor >= CHAT_RECORD_SELECT_LIST_MINOR;
}

function connected(source: Connection): boolean {
  const { handle, client, viewerUserId, servingHostId } = source;
  const state = handle.store.getState();
  const readiness = readHostReadiness(client);
  return (
    archiveEpoch(state) === source.epoch &&
    currentViewerGeneration() === source.generation &&
    useAuthStore.getState().contextMetadata?.userId === viewerUserId &&
    getOpenEpicRegistry().peek(state.epicId) === handle &&
    getEpicSessionHandleHostId(handle) === servingHostId &&
    readiness.canExecute &&
    readiness.hostId === servingHostId &&
    readiness.requestContextUserId === viewerUserId &&
    scopedReads(readHostMethodSchemaVersion(servingHostId, LIST)) &&
    readHostMethodSupport(servingHostId, METHOD) === true &&
    (!source.rootsSupported ||
      readHostMethodSupport(servingHostId, ROOT_METHOD) === true)
  );
}

function withdrawn(handle: OpenEpicStoreHandle, identity: Parent): boolean {
  const state = handle.store.getState();
  const { chatId, ownerUserId, originHostId } = identity;
  const verdict = chatLookupVerdict(handle.store, chatId);
  return (
    state.absentIds.has(chatId) ||
    chatRetractionReason(state, {
      chatId,
      hostId: originHostId,
      ownerUserId,
    }) !== null ||
    verdict === "gone" ||
    verdict === "notChat" ||
    state.confirmedChatDeletions.some(
      (deletion) =>
        deletion.chatId === chatId &&
        deletion.ownerUserId === ownerUserId &&
        deletion.originHostId === originHostId,
    )
  );
}

function eligible(
  handle: OpenEpicStoreHandle,
  identity: Parent,
  parentId: string | null,
  archived: boolean,
): boolean {
  const state = handle.store.getState();
  const { chatId, ownerUserId, originHostId } = identity;
  if (withdrawn(handle, identity)) return false;
  const held = chatRow(state.chats.byId, chatId);
  if (held === null) {
    const key = chatRecordKey(ownerUserId, originHostId, chatId);
    const refs = state.chatRecordRefs;
    return (
      archived &&
      !Object.hasOwn(refs.removedAt, key) &&
      !Object.hasOwn(refs.withdrawnAt, key)
    );
  }
  if (
    held.userId !== ownerUserId ||
    held.hostId !== originHostId ||
    held.pendingMove ||
    isProvisionalRecordRow(state, chatId)
  )
    return false;
  return parentId === null
    ? (held.archivedAt !== null) === archived &&
        taskChatRole(state, chatId) === "bot"
    : held.archivedAt !== null &&
        held.threadOf === parentId &&
        taskChatRole(state, chatId) === "thread";
}

const sessions = new WeakMap<
  OpenEpicStoreHandle,
  { source: Connection; session: ArchiveThreadSession }
>();

type PreviewRequest =
  | HostRequestSpec<HostRpcRegistry, typeof METHOD>
  | HostRequestSpec<HostRpcRegistry, typeof ROOT_METHOD>;

async function readPreview(
  source: Connection,
  request: PreviewRequest,
  signal: AbortSignal,
): Promise<unknown> {
  const { client, queryClient, servedByCloud } = source;
  const options = hostQueryOptions<
    HostRpcRegistry,
    PreviewRequest["method"],
    unknown
  >(
    {
      client,
      requests: [],
      // A superseded request must never be joined by a new generation.
      cacheKeyIdentity: crypto.randomUUID(),
      options: {
        retry: false,
        staleTime: 0,
        gcTime: 0,
        refetchOnWindowFocus: false,
      },
      preflight: () => {
        if (signal.aborted || !connected(source))
          throw new Error("The archive request is no longer current.");
      },
      mapResponse: ({ response }) => response,
    },
    request,
    { readiness: readHostReadiness(client), servedByCloud },
    queryClient,
  );
  const abort = () => {
    void queryClient.cancelQueries({ queryKey: options.queryKey, exact: true });
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    return await queryClient.fetchQuery(options);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

function sessionFor(source: Connection): ArchiveThreadSession {
  const {
    handle,
    queryClient,
    client,
    servedByCloud,
    viewerUserId,
    servingHostId,
  } = source;
  const cached = sessions.get(handle);
  if (
    cached &&
    cached.source.rootsSupported === source.rootsSupported &&
    cached.source.runner === source.runner &&
    cached.source.client === client &&
    cached.source.queryClient === queryClient &&
    cached.source.epoch === source.epoch &&
    cached.source.generation === source.generation &&
    cached.source.servedByCloud === servedByCloud &&
    cached.source.servingHostId === servingHostId &&
    cached.source.viewerUserId === viewerUserId
  )
    return cached.session;

  function current(
    parent: Parent,
    rows: readonly Row[],
    archived: boolean,
  ): boolean {
    return (
      connected(source) &&
      eligible(handle, parent, null, archived) &&
      rows.every((row) => eligible(handle, row, parent.chatId, true))
    );
  }

  const session = createArchiveThreadSession({
    epicId: handle.store.getState().epicId,
    viewerUserId,
    servingHostId,
    current,
    read: (params, signal) =>
      readPreview(source, { method: METHOD, params }, signal),
    bots: source.rootsSupported
      ? {
          read: (params, signal) =>
            readPreview(source, { method: ROOT_METHOD, params }, signal),
          current: (rows) =>
            connected(source) &&
            rows.every((row) => eligible(handle, row, null, true)),
        }
      : undefined,
  });
  sessions.set(handle, { source, session });
  return session;
}

function changesMembership(
  previous: ChatProjection | null,
  row: Extract<ChatRecordDelta, { kind: "upsert" }>["record"],
): boolean {
  return (
    row.archived ||
    row.pendingMove ||
    !previous ||
    previous.archivedAt !== null ||
    previous.hostId !== row.originHostId ||
    previous.userId !== row.ownerUserId ||
    (previous.threadOf ?? null) !== (row.threadOf ?? null) ||
    previous.chatKind !== row.chatKind
  );
}

function recordChanged(
  session: ArchiveThreadSession,
  state: OpenEpicState,
  delta: ChatRecordDelta | null,
): void {
  if (!delta) {
    session.restart();
    return;
  }
  const id = delta.kind === "upsert" ? delta.record.chatId : delta.chatId;
  const previous = chatRow(state.chats.byId, id);
  const affected = new Set<string>();
  if (previous && previous.archivedAt !== null && previous.threadOf)
    affected.add(previous.threadOf);
  if (delta.kind === "remove") {
    // A removal names no parent. It may name a child we never held
    // (including one in an outstanding first page).
    if (!previous) {
      session.restart();
      return;
    }
    affected.add(id);
  } else {
    const row = delta.record;
    if (changesMembership(previous, row)) {
      affected.add(id);
      // A restore can precede both the first preview and the worker's first
      // projection of this child. Fence the parent on the stream frame.
      if (row.threadOf) affected.add(row.threadOf);
    }
  }
  if (affected.size) session.reconcile(affected);
}

function observe(
  source: Connection,
  session: ArchiveThreadSession,
): () => void {
  const { store } = source.handle;
  let last = store.getState();
  let epoch = last.scopedChatListStamp?.cutAt.epoch;
  function reconcile(): void {
    const state = store.getState();
    const previous = last;
    last = state;
    if (!connected(source)) {
      session.clear();
      return;
    }
    const next = state.scopedChatListStamp?.cutAt.epoch;
    if (next !== undefined && epoch !== next) {
      const changed = epoch !== undefined;
      epoch = next;
      if (changed) session.restart();
    }
    // A lookup verdict can change without any store write.
    if (
      previous === state ||
      previous.chats !== state.chats ||
      previous.chatRecordRefs !== state.chatRecordRefs ||
      previous.confirmedChatDeletions !== state.confirmedChatDeletions ||
      previous.absentIds !== state.absentIds ||
      previous.chatRetractions !== state.chatRetractions
    ) {
      session.reconcile(new Set());
    }
  }
  const stop = subscribeChatLookupVerdicts(store, reconcile);
  const stopViewer = subscribeViewerGeneration(reconcile);
  const stopStream = subscribeScopedChatChanges(store, (delta) =>
    recordChanged(session, store.getState(), delta),
  );
  const resume = source.runner?.onSystemResumed(session.restart);
  reconcile();
  return () => {
    resume?.dispose();
    stopStream();
    stopViewer();
    stop();
  };
}

// One stream callback per task session, even with two panels showing it.
const observers = new WeakMap<
  ArchiveThreadSession,
  { count: number; stop: () => void }
>();

function surfaceFor(source: Connection): ThreadPreviewSurface {
  const session = sessionFor(source);
  const surface = session.createSurface();
  return {
    ...surface,
    subscribe(listener) {
      const release = surface.subscribe(listener);
      const observer = observers.get(session) ?? {
        count: 0,
        stop: observe(source, session),
      };
      observer.count++;
      observers.set(session, observer);
      return () => {
        if (--observer.count === 0) {
          observers.delete(session);
          observer.stop();
        }
        release();
      };
    },
  };
}

const noRoots = () => null;

export function useArchiveThreadPreviews(enabled: boolean) {
  const handle = useMaybeOpenEpicHandle();
  const client = useEpicSessionHostClient();
  const { hostId, requestContextUserId, canExecute } =
    useReactiveHostReadiness(client);
  const runner = useRunnerHostOrNull();
  const listVersion = useHostMethodSchemaVersion(hostId, LIST);
  const rootsSupported = useHostSupportsMethod(hostId, ROOT_METHOD);
  const supported =
    useHostSupportsMethod(hostId, METHOD) && scopedReads(listVersion);
  const queryClient = useQueryClient();
  const servedByCloud = useServedByCloud();
  const viewer = useAuthStore((state) => state.contextMetadata?.userId);
  const generation = useSyncExternalStore(
    subscribeViewerGeneration,
    currentViewerGeneration,
  );
  const epoch = useMaybeEpicStore(archiveEpoch, null);
  const surface = useMemo(() => {
    if (
      !enabled ||
      !handle ||
      !client ||
      !canExecute ||
      !supported ||
      !hostId ||
      !viewer ||
      requestContextUserId !== viewer ||
      epoch === null
    )
      return idle;
    return surfaceFor({
      rootsSupported,
      runner,
      handle,
      client,
      queryClient,
      servedByCloud,
      servingHostId: hostId,
      viewerUserId: viewer,
      generation,
      epoch,
    });
  }, [
    enabled,
    runner,
    handle,
    client,
    canExecute,
    supported,
    rootsSupported,
    hostId,
    viewer,
    requestContextUserId,
    epoch,
    generation,
    queryClient,
    servedByCloud,
  ]);
  const entries = useSyncExternalStore(surface.subscribe, surface.getSnapshot);
  const bots = useSyncExternalStore<BotPreview | null>(
    surface.bots?.subscribe ?? idle.subscribe,
    surface.bots?.getSnapshot ?? noRoots,
  );
  return useMemo(
    () =>
      surface === idle ? null : { entries, setDemand: surface.setDemand, bots },
    [surface, entries, bots],
  );
}
