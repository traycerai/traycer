import type {
  ChatBackupHaltCause,
  ChatBackupStatusRow,
} from "@traycer/protocol/host/epic/chat-backup-status";
import { describe, expect, it } from "vitest";
import { backupWords, type BackupEvidence } from "../backup";

// Expected words are those of the desktop's `epic-chat-backup-status.ts`.
const NOW = new Date(2026, 5, 15, 12, 0).getTime();
const MINUTE = 60_000;
const QUIET: BackupEvidence = { working: new Set(), chatsById: {}, now: NOW };

function row(overrides: Partial<ChatBackupStatusRow>): ChatBackupStatusRow {
  return {
    chatId: "chat",
    durableSeq: 2,
    publishedSeq: 1,
    status: "behind",
    halted: null,
    lastPublishedAt: null,
    ...overrides,
  };
}

const ago = (minutes: number): number => NOW - minutes * MINUTE;
const behind = (text: string) => ({ severity: "warning", sentence: text });
const BACKING_UP = { severity: "activity", sentence: "Backing up agents" };

describe("backupWords", () => {
  it("says nothing while nothing is behind or halted", () => {
    expect(backupWords([], QUIET)).toBeNull();
    expect(
      backupWords(
        [row({ status: "current" }), row({ status: "unknown" })],
        QUIET,
      ),
    ).toBeNull();
  });

  it("only says it is backing up a chat still being written", () => {
    expect(
      backupWords([row({ lastPublishedAt: ago(120) })], {
        ...QUIET,
        working: new Set(["chat"]),
      }),
    ).toEqual(BACKING_UP);
    expect(backupWords([row({ lastPublishedAt: ago(44) })], QUIET)).toEqual(
      BACKING_UP,
    );
  });

  it("counts a recent change to the chat itself as still being written", () => {
    const chat = {
      id: "chat",
      title: "Chat",
      parentId: null,
      createdAt: 1,
      updatedAt: ago(1),
      userId: "user",
      ownedByViewer: true,
      hostId: "host",
      isTitleEditedByUser: false,
      docResident: false,
      archivedAt: null,
      settings: null,
      pendingMove: false,
    };
    expect(backupWords([row({})], { ...QUIET, chatsById: { chat } })).toEqual(
      BACKING_UP,
    );
  });

  it("warns once a quiet chat has been behind for 45 minutes", () => {
    expect(backupWords([row({ lastPublishedAt: ago(45) })], QUIET)).toEqual(
      behind(
        "Agent backup behind · 1 agent not backed up · last backup 45m ago",
      ),
    );
  });

  it("counts only the stale chats and names the latest of their backups", () => {
    expect(
      backupWords(
        [
          row({ chatId: "a", lastPublishedAt: ago(180) }),
          row({ chatId: "b", lastPublishedAt: ago(120) }),
          row({ chatId: "c", lastPublishedAt: ago(1) }),
          row({ chatId: "d" }),
        ],
        QUIET,
      ),
    ).toEqual(
      behind(
        "Agent backup behind · 3 agents not backed up · last backup 2h ago",
      ),
    );
  });

  it("says a chat that never published was never backed up", () => {
    expect(backupWords([row({})], QUIET)).toEqual(
      behind("Agent backup behind · 1 agent not backed up · never backed up"),
    );
  });

  it("warns of a halted chat at once, however recently it was written", () => {
    expect(
      backupWords(
        [
          row({
            halted: { cause: "conflict", since: 1 },
            lastPublishedAt: ago(1),
          }),
        ],
        { ...QUIET, working: new Set(["chat"]) },
      ),
    ).toEqual(
      behind(
        "Agent backup failing · 1 agent not backed up · last backup 1m ago",
      ),
    );
  });

  it("counts no chat when the halted one is not behind", () => {
    expect(
      backupWords(
        [
          row({
            status: "current",
            halted: { cause: "plan-ineligible", since: 1 },
          }),
        ],
        QUIET,
      ),
    ).toEqual(behind("Agent backup paused by plan"));
  });

  it.each<[readonly ChatBackupHaltCause[], string]>([
    [["too-large", "conflict"], "Agent backup failing"],
    [["plan-ineligible", "escalation"], "Agent backup failing"],
    [["forked-lineage", "too-large"], "Agent backup stopped: agent too large"],
    [
      ["plan-ineligible", "quarantined"],
      "Agent backup paused on a fork decision",
    ],
    [["repair-pending"], "Agent backup paused on a fork decision"],
    [["forked-lineage"], "Agent backup paused on a fork decision"],
  ])("names the gravest of the causes %j", (causes, sentence) => {
    const chats = causes.map((cause, index) =>
      row({
        chatId: String(index),
        status: "current",
        halted: { cause, since: 1 },
      }),
    );
    expect(backupWords(chats, QUIET)).toEqual(behind(sentence));
  });
});
