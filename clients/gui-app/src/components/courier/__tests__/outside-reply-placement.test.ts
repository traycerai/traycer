import { describe, expect, it } from "vitest";
import {
  buildRowSkeleton,
  transcriptPreviewProjection,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import { foldOutsideActivity } from "../courier-outside-folds";
import { outsideTurnEvents } from "../outside-events";
import { loadedUnreadKey } from "../unread-reply";
import { event } from "./courier-webhook-folds-support";
import {
  asListed,
  call,
  DAY_ONE,
  drawRun,
  marksSince,
  outsideRow,
  ownerRow,
  posted,
  priya,
  reply,
  turn,
} from "./courier-outside-folds-support";

function fixture(
  focused: boolean,
  separate: boolean,
  first: boolean,
  later: boolean,
) {
  const b = priya("B", DAY_ONE + 2);
  const at = DAY_ONE + 4;
  const sent = posted("sent", at + (first ? 1 : 0), "A");
  const mine = {
    ...reply("mine", at + (first ? 0 : 1), "B"),
    reading: "skippable" as const,
  };
  const messages = [
    outsideRow(priya("A", DAY_ONE)),
    ...(separate ? [ownerRow("between", DAY_ONE + 1)] : []),
    outsideRow({
      ...b,
      place: { ...b.place, id: "C-alerts", name: "#sentry-alerts" },
    }),
    ...(later ? [ownerRow("after", DAY_ONE + 3)] : []),
    turn("both", at, [
      ...(first ? [mine, sent] : [sent, mine]),
      ...(!focused ? [{ ...call("read", at + 2), toolName: "Read" }] : []),
    ]),
  ];
  return { at, sent, messages };
}

describe.each([true, false])(
  "personal reply placement (focused: %s)",
  (focused) => {
    it.each([
      { separate: true, first: false, later: false },
      { separate: true, first: false, later: true },
      { separate: true, first: true, later: false },
      { separate: false, first: false, later: false },
      { separate: false, first: true, later: false },
    ])(
      "keeps a skippable reply with its own question (separate lines: $separate, personal first: $first, later: $later)",
      ({ separate, first, later }) => {
        const { at, sent, messages } = fixture(focused, separate, first, later);
        const events = [
          event("turn.started", "both", "B", at),
          event("turn.completed", "both", null, at + 2),
        ];
        const skeleton = buildRowSkeleton(
          { chatId: "chat", messages, events, activeTurnId: null },
          transcriptPreviewProjection,
          null,
        );
        expect(skeleton.at(-1)?.outside?.kind).toBe("mixed");
        // Earlier computers indexed only the post, omitting the personal send.
        const oldIndex = buildRowSkeleton(
          {
            chatId: "chat",
            messages: [...messages.slice(0, -1), turn("both", at, [sent])],
            events,
            activeTurnId: null,
          },
          transcriptPreviewProjection,
          null,
        );
        expect(oldIndex.at(-1)?.outside?.kind).toBe("work");
        const cold = foldOutsideActivity({
          rows: oldIndex.map((entry, ordinal) => ({
            kind: "placeholder",
            key: entry.rowId,
            ordinal,
            entry,
            provenance: "index",
          })),
          focused,
          skeleton: oldIndex,
          opened: new Set(),
          turnEvents: new Map(),
        });
        const { listed, rendered } = drawRun(
          messages,
          { events, activeTurn: null },
          [],
          asListed,
        );
        const source = focused
          ? listed
          : transcriptListRows({
              window: null,
              rendered,
              projected: rendered,
              splitLongTurns: true,
              oldHistory: null,
            });
        const rows = source.map((row) =>
          row.kind === "hydrated"
            ? {
                ...row,
                ordinal: skeleton.findIndex(
                  (entry) => entry.rowId === row.model.id,
                ),
              }
            : row,
        );
        for (const index of [[], skeleton, oldIndex]) {
          const result = foldOutsideActivity({
            rows,
            focused,
            skeleton: index,
            opened: new Set(),
            turnEvents: outsideTurnEvents(rendered),
          });
          if (index === oldIndex) {
            const headings = (fold: typeof result) =>
              Array.from(fold.lines.values(), ({ id, name, counts }) => [
                id,
                name,
                counts,
              ]);
            expect(headings(result)).toEqual(headings(cold));
          }
          const a = result.targets.get("A");
          const bTarget = result.targets.get("B");
          if (!a || !bTarget) throw new Error("Missing questions");
          expect(a.line !== bTarget.line).toBe(separate);
          expect(result.targets.get("sent")).toMatchObject({
            line: a.line,
            conversation: a.conversation,
          });
          if (!focused)
            expect(result.targets.get("read")).toMatchObject({
              line: a.line,
              conversation: a.conversation,
            });
          expect(result.targets.get("mine")).toMatchObject({
            line: bTarget.line,
            conversation: bTarget.conversation,
          });
          expect(
            [...result.lines.values()].map((line) => line.answered),
          ).toEqual(separate ? [1, 0] : [1]);
          expect(
            loadedUnreadKey(
              "assistant:both",
              "mine",
              result.rows,
              result.closedOver,
            ),
          ).toBe(bTarget.line);
          if (focused)
            expect(marksSince(result.rows, at - 1).unreadFrom).toBe(
              bTarget.line,
            );
        }
      },
    );
  },
);
