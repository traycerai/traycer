import { it, expect } from "vitest";
import { renderHook } from "@testing-library/react";
import {
  buildRowSkeleton,
  transcriptPreviewProjection,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import { focusedRowClasses } from "@traycer/protocol/persistence/chat-transcript/focused-classes";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { RowFoldStore } from "@traycer/protocol/persistence/chat-transcript/__tests__/support/row-fold-store";
import {
  approval,
  artifactOperation,
  ARTIFACT_STAMP,
  subagent,
  errorBlock,
  planBlock,
  commandBlock,
  fileChange,
  interview,
} from "@traycer/protocol/persistence/chat-transcript/__tests__/support/focused-records";
import { contentBlockSchema } from "@traycer/protocol/persistence/epic/content-blocks";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { courierRowView } from "@/components/chat/use-chat-drawing";
import { NO_WORKER_SKILL_CHANGES } from "@/components/chat/worker-skill-changes";
import { runningActiveTurn } from "@/stores/chats/__tests__/held-records-host-fixture";
import { windowOf } from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import {
  transcriptListRows,
  transcriptRowsForView,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";
import { BOTS_VIEW_RULE_VERSION } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  useRenderedMessages,
  type RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";
import { NO_EXCHANGE_PEERS } from "../courier-bot-exchanges";
import { createCourierOmittedRowMemory } from "../courier-omitted-row-memory";
import {
  foldOutsideActivity,
  type FoldedOutsideRows,
} from "../courier-outside-folds";
import { outsideTurnEvents } from "../outside-events";
import { projectActivityTranscript } from "../courier-transcript-projection";
import {
  call,
  outsideRow,
  ownerRow,
  priya,
  reply,
  post,
  posted,
  words,
  turn,
  type ContentBlock,
  type UserRow,
  type Run,
  renderedInput,
  DISPLAY,
} from "./courier-outside-folds-support";
import {
  event,
  steer,
  alert,
  requestRow,
} from "./courier-webhook-folds-support";

const midnight = new Date(2026, 11, 12).getTime();

function generate(seed: number) {
  let state = seed;
  const pick = (n: number) => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return Math.floor((state * n) / 4294967296);
  };
  const store = new RowFoldStore("chat");

  let activeTurn: Run["activeTurn"] = null;
  const turns = 1 + pick(3);
  let time = midnight - pick(12000);
  for (let t = 0; t < turns; t++) {
    const id = `t${t}`;
    const first = `m${t}`;
    const end =
      t === turns - 1 && pick(4) === 0
        ? "active"
        : pick(8) === 0
          ? "turn.stopped"
          : "turn.completed";
    const ask = outsideRow({ ...priya(first, time), ended: end !== "active" });
    const mode = pick(8);
    const start: UserRow =
      mode === 0
        ? ownerRow(first, time)
        : mode === 1
          ? { ...ask, providerHistory: "excluded" }
          : mode === 2
            ? requestRow(alert(first, time, "Alert"))
            : ask;
    const target = mode < 2 ? null : first;
    time += 1 + pick(3000);
    const startedAt = time;
    const begun = event("turn.started", id, first, time);
    const late = seed % 5 === 0 && mode > 2 && end !== "active";
    store.apply({
      upserts: [
        late
          ? outsideRow({ ...priya(first, ask.timestamp), ended: false })
          : start,
      ],
      events: [begun],
      activeTurnId: id,
      removes: [],
    });
    const blocks: ContentBlock[] = [];
    const additions: Message[] = [];
    const length = (seed + t) % 11 === 0 ? 0 : 1 + pick(5);
    for (let i = 0; i < length; i++) {
      const blockId = `${pick(3) === 0 ? "reuse" : id}-${i}`;
      time += 1 + pick(1500);
      const at = time;
      const stamp = pick(2) ? target : null;
      const base = { blockId, timestamp: at };
      switch (pick(26)) {
        case 0:
        case 1:
          blocks.push(words(blockId, at, null));
          break;
        case 2:
          blocks.push(words(blockId, at, target));
          break;
        case 3:
          blocks.push({
            type: "reasoning",
            ...base,
            startedAt: at,
            status: "completed",
            content: "thinking",
          });
          break;
        case 4:
          blocks.push(call(blockId, at));
          break;
        case 5:
          blocks.push(
            contentBlockSchema.parse({
              ...call(blockId, at),
              artifact: ARTIFACT_STAMP,
            }),
          );
          break;
        case 6: {
          const held = posted(blockId, at, stamp);
          if (!held.connectorPost) throw new Error("no stamp");
          blocks.push({
            ...held,
            connectorPost: {
              ...held.connectorPost,
              place: {
                ...held.connectorPost.place,
                id: "C-support",
                name: "#support",
              },
            },
          });
          break;
        }
        case 7:
        case 8:
          blocks.push(posted(blockId, at, stamp));
          break;
        case 9:
          blocks.push(
            post(blockId, at, stamp, {
              status: "checking",
              cause: null,
              dismissed: false,
            }),
          );
          break;
        case 10:
          blocks.push(
            post(blockId, at, stamp, {
              status: "failed",
              cause: "no_answer",
              dismissed: pick(2) === 0,
            }),
          );
          break;
        case 11:
          blocks.push({ ...reply(blockId, at, stamp), reading: "skippable" });
          break;
        case 12:
          blocks.push({ ...reply(blockId, at, stamp), reading: "must_read" });
          break;
        case 13:
          blocks.push(reply(blockId, at, stamp));
          break;
        case 14:
          blocks.push(contentBlockSchema.parse(approval(base)));
          break;
        case 15:
          blocks.push(contentBlockSchema.parse(planBlock(base)));
          break;
        case 16:
          blocks.push(contentBlockSchema.parse(errorBlock(base)));
          break;
        case 17:
          blocks.push(
            contentBlockSchema.parse(
              interview({ ...base, status: i % 2 ? "streaming" : "completed" }),
            ),
          );
          break;
        case 18:
          blocks.push(contentBlockSchema.parse(artifactOperation(base)));
          break;
        case 19:
          blocks.push(contentBlockSchema.parse(commandBlock(base)));
          break;
        case 20:
          blocks.push(contentBlockSchema.parse(fileChange(base)));
          break;
        case 21:
          blocks.push({
            type: "todo",
            ...base,
            status: "completed",
            items: [],
          });
          break;
        case 22:
          blocks.push({
            type: "compaction",
            ...base,
            status: "completed",
            trigger: "auto",
            preTokens: 1,
            postTokens: 1,
            durationMs: 10,
            summary: null,
            error: null,
            notApplied: false,
          });
          break;
        case 23:
          blocks.push({
            type: "autonomous_resume",
            ...base,
            status: "completed",
            deliveryPlacement: null,
            triggers: [],
          });
          break;
        default: {
          const parent = pick(2) === 0;
          if (parent) blocks.push(contentBlockSchema.parse(subagent(base)));
          if (!parent || pick(2) === 0) {
            const s = `${id}-s${i}`;
            additions.push(
              pick(2) ? ownerRow(s, ++time) : outsideRow(priya(s, ++time)),
            );
            blocks.push(steer(s, time));
          }
          const childId = blockId + "-child";
          const child = pick(2)
            ? posted(childId, ++time, stamp)
            : words(childId, ++time, null);
          blocks.push(parent ? { ...child, parentBlockId: blockId } : child);
        }
      }
    }
    additions.unshift({ ...turn(id, startedAt, blocks), timestamp: ++time });
    const done = end === "active" ? [] : [event(end, id, null, ++time)];
    if (end === "active")
      activeTurn = {
        ...runningActiveTurn(),
        turnId: id,
        startedAt,
        updatedAt: time,
        userMessageId: first,
      };
    store.apply({
      upserts: additions,
      events: done,
      activeTurnId: activeTurn?.turnId ?? null,
      removes: [],
    });
    if (late)
      store.apply({
        upserts: [start],
        events: [],
        activeTurnId: null,
        removes: [],
      });
    time += 1000;
  }
  return { store, activeTurn };
}

// The index has one identity per source row. The list can split its body
// into several parts and can split those again around a control.
function sourceId(row: TranscriptListRow): string {
  if (row.kind === "hydrated") return row.model.id;
  if (row.kind === "placeholder") return row.entry?.rowId ?? row.key;
  return row.key;
}

function summary(result: FoldedOutsideRows) {
  return {
    rows: [...new Set(result.rows.map(sourceId))],
    lines: [...result.lines.values()].map(({ conversations, ...line }) => ({
      ...line,
      members: [
        ...new Set(
          conversations.flatMap((group) =>
            group.parts.map((part) => sourceId(part.row)),
          ),
        ),
      ].sort(),
      deliveries: conversations
        .flatMap((group) =>
          group.parts.flatMap((part) =>
            part.post || part.arrival
              ? [
                  JSON.stringify([
                    sourceId(part.row),
                    group.id,
                    part.post,
                    part.arrival,
                  ]),
                ]
              : [],
          ),
        )
        .sort(),
    })),
  };
}

function compare(
  skeleton: readonly RowSkeletonEntry[],
  rendered: readonly ChatMessage[],
  focused: boolean,
  seed: number,
) {
  const drawn = focused
    ? projectActivityTranscript({
        messages: rendered,
        exchangePeers: NO_EXCHANGE_PEERS,
        judgingApprovalIds: new Set(),
      })
    : rendered;
  const loaded = transcriptListRows({
    window: null,
    rendered: drawn,
    projected: rendered,
    oldHistory: null,
    splitLongTurns: true,
  }).map((row) =>
    row.kind === "fold"
      ? row
      : {
          ...row,
          ordinal: skeleton.findIndex((entry) => entry.rowId === sourceId(row)),
        },
  );
  const transcript = {
    ...windowOf({
      rowCount: skeleton.length,
      skeleton,
      skeletonComplete: true,
      invalidated: false,
      spans: [],
    }),
    focused: focused ? { ruleVersion: BOTS_VIEW_RULE_VERSION } : null,
  };
  const view = focused
    ? courierRowView({
        messages: [],
        drawn: [],
        cut: null,
        transcript,
        tailStart: skeleton.length,
        fetchStart: skeleton.length,
        saved: null,
        exchangePeers: NO_EXCHANGE_PEERS,
        workerChanges: NO_WORKER_SKILL_CHANGES,
        omittedRowMemory: createCourierOmittedRowMemory(),
      })
    : null;
  const cold = transcriptListRows({
    window: transcript,
    rendered: [],
    projected: [],
    oldHistory: null,
    splitLongTurns: true,
  });
  // ChatMessages holds only mixed ordinals for a closed activity line.
  const placeholders = transcriptRowsForView(
    cold,
    view,
  ).flatMap<TranscriptListRow>((r) =>
    r.kind === "placeholder" && r.entry?.outside?.kind === "mixed"
      ? loaded.filter((l) => l.ordinal === r.ordinal)
      : [r],
  );
  const opened = new Set<string>();
  const indexed = summary(
    foldOutsideActivity({
      rows: placeholders,
      turnEvents: new Map(),
      skeleton,
      opened,
    }),
  );
  const hydrated = summary(
    foldOutsideActivity({
      rows: loaded,
      turnEvents: outsideTurnEvents(rendered),
      skeleton,
      opened,
    }),
  );
  expect(indexed, `seed=${seed} focused=${focused}`).toEqual(hydrated);
}

it.each([10000, 10500, 11000, 11500, 24000])(
  "preserves activity through appends and hydration from seed %i",
  (first) => {
    const hook = renderHook(
      (input: RenderedMessagesInput) => useRenderedMessages(input, DISPLAY),
      { initialProps: renderedInput([], { events: [], activeTurn: null }) },
    );
    for (let seed = first; seed < first + 500; seed++) {
      const { store, activeTurn } = generate(seed);
      const input = store.projectionInput();
      const { messages, events } = input;
      const skeleton = buildRowSkeleton(
        input,
        transcriptPreviewProjection,
        null,
      );
      const incremental = store.skeletonSorted();
      expect(store.declines, `seed=${seed}`).toEqual([]);
      expect(incremental, `seed=${seed}`).toEqual(skeleton);
      hook.rerender(renderedInput(messages, { events, activeTurn }));
      const { classes } = focusedRowClasses(
        projectTranscriptRows(input),
        messages,
        events,
        null,
      );
      compare(skeleton, hook.result.current, false, seed);
      compare(
        skeleton.map((entry, i) => ({ ...entry, focusedClass: classes[i] })),
        hook.result.current,
        true,
        seed,
      );
    }
  },
);
