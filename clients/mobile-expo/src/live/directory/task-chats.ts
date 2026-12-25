import {
  chatRecordBatch,
  chatRecordKey,
  dropChatRecordEntry,
} from "@/stores/epics/open-epic/chat-record-head";
import { EMPTY_CHAT_RECORD_STARTERS } from "@/stores/epics/open-epic/chat-record-starters";
import {
  createChatRecordTable,
  type ChatRecordPublication,
} from "@/stores/epics/open-epic/runtime/chat-record-table";
import {
  EMPTY_CHATS_SLICE,
  type ChatsSlice,
} from "@/stores/epics/open-epic/types";
import type { RecordListStamp } from "@traycer/protocol/host/epic/record-list-revision";
import { createPlane, type Readable } from "./plane";
import { recordStream, type RecordFrame } from "./record-stream";
import { call, messageOf, type Answer, type Remote } from "./rpc";

/** The reference's backup read of a list its stream already keeps current. */
const BACKUP_READ_MS = 20_000;
const RETRIES = 2;

export interface TaskChats {
  readonly status: "loading" | "ready" | "failed";
  readonly error: string | null;
  /** The person's own chats of the task, from every computer that holds one. */
  readonly chats: ChatsSlice;
  /** Who started each chat, by the reference's record key. */
  readonly starters: Readonly<Record<string, string>>;
}

const LOADING: TaskChats = {
  status: "loading",
  error: null,
  chats: EMPTY_CHATS_SLICE,
  starters: EMPTY_CHAT_RECORD_STARTERS,
};

interface HeldStamp {
  readonly stamp: RecordListStamp;
  /** What the table and the computer were when the rows it describes arrived. */
  readonly facts: string;
}

type ListAnswer = Answer<"epic.listChatRecords">;

/**
 * One task's chat records: the list, the live changes and the backup read,
 * merged by the reference's own table. Chats of the person's other computers
 * reach this computer's list after it opens the task, so the first answer can
 * be short.
 */
export function createTaskChats(
  remote: Remote,
  taskId: string,
): Readable<TaskChats> & {
  refresh(): void;
  /** Stops reading while the computer would refuse it, then reads at once. */
  pause(paused: boolean): void;
} {
  const table = createChatRecordTable({
    getCurrentUserId: () => remote.userId,
    onBeforePublish: () => undefined,
    now: Date.now,
  });
  let held: HeldStamp | null = null;
  let reading: {
    readonly abort: AbortController;
    readonly sentStamp: boolean;
  } | null = null;
  let readAgain = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let active = false;
  let paused = false;

  const plane = createPlane<TaskChats>(LOADING, () => {
    active = true;
    // Nothing checked the held rows while no one was reading.
    held = null;
    const stop = recordStream(remote).read(taskId, { frames, resumed: reread });
    read(0);
    return () => {
      active = false;
      stop();
      cancel();
    };
  });

  function cancel(): void {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    readAgain = false;
    reading?.abort.abort();
    reading = null;
  }

  function pause(next: boolean): void {
    if (next === paused) return;
    paused = next;
    if (!paused) {
      reread();
      return;
    }
    cancel();
    const last = plane.get();
    if (last.status === "failed")
      plane.set({ ...last, status: "loading", error: null });
  }

  function facts(): string {
    const version = remote.unaryVersion("epic.listChatRecords");
    return [
      table.snapshotIncompleteSeq(),
      version === null ? "none" : `${version.major}.${version.minor}`,
    ].join(":");
  }

  function publish(
    publication: ChatRecordPublication | null,
    starters: Readonly<Record<string, string>>,
    answered: boolean,
  ): void {
    const last = plane.get();
    const chats = publication?.chatRecords ?? last.chats;
    const status = answered ? "ready" : last.status;
    if (
      chats === last.chats &&
      starters === last.starters &&
      status === last.status &&
      (!answered || last.error === null)
    )
      return;
    plane.set({ status, error: answered ? null : last.error, chats, starters });
  }

  /** Reads the whole list again, replacing a read that may have missed a change. */
  function reread(): void {
    held = null;
    if (!active) return;
    if (reading !== null && !reading.sentStamp) {
      readAgain = true;
      return;
    }
    reading?.abort.abort();
    reading = null;
    read(0);
  }

  function schedule(delayMs: number, failures: number): void {
    if (timer !== null) clearTimeout(timer);
    timer = active ? setTimeout(() => read(failures), delayMs) : null;
  }

  function read(failures: number): void {
    if (!active || paused || remote.signal.aborted || reading !== null) return;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    const mine = {
      abort: new AbortController(),
      sentStamp: held !== null && held.facts === facts(),
    };
    reading = mine;
    const issuedAtSeq = table.ingestSeq();
    const factsAtDispatch = facts();
    void call(
      remote,
      "epic.listChatRecords",
      {
        epicId: taskId,
        hasDocReplica: false,
        knownRevision: mine.sentStamp && held !== null ? held.stamp : null,
      },
      mine.abort.signal,
    ).then(
      (answer) => {
        if (reading !== mine) return;
        reading = null;
        accept(answer, issuedAtSeq, factsAtDispatch);
        if (readAgain) {
          readAgain = false;
          reread();
        } else schedule(BACKUP_READ_MS, 0);
      },
      (error: unknown) => {
        if (reading !== mine) return;
        reading = null;
        readAgain = false;
        held = null;
        if (failures < RETRIES) {
          schedule(1_000 * 2 ** failures, failures + 1);
          return;
        }
        const last = plane.get();
        plane.set({
          ...last,
          status: last.status === "ready" ? "ready" : "failed",
          error: messageOf(error),
        });
        schedule(BACKUP_READ_MS, 0);
      },
    );
  }

  function accept(
    answer: ListAnswer,
    issuedAtSeq: number,
    factsAtDispatch: string,
  ): void {
    if (answer.kind === "snapshot") {
      const starters = chatRecordBatch(plane.get().starters);
      for (const row of answer.chats)
        if (row.starterUserId !== undefined)
          starters.write(
            chatRecordKey(row.ownerUserId, row.originHostId, row.chatId),
            row.starterUserId,
          );
      publish(
        table.applyRecords(answer.chats, issuedAtSeq),
        starters.result(),
        true,
      );
    } else
      publish(table.applyTouches(answer.touched), plane.get().starters, true);
    const stamp = answer.listStamp;
    // Changes that arrived during an "unchanged" read moved the held stamp on.
    const newer =
      answer.kind === "unchanged" &&
      stamp !== null &&
      held !== null &&
      held.stamp.epoch === stamp.epoch &&
      held.stamp.revision > stamp.revision
        ? held.stamp.revision
        : null;
    held =
      stamp === null
        ? null
        : {
            stamp: newer === null ? stamp : { ...stamp, revision: newer },
            facts: factsAtDispatch,
          };
  }

  function frames(batch: readonly RecordFrame[]): void {
    const incompleteBefore = table.deltaIncompleteSeq();
    let starters = plane.get().starters;
    const publication = table.applyTogether(() => {
      for (const { delta } of batch) {
        table.applyDelta(delta);
        const row = delta.kind === "upsert" ? delta.record : delta;
        const key = chatRecordKey(
          row.ownerUserId,
          row.originHostId,
          row.chatId,
        );
        if (delta.kind === "remove")
          starters = dropChatRecordEntry(starters, key);
        else if (delta.record.starterUserId !== undefined) {
          const next = chatRecordBatch(starters);
          next.write(key, delta.record.starterUserId);
          starters = next.result();
        }
      }
    });
    publish(publication, starters, false);
    let missed = table.deltaIncompleteSeq() !== incompleteBefore;
    for (const { listRevision } of batch) {
      if (held === null) break;
      if (
        held.stamp.epoch === listRevision.epoch &&
        held.stamp.revision + 1 === listRevision.revision
      )
        held = {
          ...held,
          stamp: { ...held.stamp, revision: listRevision.revision },
        };
      else {
        held = null;
        missed = true;
      }
    }
    if (missed) reread();
  }

  return {
    get: plane.get,
    subscribe: plane.subscribe,
    refresh: reread,
    pause,
  };
}
