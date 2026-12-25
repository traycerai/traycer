import {
  buildFocusModel,
  EMPTY_FOCUS_MODEL,
} from "@/lib/home-focus/build-focus-model";
import {
  makeApprovalPayload,
  makeEpicAgentActivity,
  makeFocusAgentIdentity,
  makeFocusBackgroundChat,
  makeManagedCommand,
  makeMergedNotificationRow,
} from "@/lib/home-focus/__tests__/fixtures";
import type {
  FocusDegradedHost,
  FocusModel,
} from "@/lib/home-focus/focus-model";
import { focusAgentKey } from "@/lib/home-focus/focus-tasks";
import type { BrowserSessionInfo } from "@traycer/protocol/host/browser/contracts";
import { expect, it } from "vitest";
import { homeLines, keepLines, type HomeLine } from "../lines";

interface Agent {
  readonly task: string;
  readonly id: string;
  readonly host: string;
}

function approval(
  feedId: string,
  task: string | undefined,
  chat: string | undefined,
  host: string,
) {
  return makeMergedNotificationRow({
    feedId,
    hostKind: "approval.requested",
    severity: "needs_action",
    originHostId: host,
    payload: makeApprovalPayload(task, chat),
  });
}

function model(input: {
  readonly agents: readonly Agent[];
  readonly prompts: readonly ReturnType<typeof approval>[];
  readonly jobs: readonly (readonly [task: string, chat: string])[];
  readonly browsers: readonly BrowserSessionInfo[];
  readonly degraded: readonly FocusDegradedHost[];
}): FocusModel {
  const tasks = [...new Set(input.agents.map((agent) => agent.task))];
  const agentIdentities = new Map(
    input.agents.map((agent) => [
      focusAgentKey(agent.task, agent.id),
      makeFocusAgentIdentity({ title: agent.id, hostId: agent.host }),
    ]),
  );
  return buildFocusModel(
    {
      notificationRows: input.prompts,
      tasks: {
        byEpic: new Map(
          tasks.map((task) => {
            const ids = input.agents
              .filter((agent) => agent.task === task)
              .map((agent) => agent.id);
            return [task, makeEpicAgentActivity(ids, ids)];
          }),
        ),
        taskTitles: new Map(),
        mountedEpicIds: new Set(tasks),
        agentIdentities,
        activityHostIds: new Map(),
        indicatorEpics: {},
        coldEpicHostIds: new Map(),
        activeHostId: "here",
        reachableHostIds: new Set(["here", "there"]),
      },
      backgroundChats: input.jobs.map(([epicId, chatId]) =>
        makeFocusBackgroundChat({
          epicId,
          chatId,
          hostId: "here",
          managedCommands: [
            makeManagedCommand({ id: `job-${chatId}`, chatId }),
          ],
        }),
      ),
      browsers: {
        epics: input.browsers.map((session) => ({
          epicId: "task",
          taskTitle: null,
          sessions: [session],
        })),
        agentIdentities,
      },
      activity: {
        connectionStatus: "open",
        cloudSyncStatus: null,
        stateFrameSeenThisEpoch: true,
        connectableHostCount: 2,
        connectableHostsResolved: true,
      },
      degradedHosts: input.degraded,
      feedMode: "local",
    },
    EMPTY_FOCUS_MODEL,
  );
}

const nothing = {
  agents: [],
  prompts: [],
  jobs: [],
  browsers: [],
  degraded: [],
};

function lines(of: FocusModel, opened: ReadonlySet<string>) {
  return homeLines(of, {
    activeHostId: "here",
    hostOrder: ["there", "here"],
    opened,
  });
}

function taskKey(task: string, host: string) {
  return JSON.stringify([task, host]);
}

function words(line: HomeLine): string {
  switch (line.kind) {
    case "host":
      return `host ${line.hostId}`;
    case "task":
      return `task ${line.slice.group.epicId}`;
    case "chat":
      return `chat ${line.chat.agent.agentId}`;
    default:
      return `${line.kind} ${line.depth}`;
  }
}

function shape(of: FocusModel, opened: ReadonlySet<string>) {
  return lines(of, opened).sections.map((section) => [
    section.title,
    section.data.map(words),
  ]);
}

it("keeps a waiting task out of Running, with no computer headings on one computer", () => {
  const of = model({
    ...nothing,
    agents: [
      { task: "waits", id: "a", host: "here" },
      { task: "works", id: "b", host: "here" },
    ],
    prompts: [approval("p", "waits", "a", "here")],
  });
  expect(shape(of, new Set())).toEqual([
    ["Needs you", ["task waits"]],
    ["Running", ["task works"]],
  ]);
});

const twoComputers = model({
  ...nothing,
  agents: [
    { task: "task", id: "a", host: "here" },
    { task: "task", id: "b", host: "there" },
  ],
});

it("heads each computer, the connected one first, and lists a shared task under both", () => {
  expect(shape(twoComputers, new Set())).toEqual([
    ["Running", ["host here", "task task", "host there", "task task"]],
  ]);
});

it("lists an unfolded task's chats with their own rows, then what has no chat", () => {
  const of = model({
    ...nothing,
    agents: [
      { task: "task", id: "a", host: "here" },
      { task: "task", id: "b", host: "here" },
    ],
    prompts: [
      approval("p-a", "task", "a", "here"),
      approval("p-loose", "task", undefined, "here"),
    ],
    jobs: [
      ["task", "a"],
      ["task", "other"],
    ],
    browsers: [
      {
        sessionId: "session",
        scope: { kind: "epic", epicId: "task" },
        hostId: "here",
        profile: "primary",
        lastActivityAt: 1,
        openedBy: "agent",
        runtime: { kind: "headless", revision: 1 },
        tabs: [
          {
            tabId: "tab",
            title: "Preview",
            url: "https://shop.example",
            originTier: "external",
            status: "ready",
            viewed: false,
            drivenBy: [],
            boundWindowId: null,
            nativePlacement: null,
            agentDriven: false,
          },
        ],
      },
    ],
  });
  const [section] = lines(of, new Set([taskKey("task", "here")])).sections;
  const rows = section.data.map(words);
  const a = rows.indexOf("chat a");
  expect(rows.slice(a, a + 3)).toEqual(["chat a", "prompt 2", "job 2"]);
  expect(rows).toContain("chat b");
  expect(rows.slice(-3)).toEqual(["prompt 1", "job 1", "browser 1"]);
  expect(section.data[0]).toMatchObject({ kind: "task", open: true });
});

it("offers no unfolding where a task has nothing to show", () => {
  const of = model({
    ...nothing,
    prompts: [],
    jobs: [],
    agents: [{ task: "task", id: "a", host: "here" }],
  });
  const bare: FocusModel = {
    ...of,
    tasks: of.tasks.map((task) => ({ ...task, mountedHere: false })),
  };
  const [section] = lines(bare, new Set([taskKey("task", "here")])).sections;
  expect(section.data).toMatchObject([{ kind: "task", open: null }]);
});

it("shows a prompt that names no task", () => {
  const of = model({
    ...nothing,
    prompts: [approval("p", undefined, undefined, "here")],
  });
  expect(shape(of, new Set())).toEqual([["Needs you", ["prompt 0"]]]);
});

it("keys every row apart with a task on two computers unfolded", () => {
  const of = model({
    ...nothing,
    agents: [
      { task: "task", id: "a", host: "here" },
      { task: "task", id: "b", host: "there" },
    ],
    prompts: [
      approval("p-a", "task", "a", "here"),
      approval("p-b", "task", "b", "there"),
    ],
  });
  const keys = lines(
    of,
    new Set([taskKey("task", "here"), taskKey("task", "there")]),
  ).sections.flatMap((section) => section.data.map((line) => line.key));
  expect(keys).toHaveLength(8);
  expect(new Set(keys).size).toBe(keys.length);
});

it.each([
  ["both degraded computers head rows", ["here", "there"], true],
  ["one degraded computer has no rows", ["here", "gone"], false],
  ["nothing is degraded", [], false],
])("says the notice sits on the headings when %s", (_, hosts, shown) => {
  const of = model({
    ...nothing,
    agents: [
      { task: "task", id: "a", host: "here" },
      { task: "task", id: "b", host: "there" },
    ],
    degraded: hosts.map((hostId) => ({ hostId, reason: "host-lost" })),
  });
  expect(lines(of, new Set()).degradedShown).toBe(shown);
});

it("keeps the lines of a task nothing happened in when another task changes", () => {
  const before = {
    ...nothing,
    agents: [
      { task: "quiet", id: "a", host: "here" },
      { task: "busy", id: "b", host: "here" },
    ],
  };
  const opened = new Set([taskKey("quiet", "here"), taskKey("busy", "here")]);
  const held = lines(model(before), opened);
  const next = lines(
    model({
      ...before,
      agents: [{ task: "added", id: "n", host: "here" }, ...before.agents],
      jobs: [["busy", "b"]],
    }),
    opened,
  );
  const kept = keepLines(held, next);
  expect(kept).toEqual(next);
  const drawn = new Set(held.sections.flatMap(({ data }) => data));
  expect(
    kept.sections[0].data.filter((line) => !drawn.has(line)).map(words),
  ).toEqual(["task added", "task busy", "chat b", "job 2"]);
});
