import type { StoreApi } from "zustand";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  HostRpcError,
  type RequiredHostMethodVersion,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  CHAT_RECORD_SELECT_LIST_MINOR,
  LIST_CHAT_RECORDS_PAGE_MAX_ROWS,
  type ListChatRecordsResponseV113,
} from "@traycer/protocol/host/epic/chat-records";
import { jitteredBackoffFor } from "@traycer/protocol/host-transport/backoff";
import { readHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import type { HostRpcRegistry } from "@/lib/host";
import { lastingHostRefusal } from "@/lib/host/lasting-host-refusal";
import { waitUnlessAborted } from "@/lib/wait-unless-aborted";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  currentViewerGeneration,
  subscribeViewerGeneration,
} from "@/stores/auth/viewer-generation";
import { GUI_PROJECTS_EPIC_DOC_REPLICA } from "@/stores/epics/open-epic/projection-helpers";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

const METHOD = "epic.listChatRecords";
const ARCHIVE_FLOOR: RequiredHostMethodVersion = {
  method: METHOD,
  version: { major: 1, minor: CHAT_RECORD_SELECT_LIST_MINOR },
};
const PAGE_ATTEMPTS = 3;
const MAX_RESTARTS = 3;

export type ArchiveLoadStatus = "loading" | "unverified";

export interface ArchiveSender {
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string;
  readonly viewer: string;
}

interface ArchiveLoader {
  readonly acquire: (sender: ArchiveSender) => () => void;
  readonly retry: () => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly getStatus: () => ArchiveLoadStatus;
}

const loaders = new WeakMap<StoreApi<OpenEpicState>, ArchiveLoader>();

export function archiveLoaderFor(
  store: StoreApi<OpenEpicState>,
): ArchiveLoader {
  const existing = loaders.get(store);
  if (existing !== undefined) return existing;
  const loader = createArchiveLoader(store);
  loaders.set(store, loader);
  return loader;
}

function sameSender(a: ArchiveSender, b: ArchiveSender): boolean {
  return (
    a.client === b.client && a.hostId === b.hostId && a.viewer === b.viewer
  );
}

function canSendAs(sender: ArchiveSender): boolean {
  const readiness = readHostReadiness(sender.client);
  return (
    readiness.canExecute &&
    readiness.hostId === sender.hostId &&
    readiness.requestContextUserId === sender.viewer
  );
}

function archiveFacts(
  state: OpenEpicState,
  sender: ArchiveSender,
): string | null {
  if (
    state.chatListCoverage !== "unarchived" ||
    state.writeSessionEnded ||
    !state.chatRecordListAuthoritative ||
    state.chatRecordListFailed ||
    state.scopedChatSnapshotReplacing ||
    useAuthStore.getState().contextMetadata?.userId !== sender.viewer ||
    !canSendAs(sender)
  ) {
    return null;
  }
  return JSON.stringify([
    currentViewerGeneration(),
    state.chatRecordRefs.viewerGeneration,
    state.absentIdsGeneration,
    state.chatRecordSnapshotSequence,
    state.chatRecordsStreamInvalidationSeq,
    state.archivePageMutationSeq,
  ]);
}

function isInvalidCursor(error: unknown): boolean {
  return error instanceof HostRpcError && error.code === "E_INVALID_ARGUMENT";
}

function isTerminalRead(error: unknown): boolean {
  return (
    isInvalidCursor(error) ||
    (error instanceof HostRpcError && isUnservedMethodCode(error.code)) ||
    lastingHostRefusal(error) !== null
  );
}

interface ArchivePageAnswer {
  readonly response: ListChatRecordsResponseV113;
  readonly issuedAtSeq: number;
  readonly refsFence: number;
}

async function requestArchivePage(
  store: StoreApi<OpenEpicState>,
  sender: ArchiveSender,
  after: string | null,
  signal: AbortSignal,
): Promise<ArchivePageAnswer | null> {
  for (let attempt = 0; ; attempt += 1) {
    signal.throwIfAborted();
    if (!canSendAs(sender)) return null;
    const state = store.getState();
    try {
      const response =
        await sender.client.requestWithSignalRequiringHostMethodVersion(
          METHOD,
          {
            epicId: state.epicId,
            hasDocReplica: GUI_PROJECTS_EPIC_DOC_REPLICA,
            knownRevision: null,
            select: {
              kind: "archived",
              after,
              limit: LIST_CHAT_RECORDS_PAGE_MAX_ROWS,
            },
          },
          signal,
          ARCHIVE_FLOOR,
        );
      return {
        response,
        issuedAtSeq: state.chatIngestSeq,
        refsFence: state.chatRecordRefs.seq,
      };
    } catch (error) {
      if (
        signal.aborted ||
        isTerminalRead(error) ||
        attempt === PAGE_ATTEMPTS - 1
      ) {
        throw error;
      }
      await waitUnlessAborted(
        jitteredBackoffFor(attempt, 1_000, 30_000, Math.random),
        signal,
        "Archive page read was cancelled.",
      );
    }
  }
}

function createArchiveLoader(store: StoreApi<OpenEpicState>): ArchiveLoader {
  const leases = new Set<{ readonly sender: ArchiveSender }>();
  const listeners = new Set<() => void>();
  const visited = new Set<string>();
  let status: ArchiveLoadStatus = "unverified";
  let sender: ArchiveSender | null = null;
  let facts: string | null = null;
  let after: string | null = null;
  let finished = false;
  let cursorRetried = false;
  let restarts = 0;
  let flight: AbortController | null = null;
  let scheduled = false;
  let stopWatching: (() => void) | null = null;

  function setStatus(next: ArchiveLoadStatus): void {
    if (status === next) return;
    status = next;
    for (const listener of listeners) listener();
  }

  function rewind(): void {
    after = null;
    visited.clear();
  }

  function selectedSender(): ArchiveSender | null {
    let selected: ArchiveSender | null = null;
    for (const lease of leases) selected = lease.sender;
    return selected;
  }

  function synchronize(): void {
    const selected = selectedSender();
    if (selected === null) return;
    const nextFacts = archiveFacts(store.getState(), selected);
    const senderChanged = sender === null || !sameSender(sender, selected);
    if (senderChanged || facts !== nextFacts) {
      const interrupted = flight !== null && !flight.signal.aborted;
      flight?.abort();
      rewind();
      if (senderChanged || facts === null) {
        restarts = 0;
        cursorRetried = false;
        finished = false;
      } else if (interrupted) {
        restarts += 1;
        if (restarts > MAX_RESTARTS) finished = true;
      }
      sender = selected;
      facts = nextFacts;
    }
    schedulePage();
  }

  function schedulePage(): void {
    if (scheduled || flight !== null || leases.size === 0) return;
    if (finished || facts === null) {
      setStatus("unverified");
      return;
    }
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (sender === null || facts === null || finished || leases.size === 0) {
        return;
      }
      if (archiveFacts(store.getState(), sender) !== facts) {
        synchronize();
        return;
      }
      const controller = new AbortController();
      flight = controller;
      setStatus("loading");
      void readPage(sender, facts, controller.signal).finally(() => {
        flight = null;
        synchronize();
      });
    });
  }

  async function readPage(
    source: ArchiveSender,
    issuedUnder: string,
    signal: AbortSignal,
  ): Promise<void> {
    const cursor = after;
    const isCurrent = (): boolean =>
      !signal.aborted && archiveFacts(store.getState(), source) === issuedUnder;
    try {
      const page = await requestArchivePage(store, source, cursor, signal);
      if (page === null || !isCurrent()) return;
      const { response, issuedAtSeq, refsFence } = page;
      if (
        response.kind === "page" &&
        response.chats.every((row) => row.archived) &&
        new Set(response.chats.map((row) => row.chatId)).size ===
          response.chats.length &&
        (response.next === null || !visited.has(response.next))
      ) {
        const applied = await store.getState().applyArchiveChatPage(
          {
            records: response.chats,
            answeredForViewer: source.viewer,
            issuedAtSeq,
          },
          refsFence,
          isCurrent,
        );
        if (!isCurrent()) return;
        if (applied && response.next !== null) {
          after = response.next;
          visited.add(after);
          return;
        }
      }
    } catch (error) {
      if (!isCurrent()) return;
      if (cursor !== null && !cursorRetried && isInvalidCursor(error)) {
        cursorRetried = true;
        rewind();
        return;
      }
    }
    // The cursor has ended or the read failed. Neither establishes completion.
    finished = true;
    setStatus("unverified");
  }

  return {
    acquire(nextSender) {
      const lease = { sender: nextSender };
      leases.add(lease);
      if (leases.size === 1) {
        const stopStore = store.subscribe(synchronize);
        const stopViewer = subscribeViewerGeneration(synchronize);
        stopWatching = () => {
          stopStore();
          stopViewer();
        };
      }
      synchronize();
      return () => {
        if (!leases.delete(lease)) return;
        if (leases.size === 0) {
          stopWatching?.();
          stopWatching = null;
          flight?.abort();
          setStatus("unverified");
        } else {
          synchronize();
        }
      };
    },
    retry() {
      if (flight !== null || leases.size === 0) return;
      rewind();
      finished = false;
      cursorRetried = false;
      restarts = 0;
      synchronize();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getStatus: () => status,
  };
}
