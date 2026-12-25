import {
  filterDeletedCloudChats,
  useCloudChatDeletions,
} from "@/lib/chats/cloud-chat-deletions";
import { uniteTaskChats } from "@/lib/chats/compose-task-chat-list";
import type { ChatRecordDelta } from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import type { CloudChatSummaryV16 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { ComputerClient } from "../../client";
import { keepItems } from "./keep-items";
import { createPlane, type Readable } from "./plane";
import { recordStream } from "./record-stream";
import { call, linkOf, mayRetry, messageOf } from "./rpc";
import { teamChats } from "./team-environments";

/** An answer this old is read again when someone looks. */
const STALE_MS = 30_000;
const MAX_RETRY_MS = 30_000;

export interface CloudChats {
  readonly status: "loading" | "ready" | "failed";
  readonly error: string | null;
  /**
   * Every chat of the task shared with the person: teammates', and those a
   * team environment of theirs owns, which show even when the read failed.
   */
  readonly rows: readonly CloudChatSummaryV16[];
}

const LOADING: CloudChats = { status: "loading", error: null, rows: [] };

/** Whether a record change says this list is out of date. The person's own chats never do. */
function missesDelta(
  rows: readonly CloudChatSummaryV16[],
  delta: ChatRecordDelta,
  viewerId: string,
): boolean {
  const chat = delta.kind === "upsert" ? delta.record : delta;
  if (chat.ownerUserId === viewerId) return false;
  const row = rows.find(
    ({ identity }) =>
      identity.ownerUserId === chat.ownerUserId &&
      identity.chatId === chat.chatId,
  );
  if (delta.kind === "remove") return row !== undefined;
  if (row === undefined) return delta.record.visibility === "task";
  return row.visibility !== delta.record.visibility;
}

export function createCloudChats(
  computer: ComputerClient,
  taskId: string,
): Readable<CloudChats> & { refresh(): void } {
  const remote = linkOf(computer);
  const team = teamChats(computer, taskId);
  let answered: readonly CloudChatSummaryV16[] | null = null;
  let answeredAt = 0;
  let failure: string | null = null;
  let abort: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let active = false;

  const plane = createPlane<CloudChats>(LOADING, () => {
    active = true;
    const stopRecords = recordStream(remote).read(taskId, {
      frames(batch) {
        const rows = answered;
        if (rows === null) return;
        if (batch.some(({ delta }) => missesDelta(rows, delta, remote.userId)))
          read(0);
      },
      resumed: () => read(0),
    });
    const stops = [
      stopRecords,
      useCloudChatDeletions.subscribe(publish),
      team.subscribe(publish),
    ];
    publish();
    if (Date.now() - answeredAt >= STALE_MS) read(0);
    return () => {
      active = false;
      for (const stop of stops) stop();
      if (timer !== null) clearTimeout(timer);
      timer = null;
      abort?.abort();
      abort = null;
    };
  });

  function publish(): void {
    const last = plane.get();
    const rows = keepItems(
      last.rows,
      filterDeletedCloudChats(
        uniteTaskChats<CloudChatSummaryV16>(answered ?? [], team.get()),
        useCloudChatDeletions.getState(),
      ),
    );
    const unanswered = failure === null ? "loading" : "failed";
    const status = answered === null ? unanswered : "ready";
    if (last.rows === rows && last.status === status && last.error === failure)
      return;
    plane.set({ status, error: failure, rows });
  }

  function read(failures: number): void {
    if (!active || remote.signal.aborted) return;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    abort?.abort();
    const mine = new AbortController();
    abort = mine;
    void call(remote, "epic.listCloudChats", { taskId }, mine.signal).then(
      ({ chats }) => {
        if (abort !== mine) return;
        abort = null;
        answered = chats;
        failure = null;
        answeredAt = Date.now();
        publish();
      },
      (error: unknown) => {
        if (abort !== mine) return;
        abort = null;
        if (mayRetry(error, "epic.listCloudChats")) {
          timer = setTimeout(
            () => read(failures + 1),
            Math.min(1_000 * 2 ** failures, MAX_RETRY_MS),
          );
          return;
        }
        failure = messageOf(error);
        publish();
      },
    );
  }

  return {
    get: plane.get,
    subscribe: plane.subscribe,
    refresh: () => read(0),
  };
}
