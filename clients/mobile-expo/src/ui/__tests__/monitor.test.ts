import type {
  OwnerResourceSnapshotWireV15,
  ResourceOwnerKindWireV14,
  ResourceProcessSnapshotWireV15,
} from "@traycer/protocol/host/resources/subscribe";
import type { ResourceSortOption } from "@/stores/resources/resource-monitor-store";
import type { GlobalResourceProjection } from "@/stores/resources/resources-registry";
import { describe, expect, it } from "vitest";
import {
  chatKey,
  monitorParts,
  OTHER,
  type Line,
  type Names,
  type Part,
} from "../shell/monitor/model";

const MB = 1024 * 1024;
const hostId = "studio";
const sampledAt = 1;

function usage(cpuPercent: number, megabytes: number | null) {
  return {
    cpuPercent,
    rssBytes: megabytes === null ? null : megabytes * MB,
    pssBytes: null,
    privateBytes: null,
  };
}
function proc(
  pid: number,
  parentPid: number | null,
  command: string,
  cpu: number,
  megabytes: number | null,
): ResourceProcessSnapshotWireV15 {
  return {
    pid,
    parentPid,
    rootPid: pid,
    name: command.split(" ")[0],
    command,
    descriptor: null,
    ...usage(cpu, megabytes),
  };
}
function owner(
  kind: ResourceOwnerKindWireV14,
  taskId: string,
  ownerId: string,
  processes: ResourceProcessSnapshotWireV15[],
): OwnerResourceSnapshotWireV15 {
  return {
    owner: { kind, hostId, epicId: taskId, ownerId },
    sampledAt,
    rootPids: processes.slice(0, 1).map((item) => item.pid),
    activeProcessName: null,
    processCount: processes.length,
    harnessId: null,
    managedCommand: null,
    processes,
    ...usage(0, 0),
  };
}
function shell(
  taskId: string,
  commandId: string,
  createdByAgentId: string,
  cpu: number,
  megabytes: number,
): OwnerResourceSnapshotWireV15 {
  return {
    ...owner("managed-command", taskId, commandId, []),
    managedCommand: {
      commandId,
      monitoring: false,
      description: commandId,
      createdByAgentId,
    },
    ...usage(cpu, megabytes),
  };
}

// An agent whose process runs a dev script, which runs a server.
function checkoutAgent() {
  return owner("chat", "t", "builder", [
    proc(10, null, "agent", 100, 10),
    proc(11, 10, "bun run dev", 200, 20),
    proc(12, 11, "node server.js", 300, 30),
    proc(13, 10, "git status", 40, 4),
  ]);
}

const names: Names = {
  tasks: new Map([["t", "Checkout"]]),
  chats: new Map([
    [chatKey("t", "planner"), "Planner"],
    [chatKey("t", "builder"), "Builder"],
    [chatKey("t", "reviewer"), "Reviewer"],
  ]),
};

function reading(
  owners: readonly OwnerResourceSnapshotWireV15[],
  other: GlobalResourceProjection["other"],
): GlobalResourceProjection {
  const taskIds = [...new Set(owners.map((item) => item.owner.epicId))];
  return {
    hostId,
    sampledAt,
    app: {
      sampledAt,
      hostTotalMemoryBytes: 1024 * MB,
      hostCpuCount: 10,
      processCount: 0,
      process: null,
      ...usage(0, 0),
    },
    hostTree: null,
    other,
    restricted: null,
    owners: [...owners],
    entries: taskIds.map((epicId) => ({
      epicId,
      sampledAt,
      app: null,
      hostTree: null,
      other: null,
      restricted: null,
      owners: owners.filter((item) => item.owner.epicId === epicId),
      epic: null,
    })),
  };
}

function parts(input: {
  owners: readonly OwnerResourceSnapshotWireV15[];
  other: GlobalResourceProjection["other"];
  names: Names;
  sort: ResourceSortOption;
  search: string;
  open: readonly string[];
}): readonly Part[] {
  return monitorParts({
    reading: reading(input.owners, input.other),
    hostId,
    names: input.names,
    sort: input.sort,
    search: input.search,
    open: new Set(input.open),
  });
}
function lines(
  owners: readonly OwnerResourceSnapshotWireV15[],
  search: string,
  open: readonly string[],
): readonly Line[] {
  return (
    parts({
      owners,
      other: null,
      names,
      sort: "tab",
      search,
      open,
    }).find((part) => part.key === "t")?.data ?? []
  );
}
function row(line: Line) {
  const { depth, title, cpu, memory, fold } = line;
  return { depth, title, cpu, memory, fold };
}

describe("monitorParts", () => {
  it("puts a shell under a row for its maker, which has no numbers or target of its own", () => {
    const rows = lines([shell("t", "tests", "planner", 50, 5)], "", [
      "t/chat/planner",
    ]);
    expect(rows.map(row)).toEqual([
      { depth: 0, title: "Planner", cpu: null, memory: null, fold: "open" },
      {
        depth: 1,
        title: "Shell · tests",
        cpu: "5.0%",
        memory: "5.0 MB",
        fold: "none",
      },
    ]);
    expect(rows[0].target).toBeNull();
  });

  it("keeps a shell whose maker is unknown beside the agents", () => {
    const rows = lines(
      [checkoutAgent(), shell("t", "tests", "stranger", 50, 5)],
      "",
      [],
    );
    expect(rows.map((line) => [line.depth, line.key])).toEqual([
      [0, "t/chat/builder"],
      [0, "t/managed-command/tests"],
    ]);
  });

  it("shows the subtree's numbers on a closed row and its own on an opened one", () => {
    const owners = [checkoutAgent()];
    expect(lines(owners, "", []).map(row)).toEqual([
      {
        depth: 0,
        title: "Builder",
        cpu: "64%",
        memory: "64.0 MB",
        fold: "closed",
      },
    ]);
    expect(lines(owners, "", ["t/chat/builder"]).map(row)).toEqual([
      {
        depth: 0,
        title: "Builder",
        cpu: "10%",
        memory: "10.0 MB",
        fold: "open",
      },
      {
        depth: 1,
        title: "bun run dev (1 sub-process)",
        cpu: "50%",
        memory: "50.0 MB",
        fold: "closed",
      },
      {
        depth: 1,
        title: "git status",
        cpu: "4.0%",
        memory: "4.0 MB",
        fold: "none",
      },
    ]);
  });

  it("ends each kind of row the way that fits it", () => {
    const rows = lines(
      [
        checkoutAgent(),
        owner("terminal", "t", "session", [proc(20, null, "zsh", 0, 1)]),
        shell("t", "tests", "stranger", 0, 1),
      ],
      "",
      ["t/chat/builder"],
    );
    expect(rows.map((line) => [line.key, line.target])).toEqual([
      ["t/chat/builder", { kind: "kill", hostId, pids: [10] }],
      ["t/chat/builder/11:11", { kind: "kill", hostId, pids: [11] }],
      ["t/chat/builder/13:13", { kind: "kill", hostId, pids: [13] }],
      [
        "t/terminal/session",
        { kind: "terminal", hostId, sessionId: "session" },
      ],
      [
        "t/managed-command/tests",
        { kind: "shell", hostId, taskId: "t", commandId: "tests" },
      ],
    ]);
  });

  it("opens the rows above a search hit and drops the rest, matching words across levels", () => {
    const owners = [
      checkoutAgent(),
      owner("chat", "t", "reviewer", [proc(30, null, "agent", 0, 1)]),
    ];
    expect(
      lines(owners, "server", []).map((line) => [line.key, line.fold]),
    ).toEqual([
      ["t/chat/builder", "held"],
      ["t/chat/builder/11:11", "held"],
      ["t/chat/builder/12:12", "none"],
    ]);
    expect(
      lines(owners, "dev checkout", []).map((line) => [line.key, line.fold]),
    ).toEqual([
      ["t/chat/builder", "held"],
      ["t/chat/builder/11:11", "closed"],
    ]);
  });

  it.each<[ResourceSortOption, readonly string[]]>([
    ["cpu", ["busy", "large", "unknown"]],
    ["memory", ["large", "busy", "unknown"]],
    ["tab", ["unknown", "large", "busy"]],
  ])("sorts tasks by %s", (sort, expected) => {
    const agent = (taskId: string, cpu: number, megabytes: number | null) =>
      owner("chat", taskId, "agent", [proc(40, null, "agent", cpu, megabytes)]);
    const result = parts({
      owners: [
        agent("busy", 300, 10),
        agent("unknown", 100, null),
        agent("large", 200, 20),
      ],
      other: null,
      names: {
        tasks: new Map([
          ["unknown", "Unknown"],
          ["large", "Large"],
          ["busy", "Busy"],
        ]),
        chats: new Map(),
      },
      sort,
      search: "",
      open: [],
    });
    expect(
      result.map((part) => part.key).filter((key) => key !== "host"),
    ).toEqual(expected);
  });

  it("keeps Other closed until opened and says when no task runs anything", () => {
    const other: GlobalResourceProjection["other"] = {
      sampledAt,
      rootPids: [900],
      processCount: 1,
      processes: [proc(900, null, "git fetch", 60, 6)],
      ...usage(60, 6),
    };
    const shown = (open: readonly string[]) =>
      parts({
        owners: [],
        other,
        names,
        sort: "tab",
        search: "",
        open,
      })
        .filter((part) => part.key !== "host")
        .map((part) => ({
          key: part.key,
          note: part.note,
          fold: part.fold,
          rows: part.data.map((line) => line.title),
        }));
    const none = {
      key: "none",
      note: "Nothing is running in your tasks.",
      fold: "none",
      rows: [],
    };
    expect(shown([])).toEqual([
      none,
      { key: OTHER, note: null, fold: "closed", rows: [] },
    ]);
    expect(shown([OTHER])).toEqual([
      none,
      { key: OTHER, note: null, fold: "open", rows: ["git"] },
    ]);
  });
});
