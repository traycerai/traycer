import type { QueryClient } from "@tanstack/react-query";
import type {
  ListTaskLight,
  ListTasksResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { ENVIRONMENT_CLOUD_QUERY_SCOPE } from "@/hooks/environment/use-environment-cloud";
import { LIST_CLOUD_TASKS_REQUEST } from "@/lib/cloud-epic-tasks-query";
import { hostQueryKeys } from "@/lib/query-keys";
import { rememberHistoryFirstPage } from "@/lib/view-replica/history-replica";
import { viewReplicaStore } from "@/lib/view-replica/view-replica-store";
import { __setAgentActivityStateForTests } from "@/stores/agent-activity-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { tabItemId, type StripItem } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import type { TabRef } from "@/stores/tabs/types";
import { feedRowInChat, warmEpicChats } from "./side-tab-strip-seed";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
export const PHONE_HISTORY_TASK_COUNT = 175;

const WORDS = [
  "Fix login redirect",
  "Release checklist",
  "Onboarding copy",
  "Delta migration",
  "Billing page copy",
  "Cookie sync perf",
  "Launch notes",
  "Layout persist schema",
  "Retire the legacy relay path",
  "Host watcher drops events",
  "GUI sidebar redesign",
  "React UI performance",
];

export function phoneHistoryTaskId(index: number): string {
  return `fixture-history-${String(index)}`;
}

export function phoneHistoryTaskTitle(index: number): string {
  if (index < 3) return `Pinned · ${WORDS[index] ?? ""}`;
  if (index < 12) return `Recent ${String(index - 2)} · ${WORDS[index] ?? ""}`;
  return `Older ${String(index - 11)} · ${WORDS[index % WORDS.length] ?? ""}`;
}

/**
 * Last use: two pinned and the 9 recent within a day and a half; the third
 * pinned is two weeks old so "pins first" is tested against recency; the rest
 * are days back.
 */
function recentAt(index: number, nowMs: number): number {
  if (index === 2) return nowMs - 14 * DAY_MS;
  if (index < 12) return nowMs - (index + 1) * 2 * HOUR_MS;
  return nowMs - (index - 9) * DAY_MS;
}

/** "Recent 2", the one task with an agent working before any bots are seeded. */
const HISTORY_ACTIVITY = {
  [phoneHistoryTaskId(4)]: { working: ["agent-a"], turn: ["agent-a"] },
};

/**
 * Live bots and threads for two listed tasks: the one in front ("Recent 3") has
 * a working bot, a failed bot and a working thread, and "Recent 1" has a bot
 * waiting on an approval. Call after `seedPhoneDrawerHistory`, whose activity
 * this adds to. Returns the cloud feed's rows behind the waiting and failed
 * states, for the page to publish with any others.
 */
export function seedPhoneDrawerBots() {
  const front = phoneHistoryTaskId(5);
  const behind = phoneHistoryTaskId(3);
  const bot = (id: string, title: string) =>
    chatProjection(id, { title, chatKind: "bot" });
  warmEpicChats(front, [
    bot(`${front}-planner`, "Release planner"),
    bot(`${front}-verifier`, "Build verifier"),
    chatProjection(`${front}-thread`, {
      title: "Rollback question",
      chatKind: "thread",
    }),
  ]);
  warmEpicChats(behind, [bot(`${behind}-editor`, "Copy editor")]);
  const working = [`${front}-planner`, `${front}-thread`];
  __setAgentActivityStateForTests(
    { ...HISTORY_ACTIVITY, [front]: { working, turn: working } },
    "local",
    "connected",
  );
  return [
    feedRowInChat(
      { epicId: front, minutesAgo: 12, kind: { stopped: "failed" } },
      "verifier",
    ),
    feedRowInChat(
      {
        epicId: behind,
        minutesAgo: 4,
        kind: { prompt: "approval", agentTitle: "Copy editor" },
      },
      "editor",
    ),
  ];
}

const ENVIRONMENTS = ["env-personal", "env-acme"] as const;

/** Tasks History lists as kept on this computer only; every other is cloud. */
const localHomeTasks = new Set<string>();
const pinnedTaskIds = new Set<string>();
const titleOverrides = new Map<string, string>();

/** Lists `ids` as local-only tasks in every History page seeded after. */
export function seedLocalHomeTasks(ids: ReadonlyArray<string>): void {
  for (const id of ids) localHomeTasks.add(id);
}

function listed(
  index: number,
  nowMs: number,
  role: "editor" | "owner",
): ListTaskLight {
  const id = phoneHistoryTaskId(index);
  const at = recentAt(index, nowMs);
  return {
    epic: {
      light: {
        id,
        title: titleOverrides.get(id) ?? phoneHistoryTaskTitle(index),
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "draft",
        createdAt: at,
        updatedAt: at,
        createdBy: "fixture-user",
        version: "1.0.0",
      },
      permission: {
        role,
        accessType: "direct",
        userId: "fixture-user",
        grantedBy: "fixture-user",
        grantedAt: 0,
      },
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    pinned: pinnedTaskIds.has(id),
    home: localHomeTasks.has(id) ? "local" : "cloud",
    ownerEnvironmentId: ENVIRONMENTS[index % 2] ?? "env-personal",
    kind: "task",
    recentAt: at,
  };
}

/**
 * A page of the long-used phone's History: `pageSize` rows in History's order
 * (pinned first, then by last use), the cursor naming the next row.
 */
function phoneHistoryPage(
  cursor: string | undefined,
  pageSize: number,
  role: "editor" | "owner",
): ListTasksResponse {
  const nowMs = Date.now();
  const start = cursor === undefined ? 0 : Number(cursor);
  const end = Math.min(start + pageSize, PHONE_HISTORY_TASK_COUNT);
  const hasMore = end < PHONE_HISTORY_TASK_COUNT;
  const orderedIndices = Array.from(
    { length: PHONE_HISTORY_TASK_COUNT },
    (_, index) => index,
  ).sort((left, right) => {
    const pinnedFirst =
      Number(pinnedTaskIds.has(phoneHistoryTaskId(right))) -
      Number(pinnedTaskIds.has(phoneHistoryTaskId(left)));
    return pinnedFirst || left - right;
  });
  return {
    tasks: orderedIndices
      .slice(start, end)
      .map((index) => listed(index, nowMs, role)),
    hasMore,
    ...(hasMore ? { nextCursor: String(end) } : {}),
  };
}

export function setPhoneDrawerPin(epicId: string, pinned: boolean): void {
  if (!epicId.startsWith("fixture-history-")) return;
  if (pinned) pinnedTaskIds.add(epicId);
  else pinnedTaskIds.delete(epicId);
}

export function setPhoneDrawerTitle(epicId: string, title: string): void {
  if (!epicId.startsWith("fixture-history-")) return;
  titleOverrides.set(epicId, title);
}

export function phoneDrawerTasksPage(
  cursor: string | undefined,
  limit: number,
): ListTasksResponse {
  return phoneHistoryPage(cursor, limit, "owner");
}

/**
 * A long-used phone: 175 tasks in History (3 pinned, 9 used since yesterday,
 * the rest older, across Personal and the team "acme"), every one of them
 * still an open tab on the phone, plus one open draft. "Recent 3" is in
 * front and "Recent 2" has an agent working.
 * History's first page of `pageSize` rows is the replica's copy: the fixture's
 * host does not answer History, so no further page loads.
 */
export async function seedPhoneDrawerHistory(input: {
  readonly queryClient: QueryClient;
  readonly accountId: string;
  readonly hostIds: readonly string[];
  readonly pageSize: number;
  readonly includePhase: boolean;
  readonly taskRole: "editor" | "owner";
}): Promise<void> {
  const nowMs = Date.now();
  pinnedTaskIds.clear();
  titleOverrides.clear();
  for (let index = 0; index < 3; index += 1) {
    pinnedTaskIds.add(phoneHistoryTaskId(index));
  }
  const refs: TabRef[] = Array.from(
    { length: PHONE_HISTORY_TASK_COUNT },
    (_, index) => {
      const id = phoneHistoryTaskId(index);
      useEpicCanvasStore
        .getState()
        .seedEpic(id, { tabId: id, name: phoneHistoryTaskTitle(index) }, []);
      return { kind: "epic", id };
    },
  );
  const draftId = useLandingDraftStore
    .getState()
    .createDraftWithId("fixture-history-draft", null);
  refs.push({ kind: "draft", id: draftId });
  const items: StripItem[] = refs.map((ref) => ({
    kind: "tab",
    id: tabItemId(ref),
    ref,
  }));
  useTabsStore.setState({
    version: 2,
    items,
    activeItemId: tabItemId({ kind: "epic", id: phoneHistoryTaskId(5) }),
    stripOrder: refs,
    systemTabs: { history: null, settings: null },
  });
  __setAgentActivityStateForTests(HISTORY_ACTIVITY, "local", "connected");
  input.queryClient.setQueryData(
    [
      ...hostQueryKeys.method(
        ENVIRONMENT_CLOUD_QUERY_SCOPE,
        "environment.list",
        {},
      ),
      input.accountId,
      [],
    ],
    {
      environments: [
        {
          environmentId: "env-personal",
          ownerKind: "user",
          ownerId: "fixture-user",
          roomId: "room-personal",
          label: "Personal",
          effectiveRole: "owner",
          kind: "personal",
          hostCount: 1,
          providerHandle: null,
        },
        {
          environmentId: "env-acme",
          ownerKind: "organization",
          ownerId: "org-acme",
          roomId: "room-acme",
          label: "acme",
          effectiveRole: "editor",
          kind: "team",
          hostCount: 2,
          providerHandle: "acme",
        },
      ],
    },
  );
  const page = phoneHistoryPage(undefined, input.pageSize, input.taskRole);
  if (input.includePhase) {
    page.tasks.unshift({
      phase: {
        light: {
          id: "fixture-phase-1",
          title: "Phase row",
          userQuery: "",
          phaseLength: 1,
          status: "draft",
          createdAt: nowMs,
          updatedAt: nowMs,
          createdBy: "fixture-user",
          version: "1.0.0",
        },
        permission: {
          role: "owner",
          accessType: "direct",
          userId: input.accountId,
          grantedBy: input.accountId,
          grantedAt: 0,
        },
        repos: [],
        workspaces: [],
        roomInfo: null,
      },
      pinned: false,
      home: "cloud",
      ownerEnvironmentId: "env-personal",
      kind: "task",
      recentAt: nowMs,
    });
  }
  await viewReplicaStore.warm(input.accountId);
  for (const hostId of input.hostIds) {
    rememberHistoryFirstPage({
      accountId: input.accountId,
      hostId,
      request: LIST_CLOUD_TASKS_REQUEST,
      page,
      observedAt: nowMs,
    });
  }
}
