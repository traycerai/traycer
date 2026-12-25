import { describe, expect, it, vi } from "vitest";
import {
  buildChatActivityTimeline,
  type ChatActivityTimelineItem,
} from "@/components/chat/chat-activity-groups";
import {
  sendToPerson,
  subagent,
} from "@/components/courier/__tests__/courier-send-fixtures";
import type {
  CommandSegment,
  MessageSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";
import { findWork, workPlaceOf, type WorkSearch } from "../find";

vi.mock("../../context", () => ({}));

function timeline(
  segments: readonly MessageSegment[],
): ReadonlyArray<ChatActivityTimelineItem> {
  return buildChatActivityTimeline(segments, {
    turnState: "complete",
    promotedToolBlockIds: new Set(),
    hideReasoning: false,
  });
}

/** The one row the segments draw. */
function rowOf(segments: readonly MessageSegment[]): ChatActivityTimelineItem {
  const items = timeline(segments);
  if (items.length !== 1) throw new Error(`Drew ${items.length} rows`);
  return items[0];
}

function matching(wanted: string): WorkSearch {
  const has = (text: string) => text.includes(wanted);
  return { words: has, markdown: has };
}

function command(id: string, line: string): CommandSegment {
  return {
    id,
    kind: "command",
    command: line,
    cwd: null,
    exitCode: 0,
    isStreaming: false,
    endState: null,
    stopped: false,
    progress: null,
    startedAt: 0,
    backgroundTask: false,
    parentId: null,
  };
}

/** A tool call that sends nothing. */
function tool(id: string, toolName: string): ToolSegment {
  return {
    ...sendToPerson({
      id,
      message: "",
      status: "completed",
      parentId: null,
    }),
    toolName,
    agentMessageSend: null,
  };
}

describe("findWork", () => {
  it("opens only the run around a command", () => {
    const run = rowOf([
      command("first", "bun install"),
      command("second", "git status"),
    ]);

    expect(findWork(run, matching("git status"))).toMatchObject({
      blockId: "second",
      rows: [run.id],
    });
  });

  it("opens the sub-agent, then the run inside it", () => {
    const children = [command("inner", "git status")];
    const row = rowOf([subagent("helper", null, children)]);

    expect(findWork(row, matching("git status"))).toMatchObject({
      blockId: "inner",
      rows: ["helper", rowOf(children).id],
    });
  });

  it("opens a sub-agent for its task but not for its title", () => {
    const row = rowOf([
      {
        ...subagent("helper", null, []),
        name: "Deck reviewer",
        task: "Check the slides",
      },
    ]);

    expect(findWork(row, matching("reviewer"))).toMatchObject({
      blockId: "helper",
      rows: [],
    });
    expect(findWork(row, matching("slides"))).toMatchObject({
      blockId: "helper",
      rows: ["helper"],
    });
  });

  it("searches a sub-agent's result only when no child holds its text", () => {
    const answered = (children: readonly MessageSegment[]) =>
      rowOf([
        {
          ...subagent("helper", null, []),
          result: "All slides pass",
          children: children.filter((child) => child.kind === "text"),
        },
      ]);
    const said = answered([
      { id: "said", kind: "text", markdown: "Looking", isStreaming: false },
    ]);

    expect(findWork(answered([]), matching("All slides pass"))).toMatchObject({
      blockId: "helper",
      rows: ["helper"],
    });
    expect(findWork(said, matching("All slides pass"))).toBeNull();
  });

  it("reads prose as Markdown and commands and paths as they stand", () => {
    const words: string[] = [];
    const markdown: string[] = [];
    const search: WorkSearch = {
      words: (text) => {
        words.push(text);
        return false;
      },
      markdown: (source) => {
        markdown.push(source);
        return false;
      },
    };
    const items = timeline([
      { id: "prose", kind: "text", markdown: "Some prose", isStreaming: false },
      command("run", "git status"),
      {
        id: "edit",
        kind: "file_change",
        filePath: "/sample/notes.md",
        operation: "edit",
        diffSource: "snapshot",
        beforeHash: null,
        afterHash: null,
        additions: 1,
        deletions: 0,
        sourceBlockIds: ["edit"],
        reason: "snapshot",
        isStreaming: false,
        endState: null,
        parentId: null,
      },
      sendToPerson({
        id: "send",
        message: "A sent note",
        status: "completed",
        parentId: null,
      }),
      {
        id: "compaction",
        kind: "compaction",
        status: "completed",
        notApplied: false,
        trigger: "auto",
        preTokens: null,
        postTokens: null,
        durationMs: null,
        summary: "What came before",
        error: null,
      },
    ]);

    for (const item of items) findWork(item, search);

    expect(markdown).toEqual(["Some prose", "A sent note", "What came before"]);
    expect(words).toEqual(["git status", "/sample/notes.md"]);
  });

  it("matches a shell's description closed and its command open", () => {
    const row = rowOf([
      {
        ...tool("shell", "traycer_run_shell"),
        inputDetail: { kind: "command", command: "tail -f sample.log" },
        managedCommand: {
          event: "started",
          commandId: "watch",
          description: "Watch the sample log",
          monitoring: false,
          cwd: null,
        },
      },
    ]);
    const closed = workPlaceOf(row, "shell")?.rows ?? [];

    expect(findWork(row, matching("Watch the"))?.rows).toEqual(closed);
    expect(closed).not.toContain("shell");
    expect(findWork(row, matching("tail -f"))?.rows).toEqual([
      ...closed,
      "shell",
    ]);
  });

  it("searches the command a restarted shell ran", () => {
    const row = rowOf([
      {
        ...tool("shell", "traycer_restart_shell"),
        inputDetail: { kind: "command", command: "tail -f sample.log" },
        managedCommand: {
          event: "restarted",
          commandId: "watch",
          description: "Watch the sample log",
          monitoring: false,
          effectiveCommand: "tail -n 50 sample.log",
          effectiveCwd: "/sample",
          commandChanged: true,
          cwdChanged: false,
          outcome: { state: "running", pid: 1, startedAtMs: 0 },
        },
      },
    ]);

    expect(findWork(row, matching("tail -n 50"))).toMatchObject({
      blockId: "shell",
    });
    expect(findWork(row, matching("tail -f"))).toBeNull();
  });

  it("never matches an MCP App call, which can still be placed", () => {
    const row = rowOf([
      {
        ...tool("app", "mcp__sample__show_chart"),
        mcpApp: {
          server: "sample",
          tool: "show_chart",
          resourceUri: "ui://sample/chart",
          snapshot: { path: "chart.html", sha256: "a".repeat(64) },
          csp: null,
          permissions: [],
          prefersBorder: false,
          modelContext: null,
          toolInput: {},
          toolResult: { content: [] },
          source: {
            originChatId: "chat",
            harnessId: "claude",
            nativeSessionId: "session",
            serverKey: "b".repeat(64),
          },
        },
      },
    ]);
    const everything: WorkSearch = {
      words: () => true,
      markdown: () => true,
    };

    expect(findWork(row, everything)).toBeNull();
    expect(workPlaceOf(row, "app")).toMatchObject({ blockId: "app" });
  });
});
