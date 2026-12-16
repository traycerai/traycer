import { describe, expect, it } from "vitest";
import type {
  OpenChatEvent,
  OpenMessage,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";
import type {
  OpenChatRangeResponse,
  TranscriptOmittedRecord,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { validateRangeAnswer } from "@/stores/chats/range-answer-validation";
import type { RangeDeclaration } from "@/stores/chats/range-record-cache";
import {
  LINE,
  declarationOf,
  heldCopy,
  servedWhole,
  turnEvent,
  turnMessage,
} from "./range-record-fixtures";

type TranscriptRecord = OpenMessage | OpenChatEvent;

const MESSAGES = ["m-0", "m-1", "m-2", "m-3"].map((id) =>
  turnMessage(id, `body of ${id}`),
);
const EVENTS = ["e-0", "e-1", "e-2"].map((id) => turnEvent(id, "m-0"));

/** The complete answer, each record at a tag of its own. */
const WHOLE: OpenChatRangeResponse = {
  ...servedWhole({
    requestId: "read",
    messages: MESSAGES,
    events: EVENTS,
    tag: "unused",
  }),
  recordTags: {
    messages: Object.fromEntries(
      MESSAGES.map(({ messageId }) => [messageId, `tag-${messageId}`]),
    ),
    events: Object.fromEntries(
      EVENTS.map(({ eventId }) => [eventId, `tag-${eventId}`]),
    ),
  },
};

function idOf(record: TranscriptRecord): string {
  return "eventId" in record ? record.eventId : record.messageId;
}

/**
 * What a conforming host sends for `WHOLE` to a request that declared
 * `declared`: each declared record left out and named at its index in the
 * complete array, the kinds interleaved in `omitted`.
 */
function omit(declared: ReadonlySet<TranscriptRecord>): OpenChatRangeResponse {
  const left = (
    records: readonly TranscriptRecord[],
    kind: "message" | "event",
  ) =>
    records.flatMap((record, index): TranscriptOmittedRecord[] =>
      declared.has(record)
        ? [{ kind, id: idOf(record), tag: `tag-${idOf(record)}`, index }]
        : [],
    );
  const messages = left(MESSAGES, "message");
  const events = left(EVENTS, "event");
  const omitted = Array.from(
    { length: Math.max(messages.length, events.length) },
    (_, at) => [messages.at(at), events.at(at)],
  )
    .flat()
    .flatMap((entry) => (entry === undefined ? [] : [entry]));
  const untag = (tags: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(tags).filter(
        ([id]) => ![...declared].some((record) => idOf(record) === id),
      ),
    );
  return {
    ...WHOLE,
    messages: MESSAGES.filter((record) => !declared.has(record)),
    events: EVENTS.filter((record) => !declared.has(record)),
    recordTags: {
      messages: untag(WHOLE.recordTags?.messages ?? {}),
      events: untag(WHOLE.recordTags?.events ?? {}),
    },
    ...(omitted.length > 0 ? { omitted } : {}),
  };
}

function declaring(declared: readonly TranscriptRecord[]): RangeDeclaration {
  return declarationOf(
    declared.map((record) => heldCopy(record, `tag-${idOf(record)}`)),
    LINE,
  );
}

const EVERY_SUBSET = Array.from({ length: 2 ** 7 }, (_, mask) =>
  [...MESSAGES, ...EVENTS].filter((_record, bit) => (mask >> bit) & 1),
);

describe("validateRangeAnswer", () => {
  it("rebuilds the complete answer from every subset a request can declare, restoring the declared objects", () => {
    for (const declared of EVERY_SUBSET) {
      const complete = validateRangeAnswer(
        omit(new Set(declared)),
        declaring(declared),
        LINE,
      );
      expect(complete).toEqual(WHOLE);
      for (const record of declared)
        expect([
          ...(complete?.messages ?? []),
          ...(complete?.events ?? []),
        ]).toContain(record);
    }
  });

  it("returns an answer with nothing left out as it came, on either line", () => {
    const { recordTags: _tags, ...below } = WHOLE;
    expect(validateRangeAnswer(below, null, null)).toBe(below);
    expect(validateRangeAnswer(WHOLE, null, LINE)).toBe(WHOLE);
  });

  const [first, second] = MESSAGES;
  const valid = omit(new Set([first]));
  const declared = declaring([first]);
  const omission: TranscriptOmittedRecord = {
    kind: "message",
    id: "m-0",
    tag: "tag-m-0",
    index: 0,
  };

  it.each<{
    readonly rule: string;
    readonly range: OpenChatRangeResponse;
    readonly declaration: RangeDeclaration | null;
    readonly line: number | null;
  }>([
    {
      rule: "an omission below 1.60",
      range: { ...valid, recordTags: undefined },
      declaration: declared,
      line: null,
    },
    {
      rule: "record tags below 1.60",
      range: WHOLE,
      declaration: null,
      line: null,
    },
    {
      rule: "an empty omission list below 1.60",
      range: { ...WHOLE, recordTags: undefined, omitted: [] },
      declaration: null,
      line: null,
    },
    {
      rule: "an omission when the request declared nothing",
      range: valid,
      declaration: null,
      line: LINE,
    },
    {
      rule: "an omission declared on another line",
      range: valid,
      declaration: { ...declared, line: LINE + 1 },
      line: LINE,
    },
    {
      rule: "an omission at a tag other than the declared one",
      range: { ...valid, omitted: [{ ...omission, tag: "tag-other" }] },
      declaration: declared,
      line: LINE,
    },
    {
      rule: "an omission of a record the request did not declare",
      range: omit(new Set([second])),
      declaration: declared,
      line: LINE,
    },
    {
      rule: "an omission of a record also served whole",
      range: { ...valid, messages: [first, ...valid.messages] },
      declaration: declared,
      line: LINE,
    },
    {
      rule: "an omission of a record also tagged whole",
      range: {
        ...valid,
        recordTags: {
          messages: { ...valid.recordTags?.messages, "m-0": "tag-m-0" },
          events: { ...valid.recordTags?.events },
        },
      },
      declaration: declared,
      line: LINE,
    },
    {
      rule: "the same omission twice",
      range: { ...valid, omitted: [omission, { ...omission, index: 1 }] },
      declaration: declared,
      line: LINE,
    },
    {
      rule: "a message served twice",
      range: { ...WHOLE, messages: [...MESSAGES, first] },
      declaration: null,
      line: LINE,
    },
    {
      rule: "an event served twice",
      range: { ...WHOLE, events: [...EVENTS, EVENTS[0]] },
      declaration: null,
      line: LINE,
    },
    {
      rule: "omissions out of order",
      range: omitOutOfOrder(),
      declaration: declaring(MESSAGES.slice(0, 2)),
      line: LINE,
    },
    {
      rule: "an omission past the complete array",
      range: { ...valid, omitted: [{ ...omission, index: MESSAGES.length }] },
      declaration: declared,
      line: LINE,
    },
  ])(
    "takes $rule as no conforming host's answer",
    ({ range, declaration, line }) => {
      expect(validateRangeAnswer(range, declaration, line)).toBeNull();
    },
  );
});

function omitOutOfOrder(): OpenChatRangeResponse {
  const answer = omit(new Set(MESSAGES.slice(0, 2)));
  return { ...answer, omitted: [...(answer.omitted ?? [])].reverse() };
}
