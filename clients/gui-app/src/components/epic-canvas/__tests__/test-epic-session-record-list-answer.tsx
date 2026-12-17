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
import {
  readHarnessRecordList,
  subscribeHarnessRecordLists,
} from "./test-epic-session-record-list";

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
    if (handle === null || list === null || list.held) return;
    if (getEpicRuntimeWorkerFactoryOverride() !== list.servedBy) return;
    if (answered.has(handle)) return;
    answered.add(handle);
    const state = handle.store.getState();
    state.applyChatRecords(list.rows, state.peekChatIngestSeq());
    state.markChatRecordListAuthoritative();
  }, [handle, list]);
  return null;
}
