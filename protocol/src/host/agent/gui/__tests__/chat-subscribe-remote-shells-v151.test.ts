import { describe, expect, it } from "vitest";
import {
  chatSubscribeV150,
  chatSubscribeV151,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { projectChatServerFrameForVersion } from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import type { ProjectedChatSubscribeServerFrame } from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import {
  assistantRow,
  bothTranscriptsFrame,
  rangeFrame,
  snapshotFrame,
  toolCallBlock,
  transcripts,
} from "./chat-subscribe-frame-fixtures";

const OLD = { major: 1, minor: 50 } as const;
const NEW = { major: 1, minor: 51 } as const;

const EXITED = {
  state: "exited",
  exitCode: 1,
  signal: null,
  exitedAtMs: 20,
} as const;

// The stamp as the host writes it at 1.51, and the same card as 1.50 carries it.
const CARD_BEFORE = {
  event: "started",
  commandId: "cmd-remote",
  description: "test run",
  monitoring: true,
  cwd: "/repo",
};
const CARD = {
  ...CARD_BEFORE,
  hostId: "host-shell",
  lastStatus: EXITED,
  deleted: false,
};

// The same shell's restart card: 1.51 adds its host and its deleted mark.
const RESTART_CARD_BEFORE = {
  event: "restarted",
  commandId: "cmd-remote",
  description: "test run",
  monitoring: true,
  effectiveCommand: "bun test",
  effectiveCwd: "/repo",
  commandChanged: false,
  cwdChanged: false,
  outcome: { state: "running", pid: 7, startedAtMs: 30 },
};
const RESTART_CARD = {
  ...RESTART_CARD_BEFORE,
  hostId: "host-shell",
  deleted: true,
};

const LOCAL_ROW = {
  id: "cmd-local",
  monitoring: false,
  description: "dev server",
  command: "bun run dev",
  cwd: "/repo",
  cadence: null,
  status: { state: "running", pid: 4410, startedAtMs: 10 },
  relaunchOnHostRestart: false,
  chatId: "chat-1",
  createdAtMs: 5,
  updatedAtMs: 10,
};
// A shell on the chat's own host, written with the 1.51 keys at their empty values.
const LOCAL_ROW_WITH_KEYS = {
  ...LOCAL_ROW,
  id: "cmd-local-keys",
  hostId: null,
  stopPending: false,
  starting: false,
  statusUnknown: false,
};
const REMOTE_ROW = {
  ...LOCAL_ROW,
  id: "cmd-remote",
  hostId: "host-shell",
  stopPending: true,
  starting: false,
  statusUnknown: false,
};
const ROWS = [LOCAL_ROW, LOCAL_ROW_WITH_KEYS, REMOTE_ROW];

function shellRow(): Record<string, unknown> {
  return assistantRow([
    toolCallBlock("shell", {
      toolName: "traycer_run_shell",
      managedCommand: CARD,
    }),
    toolCallBlock("shell-restart", {
      toolName: "traycer_restart_shell",
      managedCommand: RESTART_CARD,
    }),
  ]);
}

function listFrame(): ProjectedChatSubscribeServerFrame {
  return {
    kind: "managedCommandsChanged",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    managedCommands: ROWS,
  };
}

function snapshotWithList(): ProjectedChatSubscribeServerFrame {
  const frame = bothTranscriptsFrame(shellRow);
  if (frame.kind !== "snapshot") throw new Error("wrong frame");
  return {
    ...frame,
    snapshot: {
      ...(frame.snapshot as Record<string, unknown>),
      managedCommands: ROWS,
    },
  };
}

function completionFrame(): ProjectedChatSubscribeServerFrame {
  return {
    kind: "blockDelta",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    event: {
      type: "tool_call.completed",
      blockId: "shell",
      timestamp: 5,
      toolName: "traycer_run_shell",
      agentMessageSend: null,
      managedCommand: CARD,
    },
  };
}

// What an app below 1.51 is left with: its own host's shells, in the old shape.
const LOCAL_ONLY = [LOCAL_ROW, { ...LOCAL_ROW, id: "cmd-local-keys" }];

describe("chat.subscribe shells on another host", () => {
  it("gives 1.50 the chat's own shells in the old shape and no shell on another host", () => {
    const changed = projectChatServerFrameForVersion(listFrame(), OLD);
    if (changed.kind !== "managedCommandsChanged")
      throw new Error("wrong frame");
    expect(changed.managedCommands).toEqual(LOCAL_ONLY);

    const snapshot = projectChatServerFrameForVersion(snapshotWithList(), OLD);
    if (snapshot.kind !== "snapshot") throw new Error("wrong frame");
    expect(snapshot.snapshot).toMatchObject({ managedCommands: LOCAL_ONLY });
    expect(chatSubscribeV150.serverFrameSchema.safeParse(changed).success).toBe(
      true,
    );
  });

  it("strips host, last status and deleted from 1.50 start and restart cards in snapshot chat, tail, range and a live completion", () => {
    const projected = [
      ...transcripts(projectChatServerFrameForVersion(snapshotWithList(), OLD)),
      ...transcripts(
        projectChatServerFrameForVersion(rangeFrame(shellRow()), OLD),
      ),
    ];
    expect(projected).toHaveLength(3);
    for (const blocks of projected) {
      expect(blocks[0]?.managedCommand).toEqual(CARD_BEFORE);
      expect(blocks[1]?.managedCommand).toEqual(RESTART_CARD_BEFORE);
    }

    const delta = projectChatServerFrameForVersion(completionFrame(), OLD);
    if (delta.kind !== "blockDelta") throw new Error("wrong frame");
    expect(delta.event).toHaveProperty("managedCommand", CARD_BEFORE);
  });

  it("carries the rows and the card stamps whole at 1.51", () => {
    const frames = chatSubscribeV151.serverFrameSchema;
    const changed = frames.parse(
      projectChatServerFrameForVersion(listFrame(), NEW),
    );
    if (changed.kind !== "managedCommandsChanged")
      throw new Error("wrong frame");
    expect(changed.managedCommands).toEqual(ROWS);

    const delta = frames.parse(
      projectChatServerFrameForVersion(completionFrame(), NEW),
    );
    if (delta.kind !== "blockDelta") throw new Error("wrong frame");
    expect(delta.event).toMatchObject({ managedCommand: CARD });

    for (const source of [snapshotFrame(shellRow()), rangeFrame(shellRow())]) {
      const [blocks] = transcripts(
        frames.parse(projectChatServerFrameForVersion(source, NEW)),
      );
      expect(blocks).toMatchObject([
        { managedCommand: CARD },
        { managedCommand: RESTART_CARD },
      ]);
    }
  });
});
