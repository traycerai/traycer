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
 * What it delivers is `listChatRecords`' subset of an answer (see that helper
 * for what it skips), so a suite about the reader itself drives the reader.
 */
import { useEffect, useSyncExternalStore } from "react";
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
    if (answered.has(handle)) return;
    answered.add(handle);
    const state = handle.store.getState();
    state.applyChatRecords(list.rows, state.peekChatIngestSeq());
    state.markChatRecordListAuthoritative();
  }, [handle, list]);
  return null;
}
