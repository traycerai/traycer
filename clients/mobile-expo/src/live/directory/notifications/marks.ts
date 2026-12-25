import { mergeIndicatorResponses } from "@/hooks/notifications/indicator-query-utils";
import { indicatorRequests } from "@/hooks/notifications/use-host-notification-indicators-query";
import { isDroppedNotification } from "@/lib/notifications/dropped-notification-kinds";
import {
  selectCloudLaneServing,
  useCloudNotificationsStore,
} from "@/stores/notifications/cloud-notifications-store";
import {
  getNotificationHostPlane,
  type NotificationHostPlane,
} from "@/stores/notifications/host-copy-delta";
import { useHostNotificationsStore } from "@/stores/notifications/host-notifications-store";
import {
  EMPTY_INDICATOR_STATE_RESPONSE,
  mergeLocalPartitionIntoCloudIndicators,
  selectCloudNotificationIndicatorProjection,
  type CloudIndicatorRow,
  type SurfaceNotificationIndicators,
} from "@/stores/notifications/notification-indicator-state";
import type { HostNotificationsIndicatorStateResponse } from "@traycer/protocol/host/notifications/contracts";
import { remember } from "../../remember";
import { call, callFrom, type Remote } from "../rpc";
import { PARTITIONED } from "./mode";
import { noticeSession, onHostFeedFrame, type NoticeSession } from "./session";

const NOTHING: SurfaceNotificationIndicators = {
  ...EMPTY_INDICATOR_STATE_RESPONSE,
  byOriginHostId: {},
};
const NO_ANSWER: HostNotificationsIndicatorStateResponse = {
  epics: {},
  chats: {},
  complete: null,
};
const NO_CHATS: readonly string[] = [];
/** One change writes several rows, so the computer is asked once they settle. */
const ASK_AFTER_MS = 250;

/** Every task and chat whose marks are on screen. */
interface Wanted {
  readonly epicIds: readonly string[];
  readonly chatIds: readonly string[];
  readonly chatEpicIds: Readonly<Record<string, string>>;
}

interface Watch {
  readonly epicId: string;
  chatIds: readonly string[];
  readonly changed: () => void;
}

export interface MarksWatch {
  /** The marks of everything watched, not of this task alone. */
  read(): SurfaceNotificationIndicators;
  /** Also watches these chats of the task. */
  setChats(chatIds: readonly string[]): void;
  stop(): void;
}

const watches = new Set<Watch>();
let wanted: Wanted = { epicIds: [], chatIds: [], chatEpicIds: {} };
let shown = NOTHING;
let answered: {
  readonly remote: Remote;
  readonly state: HostNotificationsIndicatorStateResponse;
} | null = null;
let stopAll: (() => void) | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let asking: AbortController | null = null;
let recollecting = false;

function collect(): Wanted {
  const epicIds = new Set<string>();
  const chatEpicIds: Record<string, string> = {};
  for (const { epicId, chatIds } of watches) {
    epicIds.add(epicId);
    for (const chatId of chatIds) chatEpicIds[chatId] = epicId;
  }
  return {
    epicIds: [...epicIds],
    chatIds: Object.keys(chatEpicIds),
    chatEpicIds,
  };
}

/**
 * The account's feed answers for every computer while it is live. Otherwise
 * this computer is asked about its own rows.
 */
function asksHost(session: NoticeSession): boolean {
  if (session.mode === "local") return true;
  const { deltaOriginIds } = useHostNotificationsStore.getState();
  return (
    !session.settling &&
    !selectCloudLaneServing(useCloudNotificationsStore.getState()) &&
    getNotificationHostPlane().reading === "released" &&
    !Object.hasOwn(deltaOriginIds, session.remote.hostId)
  );
}

function cloudRows(
  plane: NotificationHostPlane,
  hostId: string,
): Readonly<Partial<Record<string, CloudIndicatorRow>>> {
  if (plane.reading !== "delta") return plane.copyRows;
  const rows: Partial<Record<string, CloudIndicatorRow>> = {
    ...plane.copyRows,
  };
  for (const entry of Object.values(plane.hostById))
    if (!isDroppedNotification(entry, null))
      rows[`host:${entry.id}`] = {
        entryId: entry.id,
        originHostId: hostId,
        entry,
      };
  return rows;
}

const accountMarks = remember(
  (
    plane: NotificationHostPlane,
    hostId: string,
    { epicIds, chatIds }: Wanted,
  ): SurfaceNotificationIndicators => {
    const { aggregate, byOriginHostId } =
      selectCloudNotificationIndicatorProjection(
        cloudRows(plane, hostId),
        epicIds,
        chatIds,
      );
    return { ...aggregate, byOriginHostId };
  },
);

const ownMarks = remember(
  (
    state: HostNotificationsIndicatorStateResponse,
    hostId: string,
  ): SurfaceNotificationIndicators => ({
    ...state,
    byOriginHostId: { [hostId]: state },
  }),
);

const joinedMarks = remember(mergeLocalPartitionIntoCloudIndicators);

function project(): SurfaceNotificationIndicators {
  const session = noticeSession.get();
  if (session === null) return shown;
  const { hostId } = session.remote;
  const state =
    answered?.remote === session.remote ? answered.state : NO_ANSWER;
  if (session.mode === "local") return ownMarks(state, hostId);
  const account = accountMarks(getNotificationHostPlane(), hostId, wanted);
  return asksHost(session)
    ? joinedMarks(account, state, hostId, wanted)
    : account;
}

function update(): void {
  const next = project();
  if (next === shown) return;
  shown = next;
  for (const watch of [...watches]) watch.changed();
}

function askSoon(): void {
  if (timer !== null) return;
  timer = setTimeout(() => {
    timer = null;
    void ask();
  }, ASK_AFTER_MS);
}

async function ask(): Promise<void> {
  const session = noticeSession.get();
  asking?.abort();
  asking = null;
  if (session === null || !asksHost(session)) return;
  const mine = new AbortController();
  asking = mine;
  const { remote } = session;
  const method = "host.notifications.indicatorState";
  const requests = indicatorRequests(
    wanted.epicIds,
    wanted.chatIds,
    wanted.chatEpicIds,
    session.mode === "cloud" ? "local" : undefined,
  );
  try {
    const answers = await Promise.all(
      requests.map((params) =>
        session.mode === "cloud"
          ? callFrom(remote, method, PARTITIONED[method], params, mine.signal)
          : call(remote, method, params, mine.signal),
      ),
    );
    if (mine.signal.aborted) return;
    answered = { remote, state: mergeIndicatorResponses(answers) };
    update();
  } catch {
    // The marks already shown stay. The next change or reconnect asks again.
  } finally {
    if (asking === mine) asking = null;
  }
}

function start(): () => void {
  let live = false;
  const onStores = (): void => {
    update();
    const session = noticeSession.get();
    const next = session !== null && asksHost(session);
    if (next && !live) askSoon();
    live = next;
  };
  const stops = [
    noticeSession.subscribe(() => {
      onStores();
      askSoon();
    }),
    useCloudNotificationsStore.subscribe(onStores),
    useHostNotificationsStore.subscribe(onStores),
    onHostFeedFrame(askSoon),
  ];
  onStores();
  return () => {
    for (const stop of stops) stop();
    if (timer !== null) clearTimeout(timer);
    timer = null;
    asking?.abort();
    asking = null;
  };
}

/** A drawer of many rows mounts in one turn, and is collected once. */
function recollect(): void {
  if (recollecting) return;
  recollecting = true;
  queueMicrotask(() => {
    recollecting = false;
    if (watches.size === 0) return;
    wanted = collect();
    update();
    askSoon();
  });
}

/**
 * The unread, failed and waiting marks of a task, as the reference draws them.
 * Every open task and drawer row shares one read.
 */
export function watchMarks(epicId: string, changed: () => void): MarksWatch {
  const watch: Watch = { epicId, chatIds: NO_CHATS, changed };
  watches.add(watch);
  stopAll ??= start();
  recollect();
  return {
    read: () => shown,
    setChats(chatIds) {
      if (
        chatIds.length === watch.chatIds.length &&
        chatIds.every((id, index) => id === watch.chatIds[index])
      )
        return;
      watch.chatIds = chatIds;
      recollect();
    },
    stop() {
      if (!watches.delete(watch)) return;
      if (watches.size > 0) return;
      const end = stopAll;
      stopAll = null;
      shown = NOTHING;
      answered = null;
      end?.();
    },
  };
}
