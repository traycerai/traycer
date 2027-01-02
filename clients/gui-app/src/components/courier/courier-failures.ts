import { ENVIRONMENT_SPEND_LIMIT_CODE } from "@traycer/protocol/host/agent/gui/agent-runtime";
import { segmentSources } from "@/stores/chats/segment-block-ids";
import { segmentKey } from "@/stores/chats/segment-block-ids";
import { createContext } from "react";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import {
  settledNoticeOnRow,
  type SettledNoticeOnRow,
} from "@/components/chat/fallback/settled-notice-on-row";
import { failureWords } from "@/components/chat/segments/error-row-words";
import { isCourierLine } from "@/components/courier/courier-lines";
import {
  courierLocalDay,
  courierRowPlaces,
  courierRowTime,
  waitsOnPerson,
} from "@/components/courier/courier-transcript-projection";
import { knownHarnessId } from "@/lib/chat/sender-display";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import type { ChatMessage, ErrorSegment } from "@/stores/composer/chat-store";

/** One failed turn, with what its row in a list of them needs. */
export interface CourierFailure {
  readonly error: ErrorSegment;
  /** What routing tried before the turn failed, where it tried anything. */
  readonly settled: SettledNoticeOnRow | null;
  /**
   * The turn to recover, where this error is the one its recovery hangs on
   * (`ChatMessage.manualRungAnchorId`), else `null`.
   */
  readonly turnId: string | null;
  /** The turn the error is of, for a report. */
  readonly reportTurnId: string | null;
  readonly harnessId: GuiHarnessId | null;
  readonly at: number;
}

/** What a failure is read from: an assistant row, or what its body is given. */
export interface FailedRow {
  readonly segments: ChatMessage["segments"];
  readonly turnId: string | null;
  readonly manualRungAnchorId: string | null;
  readonly routingSettledNoticeId: string | null;
  readonly provider: string | null;
  readonly endedAt: number;
}

export function courierFailure(
  row: FailedRow,
  error: ErrorSegment,
): CourierFailure {
  const isAnchor = segmentKey(error) === row.manualRungAnchorId;
  return {
    error,
    settled: isAnchor
      ? settledNoticeOnRow(
          row.segments,
          row.routingSettledNoticeId,
          row.manualRungAnchorId,
        )
      : null,
    turnId: isAnchor ? row.turnId : null,
    reportTurnId: row.turnId,
    harnessId: row.provider === null ? null : knownHarnessId(row.provider),
    at: error.hostTimestamp ?? row.endedAt,
  };
}

const runs = new WeakMap<ErrorSegment, ReadonlyArray<CourierFailure>>();

/**
 * The failures an error draws as one, oldest first and itself among them, or
 * `null` for an error that stands alone.
 */
export function courierFailuresOf(
  error: ErrorSegment,
): ReadonlyArray<CourierFailure> | null {
  return runs.get(error) ?? null;
}

/** The rows whose failures `row` draws beside its own. */
const foldedRows = new WeakMap<ChatMessage, ReadonlyArray<ChatMessage>>();

export function rowsFoldedIntoFailure(
  row: ChatMessage,
): ReadonlyArray<ChatMessage> {
  return foldedRows.get(row) ?? [];
}

/** Each run's row by its first row, held while the same rows make the run. */
const heldRuns = new WeakMap<
  ChatMessage,
  { readonly run: ReadonlyArray<ChatMessage>; readonly row: ChatMessage }
>();
/** A row without the failure it opened with, held so it stays the same row. */
const heldRests = new WeakMap<ChatMessage, ChatMessage>();

/**
 * `rows` (projected) with turns that failed one after another, nothing drawn
 * between them, as one failure on the first one's row: the row keeps its place
 * and what the reader opened on it as more turns fail. The other rows are not
 * drawn, or keep what stands after their failure. Only rows `adjacent` says
 * nothing unloaded stands between are joined, and never across a day line.
 */
export function joinFailuresAcrossRows(
  rows: ReadonlyArray<ChatMessage>,
  adjacent: (earlier: ChatMessage, later: ChatMessage) => boolean,
): ReadonlyArray<ChatMessage> {
  const joined: ChatMessage[] = [];
  let run: ChatMessage[] = [];
  let joinedAny = false;
  const closeRun = () => {
    if (run.length > 1) joined.push(rowOf(run));
    else joined.push(...run);
    run = [];
  };
  for (const row of rows) {
    const last = run.at(-1);
    let left: ChatMessage | null = row;
    if (
      last !== undefined &&
      failureAt(row, 0) !== null &&
      sameDay(last, row) &&
      adjacent(last, row)
    ) {
      run.push(row);
      joinedAny = true;
      left = withoutOpeningFailure(row);
      if (left === null) continue;
    }
    closeRun();
    if (failureAt(left, -1) === null) joined.push(left);
    else run = [left];
  }
  closeRun();
  return joinedAny ? joined : rows;
}

/**
 * The error that failed an ended turn, where its row draws that first or last.
 * Any other error stands alone: a send that never became a turn, or a notice
 * beside the failure. In a run it would take the place of the turn to recover.
 */
function failureAt(row: ChatMessage, index: 0 | -1): ErrorSegment | null {
  if (row.role !== "assistant" || row.runState !== null) return null;
  const segment = row.segments
    .filter((part) => segmentKey(part) !== row.routingSettledNoticeId)
    .at(index);
  return segment?.kind === "error" &&
    segmentKey(segment) === row.manualRungAnchorId
    ? segment
    : null;
}

function sameDay(earlier: ChatMessage, later: ChatMessage): boolean {
  return (
    courierLocalDay(courierRowTime(earlier)) ===
    courierLocalDay(courierRowTime(later))
  );
}

/** What `row` draws after the failure it opens with, `null` when nothing. */
function withoutOpeningFailure(row: ChatMessage): ChatMessage | null {
  const held = heldRests.get(row);
  if (held !== undefined) return held;
  const error = failureAt(row, 0);
  const segments = row.segments.filter(
    (part) => part !== error && segmentKey(part) !== row.routingSettledNoticeId,
  );
  if (segments.length === 0) return null;
  const rest = { ...row, segments };
  // They named what the run took.
  delete rest.manualRungAnchorId;
  delete rest.routingSettledNoticeId;
  heldRests.set(row, rest);
  return rest;
}

function rowOf(run: ReadonlyArray<ChatMessage>): ChatMessage {
  const [first, ...others] = run;
  const held = heldRuns.get(first);
  if (
    held?.run.length === run.length &&
    held.run.every((row, index) => row === run[index])
  )
    return held.row;
  const opening = failureAt(first, -1);
  const failures = run.flatMap((row, index) => {
    const error = failureAt(row, index === 0 ? -1 : 0);
    return error === null ? [] : [courierFailure(failedRow(row), error)];
  });
  const row = {
    ...first,
    segments: first.segments.map((segment) => {
      if (segment !== opening) return segment;
      const error = {
        ...opening,
        ...segmentSources(
          segment,
          failures.slice(1).map((f) => f.error),
        ),
      };
      runs.set(error, failures);
      return error;
    }),
  };
  foldedRows.set(row, others);
  heldRuns.set(first, { run, row });
  return row;
}

export function failedRow(row: ChatMessage): FailedRow {
  return {
    segments: row.segments,
    turnId: row.turnId ?? null,
    manualRungAnchorId: row.manualRungAnchorId ?? null,
    routingSettledNoticeId: row.routingSettledNoticeId ?? null,
    provider: row.assistantMeta?.provider ?? null,
    endedAt: row.completedAt ?? courierRowTime(row),
  };
}

const NO_JUDGING: ReadonlySet<string> = new Set();

/**
 * The error a conversation ends on, quiet lines aside, or `null`: nothing the
 * bot or the person said came after it.
 */
export function failureAtEnd(rows: ReadonlyArray<ChatMessage>): string | null {
  // The activity walk keeps pending cards as boundaries. A question or
  // approval still in the dock does not mean the bot recovered.
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index];
    if (isCourierLine(row)) continue;
    if (row.role !== "assistant" || row.stopped !== null) return null;
    const last = row.segments.findLast(
      (part) =>
        segmentKey(part) !== row.routingSettledNoticeId &&
        !isCourierLine(part) &&
        !waitsOnPerson(part, NO_JUDGING),
    );
    if (last !== undefined) return last.kind === "error" ? last.id : null;
  }
  return null;
}

/** Whether the newest row of the transcript is among the loaded `messages`. */
export function holdsTranscriptEnd(
  messages: ReadonlyArray<ChatMessage>,
  transcriptWindow: TranscriptWindow | null,
): boolean {
  if (transcriptWindow === null) return true;
  const last = messages.at(-1);
  if (last === undefined) return false;
  // A live row has no place yet: it stands after every row that has one.
  const place = courierRowPlaces(transcriptWindow).ordinalOf(last.id);
  return place === undefined || place >= transcriptWindow.rowCount - 1;
}

/** The id of the error the conversation below ends on (`failureAtEnd`). */
export const FailureAtEndContext = createContext<string | null>(null);

/** One reason turns failed for, as a run's line names it. */
export interface FailureReason {
  readonly text: string;
  /** A turn that broke, where any other was only refused or held up. */
  readonly broke: boolean;
}

export interface FailureRunWords {
  readonly title: string;
  /** Each reason, when they differ: what broke first, then by first seen. */
  readonly reasons: ReadonlyArray<FailureReason>;
  readonly broke: boolean;
}

/** "Rate limit reached 8 times", or "4 replies failed" and for what reasons. */
export function failureRunWords(
  failures: ReadonlyArray<CourierFailure>,
): FailureRunWords {
  let spendingLimit: string | null = null;
  const counts = new Map<string, { count: number; broke: boolean }>();
  for (const { error } of failures) {
    if (error.code === ENVIRONMENT_SPEND_LIMIT_CODE) {
      // Use the latest contacts once. A count here would qualify what the Admins can do.
      spendingLimit = error.message;
      continue;
    }
    const { title: sentence, broke } = failureWords(error);
    const title = sentence.replace(/\.$/, "");
    const counted = counts.get(title);
    if (counted === undefined) counts.set(title, { count: 1, broke });
    else counted.count += 1;
  }
  const reasons = [...counts].map(([title, { count, broke }]) => ({
    text: count === 1 ? title : `${title} ${String(count)} times`,
    broke,
  }));
  if (spendingLimit !== null)
    reasons.push({ text: spendingLimit, broke: false });
  const broke = reasons.some((reason) => reason.broke);
  if (reasons.length === 1)
    return { title: reasons[0].text, reasons: [], broke };
  return {
    title: `${String(failures.length)} replies failed`,
    reasons: [
      ...reasons.filter((reason) => reason.broke),
      ...reasons.filter((reason) => !reason.broke),
    ],
    broke,
  };
}

/** "routing tried 5 other accounts", or `null` where it switched to none. */
export function accountsTriedText(settled: SettledNoticeOnRow): string | null {
  const accounts = new Set(
    settled.notice.receipt.steps
      .filter(({ kind }) => kind === "switch")
      .map(({ providerLabel, profileLabel }) =>
        [providerLabel, profileLabel].join("\n"),
      ),
  ).size;
  if (accounts === 0) return null;
  return `routing tried ${String(accounts)} other ${accounts === 1 ? "account" : "accounts"}`;
}
