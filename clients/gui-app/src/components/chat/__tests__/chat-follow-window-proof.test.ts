import { event } from "@/components/courier/__tests__/courier-webhook-folds-support";
import { renderedTailIsCurrent } from "../chat-rendered-tail-proof";
import { foldOutsideActivity } from "@/components/courier/courier-outside-folds";
import {
  posted,
  renderRows,
  reply,
  turn,
  outsideRow,
  ownerRow,
  priya,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import {
  model,
  windowOf,
  span,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { buildRowSkeleton } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import {
  OLD_HISTORY_FOLD_KEY,
  type TranscriptListRow,
  omitsReactionPlaceholder,
  transcriptListRows,
} from "@/stores/chats/transcript-list-rows";
import {
  applyIndexChange,
  applyRangeResponse,
  applySkeletonChunk,
  applyWindowedSnapshot,
  emptyTranscriptWindow,
  hydratedRecords,
  hydratedRowContext,
  planTranscriptHydration,
  withholdOvertakenUnavailableProof,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import {
  currentFoldedOrdinal,
  currentRestoreDestination,
  currentFollowIndexGapCanBeOmitted,
  currentWindowCanProveRow,
  currentWindowCanProveUnavailable,
} from "../chat-follow-window-proof";
import { isTranscriptListRowUnchanged } from "../chat-stable-rows";

const readerEntry: RowSkeletonEntry = {
  rowId: "reader",
  createdAt: 1,
  role: "assistant",
  byteLength: 10,
  bodyDigest: "a",
};
const user: OpenMessage = {
  role: "user",
  messageId: "user-1",
  sender: { type: "user", userId: "me" },
  message: {
    kind: "user",
    content: { type: "doc", content: [] },
    browserAnnotations: [],
  },
  timestamp: 1,
  sessionAnchor: null,
};
const assistant: OpenMessage = {
  role: "assistant",
  messageId: "message-1",
  turnId: "turn-1",
  timestamp: 2,
  startedAt: 2,
  sender: {
    type: "agent",
    harnessId: "codex",
    agentId: "codex",
    displayName: "Codex",
    reply: { expectsReply: false },
    inReplyTo: null,
  },
  blocks: [],
  usage: null,
  reasoningEffort: null,
  serviceTier: null,
  envCredentialVar: null,
  imageResolutions: [],
};

function freshWindow(): TranscriptWindow {
  return {
    ...emptyTranscriptWindow(),
    epoch: 2,
    rowCount: 1,
    skeleton: [readerEntry],
    skeletonComplete: true,
    skeletonStreamCoveredThrough: 1,
    indexRevisionRebuilding: false,
    spans: [
      {
        fromOrdinal: 0,
        rowIds: ["reader"],
        rowContext: {},
        messageIds: [],
        eventIds: [],
        contextBytes: 0,
      },
    ],
  };
}

describe("current follow window proof", () => {
  const row = { key: "reader", ordinal: 0, model: { id: "reader" } };
  const tailEntry = {
    ...readerEntry,
    rowId: "assistant:turn-1",
    createdAt: 2,
  };
  const tailRange = {
    requestId: "tail",
    epoch: 2,
    fromOrdinal: 1,
    rowIds: [tailEntry.rowId],
    messages: [assistant],
    events: [],
    rowContext: {},
    reachedStart: false,
    reachedEnd: true,
  };

  function pendingIndexedTail(): TranscriptWindow {
    return applyIndexChange(freshWindow(), {
      activeTurnId: null,
      epoch: 2,
      rowCount: 2,
      indexRevision: 1,
      changes: [{ type: "appended", entries: [tailEntry] }],
    });
  }

  function declareTailUnavailable(window: TranscriptWindow): TranscriptWindow {
    return applyRangeResponse(
      window,
      { ...tailRange, messages: [], incompleteRowIds: [tailEntry.rowId] },
      null,
      null,
    );
  }

  it("requires the current complete stream and a fresh served row", () => {
    const window = freshWindow();
    expect(currentWindowCanProveRow(window, window, row)).toBe(true);
    expect(currentWindowCanProveRow(window, { ...window }, row)).toBe(false);
    expect(currentWindowCanProveRow(window, { ...window, epoch: 3 }, row)).toBe(
      false,
    );
    const incomplete = { ...window, skeletonStreamCoveredThrough: 0 };
    expect(currentWindowCanProveRow(incomplete, incomplete, row)).toBe(false);
    const stale = { ...window, spans: [], staleSpans: window.spans };
    expect(currentWindowCanProveRow(stale, stale, row)).toBe(false);
  });

  it("accepts a fresh range after a completed bootstrap without a concrete revision", () => {
    const opening = applyWindowedSnapshot(
      emptyTranscriptWindow(),
      {
        epoch: 2,
        rowCount: 1,
        indexRevision: null,
        tail: {
          fromOrdinal: 0,
          rowIds: [readerEntry.rowId],
          messages: [{ ...user, messageId: readerEntry.rowId }],
          events: [],
        },
      },
      null,
      null,
    );
    expect(currentWindowCanProveRow(opening, opening, row)).toBe(false);
    const completed = applySkeletonChunk(opening, {
      epoch: 2,
      fromOrdinal: 0,
      entries: [{ ...readerEntry, role: "user" }],
      isFinal: true,
    });
    expect(currentWindowCanProveRow(completed, completed, row)).toBe(false);
    const reader = { ...user, messageId: readerEntry.rowId };
    const window = applyRangeResponse(
      completed,
      {
        ...tailRange,
        fromOrdinal: 0,
        rowIds: [reader.messageId],
        messages: [reader],
        reachedStart: true,
      },
      null,
      null,
    );
    expect(window.indexRevisionRebuilding).toBe(true);
    expect(currentWindowCanProveRow(window, window, row)).toBe(true);
    const incomplete = { ...window, skeletonStreamCoveredThrough: 0 };
    expect(currentWindowCanProveRow(incomplete, incomplete, row)).toBe(false);
  });

  it.each([
    { digestChanged: false, duringRestream: "none", needsRange: false },
    { digestChanged: true, duringRestream: "none", needsRange: true },
    { digestChanged: true, duringRestream: "fresh range", needsRange: false },
    { digestChanged: true, duringRestream: "restart", needsRange: true },
  ])(
    "checks a retained body against the completed skeleton: digest changed=$digestChanged, $duringRestream",
    ({ digestChanged, duringRestream, needsRange }) => {
      const reader = { ...user, messageId: row.key };
      const last: OpenMessage = {
        ...assistant,
        startedAt: null,
        blocks: [
          {
            type: "text",
            blockId: "text",
            status: "completed",
            timestamp: 2,
            text: "inline neighbor",
            providerNotice: null,
          },
        ],
      };
      const inline: OpenMessage = { ...last, startedAt: 2 };
      const lastRow = {
        key: tailEntry.rowId,
        ordinal: 1,
        model: { id: tailEntry.rowId },
      };
      const updatedReader: OpenMessage = digestChanged
        ? {
            ...reader,
            message: {
              ...reader.message,
              content: {
                type: "doc",
                content: [
                  {
                    type: "paragraph",
                    content: [{ type: "text", text: "edited body" }],
                  },
                ],
              },
            },
          }
        : reader;
      const skeleton = (first: OpenMessage, second: OpenMessage) =>
        buildRowSkeleton(
          {
            chatId: "chat",
            activeTurnId: null,
            messages: [first, second],
            events: [],
          },
          () => "",
          null,
        );
      const revision = { epoch: 2, rowCount: 2, indexRevision: null };
      const chunk = { epoch: revision.epoch, fromOrdinal: 0, isFinal: true };
      const indexed = applySkeletonChunk(
        applyWindowedSnapshot(
          emptyTranscriptWindow(),
          {
            ...revision,
            tail: {
              fromOrdinal: 0,
              rowIds: [reader.messageId, lastRow.key],
              messages: [reader, last],
              events: [],
              rowContext: { [lastRow.key]: { legacyRowAnchorAt: 1 } },
            },
          },
          null,
          null,
        ),
        { ...chunk, entries: [...skeleton(reader, last)] },
      );
      const seated = applyRangeResponse(
        indexed,
        {
          ...tailRange,
          fromOrdinal: 0,
          rowIds: [reader.messageId, lastRow.key],
          messages: [reader, last],
          rowContext: { [lastRow.key]: { legacyRowAnchorAt: 1 } },
          reachedStart: true,
        },
        null,
        null,
      );
      expect(currentWindowCanProveRow(seated, seated, row)).toBe(true);
      expect(hydratedRowContext(seated)[lastRow.key]).toEqual({
        legacyRowAnchorAt: 1,
      });

      const boundary = (window: TranscriptWindow) =>
        applyWindowedSnapshot(
          window,
          {
            ...revision,
            tail: {
              fromOrdinal: 1,
              rowIds: [lastRow.key],
              messages: [inline],
              events: [],
            },
          },
          null,
          null,
        );
      const serveReader = (window: TranscriptWindow) =>
        applyRangeResponse(
          window,
          {
            requestId: "reader",
            epoch: revision.epoch,
            fromOrdinal: 0,
            rowIds: [reader.messageId],
            messages: [updatedReader],
            events: [],
            rowContext: {},
            reachedStart: true,
            reachedEnd: false,
          },
          null,
          null,
        );

      const rebuilding = boundary(seated);
      expect(currentWindowCanProveRow(rebuilding, rebuilding, row)).toBe(false);
      // These seats overlap, so the two rows share a span during the rebuild.
      expect(rebuilding.spans.map((span) => span.rowIds)).toEqual([
        [reader.messageId, lastRow.key],
      ]);

      const entries = skeleton(updatedReader, inline);
      let inProgress = applySkeletonChunk(rebuilding, {
        ...chunk,
        isFinal: false,
        entries: entries.slice(0, 1),
      });
      if (duringRestream === "fresh range") {
        inProgress = serveReader(inProgress);
      }
      if (duringRestream === "restart") {
        inProgress = applySkeletonChunk(boundary(inProgress), {
          ...chunk,
          isFinal: false,
          entries: entries.slice(0, 1),
        });
      }
      const assembled = applySkeletonChunk(inProgress, {
        ...chunk,
        fromOrdinal: 1,
        entries: entries.slice(1),
      });

      // The changed inline tail was seated before the digest was known.
      // Its body and omitted context survive the split while proof waits.
      expect(hydratedRowContext(assembled)[lastRow.key]).toBeUndefined();
      expect(
        hydratedRecords(assembled).messages.find(
          (message) => message.messageId === inline.messageId,
        ),
      ).toBe(inline);
      const rebuilt = applyRangeResponse(
        assembled,
        { ...tailRange, messages: [inline] },
        null,
        null,
      );
      const visible = { fromOrdinal: 0, toOrdinal: 2 };
      expect
        .soft(currentWindowCanProveRow(rebuilt, rebuilt, row))
        .toBe(!needsRange);
      expect
        .soft(planTranscriptHydration(rebuilt, visible, []))
        .toEqual(needsRange ? { fromOrdinal: 0, toOrdinal: 1 } : null);
      expect(currentWindowCanProveRow(rebuilt, rebuilt, lastRow)).toBe(true);
      if (needsRange) {
        expect(
          hydratedRecords(rebuilt).messages.find(
            (message) => message.messageId === reader.messageId,
          ),
        ).toBe(reader);
      }

      const refreshed = serveReader(rebuilt);
      expect(currentWindowCanProveRow(refreshed, refreshed, row)).toBe(true);
      expect(planTranscriptHydration(refreshed, visible, [])).toBeNull();
      expect(hydratedRecords(refreshed).messages).toEqual([
        updatedReader,
        inline,
      ]);
    },
  );

  it("waits for the host to account for a newly indexed reply below the drawn prefix", () => {
    const pending = pendingIndexedTail();
    expect(pending.skeletonComplete).toBe(true);
    // Courier can omit the pending placeholder and draw only the reader's row.
    expect(currentWindowCanProveRow(pending, pending, row)).toBe(false);

    const served = applyRangeResponse(pending, tailRange, null, null);
    expect(currentWindowCanProveRow(served, served, row)).toBe(true);
    const unavailable = declareTailUnavailable(pending);
    expect(currentWindowCanProveRow(unavailable, unavailable, row)).toBe(true);
  });

  it("omits an indexed person reaction from follow proof except at the greeting boundary", () => {
    const reaction = {
      ...readerEntry,
      rowId: "reaction",
      role: "user" as const,
      personReaction: true as const,
    };
    const current = {
      ...freshWindow(),
      rowCount: 2,
      skeleton: [readerEntry, reaction],
      skeletonStreamCoveredThrough: 2,
    };
    const request = vi.fn();
    const omitted = () => omitsReactionPlaceholder(current, 1, null);
    expect(
      currentFollowIndexGapCanBeOmitted(current, 1, omitted, request),
    ).toBe(true);
    expect(request).not.toHaveBeenCalled();
    const greetingBoundary = () =>
      omitsReactionPlaceholder(current, 1, "reaction");
    expect(
      currentFollowIndexGapCanBeOmitted(current, 1, greetingBoundary, request),
    ).toBe(false);
    expect(request).toHaveBeenCalledWith(1);
  });

  it.each([
    { bodyDigest: tailEntry.bodyDigest, unavailableStillCurrent: true },
    { bodyDigest: "replacement", unavailableStillCurrent: false },
  ])(
    "keeps a same-id unavailable declaration only for the same digest: $bodyDigest",
    ({ bodyDigest, unavailableStillCurrent }) => {
      const unavailable = declareTailUnavailable(pendingIndexedTail());
      const completed = applySkeletonChunk(
        {
          ...unavailable,
          skeletonComplete: false,
          skeletonStreamCoveredThrough: 0,
        },
        {
          epoch: unavailable.epoch,
          fromOrdinal: 0,
          entries: [readerEntry, { ...tailEntry, bodyDigest }],
          isFinal: true,
        },
      );
      expect(completed.skeletonComplete).toBe(true);
      expect(currentWindowCanProveRow(completed, completed, row)).toBe(
        unavailableStillCurrent,
      );
      expect(
        planTranscriptHydration(
          completed,
          { fromOrdinal: 1, toOrdinal: 2 },
          [],
        ),
      ).toEqual(
        unavailableStillCurrent ? null : { fromOrdinal: 1, toOrdinal: 2 },
      );
    },
  );

  it("replaces the loading presentation under the same key when the host declares it unavailable", () => {
    const pending = pendingIndexedTail();
    const unavailable = declareTailUnavailable(pending);
    const projectedTail = (window: TranscriptWindow) =>
      transcriptListRows({
        window,
        rendered: [],
        splitLongTurns: false,
        oldHistory: null,
      }).at(-1);

    const loading = projectedTail(pending);
    const declared = projectedTail(unavailable);
    if (loading === undefined || declared === undefined) {
      throw new Error("expected the indexed tail in both projections");
    }
    expect(declared.key).toBe(tailEntry.rowId);
    expect(declared.ordinal).toBe(loading.ordinal);
    expect(isTranscriptListRowUnchanged(loading, declared)).toBe(false);
  });

  it("rejects a same-ordinal row whose current index names another body", () => {
    const window = freshWindow();
    expect(
      currentWindowCanProveRow(window, window, { ...row, key: "old-reader" }),
    ).toBe(false);
    expect(
      currentWindowCanProveRow(window, window, { ...row, key: "reader#part" }),
    ).toBe(true);
  });

  it.each([false, true])(
    "an overtaken declaration preserves earlier proof only when it was trusted: %s",
    (earlierTrusted) => {
      const pending = { ...freshWindow(), spans: [] };
      const declaration = {
        requestId: "unavailable",
        epoch: pending.epoch,
        fromOrdinal: 0,
        rowIds: [readerEntry.rowId],
        incompleteRowIds: [readerEntry.rowId],
        messages: [],
        events: [],
        rowContext: {},
        reachedStart: true,
        reachedEnd: true,
      };
      const row = { key: readerEntry.rowId, ordinal: 0 };
      const firstAnswer = applyRangeResponse(pending, declaration, null, null);
      const wroteTurn = () => true;
      const earlier = earlierTrusted
        ? firstAnswer
        : withholdOvertakenUnavailableProof(
            pending,
            firstAnswer,
            declaration,
            wroteTurn,
          );
      const lateAnswer = withholdOvertakenUnavailableProof(
        earlier,
        applyRangeResponse(earlier, declaration, null, null),
        declaration,
        wroteTurn,
      );
      expect(
        currentWindowCanProveUnavailable(lateAnswer, lateAnswer, row),
      ).toBe(earlierTrusted);
      const freshAnswer = applyRangeResponse(
        lateAnswer,
        declaration,
        null,
        null,
      );
      expect(
        currentWindowCanProveUnavailable(freshAnswer, freshAnswer, row),
      ).toBe(true);
    },
  );

  it("rejects a carried provisional live row", () => {
    const window = {
      ...freshWindow(),
      snapshotProvisionalMessageIds: ["live"],
    };
    expect(
      currentWindowCanProveRow(window, window, {
        key: "live",
        ordinal: null,
        model: { id: "live" },
      }),
    ).toBe(false);
  });

  it("proves current live user and assistant rows, but not a partly provisional turn", () => {
    const window = { ...freshWindow(), liveMessages: [user, assistant] };
    expect(
      currentWindowCanProveRow(window, window, {
        key: "user-1",
        ordinal: null,
        model: { id: "user-1" },
      }),
    ).toBe(true);
    const row = {
      key: "assistant:turn-1",
      ordinal: null,
      model: { id: "assistant:turn-1" },
    };
    expect(currentWindowCanProveRow(window, window, row)).toBe(true);
    const provisional = {
      ...window,
      snapshotProvisionalMessageIds: ["message-1"],
    };
    expect(currentWindowCanProveRow(provisional, provisional, row)).toBe(false);
  });
});

function mountedSuffix(rows: TranscriptListRow[]) {
  const node = document.createElement("div");
  document.body.appendChild(node);
  onTestFinished(() => node.remove());
  const element = document.createElement("div");
  node.appendChild(element);
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 400, 100),
  );
  return {
    getScrollableNode: () => node,
    getState: () => ({
      data: rows,
      indexByKey: (key: string) => rows.findIndex((row) => row.key === key),
      keyAtIndex: (index: number) => rows[index]?.key ?? "",
      elementAtIndex: () => element,
      sizeAtIndex: () => 100,
    }),
  };
}

it.each([true, false])(
  "proves a closed activity tail from current sources only (loaded: %s)",
  (loaded) => {
    const events = Array.from({ length: 400 }, (_, i) =>
      outsideRow(priya("event-" + i, i + 2)),
    );
    const messages = [ownerRow("person", 1), ...events];
    const skeleton = buildRowSkeleton(
      { messages, events: [], activeTurnId: null, chatId: "chat" },
      () => "",
      null,
    );
    const served = loaded ? messages : messages.slice(0, 1);
    const window = {
      ...windowOf({
        rowCount: messages.length,
        spans: [
          span(
            0,
            served.map((m) => m.messageId),
          ),
        ],
        skeleton,
        skeletonComplete: true,
        invalidated: false,
      }),
      skeletonStreamCoveredThrough: messages.length,
    };
    const rendered = served.map((m) => ({
      ...model(m.messageId),
      role: m.role,
      createdAt: m.timestamp,
      ...(m.message.kind === "external" ? { externalMessage: m.message } : {}),
    }));
    const rows = transcriptListRows({
      window,
      rendered,
      projected: rendered,
      splitLongTurns: true,
      oldHistory: null,
    });
    const folded = foldOutsideActivity({
      rows,
      skeleton,
      turnEvents: new Map(),
      opened: new Set(),
    });
    const tail = folded.rows.at(-1);
    if (tail?.kind !== "hydrated" || !tail.activity)
      throw Error("missing line");
    expect(tail.activity.line.count).toBe(400);
    const display = { ...tail, folded };
    const earlier: TranscriptListRow = {
      kind: "fold",
      key: OLD_HISTORY_FOLD_KEY,
      ordinal: null,
      open: false,
      ordinalEnd: 1,
      messageCount: 1,
    };
    const cards = foldOutsideActivity({
      rows,
      skeleton,
      turnEvents: new Map(),
      opened: new Set([tail.key]),
    });
    const preview = cards.rows.at(-1);
    if (
      preview?.kind !== "hydrated" ||
      preview.activity?.content.kind !== "preview"
    )
      throw Error("missing cards");
    for (const marker of [tail, preview]) {
      for (const shown of [[marker], [earlier, marker]]) {
        const list = mountedSuffix(shown);
        const proof = (missing: number, count: number) =>
          renderedTailIsCurrent(list, shown, marker.key, {
            indexedRowCount: count,
            isIndexedGapOmitted: (ordinal) =>
              ordinal !== missing &&
              currentFoldedOrdinal(window, ordinal, folded),
            isCurrent: () =>
              currentWindowCanProveRow(window, window, {
                ...marker,
                folded: marker === tail ? folded : cards,
              }),
          });
        expect(proof(-1, 401)).toBe(true);
        expect(proof(201, 401)).toBe(false);
        expect(proof(-1, 402)).toBe(false);
      }
    }
    expect(currentWindowCanProveRow(window, window, display)).toBe(true);
    expect(
      currentRestoreDestination(window, folded.rows, folded, undefined),
    ).toBe(true);
    expect(currentFoldedOrdinal(window, 0, folded)).toBe(false);
    expect(
      skeleton
        .slice(1)
        .every((_, index) => currentFoldedOrdinal(window, index + 1, folded)),
    ).toBe(true);
    const fenced = {
      ...window,
      passiveFollowBodyFences: new Map([[20, skeleton[20].rowId]]),
    };
    expect(currentFoldedOrdinal(fenced, 20, folded)).toBe(false);
    for (const stale of [
      fenced,
      { ...window, carriedSkeleton: skeleton },
      { ...window, skeletonStreamCoveredThrough: 400 },
      { ...window, invalidated: true },
      loaded
        ? { ...window, spans: [], staleSpans: window.spans }
        : { ...window, skeleton: skeleton.map((e) => ({ ...e })) },
    ]) {
      expect(currentWindowCanProveRow(stale, stale, display)).toBe(false);
      expect(
        currentRestoreDestination(stale, folded.rows, folded, undefined),
      ).toBe(false);
    }
  },
);

it("allows a live arrival at the end only after the host confirms it", () => {
  const live = outsideRow(priya("live", 2));
  if (live.message.kind !== "external") throw Error("expected arrival");
  const window = { ...freshWindow(), liveMessages: [live] };
  const row = {
    ...model(live.messageId),
    role: live.role,
    externalMessage: live.message,
    createdAt: live.timestamp,
  };
  const folded = foldOutsideActivity({
    rows: [
      {
        kind: "hydrated",
        key: live.messageId,
        model: row,
        ordinal: null,
        part: null,
      },
    ],
    skeleton: window.skeleton,
    turnEvents: new Map(),
    opened: new Set(),
  });
  const tail = folded.rows.at(-1);
  if (tail?.kind !== "hydrated" || !tail.activity) throw Error("missing line");
  expect(
    currentRestoreDestination(window, folded.rows, folded, undefined),
  ).toBe(true);
  const provisional = {
    ...window,
    snapshotProvisionalMessageIds: [live.messageId],
  };
  expect(
    currentRestoreDestination(provisional, folded.rows, folded, undefined),
  ).toBe(false);
  expect(
    currentRestoreDestination(freshWindow(), folded.rows, folded, undefined),
  ).toBe(false);
});

it.each([true, false])(
  "proves revealed posts and the visible reply in a split turn (splitLongTurns: %s)",
  (splitLongTurns) => {
    for (const ending of ["p2", "must", "stopped"]) {
      const end = ending === "must" ? [reply("must", 5, "x")] : [];
      const events =
        ending === "stopped"
          ? [
              event("turn.started", "t", "x", 2),
              event("turn.stopped", "t", null, 6),
            ]
          : [];
      const messages = [
        outsideRow(priya("x", 1)),
        turn("t", 2, [posted("p1", 3, "x"), posted("p2", 4, "x"), ...end]),
      ];
      const skeleton = buildRowSkeleton(
        { messages, events, activeTurnId: null, chatId: "chat" },
        () => "",
        null,
      );
      const window = {
        ...windowOf({
          rowCount: 2,
          spans: [
            span(
              0,
              skeleton.map((e) => e.rowId),
            ),
          ],
          skeleton,
          skeletonComplete: true,
          invalidated: false,
        }),
        skeletonStreamCoveredThrough: 2,
      };
      const rendered = renderRows(messages, { events, activeTurn: null });
      const rows = transcriptListRows({
        window,
        rendered,
        projected: rendered,
        splitLongTurns,
        oldHistory: null,
      });
      const project = (opened: ReadonlySet<string>) =>
        foldOutsideActivity({ rows, skeleton, turnEvents: new Map(), opened });
      const closed = project(new Set());
      const target = closed.targets.get("p2");
      if (!target) throw Error("missing second post");
      const opened = project(new Set([target.line, target.conversation]));
      expect(
        currentRestoreDestination(window, closed.rows, closed, undefined),
      ).toBe(true);
      expect(
        currentRestoreDestination(window, opened.rows, opened, undefined),
      ).toBe(true);
      const last = opened.rows.at(-1);
      if (last?.kind !== "hydrated" || last.ordinal !== 1)
        throw Error("missing visible piece");
      if (ending === "stopped") expect(last.model.stopped).toBeTruthy();
      else expect(last.model.segments[0].id).toBe(ending);
      expect(
        currentWindowCanProveRow(window, window, {
          ...last,
          folded: opened,
          key: "unrelated",
        }),
      ).toBe(false);
      expect(
        currentWindowCanProveRow(window, window, {
          ...last,
          folded: opened,
          model: { id: "other" },
        }),
      ).toBe(false);
      expect(
        currentWindowCanProveRow(window, window, {
          ...last,
          folded: opened,
          ordinal: 0,
        }),
      ).toBe(false);
      const fenced = {
        ...window,
        passiveFollowBodyFences: new Map([[1, skeleton[1].rowId]]),
      };
      expect(
        currentRestoreDestination(fenced, opened.rows, opened, undefined),
      ).toBe(false);
    }
  },
);
