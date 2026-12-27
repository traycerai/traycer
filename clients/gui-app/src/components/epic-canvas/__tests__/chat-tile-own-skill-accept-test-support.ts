/** A bot's accept of a proposed skill change, as the files that test it in its chat tell it. */
import { waitFor } from "@testing-library/react";
import { expect } from "vitest";
import type { ToolCallSkillChange } from "@traycer/protocol/persistence/epic/content-blocks";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { workerChange } from "@/components/chat/__tests__/worker-skill-change-fixture";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  change,
  saidBy,
} from "@/components/chat/segments/__tests__/skill-change-test-support";
import {
  byAgent,
  historyVersion,
  listedSkill,
  SkillStoreShell,
  type Author,
} from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import { appServerClock } from "@/lib/clock/app-server-clock";
import { CHAT_ARTIFACT } from "./chat-tile-queue-edit-harness";
import { emitMessages, openTile, PLAIN } from "./chat-tile-old-history-harness";
import {
  assistantRecord,
  opening,
} from "./chat-tile-courier-reactions-fixtures";

let shell: SkillStoreShell;
/** How far the server's clock is ahead of this computer's. */
let serverAheadMs = 0;

/** Sets how far, as the app learns it from the server's answers. */
export function setServerAhead(milliseconds: number): void {
  serverAheadMs = milliseconds;
  appServerClock.recordServerTimeMs(Date.now() + milliseconds, Date.now());
}

/** A new store for a case, which the functions here write to. */
export function newSkillStore(): SkillStoreShell {
  shell = new SkillStoreShell();
  return shell;
}

export const PROPOSAL = change({
  skillId: "notes",
  version: "notes-proposed",
  waiting: true,
});
export const BOT = byAgent({
  kind: "bot",
  chatId: CHAT_ARTIFACT.id,
  botChatId: CHAT_ARTIFACT.id,
});
export const ITS_WORKER = byAgent({
  chatId: "chat-worker",
  botChatId: CHAT_ARTIFACT.id,
});

/** The bot's turn that changed a skill with the tool `toolName`. */
function skillTurn(
  messageId: string,
  timestamp: number,
  toolName: string,
  skillChange: ToolCallSkillChange,
): Message {
  return assistantRecord(messageId, timestamp, [
    {
      type: "tool_call",
      blockId: `${messageId}-call`,
      status: "completed",
      timestamp,
      toolName,
      error: null,
      skillChange,
    },
  ]);
}

export const PROPOSAL_TURN = skillTurn(
  "proposal",
  100,
  "traycer_save_skill",
  PROPOSAL,
);
/** What the person said next, and the bot's turn that accepted the proposal with `toolName`. */
export function acceptTurns(toolName: string): readonly Message[] {
  return [
    { ...opening(), messageId: "message-later", timestamp: 250 },
    skillTurn(
      "accept",
      300,
      toolName,
      change({ skillId: "notes", version: "notes-settled" }),
    ),
  ];
}
export const ACCEPT_TURNS = acceptTurns("traycer_finish_skill_review");

/** Records that the bot accepted the proposal, which `by` had made, just now. */
export function acceptInStore(by: Author): void {
  shell.skills = [listedSkill({ skillId: "notes" })];
  shell.histories.set("notes", [
    historyVersion({
      version: "notes-proposed",
      by,
      shared: false,
      decided: "accepted",
    }),
    historyVersion({
      version: "notes-settled",
      by: BOT,
      at: Date.now() + serverAheadMs,
      settled: {
        took: "request",
        request: "notes-proposed",
        by,
        reason: "Fine as it is.",
      },
    }),
  ]);
}

/** Has the server know no read of workers' changes, as an older one does. */
export function failWorkerChanges(): void {
  shell.failing.set("worker-changes", {
    kind: "answered",
    status: 404,
    text: null,
  });
}

export async function openWith(messages: readonly Message[]): Promise<void> {
  await openTile({ version: 1, state: "new" }, PLAIN);
  emitMessages(messages);
  await settleLegendList();
}

/** The turn a skills line or row of workers is in, and what it says. */
export type LineInTurn = readonly [string | undefined, string];

/** Every such line of the chat, from the top. */
export function skillsLines(): readonly LineInTurn[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      "[data-courier-skill-line], [data-worker-skills-line]",
    ),
    (line) => [
      line.closest<HTMLElement>("[data-message-id]")?.dataset.messageId,
      saidBy(line),
    ],
  );
}

/** The chat says `lines`, and still does once everything it read is drawn. */
export async function expectSkillsLines(
  lines: readonly LineInTurn[],
): Promise<void> {
  await waitFor(() => expect(skillsLines()).toEqual(lines));
  await settleLegendList();
  expect(skillsLines()).toEqual(lines);
}

/** The proposal as a change of a worker's, made after the bot's reply. */
export const WORKERS_PROPOSAL = {
  ...workerChange("notes", 200),
  change: PROPOSAL,
};
export const IN_WORKERS_LINE = [
  "assistant:turn-message-send",
  "Updated notes",
] as const;
export const AT_ACCEPT = ["assistant:turn-accept", "Updated notes"] as const;
