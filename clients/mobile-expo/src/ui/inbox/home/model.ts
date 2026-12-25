import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  HOST_NOTIFICATIONS_INDICATOR_BATCH_CAP,
  type HostNotificationsIndicatorStateResponse,
} from "@traycer/protocol/host/notifications/contracts";
import { useBrowserSessionsPlane } from "@/hooks/home-focus/use-browser-sessions-plane";
import { useWarmChatBackground } from "@/hooks/home-focus/use-warm-chat-background";
import {
  buildFocusModel,
  EMPTY_FOCUS_MODEL,
} from "@/lib/home-focus/build-focus-model";
import type { FocusModel } from "@/lib/home-focus/focus-model";
import { pendingPromptEpicIds } from "@/lib/home-focus/focus-prompts";
import {
  focusAgentKey,
  type FocusAgentIdentity,
} from "@/lib/home-focus/focus-tasks";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import type { ComputerClient } from "../../../client";
import { watchActivity } from "../../../live/directory/activity";
import {
  watchMarks,
  type MarksWatch,
} from "../../../live/directory/notifications/marks";
import { noticeSession } from "../../../live/directory/notifications/session";
import type { Remote } from "../../../live/directory/rpc";
import { openTaskNow, watchOpenTask } from "../../../live/directory/task";
import { tasksById } from "../../../live/directory/tasks-by-id";
import { useReadable } from "../../../live/directory/use-readable";
import { feedOf } from "../feed";
import { useHosts } from "../hosts";
import { useIds } from "../useIds";
import { fleetActivity } from "./fleet";

const noop = () => undefined;
const NO_MARKS: HostNotificationsIndicatorStateResponse["epics"] = {};

/** One subscription for each task, opening and closing only what changed. */
function useEachTask(
  ids: readonly string[],
  open: (taskId: string) => () => void,
): void {
  const held = useRef(new Map<string, () => void>());
  useEffect(() => {
    const now = held.current;
    const wanted = new Set(ids);
    for (const id of ids) if (!now.has(id)) now.set(id, open(id));
    for (const [id, stop] of now)
      if (!wanted.has(id)) {
        now.delete(id);
        stop();
      }
  }, [ids, open]);
  useEffect(() => {
    const now = held.current;
    return () => {
      for (const stop of now.values()) stop();
      now.clear();
    };
  }, [open]);
}

/** What waits in each task, by the notification marks the lists use. */
function useWaiting(ids: readonly string[]) {
  const [epics, setEpics] = useState(NO_MARKS);
  const open = useCallback((taskId: string) => {
    let watch: MarksWatch | null = null;
    const read = () => {
      if (watch) setEpics(watch.read().epics);
    };
    watch = watchMarks(taskId, read);
    read();
    return watch.stop;
  }, []);
  useEachTask(ids, open);
  return epics;
}

/** The chats of the tasks open on this phone, which are the ones it can name. */
function useOpenChats(computer: ComputerClient, ids: readonly string[]) {
  const [version, setVersion] = useState(0);
  const open = useCallback(
    (taskId: string) =>
      watchOpenTask(computer, taskId, () => setVersion((last) => last + 1)),
    [computer],
  );
  useEachTask(ids, open);
  return useMemo(() => {
    void version;
    const mounted = new Set<string>();
    const chats = new Map<string, FocusAgentIdentity>();
    for (const taskId of ids) {
      const rows = openTaskNow(computer, taskId)?.rows ?? [];
      if (rows.length > 0) mounted.add(taskId);
      for (const { id, title, parentId, hostId } of rows)
        chats.set(focusAgentKey(taskId, id), {
          title: title || null,
          parentId,
          hostId,
        });
    }
    return { mounted, chats };
  }, [computer, ids, version]);
}

/** Everything happening now in every task, kept current while it is mounted. */
export function useHomeModel(
  computer: ComputerClient,
  remote: Remote,
): FocusModel {
  useEffect(() => watchActivity(remote, noop), [remote]);
  const byHost = useAgentActivityStore((state) => state.byHost);
  const { attention, recent } = useReadable(feedOf(computer));
  const session = useReadable(noticeSession);
  const { hosts, status } = useHosts(computer);
  const warm = useWarmChatBackground();
  const pages = useBrowserSessionsPlane();

  const reachable = useMemo(
    () =>
      new Set(
        hosts.filter((host) => host.connectable).map((host) => host.hostId),
      ),
    [hosts],
  );
  const fleet = useMemo(
    () =>
      fleetActivity(byHost, {
        connectableHostCount: reachable.size,
        connectableHostsResolved: status === "ready",
      }),
    [byHost, reachable, status],
  );
  const notices = useMemo(() => [...attention, ...recent], [attention, recent]);

  const waitingIds = useIds([
    ...[...fleet.byEpic].flatMap(([id, { working }]) =>
      working.size > 0 ? [id] : [],
    ),
    ...pendingPromptEpicIds(notices),
  ]);
  const taskIds = useIds([
    ...waitingIds,
    ...warm.map(({ epicId }) => epicId),
    ...pages.map(({ epicId }) => epicId),
  ]);
  const markedIds = useMemo(
    () => waitingIds.slice(0, HOST_NOTIFICATIONS_INDICATOR_BATCH_CAP),
    [waitingIds],
  );
  const waiting = useWaiting(markedIds);
  const { mounted, chats } = useOpenChats(computer, taskIds);
  const tasks = useReadable(
    useMemo(() => tasksById(computer, taskIds), [computer, taskIds]),
  );
  const { titles, onlyHosts } = useMemo(() => {
    const known = {
      titles: new Map<string, string>(),
      onlyHosts: new Map<string, string>(),
    };
    for (const [id, task] of tasks) {
      if (task.state !== "found") continue;
      if (task.row.title) known.titles.set(id, task.row.title);
      const [only, second] = task.chatHostIds ?? [];
      if (only && !second) known.onlyHosts.set(id, only);
    }
    return known;
  }, [tasks]);

  const last = useRef(EMPTY_FOCUS_MODEL);
  const model = useMemo(
    () =>
      buildFocusModel(
        {
          notificationRows: notices,
          tasks: {
            byEpic: fleet.byEpic,
            taskTitles: titles,
            mountedEpicIds: mounted,
            agentIdentities: chats,
            activityHostIds: fleet.hostIds,
            indicatorEpics: waiting,
            coldEpicHostIds: onlyHosts,
            activeHostId: remote.hostId,
            reachableHostIds: reachable,
          },
          backgroundChats: warm.map((chat) => ({
            ...chat,
            taskTitle: titles.get(chat.epicId) ?? null,
            chatTitle:
              chats.get(focusAgentKey(chat.epicId, chat.chatId))?.title ?? null,
          })),
          browsers: {
            epics: pages.map((page) => ({
              ...page,
              taskTitle: titles.get(page.epicId) ?? null,
            })),
            agentIdentities: chats,
          },
          activity: fleet.health,
          degradedHosts: fleet.degraded,
          feedMode: session?.mode ?? "local",
        },
        last.current,
      ),
    [
      notices,
      fleet,
      titles,
      onlyHosts,
      mounted,
      chats,
      waiting,
      remote,
      reachable,
      warm,
      pages,
      session,
    ],
  );
  useEffect(() => {
    last.current = model;
  });
  return model;
}
