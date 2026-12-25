import {
  taskChatRowOf,
  type TaskChatRow,
} from "@/components/task-bots/task-panel/task-bots-model";
import {
  EMPTY_EPIC_AGENT_ACTIVITY,
  type EpicAgentActivity,
} from "@/lib/agent-activity";
import type { BotOrderShown } from "@/hooks/organization/organization-bot-order-edits";
import {
  chatTitleKindIn,
  uncheckedTaskChatIds,
} from "@/lib/bots-in-tasks/task-chat-census";
import { keepHeldValues } from "@/stores/epics/open-epic/runtime/keep-held-values";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type {
  ChatProjection,
  ChatsSlice,
} from "@/stores/epics/open-epic/types";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import type { ArtifactSyncReading } from "@/lib/epic-sync-pill-state";
import type { NeedsYouReason } from "@/stores/notifications/needs-you-items";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { CloudChatSummaryV16 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { ComputerClient } from "../../client";
import { taskActivity, watchActivity } from "./activity";
import { nameChatKind } from "../reference/chat-title-kinds";
import { createCloudChats } from "./cloud-chats";
import { notificationFeed } from "./notifications";
import { watchMarks, type MarksWatch } from "./notifications/marks";
import { createTaskBotOrder } from "./organization/bot-orders";
import { createPlane, perHome, type Readable } from "./plane";
import type { Remote } from "./rpc";
import { createTaskChats } from "./task-chats";
import { createTaskMarks } from "./task-marks";
import { createTaskStatus, type TaskStatus } from "./task-status";
import { artifactSyncReading } from "./task-sync";

/** Closed tasks whose last rows stay ready to paint when one is opened again. */
const KEPT_TASKS = 8;

const NO_ROWS: readonly TaskChatRow[] = [];

export interface TaskLive {
  readonly status: "loading" | "ready" | "reconnecting" | "failed";
  /** Why the last read failed. The rows already held stay. */
  readonly error: string | null;
  /** The computer these rows were read from. */
  readonly sessionHostId: string;
  readonly role: TaskStatus["role"];
  /** The computer said the person may no longer open the task. */
  readonly accessLost: boolean;
  readonly deleted: boolean;
  /** Who deleted it, when that is known. */
  readonly deletedBy: string | null;
  /**
   * Why the computer refused to open the task. Null once it answers, and
   * `refresh` asks it again.
   */
  readonly refusal: TaskStatus["refusal"];
  /**
   * The task's conversion to the current format, `idle` when there is none.
   * `rows` load by themselves once it is over.
   */
  readonly migration: TaskStatus["migration"];
  /** How the task is reaching the computer and the cloud. */
  readonly sync: TaskStatus["sync"];
  /**
   * Whether the task's artifacts reach the cloud. Null until this connection
   * has said, or from a computer that never does.
   */
  readonly artifactSync: ArtifactSyncReading | null;
  /**
   * The person's own chats on every computer, archived ones and ones still
   * being moved included. An unchanged chat keeps its row object.
   */
  readonly rows: readonly TaskChatRow[];
  /**
   * What the reference's census readers take: the chat records and their
   * migration. The same object until either changes.
   */
  readonly census: Pick<OpenEpicState, "chats" | "chatMigration">;
  /** Chats whose place in the task the computer could not check. */
  readonly uncheckedChatIds: readonly string[];
  readonly activity: EpicAgentActivity;
  readonly needsYou: ReadonlyMap<string, NeedsYouReason>;
  /** By the reference's `chatFailureKey(hostId, chatId)`. */
  readonly failures: ReadonlyMap<string, boolean>;
  readonly unreadReplies: ReadonlyMap<string, boolean>;
  /**
   * The task's shared chats, those a team environment owns included.
   * `teammateTaskBots` takes these.
   */
  readonly cloudChats: readonly CloudChatSummaryV16[];
  readonly cloudStatus: "loading" | "ready" | "failed";
  /** The person's order for the Bots list, or null when it is not served. */
  readonly botOrder: readonly string[] | null;
  /**
   * The order a drag may begin from, which `setBotOrder` then takes. Null
   * while the list may not be reordered.
   */
  readonly botOrderEdit: BotOrderShown | null;
}

interface OpenTask extends Readable<TaskLive> {
  refresh(): void;
  saveBotOrder(shown: BotOrderShown, entries: readonly string[]): Promise<void>;
}

interface TaskCache {
  open(taskId: string): OpenTask;
  /** The task's state while a screen has it open. */
  readonly live: Map<string, TaskLive>;
  readonly watchers: Map<string, Set<() => void>>;
}

function createRows(): (
  chats: ChatsSlice,
  starters: Readonly<Record<string, string>>,
) => readonly TaskChatRow[] {
  let last = new Map<
    string,
    { readonly chat: ChatProjection; readonly row: TaskChatRow }
  >();
  let lastStarters: Readonly<Record<string, string>> | null = null;
  let rows = NO_ROWS;
  return (chats, starters) => {
    const next: typeof last = new Map();
    const same = starters === lastStarters;
    const read = chats.allIds.map((id) => {
      const chat = chats.byId[id];
      const held = last.get(id);
      const row =
        held !== undefined && same && held.chat === chat
          ? held.row
          : keepHeldValues(held?.row, taskChatRowOf(chat, starters));
      next.set(id, { chat, row });
      return row;
    });
    last = next;
    lastStarters = starters;
    if (
      read.length !== rows.length ||
      read.some((row, index) => row !== rows[index])
    )
      rows = read;
    return rows;
  };
}

function createOpenTask(
  computer: ComputerClient,
  remote: Remote,
  taskId: string,
  shown: (state: TaskLive | null) => void,
): OpenTask {
  const chats = createTaskChats(remote, taskId);
  const cloud = createCloudChats(computer, taskId);
  const status = createTaskStatus(remote, taskId);
  const order = createTaskBotOrder(computer, taskId);
  const feed = notificationFeed(computer);
  const rowsOf = createRows();
  const marksOf = createTaskMarks(taskId);
  let marks: MarksWatch | null = null;

  let census: TaskLive["census"] = {
    chats: chats.get().chats,
    chatMigration: status.get().chatMigration,
  };

  function censusOf(
    records: TaskLive["census"]["chats"],
    chatMigration: TaskLive["census"]["chatMigration"],
  ): TaskLive["census"] {
    if (census.chats === records && census.chatMigration === chatMigration)
      return census;
    census = { chats: records, chatMigration };
    // A chat's session words its actions by kind, before the chat says it.
    for (const id of records.allIds)
      nameChatKind(taskId, id, chatTitleKindIn(census, id));
    return census;
  }

  function read(last: TaskLive | null): TaskLive {
    const records = chats.get();
    const lane = status.get();
    const shared = cloud.get();
    const held = censusOf(records.chats, lane.chatMigration);
    const rows = rowsOf(records.chats, records.starters);
    const dropped =
      lane.sync.connection === "reconnecting" ||
      lane.sync.connection === "closed";
    const next: TaskLive = {
      status:
        records.status === "ready" && dropped ? "reconnecting" : records.status,
      error: records.error,
      sessionHostId: remote.hostId,
      role: lane.role,
      accessLost: lane.accessLost,
      deleted: lane.deleted,
      deletedBy: lane.deletedBy,
      refusal: lane.refusal,
      migration: lane.migration,
      sync: lane.sync,
      artifactSync: keepHeldValues(
        last?.artifactSync,
        artifactSyncReading(
          lane.sync,
          remote.hostId === POOL_HOST_ID,
          lane.migration.status !== "idle",
        ),
      ),
      rows,
      census: held,
      uncheckedChatIds: uncheckedTaskChatIds(held),
      activity: taskActivity(taskId),
      ...marksOf(rows, feed.get(), marks),
      cloudChats: shared.rows,
      cloudStatus: shared.status,
      botOrder: order.get().entries,
      botOrderEdit: order.get().editable,
    };
    return last !== null && sameTask(last, next) ? last : next;
  }

  const plane = createPlane<TaskLive>(
    { ...read(null), activity: EMPTY_EPIC_AGENT_ACTIVITY },
    () => {
      const update = (): void => {
        chats.pause(status.get().migration.status !== "idle");
        plane.set(read(plane.get()));
        shown(plane.get());
      };
      const stops = [
        status.subscribe(update),
        chats.subscribe(update),
        cloud.subscribe(update),
        order.subscribe(update),
        watchActivity(remote, update),
        feed.subscribe(update),
        useAppLocalNotificationsStore.subscribe(update),
      ];
      marks = watchMarks(taskId, update);
      update();
      return () => {
        for (const stop of stops) stop();
        marks?.stop();
        marks = null;
        shown(null);
      };
    },
  );
  return {
    get: plane.get,
    subscribe: plane.subscribe,
    refresh() {
      status.retry();
      chats.refresh();
      cloud.refresh();
    },
    saveBotOrder: order.save,
  };
}

function sameTask(left: TaskLive, right: TaskLive): boolean {
  return (
    left.status === right.status &&
    left.error === right.error &&
    left.role === right.role &&
    left.accessLost === right.accessLost &&
    left.deleted === right.deleted &&
    left.deletedBy === right.deletedBy &&
    left.refusal === right.refusal &&
    left.migration === right.migration &&
    left.sync === right.sync &&
    left.artifactSync === right.artifactSync &&
    left.rows === right.rows &&
    left.census === right.census &&
    left.uncheckedChatIds === right.uncheckedChatIds &&
    left.activity === right.activity &&
    left.needsYou === right.needsYou &&
    left.failures === right.failures &&
    left.unreadReplies === right.unreadReplies &&
    left.cloudChats === right.cloudChats &&
    left.cloudStatus === right.cloudStatus &&
    left.botOrder === right.botOrder &&
    left.botOrderEdit === right.botOrderEdit
  );
}

const tasksOf = perHome<TaskCache>((remote, computer) => {
  const tasks = new Map<string, OpenTask>();
  const idle = new Set<string>();
  const live: TaskCache["live"] = new Map();
  const watchers: TaskCache["watchers"] = new Map();

  function show(taskId: string, state: TaskLive | null): void {
    if (state === (live.get(taskId) ?? null)) return;
    if (state === null) live.delete(taskId);
    else live.set(taskId, state);
    for (const watcher of [...(watchers.get(taskId) ?? [])]) watcher();
  }

  return {
    live,
    watchers,
    open(taskId) {
      const held = tasks.get(taskId);
      if (held !== undefined) {
        idle.delete(taskId);
        return held;
      }
      const task = createOpenTask(computer, remote, taskId, (state) => {
        show(taskId, state);
        idle.delete(taskId);
        if (state !== null) return;
        idle.add(taskId);
        for (const oldest of idle) {
          if (idle.size <= KEPT_TASKS) break;
          idle.delete(oldest);
          tasks.delete(oldest);
        }
      });
      tasks.set(taskId, task);
      return task;
    },
  };
});

/** One task's bots, threads and workers, live. Shared by every reader. */
export function openTask(computer: ComputerClient, taskId: string): OpenTask {
  return tasksOf(computer).open(taskId);
}

/** The task's state if a screen has it open, without opening it. */
export function openTaskNow(
  computer: ComputerClient,
  taskId: string,
): TaskLive | null {
  return tasksOf(computer).live.get(taskId) ?? null;
}

/** Runs `changed` whenever `openTaskNow` would answer differently. */
export function watchOpenTask(
  computer: ComputerClient,
  taskId: string,
  changed: () => void,
): () => void {
  const { watchers } = tasksOf(computer);
  const group = watchers.get(taskId) ?? new Set<() => void>();
  watchers.set(taskId, group);
  const entry = () => changed();
  group.add(entry);
  return () => {
    group.delete(entry);
    if (group.size === 0 && watchers.get(taskId) === group)
      watchers.delete(taskId);
  };
}

/** Calls `onChange` now and after each change, until the returned close. */
export function subscribeTask(
  computer: ComputerClient,
  taskId: string,
  onChange: (state: TaskLive) => void,
): () => void {
  const task = openTask(computer, taskId);
  const stop = task.subscribe(() => onChange(task.get()));
  onChange(task.get());
  return stop;
}

/**
 * Shows and saves the person's order of a task's bots, each named as
 * `botOrder` names it. `shown` is the `botOrderEdit` the drag began from.
 * Rejects when it was not saved, with the old order back in place.
 */
export function setBotOrder(
  computer: ComputerClient,
  taskId: string,
  shown: BotOrderShown,
  entries: readonly string[],
): Promise<void> {
  return openTask(computer, taskId).saveBotOrder(shown, entries);
}
