/**
 * The record list a harness-served task answers, delivered the way the epic
 * route's reader delivers it: into the session handle the reading surface
 * holds (the issuing handle), against that store's own ingest sequence, once
 * per handle.
 *
 * Bound to the surface's handle rather than to whatever the registry has
 * mounted for the task, because the two differ while the controller replaces a
 * session: a re-point or a held body handoff keeps the predecessor registered
 * until its successor is installed, and an answer meant for one must not land
 * on the other.
 *
 * Scoped to the fixture that installed the list: a session is answered only
 * while that fixture's runtime-worker factory is the one installed, so a
 * session a case opens over its own worker (a pool task, an `@1` session) gets
 * no rows from it; the case states that session's list itself, if it has one.
 *
 * The request is taken when a handle first backs the surface, as the reader
 * dispatches its list request for the session it reads: the store's ingest
 * sequence (the fence a later answer is applied against, so a row written
 * while the list is held stays) and the factory installed then. That factory
 * is read as the one that opened the session: a session backs the surface as
 * soon as the controller installs it, so a case that swaps factories between a
 * session's opening and its first showing would be misread. The answer,
 * whenever it is released, is judged against that request, not against what
 * is installed by then.
 *
 * It answers once per handle. The reader also polls, refetches on a reconnect
 * and on a manifest change, revalidates against its list stamp, and handles a
 * failed or unsupported list; none of that happens here, so a reconnect,
 * refetch or failure case drives the reader instead. What it delivers is
 * `listChatRecords`' subset of an answer (see that helper for what it skips).
 */
import { useEffect, useSyncExternalStore } from "react";
import { getEpicRuntimeWorkerFactoryOverride } from "@/lib/registries/epic-runtime-worker-factory-slot";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import {
  readHarnessRecordList,
  subscribeHarnessRecordLists,
} from "./test-epic-session-record-list";

interface ListRequest {
  readonly issuedAtSeq: number;
  readonly openedBy: (() => RuntimeWorkerLike) | null;
}

const requests = new WeakMap<OpenEpicStoreHandle, ListRequest>();
const answered = new WeakSet<OpenEpicStoreHandle>();

/** Answers `epicId`'s installed list into the handle this surface reads. */
export function HarnessRecordListAnswer(props: {
  readonly epicId: string;
}): null {
  const handle = useMaybeOpenEpicHandle();
  const list = useSyncExternalStore(subscribeHarnessRecordLists, () =>
    readHarnessRecordList(props.epicId),
  );
  useEffect(() => {
    if (handle === null) return;
    let request = requests.get(handle);
    if (request === undefined) {
      request = {
        issuedAtSeq: handle.store.getState().peekChatIngestSeq(),
        openedBy: getEpicRuntimeWorkerFactoryOverride(),
      };
      requests.set(handle, request);
    }
    if (list === null || list.held) return;
    if (request.openedBy !== list.servedBy) return;
    if (answered.has(handle)) return;
    answered.add(handle);
    const state = handle.store.getState();
    state.applyChatRecords(list.rows, request.issuedAtSeq);
    state.markChatRecordListAuthoritative();
  }, [handle, list]);
  return null;
}
