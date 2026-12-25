import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ChatRecordDelta } from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import type { UnarchivedRecordListStamp } from "@traycer/protocol/host/epic/chat-records";
import type { StoreApi } from "zustand";
import { attachChatLookupTransport } from "@/lib/chats/ensure-chats-held";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ScopedChatListSnapshot } from "@/stores/epics/open-epic/scoped-chat-records";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  createLookupHost,
  LOOKUP_VIEWER,
  openLookupSessionFor,
  signInLookupViewer,
  type LookupHost,
} from "./chat-lookup-fixture";

/** What a list request reads from the store at the moment it leaves. */
export interface ScopedDispatchFacts {
  readonly issuedAtSeq: number;
  readonly refsIssuedAtSeq: number;
  readonly refsViewerGeneration: number;
  readonly snapshotIncompleteSeq: number;
  readonly deltaIncompleteSeq: number;
  readonly chatRecordsStreamInvalidationSeq: number;
  readonly coverageEpoch: number;
}

export interface ScopedRig {
  readonly session: OpenedStoreForTest;
  readonly store: StoreApi<OpenEpicState>;
  readonly host: LookupHost;
  /** Detaches the rig's reader transport, as the last sender going away does. */
  readonly detachReader: () => void;
  /** Ends the rig: detaches the reader, closes the session, signs out. */
  readonly dispose: () => void;
}

/**
 * A task session under `unarchived` coverage for the viewer, with the ID
 * reader attached to a host that answers reads by id from `host.answer`.
 */
export function openScopedRig(epicId: string): ScopedRig {
  signInLookupViewer(LOOKUP_VIEWER);
  const session = openLookupSessionFor(epicId);
  const host = createLookupHost(17, LOOKUP_VIEWER);
  const detach = attachChatLookupTransport(session.store, host.transport);
  return {
    session,
    store: session.store,
    host,
    detachReader: detach,
    dispose: () => {
      detach();
      session.dispose();
      host.queryClient.clear();
      resetNegotiatedManifests();
      useAuthStore.getState().setSignedOut();
    },
  };
}

/** The facts a list request would capture right now. */
export function dispatchFactsOf(
  store: StoreApi<OpenEpicState>,
): ScopedDispatchFacts {
  const state = store.getState();
  return {
    issuedAtSeq: state.peekChatIngestSeq(),
    refsIssuedAtSeq: state.chatRecordRefs.seq,
    refsViewerGeneration: state.chatRecordRefs.viewerGeneration,
    snapshotIncompleteSeq: state.chatSnapshotIncompleteSeq,
    deltaIncompleteSeq: state.chatDeltaIncompleteSeq,
    chatRecordsStreamInvalidationSeq: state.chatRecordsStreamInvalidationSeq,
    coverageEpoch: state.chatListCoverageEpoch,
  };
}

export function unarchivedStamp(
  epoch: string,
  revision: number,
): UnarchivedRecordListStamp {
  return {
    scope: "unarchived",
    cutAt: { epoch, revision, touchRevision: 0 },
  };
}

const answerSequences = new WeakMap<StoreApi<OpenEpicState>, number>();

/** The next answer sequence for `store`; a snapshot reuses one to replay. */
export function nextAnswerSequence(store: StoreApi<OpenEpicState>): number {
  const next = (answerSequences.get(store) ?? 0) + 1;
  answerSequences.set(store, next);
  return next;
}

/** One scoped answer for the viewer, over the rows the host listed. */
export function scopedSnapshot(
  store: StoreApi<OpenEpicState>,
  facts: ScopedDispatchFacts,
  records: ScopedChatListSnapshot["records"],
  stamp: UnarchivedRecordListStamp | null,
): ScopedChatListSnapshot {
  return {
    records,
    stamp,
    answerSequence: nextAnswerSequence(store),
    ...facts,
    answeredForViewer: LOOKUP_VIEWER,
    publicIdStated: true,
    publicationRedirectRevision: null,
    publicationRedirectRevisionSupported: false,
  };
}

/** Dispatches and answers in one step, for a case with nothing concurrent. */
export function listUnarchived(
  store: StoreApi<OpenEpicState>,
  records: ScopedChatListSnapshot["records"],
  stamp: UnarchivedRecordListStamp | null,
): ScopedChatListSnapshot {
  return scopedSnapshot(store, dispatchFactsOf(store), records, stamp);
}

export function applyScoped(
  store: StoreApi<OpenEpicState>,
  answer: ScopedChatListSnapshot,
): Promise<boolean> {
  return store.getState().applyScopedChatListSnapshot(answer);
}

/** One stream frame, as `chat-records-stream-mount` applies it: the record table, then the refs. */
export function applyStreamFrame(
  store: StoreApi<OpenEpicState>,
  delta: ChatRecordDelta,
): void {
  store.getState().applyChatRecordDeltas([delta]);
  store.getState().applyChatRecordRefDeltas([delta], LOOKUP_VIEWER);
}
