/**
 * The cards the `call-controller-cards*` suites raise on the call's chat, and
 * how they are heard and answered.
 */
import {
  CALL,
  advance,
  appendedTexts,
  assistantRow,
  callbacksOf,
  chat,
  dialLive,
  publish,
  say,
  settle,
  voiceSays,
  world,
  type ChatServer,
} from "./call-controller-harness";
import { act } from "@testing-library/react";
import { beforeEach, expect } from "vitest";
import type { VoiceAnswerOutcome } from "@traycer-clients/shared/host-client/voice-sessions";
import {
  chatApprovalStateSchema,
  type ChatApprovalState,
  type ChatRequest,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  choiceField,
  inputRequest,
  questionInput,
} from "@/stores/chats/__tests__/request-test-support";

let held: ReadonlyArray<string> = [];
beforeEach(() => {
  held = [];
});

export function bot(): ChatServer {
  return chat(CALL.chatId);
}

/**
 * Long enough for a line that waits to be given to the voice, and short of the
 * wait after which one that was not heard is given again.
 */
export async function soon(): Promise<void> {
  await advance(5_000);
}

/** Past every wait the scheduler has: the input window and a line's own audio. */
export async function quiet(): Promise<void> {
  await advance(20_000);
}

/** The voice reads the last line it was given to its end; returns that line. */
export async function hear(): Promise<string> {
  await soon();
  const line = appendedTexts().at(-1);
  if (line === undefined) throw new Error("the voice was given nothing");
  voiceSays(line);
  await quiet();
  return line;
}

export function routes(outcome: VoiceAnswerOutcome): void {
  world().answer.mockResolvedValueOnce({ kind: "ok", answer: outcome });
}

/** The route's answer for the field asked: options by the number read out. */
export function picked(
  optionIds: ReadonlyArray<string>,
  text: string | null,
  exact: boolean,
): VoiceAnswerOutcome {
  return {
    outcome: "answer",
    fields: [{ fieldId: "field", optionIds, text }],
    exact,
  };
}

/** The person says `words`, and the route makes `outcome` of them. */
export async function answer(
  words: string,
  outcome: VoiceAnswerOutcome,
): Promise<void> {
  routes(outcome);
  await say(words);
}

/** A two-option question whose first option the bot recommends. */
export function question(id: string): ChatRequest {
  return inputRequest(
    id,
    questionInput(null, [choiceField(`${id}-field`, {})]),
    {},
  );
}

export function questionReading(id: string): string {
  return `Question ${id}-field. The choices are: 1. Option A, recommended; 2. Option B. Which one?`;
}

export function toolCall(
  id: string,
  description: string,
  command: string,
): ChatApprovalState {
  return chatApprovalStateSchema.parse({
    approvalId: id,
    toolName: "bash",
    description,
    input: { command },
    requestedAt: 1,
  });
}

export const MIGRATION = toolCall(
  "approval-1",
  "Apply the migration",
  "psql -f 0042.sql",
);

export const MIGRATION_READING =
  "Permission needed: Apply the migration. The full command is on screen. Allow or deny?";

/**
 * The requests the host now holds open: one it did not hold is opened, one it
 * no longer holds is closed.
 */
export function holdRequests(requests: ReadonlyArray<ChatRequest>): void {
  const server = bot();
  const frame = {
    hasBinaryPayload: false,
    epicId: CALL.epicId,
    chatId: server.chatId,
  } as const;
  const onRequestFrame = callbacksOf(server).onRequestFrame;
  const ids = new Set(requests.map(({ id }) => id));
  act(() => {
    for (const id of held) {
      if (ids.has(id)) continue;
      onRequestFrame({ ...frame, kind: "requestClosed", requestId: id });
    }
    for (const request of requests) {
      onRequestFrame({ ...frame, kind: "requestOpened", request });
    }
  });
  held = [...ids];
}

/** A live call on the bot's chat, with `requests` raised and the first being read. */
export async function raise(
  requests: ReadonlyArray<ChatRequest>,
): Promise<void> {
  await dialLive(CALL);
  holdRequests(requests);
  await settle();
}

export async function raiseApproval(
  approval: ChatApprovalState,
): Promise<void> {
  await dialLive(CALL);
  bot().pendingApprovals = [approval];
  publish(bot());
  await settle();
}

/** An interview the bot's turn asks: its block, and the chat's pending entry. */
function askInterview(
  questions: ReadonlyArray<{
    readonly question: string;
    readonly options: ReadonlyArray<string>;
  }>,
): void {
  bot().messages = [
    assistantRow("interview", [
      {
        type: "interview",
        blockId: "interview-1",
        status: "streaming",
        timestamp: 2,
        toolName: "AskUserQuestion",
        title: null,
        description: null,
        questions: questions.map((asked, index) => ({
          questionId: `q${index + 1}`,
          question: asked.question,
          header: null,
          options: asked.options.map((label) => ({
            label,
            description: null,
            preview: null,
          })),
          multiSelect: false,
          allowsCustomAnswer: null,
        })),
        answers: [],
        error: null,
        metadata: null,
        outcome: null,
        draftAnswers: [],
        settlement: null,
        diagnostics: [],
        delivery: null,
        settlementExtensions: {},
      },
    ]),
  ];
  bot().pendingInterviews = [{ blockId: "interview-1", requestedAt: 1 }];
}

export async function raiseInterview(
  questions: Parameters<typeof askInterview>[0],
): Promise<void> {
  await dialLive(CALL);
  askInterview(questions);
  publish(bot());
  await settle();
}

/** Exactly the lines given to the voice so far, in order. */
export function expectSpoken(lines: ReadonlyArray<string>): void {
  expect(appendedTexts()).toEqual(lines);
}
