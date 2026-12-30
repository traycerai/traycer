import { assistantTurnKey } from "@traycer/protocol/persistence/chat-transcript/fork-boundary";
import {
  openChatRangeResponseSchema,
  openChatTranscriptWindowSchema,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { openAssistantMessageSchema } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import {
  applyInterviewSettlement,
  reconcileInterviewDelivery,
  type InterviewSettlement,
} from "@traycer/protocol/host/agent/gui/interview-settlement";
import { describe, expect, it, vi } from "vitest";
import { BUDGET_PLANE_IDS } from "@traycer-clients/shared/replica-runtime";
import { renderHook } from "@testing-library/react";
import type { ChatLoadRangeRequest } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { createImageResolutionUpdatedFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import { accumulateTurnContent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import {
  projectTranscriptRows,
  type TranscriptRowDescriptor,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { buildRowSkeleton } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  buildTranscriptRecordLookup,
  sliceTranscriptRange,
  sliceTranscriptTail,
  TRANSCRIPT_TAIL_MAX_BYTES,
  type TranscriptRecordLookup,
} from "@traycer/protocol/persistence/chat-transcript/read-range";
import {
  HYDRATION_REQUEST_TIMEOUT_MS,
  type ChatSessionState,
} from "@/stores/chats/chat-session-store";
import { transientLiveAssistantMessageId } from "@/lib/chat/transient-live-assistant-message-id";
import { estimatedTranscriptWindowBytes } from "@/stores/replica-memory/chat-window-budget";
import {
  applyIndexChange,
  MAX_RETAINED_ASSISTANT_SIBLING_PREFIXES,
  planPassiveFollowBodyRefresh,
  evictTranscriptWindowToEstimatedBudget,
  planTranscriptHydration,
  transcriptHydrationGaps,
} from "@/stores/chats/transcript-window";
import {
  currentWindowCanProveRow,
  currentWindowCanProveUnavailable,
} from "@/components/chat/chat-follow-window-proof";
import { getProcessMemoryRuntime } from "@/stores/replica-memory/process-memory-accountant";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import {
  renderedRowStamp,
  renderedTailIsCurrent,
} from "@/components/chat/chat-rendered-tail-proof";
import {
  useRenderedMessages,
  type RenderedMessagesDisplayContext,
} from "@/stores/chats/rendered-messages";
import type {
  OpenChatEvent,
  OpenMessage,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";
import {
  EPIC_ID,
  CHAT_ID,
  OWNER_ID,
  userMessage,
  oversizedMessage,
  type AssistantBlocks,
  assistantWithBlocks,
  raiseActiveTurn,
  completeActiveTurn,
  blockOf,
  type InterviewBlock,
  waitingInterview,
  type WindowedHarness,
  createWindowedHarness,
  type WindowedSnapshotFrame,
  windowedSnapshot,
} from "./windowed-session-fixtures";

describe("indexed positional turn repair", () => {
  function textBlock(blockId: string, text: string): AssistantBlocks[number] {
    return {
      type: "text",
      blockId,
      timestamp: 2,
      status: "completed",
      text,
      providerNotice: null,
    };
  }

  const steerBlock = (
    messageId: string,
    timestamp: number,
  ): AssistantBlocks[number] => ({
    type: "steer",
    blockId: "steer-" + messageId,
    timestamp,
    status: "completed",
    queueItemId: "queue-" + messageId,
    messageId,
    content: { type: "doc" },
    mode: "safe_point",
    sender: null,
  });

  interface PublishedTranscript {
    readonly entries: readonly RowSkeletonEntry[];
    readonly rows: readonly TranscriptRowDescriptor[];
    readonly lookup: TranscriptRecordLookup<OpenMessage, OpenChatEvent>;
  }

  function transcript(
    messages: OpenMessage[],
    activeTurnId: string | null,
  ): PublishedTranscript {
    return transcriptWithEvents(messages, activeTurnId, []);
  }

  function transcriptWithEvents(
    messages: OpenMessage[],
    activeTurnId: string | null,
    events: OpenChatEvent[],
  ): PublishedTranscript {
    const input = { chatId: CHAT_ID, activeTurnId, messages, events };
    return {
      entries: buildRowSkeleton(input, () => "", null),
      rows: projectTranscriptRows(input),
      lookup: buildTranscriptRecordLookup(messages, events),
    };
  }

  function deliverChunk(
    callbacks: ChatStreamCallbacks,
    fromOrdinal: number,
    entries: readonly RowSkeletonEntry[],
    isFinal: boolean,
  ): void {
    callbacks.onSkeletonChunk({
      kind: "skeletonChunk",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      chunk: { epoch: 1, fromOrdinal, entries: [...entries], isFinal },
    });
  }

  function deliverUpdate(
    callbacks: ChatStreamCallbacks,
    rowCount: number,
    ordinal: number,
    entry: RowSkeletonEntry,
  ): void {
    callbacks.onIndexChanged({
      kind: "indexChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      epoch: 1,
      rowCount,
      indexRevision: 1,
      changes: [{ type: "updated", entries: [{ ordinal, entry }] }],
    });
  }

  function answer(
    callbacks: ChatStreamCallbacks,
    source: PublishedTranscript,
    request: ChatLoadRangeRequest,
  ) {
    const served = sliceTranscriptRange(
      source.rows,
      source.lookup,
      request,
      null,
    );
    callbacks.onRange({
      kind: "range",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      range: {
        ...served,
        requestId: request.requestId,
        epoch: request.epoch,
        rowIds: [...served.rowIds],
        messages: [...served.messages],
        events: [...served.events],
        incompleteRowIds: [...served.incompleteRowIds],
      },
    });
    return served;
  }

  function latestRequest(harness: WindowedHarness): ChatLoadRangeRequest {
    const request = harness.rangeRequests.at(-1);
    if (request === undefined) throw new Error("No range request");
    return request;
  }

  function publishTail(
    harness: WindowedHarness,
    view: PublishedTranscript,
    indexRevision: number | null,
    named: boolean,
  ): WindowedSnapshotFrame["snapshot"]["tail"] {
    const { rowIds, ...tail } = sliceTranscriptTail(
      view.rows,
      view.lookup,
      TRANSCRIPT_TAIL_MAX_BYTES,
      null,
    );
    expect(rowIds).toEqual(
      view.entries.slice(tail.fromOrdinal).map(({ rowId }) => rowId),
    );
    const frame = windowedSnapshot({
      epoch: 1,
      rowCount: view.entries.length,
      tailFromOrdinal: tail.fromOrdinal,
      tailMessages: tail.messages,
      accumulatedFileChangeCount: 0,
      indexRevision,
    });
    const activeTurn = harness.handle.store.getState().activeTurn;
    const served = {
      ...tail,
      ...(named ? { rowIds: [...rowIds] } : {}),
      messages: [...tail.messages],
      events: [...tail.events],
      incompleteRowIds: [...tail.incompleteRowIds],
    };
    harness.callbacks().onWindowedSnapshot({
      ...frame,
      snapshot: {
        ...frame.snapshot,
        activeTurn,
        runStatus: activeTurn === null ? "idle" : "running",
        tail: served,
      },
    });
    return served;
  }

  function openConfirmedTranscript(
    harness: WindowedHarness,
    view: PublishedTranscript,
  ): void {
    publishTail(harness, view, null, true);
    const callbacks = harness.callbacks();
    deliverChunk(callbacks, 0, view.entries, true);
    const store = harness.handle.store;
    for (let check = 0; check < view.entries.length; check += 1) {
      if (store.getState().transcriptWindow.passiveFollowBodyFences.size === 0)
        break;
      store.getState().requestPassiveFollowBodyProof(0, "reader");
      answer(callbacks, view, latestRequest(harness));
    }
    expect(store.getState().transcriptWindow.passiveFollowBodyFences.size).toBe(
      0,
    );
  }

  it.each(["current", "refresh", "cancel", "lost twice"] as const)(
    "bounds saved-part destination proof to the indexed final row (%s)",
    (scenario) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const harness = createWindowedHarness();
      try {
        const store = harness.handle.store;
        const cb = harness.callbacks();
        const first = userMessage("first-reader", 1);
        const owner = assistantWithBlocks("served-owner", 2, "served-turn", [
          textBlock("first-only", "The saved segment is absent"),
        ]);
        const middle = Array.from({ length: 40 }, (_unused, i) =>
          userMessage(`cold-middle-${i}`, i + 3),
        );
        const last = assistantWithBlocks(
          "final-reader-body",
          100,
          "final-turn",
          [textBlock("final-body", "The actual newest answer")],
        );
        const view = transcript(
          [
            first,
            owner,
            ...middle,
            oversizedMessage("tail-budget-cut", 90),
            last,
          ],
          null,
        );
        const ordinal = view.entries.length - 1;
        const entry = view.entries[ordinal];
        const row = {
          ordinal,
          key: entry.rowId,
          model: { id: last.messageId },
        };
        const window = () => store.getState().transcriptWindow;
        const provesDestination = () =>
          currentWindowCanProveRow(window(), window(), row);
        const reader = "saved-part-destination";
        openConfirmedTranscript(harness, view);
        if (!window().records.messages.has(owner.messageId)) {
          store.getState().requestFindReadOrdinal(1);
          const ownerRead = latestRequest(harness);
          expect(ownerRead).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
          answer(cb, view, ownerRead);
          store.getState().requestFindReadOrdinal(null);
        }
        expect(window().records.messages.has(owner.messageId)).toBe(true);
        expect(
          transcriptHydrationGaps(window(), {
            fromOrdinal: 2,
            toOrdinal: ordinal,
          }).length,
        ).toBeGreaterThan(0);
        expect(provesDestination()).toBe(true);

        const initialCount = harness.rangeRequests.length;
        if (scenario !== "current") {
          store.setState({
            transcriptWindow: {
              ...window(),
              passiveFollowBodyFences: new Map([[ordinal, entry.rowId]]),
            },
          });
          expect(provesDestination()).toBe(false);
        }
        const requestTail = () =>
          store.getState().requestPassiveFollowBodyProof(ordinal, reader);
        requestTail();
        requestTail();
        if (scenario === "current") {
          expect(harness.rangeRequests).toHaveLength(initialCount);
          return;
        }
        expect(harness.rangeRequests).toHaveLength(initialCount + 1);
        const proofRead = latestRequest(harness);
        expect(proofRead).toMatchObject({
          fromOrdinal: ordinal,
          toOrdinal: ordinal,
        });
        if (scenario === "refresh") {
          answer(cb, view, proofRead);
          expect(provesDestination()).toBe(true);
          store.getState().completePassiveFollowBodyProof(reader);
        }
        if (scenario === "cancel") {
          store.getState().completePassiveFollowBodyProof(reader);
        }
        if (scenario === "lost twice") {
          vi.advanceTimersByTime(2 * HYDRATION_REQUEST_TIMEOUT_MS + 1);
          expect(harness.rangeRequests).toHaveLength(initialCount + 2);
          const wake = latestRequest(harness);
          expect(wake.requestId).not.toBe(proofRead.requestId);
          expect(wake).toMatchObject({
            fromOrdinal: ordinal,
            toOrdinal: ordinal,
          });
          requestTail();
        }
        vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
        expect(harness.rangeRequests).toHaveLength(
          initialCount + (scenario === "lost twice" ? 2 : 1),
        );
        expect(provesDestination()).toBe(scenario === "refresh");
      } finally {
        harness.handle.dispose();
        vi.useRealTimers();
      }
    },
  );

  it.each(["current absence", "overtaken once", "overtaken twice"] as const)(
    "refreshes an exact withheld final absence without another index frame (%s)",
    (scenario) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const harness = createWindowedHarness();
      try {
        const cb = harness.callbacks();
        const store = harness.handle.store;
        const reader = userMessage("withheld-absence-reader", 1);
        const assistant = assistantWithBlocks(
          "withheld-absence-body",
          2,
          "t-9",
          [textBlock("answer", "Current answer")],
        );
        const current = transcript([reader, assistant], null);
        const missing = {
          ...current,
          lookup: buildTranscriptRecordLookup([reader], []),
        };
        const entry = current.entries[1];
        const row = { ordinal: 1, key: entry.rowId };
        const window = () => store.getState().transcriptWindow;
        const provesAbsence = () =>
          currentWindowCanProveUnavailable(window(), window(), row);
        const write = (delta: string): void => {
          cb.onBlockDelta({
            kind: "blockDelta",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            event: {
              type: "text.delta",
              blockId: "answer",
              timestamp: 2,
              delta,
            },
          });
        };
        openConfirmedTranscript(harness, transcript([reader], null));
        raiseActiveTurn(cb, "t-9");
        cb.onIndexChanged({
          kind: "indexChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          epoch: 1,
          rowCount: 2,
          indexRevision: 1,
          changes: [{ type: "appended", entries: [entry] }],
        });
        const original = latestRequest(harness);
        expect(original).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
        const release = store.getState().holdTranscriptOrdinal(1);
        expect(answer(cb, missing, original).incompleteRowIds).toEqual([
          entry.rowId,
        ]);
        expect(provesAbsence()).toBe(true);
        write("Current answer");
        if (scenario === "current absence") completeActiveTurn(cb);
        expect(window().skeletonComplete).toBe(true);
        expect(window().unavailableRowProofWithheld.get(1)).toBe(entry.rowId);
        expect(provesAbsence()).toBe(false);
        expect(planTranscriptHydration(window(), null, [1])).toBeNull();

        const before = harness.rangeRequests.length;
        const demand = () =>
          store.getState().requestPassiveFollowBodyProof(1, "parked-reader");
        demand();
        demand();
        expect(harness.rangeRequests).toHaveLength(before + 1);
        const first = latestRequest(harness);
        expect(first).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
        expect(first.requestId).not.toBe(original.requestId);
        if (scenario !== "current absence") write(" after the proof request");
        answer(cb, missing, first);

        if (scenario !== "current absence") {
          expect(provesAbsence()).toBe(false);
          expect(harness.rangeRequests).toHaveLength(before + 2);
          const replacement = latestRequest(harness);
          expect(replacement).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
          expect(replacement.requestId).not.toBe(first.requestId);
          if (scenario === "overtaken twice") write(" after the replacement");
          completeActiveTurn(cb);
          answer(cb, missing, replacement);
        }
        expect(provesAbsence()).toBe(scenario !== "overtaken twice");
        const expectedReads = before + (scenario === "current absence" ? 1 : 2);
        expect(harness.rangeRequests).toHaveLength(expectedReads);
        demand();
        vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
        demand();
        expect(harness.rangeRequests).toHaveLength(expectedReads);
        store.getState().completePassiveFollowBodyProof("parked-reader");
        release();
      } finally {
        harness.handle.dispose();
        vi.useRealTimers();
      }
    },
  );

  interface MeasuredAssistantSuffix {
    readonly proof: boolean;
    readonly text: readonly string[] | undefined;
    readonly interviews?:
      | readonly { readonly outcome: string | null; readonly status: string }[]
      | undefined;
  }

  function measuredAssistantSuffix(
    state: ChatSessionState,
    readerId: string,
    assistantId: string,
  ): MeasuredAssistantSuffix {
    const window = state.transcriptWindow;
    const display: RenderedMessagesDisplayContext = {
      resolveUserSenderLabel: () => "You",
      resolveUserSenderAvatarUrl: () => null,
      resolveAgentSenderDisplay: () => ({
        senderLabel: "Agent",
        providerLabel: "",
        modelLabel: null,
      }),
      resolveAgentReasoningLabel: () => null,
      resolveAgentServiceTierLabel: () => null,
      contentBlocksPreview: () => "",
    };
    const body = renderHook(() =>
      useRenderedMessages(
        {
          messages: state.messages,
          events: state.events,
          rowContext: state.transcriptRowContext,
          setupCardWindows: [],
          pendingUserMessages: [],
          withdrawnMessageId: null,
          liveAssistantMessage: null,
          activeTurn: null,
          runStatus: "idle",
          epicId: EPIC_ID,
          ownerId: CHAT_ID,
          ownerKind: "chat",
          viewTabId: "append-proof",
        },
        display,
      ),
    );
    const node = document.createElement("div");
    document.body.append(node);
    try {
      const rows = transcriptListRows({
        window,
        rendered: body.result.current,
        splitLongTurns: false,
        oldHistory: null,
      });
      const elements = rows.map((row) => {
        const element = document.createElement("div");
        vi.spyOn(element, "getBoundingClientRect").mockReturnValue(
          new DOMRect(0, 0, 400, 100),
        );
        if (row.kind === "hydrated") {
          element.dataset.rowKey = row.key;
          element.dataset.followStamp = renderedRowStamp(row.model);
        }
        node.append(element);
        return element;
      });
      const segments = body.result.current.find(
        (row) => row.id === assistantId,
      )?.segments;
      const text = segments?.flatMap((segment) =>
        segment.kind === "text" ? [segment.markdown] : [],
      );
      const interviews = segments?.flatMap((segment) =>
        segment.kind === "interview"
          ? [{ outcome: segment.outcome, status: segment.status }]
          : [],
      );
      return {
        text,
        ...(interviews !== undefined && interviews.length > 0
          ? { interviews }
          : {}),
        proof: renderedTailIsCurrent(
          {
            getScrollableNode: () => node,
            getState: () => ({
              data: rows,
              indexByKey: (id) => rows.findIndex((row) => row.key === id),
              keyAtIndex: (index) => rows[index].key,
              elementAtIndex: (index) => elements[index],
              sizeAtIndex: () => 100,
            }),
          },
          rows,
          readerId,
          {
            indexedRowCount: window.rowCount,
            isCurrent: (row, element) =>
              row.kind === "hydrated" &&
              element.dataset.rowKey === row.key &&
              element.dataset.followStamp === renderedRowStamp(row.model) &&
              currentWindowCanProveRow(window, window, row),
          },
        ),
      };
    } finally {
      node.remove();
      body.unmount();
    }
  }

  it.each(["user row", "persisted steer", "live-updated body"] as const)(
    "settles a combined active update and append (%s)",
    (scenario) => {
      const harness = createWindowedHarness();
      try {
        const callbacks = harness.callbacks();
        const store = harness.handle.store;
        const reader = userMessage("append-reader", 1);
        const steer = userMessage("append-steer", 3);
        const added = userMessage("append-next", 5);
        const live = scenario === "live-updated body";
        const persistedSteer = scenario === "persisted steer";
        const projectionTurn = persistedSteer ? "t-9" : null;
        const assistant = (suffix: string, addedSteer: boolean): OpenMessage =>
          assistantWithBlocks("append-shared", 2, "t-9", [
            { ...textBlock("opening", "Unchanged opening"), timestamp: 2 },
            steerBlock(steer.messageId, 3),
            {
              ...textBlock("last", suffix),
              timestamp: 4,
              status: live ? "streaming" : "completed",
            },
            ...(addedSteer ? [steerBlock(added.messageId, 5)] : []),
          ]);
        const old = assistant("Old last slice", false);
        const oldView = transcript([reader, old, steer], projectionTurn);
        openConfirmedTranscript(harness, oldView);
        raiseActiveTurn(callbacks, "t-9");

        let current = assistant("Current last slice", persistedSteer);
        if (live) {
          callbacks.onBlockDelta({
            kind: "blockDelta",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            event: {
              type: "text.delta",
              blockId: "last",
              timestamp: 6,
              delta: " plus live",
            },
          });
          const authored = store
            .getState()
            .transcriptWindow.records.messages.get(old.messageId)?.record;
          if (authored?.role !== "assistant")
            throw new Error("expected live-updated record");
          current = authored;
        }

        const next = transcript(
          [reader, current, steer, added],
          projectionTurn,
        );
        const ordinal = oldView.entries.length - 1;
        const entry = next.entries[ordinal];
        expect(ordinal).toBe(3);
        expect(next.entries.slice(0, ordinal)).toEqual(
          oldView.entries.slice(0, ordinal),
        );
        expect(entry.bodyDigest).not.toBe(oldView.entries[ordinal].bodyDigest);
        const indexRevision = store.getState().transcriptWindow.indexRevision;
        publishTail(harness, next, indexRevision, false);
        const staged = store.getState().transcriptWindow;
        expect(staged.skeletonComplete).toBe(false);
        expect(
          staged.spans.some((span) =>
            span.positionalServesByOrdinal?.has(ordinal),
          ),
        ).toBe(true);
        expect(
          blockOf(staged.records.messages.get(old.messageId)?.record, "last"),
        ).toEqual(blockOf(live ? current : old, "last"));

        const requests = harness.rangeRequests.length;
        callbacks.onIndexChanged({
          kind: "indexChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          epoch: 1,
          rowCount: next.entries.length,
          indexRevision: indexRevision + 1,
          changes: [
            { type: "updated", entries: [{ ordinal, entry }] },
            {
              type: "appended",
              entries: [...next.entries.slice(oldView.entries.length)],
            },
          ],
        });
        const waiting = store.getState().transcriptWindow;
        const row = { key: entry.rowId, ordinal, model: { id: entry.rowId } };
        expect(waiting.skeletonComplete).toBe(true);
        expect(currentWindowCanProveRow(waiting, waiting, row)).toBe(live);
        if (live) {
          expect(harness.rangeRequests).toHaveLength(requests);
          expect(
            blockOf(
              waiting.records.messages.get(current.messageId)?.record,
              "last",
            ),
          ).toMatchObject({ text: "Old last slice plus live" });
          return;
        }

        store.getState().requestFindReadOrdinal(ordinal);
        const request = latestRequest(harness);
        expect(request).toMatchObject({
          fromOrdinal: ordinal,
          toOrdinal: ordinal,
        });
        const served = answer(callbacks, next, request);
        const currentBlock = blockOf(current, "last");
        expect(
          blockOf(
            served.messages.find(
              ({ messageId }) => messageId === current.messageId,
            ),
            "last",
          ),
        ).toEqual(currentBlock);
        const installed = store.getState().transcriptWindow;
        if (!persistedSteer) completeActiveTurn(callbacks);
        const rendered = persistedSteer
          ? undefined
          : measuredAssistantSuffix(
              store.getState(),
              reader.messageId,
              entry.rowId,
            );
        expect({
          rendered,
          text: blockOf(
            installed.records.messages.get(current.messageId)?.record,
            "last",
          ),
          proof: currentWindowCanProveRow(installed, installed, row),
          retry: planTranscriptHydration(
            installed,
            { fromOrdinal: ordinal, toOrdinal: ordinal + 1 },
            [],
          ),
        }).toEqual({
          text: currentBlock,
          proof: true,
          retry: null,
          rendered: persistedSteer
            ? undefined
            : { text: ["Current last slice"], proof: true },
        });
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it("keeps persisted steer records when a same-epoch rebuild splits a retained span", () => {
    const harness = createWindowedHarness();
    try {
      const store = harness.handle.store;
      const callbacks = harness.callbacks();
      const reader = userMessage("split-span-reader", 1);
      const first = userMessage("split-span-first-steer", 3);
      const second = userMessage("split-span-second-steer", 5);
      const tail = userMessage("split-span-tail", 8);
      const siblingBlocks = [
        steerBlock(first.messageId, 3),
        { ...textBlock("middle", "Same middle"), timestamp: 4 },
        steerBlock(second.messageId, 5),
        { ...textBlock("end", "Same end"), timestamp: 6 },
      ];
      const body = (opening: string) =>
        assistantWithBlocks("split-span-answer", 2, "split-span-turn", [
          textBlock("opening", opening),
          ...siblingBlocks,
        ]);
      const old = transcript(
        [reader, body("Old opening"), first, second, tail],
        null,
      );
      const current = transcript(
        [reader, body("Updated opening"), first, second, tail],
        null,
      );
      openConfirmedTranscript(harness, old);
      const window = () => store.getState().transcriptWindow;
      const ids = old.entries.map(({ rowId }) => rowId);
      expect(window().spans.map(({ rowIds }) => rowIds)).toEqual([ids]);
      expect(old.entries[1].bodyDigest).not.toBe(current.entries[1].bodyDigest);
      expect(current.entries.slice(2)).toEqual(old.entries.slice(2));
      expect(ids[2]).toBe(first.messageId);
      expect(ids[4]).toBe(second.messageId);

      const serve = sliceTranscriptTail(
        current.rows,
        current.lookup,
        512,
        null,
      );
      expect(serve.rowIds).toEqual([tail.messageId]);
      const snapshot = windowedSnapshot({
        epoch: 1,
        rowCount: current.entries.length,
        tailFromOrdinal: serve.fromOrdinal,
        tailMessages: serve.messages,
        accumulatedFileChangeCount: 0,
      });
      callbacks.onWindowedSnapshot({
        ...snapshot,
        snapshot: {
          ...snapshot.snapshot,
          tail: openChatTranscriptWindowSchema.parse(serve),
        },
      });
      deliverChunk(callbacks, 0, current.entries, true);

      const changedRowId = ids[1];
      expect(window().staleSpans.map(({ rowIds }) => rowIds)).toContainEqual([
        changedRowId,
      ]);
      expect(
        transcriptHydrationGaps(window(), {
          fromOrdinal: 0,
          toOrdinal: ids.length,
        }),
      ).toEqual([{ fromOrdinal: 1, toOrdinal: 2 }]);
      for (const steer of [first, second]) {
        const retained = window().spans.find(({ rowIds }) =>
          rowIds.includes(steer.messageId),
        );
        expect(retained?.messageIds).toEqual(
          expect.arrayContaining([
            "split-span-answer",
            first.messageId,
            second.messageId,
          ]),
        );
        expect(window().records.messages.get(steer.messageId)?.record).toEqual(
          steer,
        );
        expect(store.getState().messages).toContainEqual(steer);
      }
    } finally {
      harness.handle.dispose();
    }
  });

  it("keeps already-current staged text when a live write overtakes an early versionless reply", () => {
    const harness = createWindowedHarness();
    try {
      const callbacks = harness.callbacks();
      const reader = userMessage("split-reader", 1);
      const steer = userMessage("split-steered", 3);
      const steering: AssistantBlocks[number] = {
        type: "steer",
        blockId: "steer",
        timestamp: 3,
        status: "completed",
        queueItemId: "queue",
        messageId: steer.messageId,
        content: { type: "doc" },
        mode: "safe_point",
        sender: null,
      };
      const old = assistantWithBlocks("split-answer", 2, "t-9", [
        { ...textBlock("opening", "Same opening"), timestamp: 2 },
        steering,
        {
          ...textBlock("last", "Old last slice"),
          timestamp: 4,
          status: "streaming",
        },
      ]);
      const current = assistantWithBlocks("split-answer", 2, "t-9", [
        { ...textBlock("opening", "Same opening"), timestamp: 2 },
        steering,
        {
          ...textBlock("last", "Current last slice"),
          timestamp: 4,
          status: "streaming",
        },
      ]);
      const oldView = transcript([reader, old, steer], null);
      const newView = transcript([reader, current, steer], null);
      const ordinal = oldView.entries.length - 1;
      expect(oldView.entries.length).toBe(4);
      expect(oldView.entries.slice(0, ordinal)).toEqual(
        newView.entries.slice(0, ordinal),
      );
      expect(oldView.entries[ordinal].bodyDigest).not.toBe(
        newView.entries[ordinal].bodyDigest,
      );
      const { rowIds, ...tail } = sliceTranscriptRange(
        newView.rows,
        newView.lookup,
        { fromOrdinal: 2, toOrdinal: 3, maxBytes: TRANSCRIPT_TAIL_MAX_BYTES },
        null,
      );
      expect(rowIds).toEqual(
        oldView.entries.slice(2).map((entry) => entry.rowId),
      );
      const open = windowedSnapshot({
        epoch: 1,
        rowCount: 4,
        tailFromOrdinal: tail.fromOrdinal,
        tailMessages: tail.messages,
        accumulatedFileChangeCount: 0,
      });
      callbacks.onWindowedSnapshot({
        ...open,
        snapshot: {
          ...open.snapshot,
          tail: {
            ...tail,
            messages: [...tail.messages],
            events: [...tail.events],
            incompleteRowIds: [...tail.incompleteRowIds],
          },
        },
      });
      deliverChunk(callbacks, 0, oldView.entries.slice(0, ordinal), false);
      raiseActiveTurn(callbacks, "t-9");
      deliverUpdate(callbacks, 4, ordinal, newView.entries[ordinal]);
      const store = harness.handle.store;
      store.getState().requestFindReadOrdinal(1);
      const pending = latestRequest(harness);
      expect(pending).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
      expect(store.getState().transcriptWindow.skeletonComplete).toBe(false);
      callbacks.onBlockDelta({
        kind: "blockDelta",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        event: {
          type: "text.delta",
          blockId: "last",
          timestamp: 6,
          delta: " plus live",
        },
      });
      const textNow = () =>
        blockOf(
          store
            .getState()
            .messages.find(({ messageId }) => messageId === current.messageId),
          "last",
        );
      expect(textNow()).toMatchObject({ text: "Current last slice plus live" });
      const served = answer(callbacks, newView, pending);
      expect(
        blockOf(
          served.messages.find(
            ({ messageId }) => messageId === current.messageId,
          ),
          "last",
        ),
      ).toMatchObject({ text: "Current last slice" });
      expect(textNow()).toMatchObject({ text: "Current last slice plus live" });
    } finally {
      harness.handle.dispose();
    }
  });

  it.each([
    { early: false, authority: "update", previous: "cold" },
    { early: true, authority: "update", previous: "cold" },
    { early: false, authority: "chunk", previous: "cold" },
    { early: true, authority: "chunk", previous: "cold" },
    { early: false, authority: "chunk", previous: "positional" },
    { early: false, authority: "chunk", previous: "named" },
  ] as const)(
    "installs the current versionless body (index=$authority, earlier reply=$early, snapshot=$previous)",
    ({ early, authority, previous }) => {
      const harness = createWindowedHarness();
      try {
        const callbacks = harness.callbacks();
        const reader = userMessage("split-reader", 1);
        const steer = userMessage("split-steered", 3);
        const steering: AssistantBlocks[number] = {
          type: "steer",
          blockId: "steer",
          timestamp: 3,
          status: "completed",
          queueItemId: "queue",
          messageId: steer.messageId,
          content: { type: "doc" },
          mode: "safe_point",
          sender: null,
        };
        const old = assistantWithBlocks("split-answer", 2, "t-9", [
          { ...textBlock("opening", "Same opening"), timestamp: 2 },
          steering,
          { ...textBlock("last", "Old last slice"), timestamp: 4 },
        ]);
        const current = assistantWithBlocks("split-answer", 2, "t-9", [
          { ...textBlock("opening", "Same opening"), timestamp: 2 },
          steering,
          { ...textBlock("last", "Current last slice"), timestamp: 4 },
        ]);
        const oldView = transcript([reader, old, steer], null);
        const newView = transcript([reader, current, steer], null);
        const ordinal = oldView.entries.length - 1;
        expect(oldView.entries.length).toBe(4);
        expect(oldView.entries.slice(0, ordinal)).toEqual(
          newView.entries.slice(0, ordinal),
        );
        expect(oldView.entries[ordinal].bodyDigest).not.toBe(
          newView.entries[ordinal].bodyDigest,
        );
        const named = previous === "named";
        const warm = previous !== "cold";
        if (warm) {
          openConfirmedTranscript(harness, oldView);
          raiseActiveTurn(callbacks, "t-9");
        }
        const tailView = warm ? newView : oldView;
        const { rowIds, ...tail } = early
          ? sliceTranscriptRange(
              tailView.rows,
              tailView.lookup,
              {
                fromOrdinal: 2,
                toOrdinal: 3,
                maxBytes: TRANSCRIPT_TAIL_MAX_BYTES,
              },
              null,
            )
          : sliceTranscriptTail(
              tailView.rows,
              tailView.lookup,
              TRANSCRIPT_TAIL_MAX_BYTES,
              null,
            );
        expect(rowIds).toEqual(
          oldView.entries.slice(early ? 2 : 0).map((entry) => entry.rowId),
        );
        const open = windowedSnapshot({
          epoch: 1,
          rowCount: 4,
          tailFromOrdinal: tail.fromOrdinal,
          tailMessages: tail.messages,
          accumulatedFileChangeCount: 0,
        });
        callbacks.onWindowedSnapshot({
          ...open,
          snapshot: {
            ...open.snapshot,
            tail: {
              ...tail,
              ...(named ? { rowIds: [...rowIds] } : {}),
              messages: [...tail.messages],
              events: [...tail.events],
              incompleteRowIds: [...tail.incompleteRowIds],
            },
          },
        });
        deliverChunk(callbacks, 0, oldView.entries.slice(0, ordinal), false);
        raiseActiveTurn(callbacks, "t-9");
        if (authority === "update")
          deliverUpdate(callbacks, 4, ordinal, newView.entries[ordinal]);
        if (early) {
          const store = harness.handle.store;
          store.getState().requestFindReadOrdinal(1);
          const pending = latestRequest(harness);
          expect(pending).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
          expect(store.getState().transcriptWindow.skeletonComplete).toBe(
            false,
          );
          answer(callbacks, newView, pending);
          expect(
            blockOf(
              store
                .getState()
                .transcriptWindow.records.messages.get(current.messageId)
                ?.record,
              "last",
            ),
          ).toEqual(blockOf(current, "last"));
          store.getState().requestFindReadOrdinal(null);
        }
        const tailEntries =
          authority === "update" ? oldView.entries : newView.entries;
        deliverChunk(callbacks, ordinal, tailEntries.slice(ordinal), true);
        const waiting = harness.handle.store.getState().transcriptWindow;
        expect(waiting.skeleton[ordinal]).toEqual(newView.entries[ordinal]);
        if (!early || authority === "chunk") {
          expect(
            blockOf(
              waiting.records.messages.get(old.messageId)?.record,
              "last",
            ),
          ).toEqual(blockOf(early ? current : old, "last"));
          if (authority === "chunk") {
            const rowId = newView.entries[ordinal].rowId;
            expect(
              currentWindowCanProveRow(waiting, waiting, {
                key: rowId,
                ordinal,
                model: { id: rowId },
              }),
            ).toBe(false);
            expect(waiting.passiveFollowBodyFences.get(ordinal)).toEqual(rowId);
            const count = harness.rangeRequests.length;
            harness.handle.store
              .getState()
              .requestPassiveFollowBodyProof(ordinal, "reader");
            expect(harness.rangeRequests).toHaveLength(count + 1);
          }
          const repair = latestRequest(harness);
          expect(repair).toMatchObject({
            fromOrdinal: ordinal,
            toOrdinal: ordinal,
          });
          const served = answer(callbacks, newView, repair);
          expect(
            blockOf(
              served.messages.find(
                ({ messageId }) => messageId === current.messageId,
              ),
              "last",
            ),
          ).toEqual(blockOf(current, "last"));
        }
        const settled = harness.handle.store.getState().transcriptWindow;
        const rowId = newView.entries[ordinal].rowId;
        expect({
          body: blockOf(
            settled.records.messages.get(current.messageId)?.record,
            "last",
          ),
          proved: currentWindowCanProveRow(settled, settled, {
            key: rowId,
            ordinal,
            model: { id: rowId },
          }),
          plan: planTranscriptHydration(
            settled,
            { fromOrdinal: ordinal, toOrdinal: ordinal + 1 },
            [],
          ),
        }).toEqual({
          body: blockOf(current, "last"),
          proved: true,
          plan: null,
        });
      } finally {
        harness.handle.dispose();
      }
    },
  );
  it.each([
    ["answered", "still active"],
    ["failed", "still active"],
    ["answered", "turn settled"],
    ["failed", "turn settled"],
    ["answered", "successor active"],
    ["failed", "lifecycle after turn settled"],
    ["answered", "settled index observed"],
    ["answered", "newer sibling"],
    ["failed", "newer sibling"],
  ] as const)(
    "retains the %s interview settlement when the range arrives with %s",
    (outcome, order) => {
      const harness = createWindowedHarness();
      try {
        const cb = harness.callbacks();
        const store = harness.handle.store;
        const reader = userMessage("interview-reader", 1);
        const steer = userMessage("interview-steered", 3);
        const question: AssistantBlocks[number] = {
          type: "interview",
          blockId: "interview-block",
          status: "streaming",
          timestamp: 5,
          toolName: "AskUserQuestion",
          title: null,
          description: null,
          questions: [
            {
              questionId: null,
              question: "Which database?",
              header: null,
              options: [],
              multiSelect: false,
              allowsCustomAnswer: null,
            },
          ],
          answers: [],
          error: null,
          metadata: null,
          outcome: null,
          draftAnswers: [],
          settlement: null,
          diagnostics: [],
          delivery: null,
          settlementExtensions: {},
        };
        const prefix = [
          textBlock("interview-prefix", "Same prefix"),
          steerBlock(steer.messageId, 3),
        ];
        const before = assistantWithBlocks("interview-assistant", 2, "t-9", [
          ...prefix,
          { ...textBlock("interview-response", "Earlier body"), timestamp: 4 },
          question,
        ]);
        const unversioned = assistantWithBlocks(
          "interview-assistant",
          2,
          "t-9",
          [
            ...prefix,
            {
              ...textBlock("interview-response", "Indexed body"),
              timestamp: 4,
            },
            question,
          ],
        );
        if (unversioned.role !== "assistant")
          throw new Error("expected assistant");
        const current =
          order === "newer sibling"
            ? { ...unversioned, blocksVersion: 4 }
            : unversioned;
        const preIndex = transcript([reader, before, steer], null);
        const nowIndexed = transcript([reader, current, steer], null);
        expect(nowIndexed.entries).toHaveLength(4);
        expect(nowIndexed.entries.slice(0, 3)).toEqual(
          preIndex.entries.slice(0, 3),
        );
        expect(nowIndexed.entries[3].bodyDigest).not.toBe(
          preIndex.entries[3].bodyDigest,
        );
        const { rowIds, ...tail } = sliceTranscriptRange(
          nowIndexed.rows,
          nowIndexed.lookup,
          { fromOrdinal: 3, toOrdinal: 3, maxBytes: TRANSCRIPT_TAIL_MAX_BYTES },
          null,
        );
        expect(rowIds).toEqual([nowIndexed.entries[3].rowId]);
        const snapshot = windowedSnapshot({
          epoch: 1,
          rowCount: 4,
          tailFromOrdinal: 3,
          tailMessages: tail.messages,
          accumulatedFileChangeCount: 0,
        });
        cb.onWindowedSnapshot({
          ...snapshot,
          snapshot: {
            ...snapshot.snapshot,
            tail: {
              ...tail,
              messages: [...tail.messages],
              events: [...tail.events],
              incompleteRowIds: [...tail.incompleteRowIds],
            },
          },
        });
        deliverChunk(cb, 0, preIndex.entries.slice(0, 3), false);
        raiseActiveTurn(cb, "t-9");
        const wire =
          order === "newer sibling"
            ? transcript(
                [
                  reader,
                  {
                    ...current,
                    blocksVersion: 5,
                    blocks: [
                      ...prefix,
                      {
                        ...textBlock(
                          "interview-response",
                          "Indexed body with further sibling text",
                        ),
                        timestamp: 4,
                      },
                      question,
                    ],
                  },
                  steer,
                ],
                null,
              )
            : nowIndexed;
        deliverUpdate(cb, 4, 3, wire.entries[3]);
        if (order === "newer sibling") {
          const held = store
            .getState()
            .messages.find(
              (message) => message.messageId === current.messageId,
            );
          expect(held?.role === "assistant" && held.blocksVersion).toBe(4);
          expect(
            store.getState().transcriptWindow.passiveFollowBodyFences.get(3),
          ).toBe(wire.entries[3].rowId);
        }
        store.getState().requestFindReadOrdinal(2);
        const request = latestRequest(harness);
        expect(request).toMatchObject({ fromOrdinal: 2, toOrdinal: 2 });
        expect(store.getState().transcriptWindow.skeletonComplete).toBe(false);
        const installedQuestion = () =>
          blockOf(
            store
              .getState()
              .messages.find(
                (message) => message.messageId === current.messageId,
              ),
            question.blockId,
          );
        expect(installedQuestion()).toMatchObject({ status: "streaming" });
        const settlement = {
          hasBinaryPayload: false as const,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          blockId: question.blockId,
          resolvedAt: 6,
          settlementId: "foreground-interview",
          settlementSource: "gui" as const,
          delivery: null,
        };
        if (order === "lifecycle after turn settled") completeActiveTurn(cb);
        if (outcome === "answered") {
          cb.onInterviewAnswered({
            ...settlement,
            kind: "interviewAnswered",
            answers: [
              {
                questionId: null,
                question: "Which database?",
                values: ["PostgreSQL"],
                notes: null,
                selection: null,
              },
            ],
          });
        } else {
          cb.onInterviewErrored({
            ...settlement,
            kind: "interviewErrored",
            outcome,
            draftAnswers: [],
            reason: "Interview failed",
          });
        }
        const lifecycle = {
          status: outcome === "answered" ? "completed" : "errored",
          outcome,
        };
        expect(installedQuestion()).toMatchObject(lifecycle);
        if (
          [
            "turn settled",
            "successor active",
            "settled index observed",
          ].includes(order)
        ) {
          completeActiveTurn(cb);
          expect(store.getState().activeTurn).toBeNull();
        }
        if (order === "successor active") {
          raiseActiveTurn(cb, "next-turn");
          expect(store.getState().activeTurn?.turnId).toBe("next-turn");
        }
        if (order === "settled index observed") {
          const installed = store
            .getState()
            .messages.find(
              (message) => message.messageId === current.messageId,
            );
          if (installed === undefined)
            throw new Error("missing settled assistant");
          const settledIndex = transcript([reader, installed, steer], null);
          cb.onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            rowCount: 4,
            indexRevision: 2,
            changes: [
              {
                type: "updated",
                entries: [{ ordinal: 3, entry: settledIndex.entries[3] }],
              },
            ],
          });
          store.getState().requestFindReadOrdinal(3);
          const currentRequest = latestRequest(harness);
          expect(currentRequest.requestId).not.toBe(request.requestId);
          answer(cb, settledIndex, currentRequest);
          expect(installedQuestion()).toMatchObject(lifecycle);
        }
        const served = answer(cb, wire, request);
        expect(served.rowIds).toEqual([steer.messageId]);
        expect(served.incompleteRowIds).toEqual([]);
        expect(
          blockOf(
            served.messages.find(
              (message) => message.messageId === current.messageId,
            ),
            question.blockId,
          ),
        ).toMatchObject({ status: "streaming" });
        const observed = installedQuestion();
        const currentBody = store
          .getState()
          .messages.find((message) => message.messageId === current.messageId);
        expect(observed).toMatchObject(lifecycle);
        if (order === "newer sibling") {
          expect(blockOf(currentBody, "interview-response")).toMatchObject({
            text: "Indexed body with further sibling text",
          });
        }
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it.each(["replacement", "late original", "both lost", "released reader"])(
    "bounds replacement of a lost passive range (%s)",
    (scenario) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const harness = createWindowedHarness();
      try {
        const callbacks = harness.callbacks();
        const store = harness.handle.store;
        const reader = userMessage("lost-proof-reader", 1);
        const viewOf = (text: string) =>
          transcript(
            [
              reader,
              assistantWithBlocks("lost-proof-body", 2, "t-9", [
                textBlock("answer", text),
              ]),
            ],
            null,
          );
        const current = viewOf("Current answer");
        openConfirmedTranscript(harness, viewOf("Old answer"));
        publishTail(harness, current, null, true);
        deliverChunk(callbacks, 0, current.entries, true);
        const requestCount = harness.rangeRequests.length;
        const ordinal = 1;
        const rowId = current.entries[ordinal].rowId;
        const prove = () => {
          const state = store.getState();
          const window = state.transcriptWindow;
          const proven = currentWindowCanProveRow(window, window, {
            key: rowId,
            ordinal,
            model: { id: rowId },
          });
          if (!proven)
            state.requestPassiveFollowBodyProof(ordinal, reader.messageId);
          return proven;
        };
        expect(
          planTranscriptHydration(
            store.getState().transcriptWindow,
            { fromOrdinal: 0, toOrdinal: 2 },
            [],
          ),
        ).toBeNull();
        expect(prove()).toBe(false);
        const original = latestRequest(harness);
        expect(original).toMatchObject({
          fromOrdinal: ordinal,
          toOrdinal: ordinal,
        });
        vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
        expect(harness.rangeRequests).toHaveLength(requestCount + 1);
        if (scenario === "released reader") {
          store.getState().completePassiveFollowBodyProof(reader.messageId);
          vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
          expect(harness.rangeRequests).toHaveLength(requestCount + 1);
          answer(callbacks, current, original);
          expect(prove()).toBe(true);
          return;
        }
        vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS);
        expect(harness.rangeRequests).toHaveLength(requestCount + 2);
        const replacement = latestRequest(harness);
        expect(replacement).toMatchObject({
          fromOrdinal: ordinal,
          toOrdinal: ordinal,
        });
        expect(replacement.requestId).not.toBe(original.requestId);
        if (scenario === "both lost") {
          vi.advanceTimersByTime(6 * HYDRATION_REQUEST_TIMEOUT_MS);
          expect(prove()).toBe(false);
        } else {
          answer(
            callbacks,
            current,
            scenario === "late original" ? original : replacement,
          );
          expect(prove()).toBe(true);
          expect(
            blockOf(
              store
                .getState()
                .messages.find(
                  (message) => message.messageId === "lost-proof-body",
                ),
              "answer",
            ),
          ).toMatchObject({ text: "Current answer" });
        }
        expect(harness.rangeRequests).toHaveLength(requestCount + 2);
      } finally {
        harness.handle.dispose();
        vi.useRealTimers();
      }
    },
  );

  it.each(["Find", "jump", "held read"] as const)(
    "services queued passive proof when a %s is released without a reply",
    (owner) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const harness = createWindowedHarness();
      try {
        const store = harness.handle.store;
        const callbacks = harness.callbacks();
        const reader = userMessage("queued-proof-reader", 3);
        const body = assistantWithBlocks("queued-proof-body", 4, "proof-turn", [
          textBlock("answer", "Current queued answer"),
        ]);
        const view = transcript(
          [
            userMessage("unanswered-required-row", 1),
            oversizedMessage("queued-proof-tail-cut", 2),
            reader,
            body,
          ],
          null,
        );
        publishTail(harness, view, null, true);
        deliverChunk(callbacks, 0, view.entries, true);
        const state = store.getState;
        const requestRequired = () => {
          if (owner === "held read") return state().holdTranscriptOrdinal(0);
          if (owner !== "Find") return state().holdJumpTranscriptOrdinal(0);
          state().requestFindReadOrdinal(0);
          return () => state().requestFindReadOrdinal(null);
        };
        const release = requestRequired();
        const ordinary = latestRequest(harness);
        expect(ordinary).toMatchObject({ fromOrdinal: 0, toOrdinal: 0 });

        const { rowId } = view.entries[3];
        const window = () => state().transcriptWindow;
        const provesTarget = () =>
          currentWindowCanProveRow(window(), window(), {
            key: rowId,
            ordinal: 3,
            model: { id: rowId },
          });
        expect(provesTarget()).toBe(false);
        const count = harness.rangeRequests.length;
        const demand = () =>
          state().requestPassiveFollowBodyProof(2, reader.messageId);
        demand();
        expect(harness.rangeRequests).toHaveLength(count);

        release();
        expect(harness.rangeRequests).toHaveLength(count + 1);
        const passive = latestRequest(harness);
        expect(passive).toMatchObject({ fromOrdinal: 2, toOrdinal: 3 });
        expect(passive.requestId).not.toBe(ordinary.requestId);
        release();
        answerDecodedRange(callbacks, view, ordinary);
        const releasedId = view.entries[0].rowId;
        expect(
          currentWindowCanProveRow(window(), window(), {
            key: releasedId,
            ordinal: 0,
            model: { id: releasedId },
          }),
        ).toBe(false);
        expect(provesTarget()).toBe(false);
        expect(harness.rangeRequests).toHaveLength(count + 1);

        answerDecodedRange(callbacks, view, passive);
        expect(provesTarget()).toBe(true);
        expect(
          measuredAssistantSuffix(state(), reader.messageId, rowId),
        ).toMatchObject({
          text: ["Current queued answer"],
          proof: true,
        });
        demand();
        vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
        expect(harness.rangeRequests).toHaveLength(count + 1);
        state().completePassiveFollowBodyProof(reader.messageId);
      } finally {
        harness.handle.dispose();
        vi.useRealTimers();
      }
    },
  );

  function provisionalInterviewFixture(
    harness: WindowedHarness,
    continuation:
      | string
      | readonly { readonly blockId: string; readonly text: string }[],
  ) {
    const callbacks = harness.callbacks();
    const store = harness.handle.store;
    const reader = userMessage("provisional-interview-reader", 1);
    const turnId = "t-9";
    const blockId = "provisional-interview";
    openConfirmedTranscript(harness, transcript([reader], null));
    raiseActiveTurn(callbacks, turnId);
    const sendText = (id: string, text: string, timestamp: number): void => {
      const meta = {
        kind: "blockDelta" as const,
        hasBinaryPayload: false as const,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
      };
      callbacks.onBlockDelta({
        ...meta,
        event: { type: "text.delta", blockId: id, timestamp, delta: text },
      });
      callbacks.onBlockDelta({
        ...meta,
        event: { type: "text.completed", blockId: id, timestamp },
      });
    };
    sendText("provisional-sibling", "Sibling text", 3);
    callbacks.onBlockDelta({
      kind: "blockDelta",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      event: {
        type: "interview.requested",
        blockId,
        timestamp: 4,
        toolName: "AskUserQuestion",
        questions: [],
      },
    });
    callbacks.onInterviewRequested({
      kind: "interviewRequested",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      blockId,
      requestedAt: 4,
    });
    const inProgress = store.getState().liveAssistantMessage;
    expect(inProgress?.blocks[1]).toMatchObject({
      type: "interview",
      status: "streaming",
    });
    if (inProgress === null)
      throw new Error("Expected the provisional interview");
    const messageId = "durable-interview-message";
    const durable = assistantWithBlocks(messageId, 3, turnId, [
      ...inProgress.blocks,
    ]);
    const view = transcript([reader, durable], null);
    const rowId = view.entries[1].rowId;
    callbacks.onIndexChanged({
      kind: "indexChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      epoch: 1,
      rowCount: 2,
      indexRevision: 1,
      changes: [{ type: "appended", entries: [view.entries[1]] }],
    });
    const older = latestRequest(harness);
    expect(older).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
    expect(store.getState().messages.some((m) => m.role === "assistant")).toBe(
      false,
    );
    callbacks.onInterviewAnswered({
      kind: "interviewAnswered",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      blockId,
      answers: [
        {
          questionId: null,
          question: "Which database?",
          values: ["PostgreSQL"],
          notes: null,
          selection: null,
        },
      ],
      resolvedAt: 5,
      settlementId: "provisional-settlement",
      settlementSource: "gui",
      delivery: null,
    });
    const answered = store.getState().liveAssistantMessage;
    expect(answered?.blocks[1]).toMatchObject({
      status: "completed",
      outcome: "answered",
    });
    if (answered === null)
      throw new Error("Expected a settled provisional row");
    const siblings =
      typeof continuation === "string"
        ? [{ blockId: "provisional-continuation", text: continuation }]
        : continuation;
    for (const [index, { blockId: id, text }] of siblings.entries()) {
      sendText(id, text, 6 + index);
    }
    completeActiveTurn(callbacks);
    expect(store.getState().activeTurn).toBeNull();
    const afterIdle = store
      .getState()
      .messages.find((m) => m.role === "assistant");
    expect(afterIdle?.messageId).not.toBe(messageId);
    expect(blockOf(afterIdle, blockId)).toMatchObject({
      outcome: "answered",
    });
    if (afterIdle?.role !== "assistant")
      throw new Error("Expected the settled provisional assistant");
    return {
      afterIdle,
      blockId,
      callbacks,
      durable,
      messageId,
      older,
      reader,
      rowId,
      store,
      view,
    };
  }

  it.each([
    { serve: "named", evicted: false },
    { serve: "range", evicted: false },
    { serve: "named", evicted: true },
    { serve: "range", evicted: true },
  ] as const)(
    "withholds proof when a matching decision serves an older sibling ($serve, evicted=$evicted)",
    ({ serve, evicted }) => {
      const harness = createWindowedHarness();
      try {
        const continuation = "Continued answer from the live turn";
        const {
          afterIdle,
          callbacks,
          messageId,
          older,
          reader,
          rowId,
          store,
          view,
        } = provisionalInterviewFixture(harness, continuation);
        const witnessText = "Matching packet seated";
        const witness = textBlock("direct-handoff-witness", witnessText);
        const short = {
          ...afterIdle,
          messageId,
          blocksVersion: 20,
          blocks: [
            ...afterIdle.blocks.map((block) =>
              block.type === "text" &&
              block.blockId === "provisional-continuation"
                ? {
                    ...block,
                    text: "Continued",
                    timestamp: block.timestamp - 1,
                  }
                : block,
            ),
            witness,
          ],
        };
        let suffix: readonly OpenMessage[] = [];
        const publishIndex = (body: OpenMessage, indexRevision: number) => {
          const published = transcript([reader, body, ...suffix], null);
          const entry = published.entries[1];
          callbacks.onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            rowCount: published.entries.length,
            indexRevision,
            changes: [
              {
                type: "updated",
                entries: [{ ordinal: 1, entry }],
              },
            ],
          });
          return published;
        };
        const direct = publishIndex(short, 2);
        if (serve === "range") {
          answer(callbacks, view, older);
          store.getState().requestFindReadOrdinal(1);
          const admitted = latestRequest(harness);
          expect(admitted.requestId).not.toBe(older.requestId);
          expect(admitted.toOrdinal).toBe(1);
          expect(
            store.getState().transcriptWindow.passiveFollowBodyFences.has(1),
          ).toBe(false);
          answer(callbacks, direct, admitted);
          store.getState().requestFindReadOrdinal(null);
        } else {
          expect(
            store.getState().transcriptWindow.passiveFollowBodyFences.has(1),
          ).toBe(false);
          publishTail(harness, direct, 2, true);
        }
        const installed = measuredAssistantSuffix(
          store.getState(),
          reader.messageId,
          rowId,
        );
        expect(installed.text).toContain(witnessText);
        expect(installed.interviews).toEqual([
          { outcome: "answered", status: "completed" },
        ]);
        expect
          .soft(installed.text)
          .toEqual(["Sibling text", continuation, witnessText]);
        expect.soft(installed.proof).toBe(false);

        expect(
          store.getState().transcriptWindow.passiveFollowBodyFences.get(1),
        ).toBe(rowId);

        const nextRevision = evicted ? 4 : 3;
        if (evicted) {
          suffix = [
            userMessage("prefix-gap", 200),
            userMessage("prefix-tail", 201),
          ];
          const extended = transcript([reader, short, ...suffix], null);
          callbacks.onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            rowCount: extended.entries.length,
            indexRevision: 3,
            changes: [{ type: "appended", entries: extended.entries.slice(2) }],
          });
          store.getState().requestFindReadOrdinal(3);
          const messagesById = new Map(extended.lookup.messagesById);
          messagesById.delete("prefix-gap");
          const tail = answer(
            callbacks,
            { ...extended, lookup: { ...extended.lookup, messagesById } },
            latestRequest(harness),
          );
          expect(tail.rowIds).toContain(extended.entries[3].rowId);
          store.getState().requestFindReadOrdinal(null);
          const resident = store.getState().transcriptWindow;
          expect(resident.records.messages.has(messageId)).toBe(true);
          const cold = evictTranscriptWindowToEstimatedBudget(resident, 0, {
            visible: null,
            required: [],
            recordOverheadBytes: 0,
          });
          expect(cold.records.messages.has(messageId)).toBe(false);
          expect(
            cold.liveMessages.some(
              (message) => message.messageId === messageId,
            ),
          ).toBe(false);
          store.setState({ transcriptWindow: cold });
        }
        const nextWitness = "Another admitted short body";
        const repeated = {
          ...short,
          blocksVersion: 21,
          blocks: [
            ...short.blocks,
            textBlock("repeated-handoff-witness", nextWitness),
          ],
        };
        const firstRequestId = latestRequest(harness).requestId;
        const repeatedView = publishIndex(repeated, nextRevision);
        if (serve === "range") {
          if (evicted)
            store
              .getState()
              .reportVisibleTranscriptRange({ fromOrdinal: 0, toOrdinal: 4 });
          else store.getState().requestFindReadOrdinal(1);
          const retry = latestRequest(harness);
          expect(retry.requestId).not.toBe(firstRequestId);
          expect(retry.fromOrdinal).toBeLessThanOrEqual(1);
          expect(retry.toOrdinal).toBeGreaterThanOrEqual(1);
          answer(callbacks, repeatedView, retry);
          store.getState().requestFindReadOrdinal(null);
        } else {
          publishTail(harness, repeatedView, nextRevision, true);
        }
        const reseated = measuredAssistantSuffix(
          store.getState(),
          reader.messageId,
          rowId,
        );
        expect(reseated.text).toContain(nextWitness);
        expect(reseated.interviews).toEqual([
          { outcome: "answered", status: "completed" },
        ]);
        expect
          .soft(reseated.text)
          .toEqual([
            "Sibling text",
            evicted ? "Continued" : continuation,
            witnessText,
            nextWitness,
          ]);
        expect.soft(reseated.proof).toBe(false);
        expect
          .soft(
            store.getState().transcriptWindow.passiveFollowBodyFences.get(1),
          )
          .toBe(rowId);

        const caughtUp = {
          ...repeated,
          blocksVersion: 22,
          blocks: [
            ...afterIdle.blocks,
            witness,
            textBlock("repeated-handoff-witness", nextWitness),
          ],
        };
        const currentRevision = nextRevision + 1;
        publishTail(
          harness,
          publishIndex(caughtUp, currentRevision),
          currentRevision,
          true,
        );
        const final = measuredAssistantSuffix(
          store.getState(),
          reader.messageId,
          rowId,
        );
        expect(final.text).toEqual([
          "Sibling text",
          continuation,
          witnessText,
          nextWitness,
        ]);
        expect(final.proof).toBe(true);
        expect(
          store.getState().transcriptWindow.retainedAssistantSiblings.size,
        ).toBe(0);
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it.each(["named", "positional"] as const)(
    "keeps a retained prefix after an unconfirmed named tail and a short %s tail",
    (olderServe) => {
      const harness = createWindowedHarness();
      try {
        const continuation = "Continued answer protected across rebuild";
        const { afterIdle, callbacks, messageId, reader, rowId, store } =
          provisionalInterviewFixture(harness, continuation);
        const { blocksVersion: _blocksVersion, ...settled } = afterIdle;
        const full = { ...settled, messageId };
        const short = {
          ...full,
          blocks: full.blocks.map((block) =>
            block.type === "text" &&
            block.blockId === "provisional-continuation"
              ? { ...block, text: "Continued", timestamp: block.timestamp - 1 }
              : block,
          ),
        };
        const publishIndex = (body: OpenMessage, indexRevision: number) => {
          const view = transcript([reader, body], null);
          callbacks.onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            rowCount: view.entries.length,
            indexRevision,
            changes: [
              {
                type: "updated",
                entries: [{ ordinal: 1, entry: view.entries[1] }],
              },
            ],
          });
          return view;
        };
        const window = () => store.getState().transcriptWindow;
        const measured = () =>
          measuredAssistantSuffix(store.getState(), reader.messageId, rowId);
        const text = ["Sibling text", continuation];

        publishTail(harness, publishIndex(short, 2), 2, true);
        expect(window().retainedAssistantSiblings.has(messageId)).toBe(true);
        expect(measured()).toMatchObject({ text, proof: false });

        const rebuild = transcript([reader, full], null);
        publishTail(harness, rebuild, null, true);
        expect(window().skeletonComplete).toBe(false);
        expect
          .soft(window().retainedAssistantSiblings.has(messageId))
          .toBe(true);
        deliverChunk(callbacks, 0, rebuild.entries, true);
        expect(window().skeletonComplete).toBe(true);

        const witnessText = "Later tail was seated";
        const witness = textBlock("later-short-witness", witnessText);
        const older = { ...short, blocks: [...short.blocks, witness] };
        publishTail(harness, publishIndex(older, 3), 3, olderServe === "named");
        expect.soft(measured()).toMatchObject({
          text: [...text, witnessText],
          interviews: [{ outcome: "answered", status: "completed" }],
          proof: false,
        });
        expect
          .soft(window().retainedAssistantSiblings.has(messageId))
          .toBe(true);

        const current = { ...full, blocks: [...full.blocks, witness] };
        publishTail(harness, publishIndex(current, 4), 4, true);
        expect(measured()).toMatchObject({
          text: [...text, witnessText],
          interviews: [{ outcome: "answered", status: "completed" }],
          proof: true,
        });
        expect(window().retainedAssistantSiblings.has(messageId)).toBe(false);
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it.each([
    { phase: "held revision", body: "shorter" },
    { phase: "same-epoch rebuild", body: "shorter" },
    { phase: "held revision", body: "missing sibling" },
  ] as const)(
    "keeps a retained sibling through a versionless positional tail at $phase ($body)",
    ({ phase, body }) => {
      const harness = createWindowedHarness();
      try {
        const continuation = "Continued answer from the live turn";
        const { afterIdle, callbacks, messageId, reader, rowId, store } =
          provisionalInterviewFixture(harness, continuation);
        const short = {
          ...afterIdle,
          messageId,
          blocksVersion: 20,
          blocks: afterIdle.blocks.map((block) =>
            block.type === "text" &&
            block.blockId === "provisional-continuation"
              ? { ...block, text: "Continued", timestamp: block.timestamp - 1 }
              : block,
          ),
        };
        const publishIndex = (body: OpenMessage, indexRevision: number) => {
          const view = transcript([reader, body], null);
          callbacks.onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            rowCount: view.entries.length,
            indexRevision,
            changes: [
              {
                type: "updated",
                entries: [{ ordinal: 1, entry: view.entries[1] }],
              },
            ],
          });
          return view;
        };
        const installedBlocks = () =>
          store.getState().transcriptWindow.records.messages.get(messageId)
            ?.record;
        const measured = () =>
          measuredAssistantSuffix(store.getState(), reader.messageId, rowId);

        publishTail(harness, publishIndex(short, 2), 2, true);
        expect(
          blockOf(installedBlocks(), "provisional-continuation"),
        ).toMatchObject({
          text: continuation,
        });
        expect(measured().proof).toBe(false);
        expect(
          store
            .getState()
            .transcriptWindow.retainedAssistantSiblings.has(messageId),
        ).toBe(true);
        expect(store.getState().transcriptWindow.liveMessages).toHaveLength(0);

        const witnessText = "Positional body seated";
        const witness = textBlock("positional-tail-witness", witnessText);
        const { blocksVersion: _blocksVersion, ...oldBody } = short;
        const blocks =
          body === "shorter"
            ? oldBody.blocks
            : oldBody.blocks.filter(
                (block) => block.blockId !== "provisional-continuation",
              );
        const positional = { ...oldBody, blocks: [...blocks, witness] };
        const view = publishIndex(positional, 3);
        const { rowIds, ...tail } = sliceTranscriptTail(
          view.rows,
          view.lookup,
          TRANSCRIPT_TAIL_MAX_BYTES,
          null,
        );
        expect(rowIds).toContain(rowId);
        const frame = windowedSnapshot({
          epoch: 1,
          rowCount: view.entries.length,
          tailFromOrdinal: tail.fromOrdinal,
          tailMessages: tail.messages,
          accumulatedFileChangeCount: 0,
          indexRevision: phase === "held revision" ? 3 : null,
        });
        const decoded = openChatTranscriptWindowSchema.parse(tail);
        expect(decoded.rowIds).toBeUndefined();
        const priorClock = store.getState().transcriptWindow.clock;
        callbacks.onWindowedSnapshot({
          ...frame,
          snapshot: { ...frame.snapshot, tail: decoded },
        });
        expect(store.getState().transcriptWindow.clock).toBeGreaterThan(
          priorClock,
        );
        const expectedWitness = body === "shorter" ? [witnessText] : [];
        if (body === "shorter")
          expect(blockOf(installedBlocks(), witness.blockId)).toEqual(witness);
        expect
          .soft(blockOf(installedBlocks(), "provisional-continuation"))
          .toMatchObject({
            text: continuation,
          });
        if (phase === "same-epoch rebuild")
          deliverChunk(callbacks, 0, view.entries, true);
        const withheld = measured();
        expect
          .soft(withheld.text)
          .toEqual(["Sibling text", continuation, ...expectedWitness]);
        expect(withheld.interviews).toEqual([
          { outcome: "answered", status: "completed" },
        ]);
        expect(withheld.proof).toBe(false);

        const caughtUp = {
          ...positional,
          blocks: [...afterIdle.blocks, witness],
        };
        publishTail(harness, publishIndex(caughtUp, 4), 4, true);
        const current = measured();
        expect(current.text).toEqual([
          "Sibling text",
          continuation,
          witnessText,
        ]);
        expect(current.interviews).toEqual([
          { outcome: "answered", status: "completed" },
        ]);
        expect(current.proof).toBe(true);
        expect(
          store.getState().transcriptWindow.retainedAssistantSiblings.size,
        ).toBe(0);
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it.each(["moved", "duplicated", "removed", "record replaced"] as const)(
    "keeps retained sibling proof tied to current ownership (%s)",
    (identity) => {
      const harness = createWindowedHarness();
      try {
        const continuation = "Continued answer before index recovery";
        const { afterIdle, callbacks, messageId, reader, rowId, store } =
          provisionalInterviewFixture(harness, continuation);
        const short = {
          ...afterIdle,
          messageId,
          blocksVersion: 20,
          blocks: afterIdle.blocks.map((block) =>
            block.type === "text" &&
            block.blockId === "provisional-continuation"
              ? { ...block, text: "Continued", timestamp: block.timestamp - 1 }
              : block,
          ),
        };
        const held = transcript([reader, short], null);
        callbacks.onIndexChanged({
          kind: "indexChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          epoch: 1,
          rowCount: 2,
          indexRevision: 2,
          changes: [
            {
              type: "updated",
              entries: [{ ordinal: 1, entry: held.entries[1] }],
            },
          ],
        });
        publishTail(harness, held, 2, true);
        expect(
          store.getState().transcriptWindow.passiveFollowBodyFences.get(1),
        ).toBe(rowId);

        if (identity === "record replaced") {
          const replacementText = "Current text from the replacement record";
          const replacement = {
            ...short,
            messageId: "replacement-durable-assistant",
            blocksVersion: 21,
            blocks: [textBlock("replacement-body", replacementText)],
          };
          const current = transcript([reader, replacement], null);
          expect(current.entries[1].rowId).toBe(rowId);
          callbacks.onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            rowCount: 2,
            indexRevision: 3,
            changes: [
              {
                type: "updated",
                entries: [{ ordinal: 1, entry: current.entries[1] }],
              },
            ],
          });
          publishTail(harness, current, 3, true);
          const installed = measuredAssistantSuffix(
            store.getState(),
            reader.messageId,
            rowId,
          );
          expect(installed.text).toEqual([replacementText]);
          expect
            .soft(
              store
                .getState()
                .transcriptWindow.retainedAssistantSiblings.has(messageId),
            )
            .toBe(false);
          expect.soft(installed.proof).toBe(true);
          return;
        }

        const inserted = userMessage("inserted-ahead-of-sibling", 2);
        const final =
          identity === "removed"
            ? userMessage("replacement-of-sibling", 3)
            : short;
        const replacement = transcript([reader, inserted, final], null);
        const entries = replacement.entries.slice();
        if (identity === "duplicated") entries[1] = entries[2];
        callbacks.onIndexChanged({
          kind: "indexChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          epoch: 1,
          rowCount: entries.length,
          indexRevision: 3,
          changes: [{ type: "reindexed" }],
        });
        expect(store.getState().transcriptWindow.invalidated).toBe(true);
        expect(
          store
            .getState()
            .transcriptWindow.retainedAssistantSiblings.has(messageId),
        ).toBe(true);
        publishTail(harness, replacement, null, true);
        deliverChunk(callbacks, 0, entries.slice(0, 2), false);
        expect(
          store
            .getState()
            .transcriptWindow.retainedAssistantSiblings.has(messageId),
        ).toBe(true);
        deliverChunk(callbacks, 2, entries.slice(2), true);
        const settled = store.getState().transcriptWindow;
        expect(settled.skeletonComplete).toBe(true);
        const scoped =
          settled.retainedAssistantSiblings.get(messageId)?.prefixes[0]?.rows;
        if (identity === "removed") {
          expect(scoped).toBeUndefined();
          publishTail(harness, replacement, 3, true);
          const current = store.getState().transcriptWindow;
          expect(
            currentWindowCanProveRow(current, current, {
              key: entries[2].rowId,
              ordinal: 2,
              model: { id: entries[2].rowId },
            }),
          ).toBe(true);
        } else {
          expect([...(scoped ?? [])]).toEqual(
            identity === "duplicated"
              ? [
                  [1, rowId],
                  [2, rowId],
                ]
              : [[2, rowId]],
          );
          expect(
            currentWindowCanProveRow(settled, settled, {
              key: rowId,
              ordinal: 2,
              model: { id: rowId },
            }),
          ).toBe(false);
        }
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it("bounds pending sibling evidence and fails closed only across overflowed rows", () => {
    const harness = createWindowedHarness();
    try {
      const continuation = "Continued answer";
      const { afterIdle, callbacks, messageId, reader, rowId, store } =
        provisionalInterviewFixture(harness, continuation);
      const live = Array.from(
        { length: MAX_RETAINED_ASSISTANT_SIBLING_PREFIXES + 1 },
        (_, index) => {
          const turnId =
            index === 0
              ? assistantTurnKey(afterIdle)
              : `capacity-turn-${index}`;
          return {
            ...afterIdle,
            messageId: transientLiveAssistantMessageId(turnId),
            turnId,
            startedAt: index + 3,
            timestamp: index + 3,
          };
        },
      );
      const full = live.map((message, index) => ({
        ...message,
        messageId: index === 0 ? messageId : `capacity-record-${index}`,
        blocksVersion: 20,
      }));
      const short = full.map((message) => ({
        ...message,
        blocks: message.blocks.map((block) =>
          block.type === "text" && block.blockId === "provisional-continuation"
            ? { ...block, text: "Continued", timestamp: block.timestamp - 1 }
            : block,
        ),
      }));
      const first = transcript([reader, ...short], null);
      store.setState({
        transcriptWindow: {
          ...store.getState().transcriptWindow,
          liveMessages: live,
        },
      });
      callbacks.onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        epoch: 1,
        rowCount: first.entries.length,
        indexRevision: 2,
        changes: [
          {
            type: "updated",
            entries: [{ ordinal: 1, entry: first.entries[1] }],
          },
          { type: "appended", entries: first.entries.slice(2) },
        ],
      });
      publishTail(harness, first, 2, true);

      const window = () => store.getState().transcriptWindow;
      const count = [...window().retainedAssistantSiblings.values()].reduce(
        (sum, { prefixes }) => sum + prefixes.length,
        0,
      );
      expect(count).toBe(MAX_RETAINED_ASSISTANT_SIBLING_PREFIXES);
      expect(window().untrackedRetainedSiblingRows).toEqual(new Set([rowId]));

      const caughtUp = transcript([reader, ...full], null);
      callbacks.onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        epoch: 1,
        rowCount: caughtUp.entries.length,
        indexRevision: 3,
        changes: [
          {
            type: "updated",
            entries: caughtUp.entries
              .slice(1)
              .map((entry, index) => ({ ordinal: index + 1, entry })),
          },
        ],
      });
      publishTail(harness, caughtUp, 3, true);
      const current = window();
      expect(current.retainedAssistantSiblings.size).toBe(0);
      expect(current.untrackedRetainedSiblingRows).toEqual(new Set([rowId]));
      const terminal = caughtUp.entries.length - 1;
      const terminalRow = caughtUp.entries[terminal].rowId;
      expect(
        currentWindowCanProveRow(current, current, {
          key: terminalRow,
          ordinal: terminal,
          model: { id: terminalRow },
        }),
      ).toBe(true);
      expect(
        currentWindowCanProveRow(current, current, {
          key: rowId,
          ordinal: 1,
          model: { id: rowId },
        }),
      ).toBe(false);
      expect(
        planPassiveFollowBodyRefresh(current, {
          fromOrdinal: 1,
          toOrdinal: current.rowCount,
        }),
      ).toBeNull();
      const sent = harness.rangeRequests.length;
      store
        .getState()
        .requestPassiveFollowBodyProof(1, "capacity-older-reader");
      store
        .getState()
        .requestPassiveFollowBodyProof(1, "capacity-older-reader");
      expect(harness.rangeRequests).toHaveLength(sent);
      expect(estimatedTranscriptWindowBytes(current)).toBeGreaterThan(
        estimatedTranscriptWindowBytes({
          ...current,
          untrackedRetainedSiblingRows: new Set(),
        }),
      );

      const reindexed = applyIndexChange(current, {
        epoch: 2,
        rowCount: current.rowCount,
        indexRevision: 1,
        changes: [{ type: "reindexed" }],
        activeTurnId: null,
      });
      expect(reindexed.untrackedRetainedSiblingRows.size).toBe(0);

      callbacks.onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        epoch: 1,
        rowCount: caughtUp.entries.length,
        indexRevision: 4,
        changes: [{ type: "reindexed" }],
      });
      expect(window().untrackedRetainedSiblingRows.has(rowId)).toBe(true);
      const shifted = [...caughtUp.entries];
      [shifted[1], shifted[2]] = [shifted[2], shifted[1]];
      publishTail(harness, caughtUp, null, true);
      deliverChunk(callbacks, 0, shifted, true);
      expect(window().skeleton[2]?.rowId).toBe(rowId);
      expect(window().untrackedRetainedSiblingRows.has(rowId)).toBe(true);
      expect(
        planPassiveFollowBodyRefresh(window(), {
          fromOrdinal: 2,
          toOrdinal: current.rowCount,
        }),
      ).toBeNull();

      const trimmed = transcript([reader, ...full.slice(1)], null);
      publishTail(harness, trimmed, null, true);
      deliverChunk(callbacks, 0, trimmed.entries, true);
      expect(window().untrackedRetainedSiblingRows.size).toBe(0);
    } finally {
      harness.handle.dispose();
    }
  });

  it.each([
    { facts: 128, retirement: "matching prefixes" },
    { facts: 129, retirement: "row removal" },
    { facts: 129, retirement: "new epoch" },
  ] as const)(
    "checks $facts retained sibling facts on one row through $retirement",
    ({ facts, retirement }) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const harness = createWindowedHarness();
      try {
        const siblings = Array.from({ length: facts }, (_, index) => ({
          blockId: `sibling-${index}`,
          text: `Partial ${index} plus its continuation`,
        }));
        const shortText = new Map(
          siblings.map(({ blockId }, index) => [blockId, `Partial ${index}`]),
        );
        const { afterIdle, callbacks, messageId, reader, rowId, store } =
          provisionalInterviewFixture(harness, siblings);
        const full = { ...afterIdle, messageId, blocksVersion: 20 };
        const short = {
          ...full,
          blocks: full.blocks.map((block) => {
            const text = shortText.get(block.blockId);
            return block.type === "text" && text !== undefined
              ? { ...block, text, timestamp: block.timestamp - 1 }
              : block;
          }),
        };
        const window = () => store.getState().transcriptWindow;
        const installed = () => {
          const record = window().records.messages.get(messageId)?.record;
          if (record?.role !== "assistant")
            throw new Error("Expected the seated assistant");
          return record;
        };
        const provesSuffix = () =>
          measuredAssistantSuffix(store.getState(), reader.messageId, rowId)
            .proof;
        const index = (
          view: PublishedTranscript,
          indexRevision: number,
          changes: Parameters<
            ChatStreamCallbacks["onIndexChanged"]
          >[0]["changes"],
        ) =>
          callbacks.onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            rowCount: view.entries.length,
            indexRevision,
            changes,
          });
        const updateBody = (view: PublishedTranscript, revision: number) =>
          index(view, revision, [
            {
              type: "updated",
              entries: [{ ordinal: 1, entry: view.entries[1] }],
            },
          ]);

        const first = transcript([reader, short], null);
        expect(first.entries.map((entry) => entry.rowId)).toEqual([
          reader.messageId,
          rowId,
        ]);
        updateBody(first, 2);
        publishTail(harness, first, 2, true);
        expect(installed().blocks).toEqual(full.blocks);
        expect(provesSuffix()).toBe(false);

        if (retirement === "matching prefixes") {
          expect(
            window().retainedAssistantSiblings.get(messageId)?.prefixes,
          ).toHaveLength(128);
          expect(window().untrackedRetainedSiblingRows.size).toBe(0);
          const caughtUp = transcript([reader, full], null);
          updateBody(caughtUp, 3);
          publishTail(harness, caughtUp, 3, true);
          expect(window().retainedAssistantSiblings.size).toBe(0);
          expect(provesSuffix()).toBe(true);
          return;
        }

        expect(window().retainedAssistantSiblings.size).toBe(0);
        expect(window().untrackedRetainedSiblingRows).toEqual(new Set([rowId]));
        // A separate tail span leaves the assistant body eligible for eviction.
        const gap = userMessage("overflow-gap", 200);
        const terminal = userMessage("overflow-terminal", 201);
        const appended = transcript([reader, short, gap, terminal], null);
        index(appended, 3, [
          { type: "appended", entries: appended.entries.slice(2) },
        ]);
        store.getState().requestFindReadOrdinal(3);
        const messagesById = new Map(appended.lookup.messagesById);
        messagesById.delete(gap.messageId);
        answer(
          callbacks,
          { ...appended, lookup: { ...appended.lookup, messagesById } },
          latestRequest(harness),
        );
        store.getState().requestFindReadOrdinal(null);
        const cold = evictTranscriptWindowToEstimatedBudget(window(), 0, {
          visible: null,
          required: [],
          recordOverheadBytes: 0,
        });
        expect(cold.records.messages.has(messageId)).toBe(false);
        expect(cold.liveMessages).toEqual([]);
        store.setState({ transcriptWindow: cold });

        const witness = textBlock("overflow-replay", "Another indexed write");
        const stale = {
          ...short,
          blocksVersion: 21,
          blocks: [...short.blocks, witness],
        };
        const staleView = transcript([reader, stale, gap, terminal], null);
        const caughtUp = transcript(
          [
            reader,
            { ...full, blocksVersion: 22, blocks: [...full.blocks, witness] },
            gap,
            terminal,
          ],
          null,
        );
        updateBody(staleView, 4);
        const named = publishTail(harness, staleView, 4, true);
        expect(named.rowIds).toContain(rowId);
        expect(named.incompleteRowIds).toEqual([]);
        expect(window().skeletonComplete).toBe(true);
        expect(window().indexRevision).toBe(4);
        expect(window().skeleton[1]).toEqual(staleView.entries[1]);
        const indexedDigest = window().skeleton[1]?.bodyDigest;
        expect(indexedDigest).not.toBe(first.entries[1].bodyDigest);
        expect(indexedDigest).not.toBe(caughtUp.entries[1].bodyDigest);
        const wire = transcript(named.messages, null);
        expect(wire.entries[1].bodyDigest).toBe(indexedDigest);
        expect(installed()).toEqual(stale);
        expect(
          transcript([reader, installed(), gap, terminal], null).entries[1]
            .bodyDigest,
        ).toBe(indexedDigest);
        expect(window().passiveFollowBodyFences.get(1)).toBeUndefined();
        expect(provesSuffix(), "short body with the current digest").toBe(
          false,
        );

        const requests = harness.rangeRequests.length;
        const resnapshots = harness.resnapshotCount();
        const demand = () =>
          store.getState().requestPassiveFollowBodyProof(1, reader.messageId);
        demand();
        demand();
        vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
        expect(harness.rangeRequests).toHaveLength(requests);
        expect(harness.resnapshotCount()).toBe(resnapshots);

        updateBody(caughtUp, 5);
        const currentTail = publishTail(harness, caughtUp, 5, true);
        expect(installed().blocks).toEqual([...full.blocks, witness]);
        expect(window().untrackedRetainedSiblingRows).toEqual(new Set([rowId]));
        expect(provesSuffix()).toBe(false);
        const caughtUpRequests = harness.rangeRequests.length;
        demand();
        expect(harness.rangeRequests).toHaveLength(caughtUpRequests);
        expect(harness.resnapshotCount()).toBe(resnapshots);

        const epoch = retirement === "new epoch" ? 2 : 1;
        const next =
          retirement === "new epoch"
            ? caughtUp
            : transcript([reader, gap, terminal], null);
        if (epoch === 1) {
          index(next, 6, [{ type: "reindexed" }]);
          publishTail(harness, next, null, true);
          deliverChunk(callbacks, 0, next.entries.slice(0, 1), false);
          expect(window().untrackedRetainedSiblingRows).toEqual(
            new Set([rowId]),
          );
          deliverChunk(callbacks, 1, next.entries.slice(1), true);
          publishTail(harness, next, 6, true);
        } else {
          const frame = windowedSnapshot({
            epoch,
            rowCount: next.entries.length,
            tailFromOrdinal: currentTail.fromOrdinal,
            tailMessages: currentTail.messages,
            accumulatedFileChangeCount: 0,
          });
          callbacks.onWindowedSnapshot({
            ...frame,
            snapshot: { ...frame.snapshot, tail: currentTail },
          });
          callbacks.onSkeletonChunk({
            kind: "skeletonChunk",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            chunk: {
              epoch,
              fromOrdinal: 0,
              entries: [...next.entries],
              isFinal: true,
            },
          });
          callbacks.onWindowedSnapshot({
            ...frame,
            snapshot: {
              ...frame.snapshot,
              tail: currentTail,
              indexRevision: 1,
            },
          });
        }
        const current = window();
        expect(current.epoch).toBe(epoch);
        expect(current.skeletonComplete).toBe(true);
        expect(current.untrackedRetainedSiblingRows.size).toBe(0);
        const row = next.entries[1].rowId;
        expect(
          currentWindowCanProveRow(current, current, {
            key: row,
            ordinal: 1,
            model: { id: row },
          }),
        ).toBe(true);
      } finally {
        harness.handle.dispose();
        vi.useRealTimers();
      }
    },
  );

  it.each(["named", "range"] as const)(
    "keeps a newer sibling until the corrected %s body catches up",
    (serve) => {
      const harness = createWindowedHarness();
      try {
        const continuation = "Continued answer from a newer live delta";
        const {
          afterIdle,
          blockId,
          callbacks,
          durable,
          messageId,
          older,
          reader,
          rowId,
          store,
        } = provisionalInterviewFixture(harness, continuation);
        if (durable.role !== "assistant")
          throw new Error("Expected the durable assistant");
        const opening = durable.blocks.find(
          (block) => block.blockId === blockId,
        );
        if (opening?.type !== "interview")
          throw new Error("Expected the opening interview");
        const settled = afterIdle.blocks.find(
          (block) => block.blockId === blockId,
        );
        if (settled?.type !== "interview")
          throw new Error("Expected the settled interview");
        const waiting = {
          ...afterIdle,
          messageId,
          blocksVersion: 20,
          blocks: afterIdle.blocks.map((block) => {
            if (
              block.type === "text" &&
              block.blockId === "provisional-continuation"
            )
              return {
                ...block,
                text: "Continued",
                timestamp: block.timestamp - 1,
              };
            if (block.type === "interview" && block.blockId === blockId)
              return { ...opening, blockId: "unrelated-interview" };
            return block;
          }),
        };
        const publishIndex = (body: OpenMessage, indexRevision: number) => {
          const published = transcript([reader, body], null);
          callbacks.onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            rowCount: 2,
            indexRevision,
            changes: [
              {
                type: "updated",
                entries: [{ ordinal: 1, entry: published.entries[1] }],
              },
            ],
          });
          return published;
        };
        const first = publishIndex(waiting, 2);
        publishTail(harness, first, 2, true);
        const before = measuredAssistantSuffix(
          store.getState(),
          reader.messageId,
          rowId,
        );
        expect(before.text).toEqual(["Sibling text", continuation]);
        expect(before.proof).toBe(false);
        expect(before.interviews).toEqual([
          { outcome: null, status: "streaming" },
          { outcome: "answered", status: "completed" },
        ]);
        expect(
          store
            .getState()
            .transcriptWindow.liveMessages.some(
              (message) =>
                blockOf(message, "provisional-continuation") !== undefined,
            ),
        ).toBe(false);

        const witness = "The corrected owner packet landed";
        const corrected = {
          ...waiting,
          blocksVersion: 21,
          blocks: [
            ...waiting.blocks.map((block) =>
              block.type === "interview" &&
              block.blockId === "unrelated-interview"
                ? settled
                : block,
            ),
            textBlock("owner-witness", witness),
          ],
        };
        const second = publishIndex(corrected, 3);
        answer(callbacks, first, older);
        if (serve === "range") {
          store
            .getState()
            .requestPassiveFollowBodyProof(1, "handoff-after-named");
          const admitted = latestRequest(harness);
          expect(admitted.requestId).not.toBe(older.requestId);
          expect(admitted.toOrdinal).toBe(1);
          answer(callbacks, second, admitted);
        } else {
          publishTail(harness, second, 3, true);
        }
        const seated = measuredAssistantSuffix(
          store.getState(),
          reader.messageId,
          rowId,
        );
        expect(seated.text).toContain(witness);
        expect(seated.interviews).toEqual([
          { outcome: "answered", status: "completed" },
        ]);
        expect
          .soft(seated.text)
          .toEqual(["Sibling text", continuation, witness]);
        expect.soft(seated.proof).toBe(false);

        const caughtUp = {
          ...corrected,
          blocksVersion: 22,
          blocks: [...afterIdle.blocks, textBlock("owner-witness", witness)],
        };
        publishTail(harness, publishIndex(caughtUp, 4), 4, true);
        const final = measuredAssistantSuffix(
          store.getState(),
          reader.messageId,
          rowId,
        );
        expect(final.text).toEqual(["Sibling text", continuation, witness]);
        expect(final.proof).toBe(true);
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it("waits for matching referenced image resolution before confirming a sibling prefix", () => {
    const harness = createWindowedHarness();
    try {
      const continuation = "Continued answer with ![Diagram](diagram.png)";
      const {
        afterIdle,
        callbacks,
        messageId,
        older,
        reader,
        rowId,
        store,
        view,
      } = provisionalInterviewFixture(harness, continuation);
      const short = {
        ...afterIdle,
        messageId,
        blocksVersion: 20,
        blocks: afterIdle.blocks.map((block) =>
          block.type === "text" && block.blockId === "provisional-continuation"
            ? { ...block, text: "Continued", timestamp: block.timestamp - 1 }
            : block,
        ),
      };
      const publishIndex = (body: OpenMessage, indexRevision: number) => {
        const projected = transcript([reader, body], null);
        callbacks.onIndexChanged({
          kind: "indexChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          epoch: 1,
          rowCount: 2,
          indexRevision,
          changes: [
            {
              type: "updated",
              entries: [{ ordinal: 1, entry: projected.entries[1] }],
            },
          ],
        });
        return projected;
      };
      publishTail(harness, publishIndex(short, 2), 2, true);
      expect(
        store
          .getState()
          .transcriptWindow.retainedAssistantSiblings.has(messageId),
      ).toBe(true);

      const resolution = {
        source: "./diagram.png",
        canonicalSource: "diagram.png",
        state: "resolved" as const,
        attachmentHash: "b".repeat(64),
        mediaType: "image/png" as const,
        width: null,
        height: null,
      };
      callbacks.onBlockDelta(
        createImageResolutionUpdatedFrame({
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          event: {
            type: "image_resolution.updated",
            blockId: messageId,
            messageId,
            turnId: assistantTurnKey(afterIdle),
            timestamp: 200,
            entry: resolution,
          },
        }),
      );
      const olderImageBody = {
        ...short,
        blocksVersion: 19,
        blocks: afterIdle.blocks,
        imageResolutions: [{ ...resolution, attachmentHash: "a".repeat(64) }],
      };
      const olderImage = publishIndex(olderImageBody, 3);
      answer(callbacks, view, older);
      store.getState().requestFindReadOrdinal(1);
      const currentRead = latestRequest(harness);
      expect(currentRead.requestId).not.toBe(older.requestId);
      answer(callbacks, olderImage, currentRead);
      store.getState().requestFindReadOrdinal(null);
      const waiting = store.getState().transcriptWindow;
      expect(waiting.records.messages.get(messageId)?.record).toMatchObject({
        imageResolutions: [resolution],
      });
      const seated = measuredAssistantSuffix(
        store.getState(),
        reader.messageId,
        rowId,
      );
      expect(seated.text).toEqual(["Sibling text", continuation]);
      expect(seated.proof).toBe(false);
      expect(waiting.retainedAssistantSiblings.has(messageId)).toBe(true);

      const currentBody = {
        ...olderImageBody,
        blocksVersion: 21,
        imageResolutions: [resolution],
      };
      publishTail(harness, publishIndex(currentBody, 4), 4, true);
      expect(
        store.getState().transcriptWindow.retainedAssistantSiblings.size,
      ).toBe(0);
      const confirmed = measuredAssistantSuffix(
        store.getState(),
        reader.messageId,
        rowId,
      );
      expect(confirmed.text).toEqual(["Sibling text", continuation]);
      expect(confirmed.interviews).toEqual([
        { outcome: "answered", status: "completed" },
      ]);
      expect(confirmed.proof).toBe(true);
    } finally {
      harness.handle.dispose();
    }
  });

  it.each(
    (["named", "range"] as const).flatMap((serve) =>
      [
        { source: "diagram.png", canonicalSource: null, changed: false },
        {
          source: "my%20diagram.png",
          canonicalSource: "my diagram.png",
          changed: false,
        },
        {
          source: "literal%2520percent.png",
          exact: true,
          canonicalSource: "literal%20percent.png",
          changed: true,
        },
        {
          source: "my%2520diagram.png",
          canonicalSource: "my diagram.png",
          changed: true,
        },
      ].map((image) => ({ serve, ...image })),
    ),
  )(
    "reconciles an image sibling in a $serve serve ($source, referenced resolution changed=$changed)",
    ({ serve, source, canonicalSource, changed, exact }) => {
      const harness = createWindowedHarness();
      try {
        const continuation =
          "Continued answer with a diagram\n\n![Diagram](" + source + ")";
        const {
          afterIdle,
          blockId,
          callbacks,
          durable,
          messageId,
          older,
          reader,
          rowId,
          store,
        } = provisionalInterviewFixture(harness, continuation);
        if (durable.role !== "assistant")
          throw new Error("Expected the durable assistant");
        const opening = durable.blocks.find(
          (block) => block.blockId === blockId,
        );
        if (opening?.type !== "interview")
          throw new Error("Expected the opening interview");
        const short = {
          ...afterIdle,
          messageId,
          blocks: afterIdle.blocks.map((block) => {
            if (
              block.type === "text" &&
              block.blockId === "provisional-continuation"
            )
              return {
                ...block,
                text: "Continued",
                timestamp: block.timestamp - 1,
              };
            if (block.type === "interview" && block.blockId === blockId)
              return { ...opening, blockId: "unrelated-interview" };
            return block;
          }),
        };
        const publishIndex = (body: OpenMessage, indexRevision: number) => {
          const published = transcript([reader, body], null);
          callbacks.onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            rowCount: 2,
            indexRevision,
            changes: [
              {
                type: "updated",
                entries: [{ ordinal: 1, entry: published.entries[1] }],
              },
            ],
          });
          return published;
        };
        const first = publishIndex(short, 2);
        publishTail(harness, first, 2, true);
        const before = measuredAssistantSuffix(
          store.getState(),
          reader.messageId,
          rowId,
        );
        expect(before.text).toEqual(["Sibling text", continuation]);
        expect(before.proof).toBe(false);

        const image =
          canonicalSource === null
            ? null
            : {
                source: exact ? source : "./" + source,
                canonicalSource,
                width: 160,
                height: 90,
                state: "resolved" as const,
                attachmentHash: "a".repeat(64),
                mediaType: "image/png" as const,
              };
        if (image !== null) {
          callbacks.onBlockDelta(
            createImageResolutionUpdatedFrame({
              epicId: EPIC_ID,
              chatId: CHAT_ID,
              event: {
                type: "image_resolution.updated",
                blockId: messageId,
                messageId,
                turnId: assistantTurnKey(afterIdle),
                timestamp: 200,
                entry: image,
              },
            }),
          );
          expect(
            store.getState().transcriptWindow.records.messages.get(messageId)
              ?.record,
          ).toMatchObject({ imageResolutions: [image] });
        }
        const unrelated = "A second image\n\n![Graph](other.png)";
        const secondBody = {
          ...short,
          imageResolutions: [
            ...(image === null
              ? []
              : [
                  {
                    ...image,
                    attachmentHash: changed
                      ? "c".repeat(64)
                      : image.attachmentHash,
                  },
                ]),
            {
              source: "other.png",
              canonicalSource: "other.png",
              width: 160,
              height: 90,
              state: "resolved" as const,
              attachmentHash: "b".repeat(64),
              mediaType: "image/png" as const,
            },
          ],
          blocks: [...short.blocks, textBlock("second-image", unrelated)],
        };
        const second = publishIndex(secondBody, 3);
        answer(callbacks, first, older);
        if (serve === "range") {
          store
            .getState()
            .requestPassiveFollowBodyProof(1, "image-after-named");
          const admitted = latestRequest(harness);
          expect(admitted.requestId).not.toBe(older.requestId);
          expect(admitted.toOrdinal).toBe(1);
          answer(callbacks, second, admitted);
        } else {
          publishTail(harness, second, 3, true);
        }
        const seated = measuredAssistantSuffix(
          store.getState(),
          reader.messageId,
          rowId,
        );
        expect(
          store.getState().transcriptWindow.records.messages.get(messageId)
            ?.record,
        ).toMatchObject({ imageResolutions: secondBody.imageResolutions });
        expect(seated.text).toEqual([
          "Sibling text",
          changed ? "Continued" : continuation,
          unrelated,
        ]);
        expect(seated.interviews).toEqual([
          { outcome: null, status: "streaming" },
          { outcome: "answered", status: "completed" },
        ]);
        expect(seated.proof).toBe(false);
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it.each([
    "range pending at turn end",
    "fresh authority before old range",
  ] as const)(
    "preserves an interview settled on the provisional live row (%s)",
    (order) => {
      const harness = createWindowedHarness();
      try {
        const {
          afterIdle,
          blockId,
          callbacks,
          messageId,
          older,
          reader,
          rowId,
          store,
          view,
        } = provisionalInterviewFixture(harness, "Continued answer");
        if (order === "fresh authority before old range") {
          const now = transcript([reader, { ...afterIdle, messageId }], null);
          callbacks.onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            rowCount: 2,
            indexRevision: 2,
            changes: [
              {
                type: "updated",
                entries: [{ ordinal: 1, entry: now.entries[1] }],
              },
            ],
          });
          answer(callbacks, view, older);
          expect(
            store
              .getState()
              .messages.some((message) => message.messageId === messageId),
          ).toBe(false);
          const fresh = latestRequest(harness);
          expect(fresh.requestId).not.toBe(older.requestId);
          answer(callbacks, now, fresh);
        }
        answer(callbacks, view, older);
        const state = store.getState();
        const installed = blockOf(
          state.messages.find((m) => m.messageId === messageId),
          blockId,
        );
        const measured = measuredAssistantSuffix(
          state,
          reader.messageId,
          rowId,
        );
        expect({
          outcome:
            installed?.type === "interview" ? installed.outcome : undefined,
          status: installed?.status,
          proof: measured.proof,
          rendered: measured.interviews,
          text: measured.text,
        }).toEqual({
          outcome: "answered",
          text: ["Sibling text", "Continued answer"],
          status: "completed",
          proof: order === "fresh authority before old range",
          rendered: [{ outcome: "answered", status: "completed" }],
        });
      } finally {
        harness.handle.dispose();
      }
    },
  );

  const relatedImageFixture = (state: string) => {
    if (state === "unmatched with normalized unicode image")
      return {
        text: "![Output](https://example.com/図.png)",
        canonical: "https://example.com/%E5%9B%B3.png",
        source: "https://example.com/%E5%9B%B3.png",
      };
    if (state === "unmatched with related alias image")
      return {
        text: "![Output](agent-output.png)",
        canonical: "agent-output.png",
        source: "./agent-output.png",
      };
    return {
      text: "![Output](agent-output.png)",
      canonical: "agent-output.png",
      source: "agent-output.png",
    };
  };

  it.each([
    "pending",
    "current",
    "unmatched",
    "unmatched with earlier wire text",
    "unmatched with later wire text",
    "unmatched with unrelated resolved image",
    "unmatched with related resolved image",
    "unmatched with related alias image",
    "unmatched with normalized unicode image",
    "unmatched through a verified range read",
    "unmatched with earlier wire text through a verified range read",
  ] as const)(
    "preserves an interview settled on the provisional live row after a named snapshot (%s)",
    (bodyState) => {
      const harness = createWindowedHarness();
      try {
        const relatedImage = [
          "unmatched with related resolved image",
          "unmatched with related alias image",
          "unmatched with normalized unicode image",
        ].includes(bodyState);
        const {
          text: imageText,
          canonical: imageSource,
          source: wireImageSource,
        } = relatedImageFixture(bodyState);
        const continuation = relatedImage
          ? `Continued answer

${imageText}`
          : "Continued answer";
        const {
          afterIdle,
          blockId,
          callbacks,
          durable,
          messageId,
          older,
          reader,
          rowId,
          store,
        } = provisionalInterviewFixture(harness, continuation);
        if (durable.role !== "assistant")
          throw new Error("Expected the durable assistant record");
        const unmatched = bodyState.startsWith("unmatched");
        const pending = bodyState === "pending";
        const opening = durable.blocks.find(
          (block) => block.blockId === blockId,
        );
        if (opening === undefined)
          throw new Error("Expected the pending opening");
        const laterText = bodyState === "unmatched with later wire text";
        const earlierText = bodyState.startsWith(
          "unmatched with earlier wire text",
        );
        const withImage =
          bodyState === "unmatched with unrelated resolved image";
        const imageResolutionChanges = withImage || relatedImage;
        const withRange = bodyState.endsWith("through a verified range read");
        const expectedText = laterText
          ? "Continued answer from the host"
          : continuation;
        const current = {
          ...afterIdle,
          messageId,
          blocks: afterIdle.blocks.map((block) =>
            laterText &&
            block.type === "text" &&
            block.blockId === "provisional-continuation"
              ? { ...block, text: expectedText, timestamp: block.timestamp + 1 }
              : block,
          ),
        };
        const openingBody = (): typeof current => ({
          ...current,
          imageResolutions: imageResolutionChanges
            ? [
                {
                  source: wireImageSource,
                  canonicalSource: imageSource,
                  width: 160,
                  height: 90,
                  state: "resolved" as const,
                  attachmentHash: "a".repeat(64),
                  mediaType: "image/png",
                },
              ]
            : current.imageResolutions,
          blocks: [
            ...current.blocks.map((block) => {
              if (block.blockId === blockId) {
                return {
                  ...opening,
                  blockId: unmatched ? "unrelated-opening" : blockId,
                };
              }
              if (
                earlierText &&
                block.type === "text" &&
                block.blockId === "provisional-continuation"
              )
                return {
                  ...block,
                  text: "Continued",
                  timestamp: block.timestamp - 1,
                };
              return block;
            }),
            ...(withImage ? [textBlock("independent-image", imageText)] : []),
          ],
        });
        const wire = pending || unmatched ? openingBody() : current;
        const seatSnapshot = (body: OpenMessage, revision: number): void => {
          const published = transcript([reader, body], null);
          callbacks.onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            rowCount: 2,
            indexRevision: revision,
            changes: [
              {
                type: "updated",
                entries: [{ ordinal: 1, entry: published.entries[1] }],
              },
            ],
          });
          publishTail(harness, published, revision, true);
        };
        const check = (proof: boolean): void => {
          const state = store.getState();
          const record =
            state.transcriptWindow.records.messages.get(messageId)?.record;
          expect(blockOf(record, blockId)).toMatchObject({
            outcome: "answered",
            status: "completed",
            answers: [{ values: ["PostgreSQL"] }],
          });
          expect(
            state.messages
              .filter((message) => blockOf(message, blockId) !== undefined)
              .map(({ messageId: id }) => id),
          ).toEqual([messageId]);
          expect(
            measuredAssistantSuffix(state, reader.messageId, rowId),
          ).toEqual({
            proof,
            interviews: [{ outcome: "answered", status: "completed" }],
            text: ["Sibling text", expectedText],
          });
        };
        seatSnapshot(wire, 2);
        if (unmatched) {
          const state = store.getState();
          const placed =
            state.transcriptWindow.records.messages.get(messageId)?.record;
          expect(blockOf(placed, "unrelated-opening")).toMatchObject({
            outcome: null,
            status: "streaming",
          });
          const provisional = state.transcriptWindow.liveMessages.find(
            (message) => message.messageId === afterIdle.messageId,
          );
          expect(blockOf(provisional, blockId)).toMatchObject({
            outcome: "answered",
            status: "completed",
          });
          expect(
            state.messages.filter(
              (message) => blockOf(message, blockId) !== undefined,
            ),
          ).toHaveLength(1);
          const checkImageSibling = (): void => {
            const measured = measuredAssistantSuffix(
              state,
              reader.messageId,
              rowId,
            );
            expect(measured.proof).toBe(false);
            expect(measured.interviews).toEqual([
              { outcome: null, status: "streaming" },
              { outcome: "answered", status: "completed" },
            ]);
            const text = measured.text?.join("\n") ?? "";
            expect(text).toContain(imageText);
            expect(text.match(/Sibling text/gu)).toHaveLength(1);
            if (relatedImage) {
              expect(
                blockOf(provisional, "provisional-continuation"),
              ).toMatchObject({
                text: continuation,
              });
            } else {
              expect(text.match(/Continued answer/gu)).toHaveLength(1);
            }
            expect(placed).toMatchObject({
              imageResolutions: [
                {
                  source: wireImageSource,
                  state: "resolved",
                },
              ],
            });
          };
          if (imageResolutionChanges) {
            checkImageSibling();
            seatSnapshot(
              {
                ...current,
                imageResolutions: wire.imageResolutions,
                blocks: [
                  ...current.blocks,
                  ...wire.blocks.filter(
                    ({ blockId: id }) => id === "independent-image",
                  ),
                ],
              },
              3,
            );
            const recovered = measuredAssistantSuffix(
              store.getState(),
              reader.messageId,
              rowId,
            );
            expect(recovered.proof).toBe(true);
            expect(recovered.interviews).toEqual([
              { outcome: "answered", status: "completed" },
            ]);
            expect(
              recovered.text?.join("\n").match(/Continued answer/gu),
            ).toHaveLength(1);
            return;
          }
          expect(
            measuredAssistantSuffix(state, reader.messageId, rowId),
          ).toEqual({
            proof: false,
            interviews: [
              { outcome: null, status: "streaming" },
              { outcome: "answered", status: "completed" },
            ],
            text: ["Sibling text", expectedText],
          });
          publishTail(harness, transcript([reader, wire], null), 2, true);
          expect(
            measuredAssistantSuffix(store.getState(), reader.messageId, rowId),
          ).toEqual({
            proof: false,
            interviews: [
              { outcome: null, status: "streaming" },
              { outcome: "answered", status: "completed" },
            ],
            text: ["Sibling text", expectedText],
          });
          if (withRange) {
            const witness = "The range just seated this text";
            const latest = transcript(
              [
                reader,
                {
                  ...wire,
                  blocks: [...wire.blocks, textBlock("range-witness", witness)],
                },
              ],
              null,
            );
            callbacks.onIndexChanged({
              kind: "indexChanged",
              hasBinaryPayload: false,
              epicId: EPIC_ID,
              chatId: CHAT_ID,
              epoch: 1,
              rowCount: 2,
              indexRevision: 3,
              changes: [
                {
                  type: "updated",
                  entries: [{ ordinal: 1, entry: latest.entries[1] }],
                },
              ],
            });
            answer(callbacks, transcript([reader, wire], null), older);
            store.getState().requestPassiveFollowBodyProof(1, "review-range");
            const admitted = latestRequest(harness);
            expect(admitted.requestId).not.toBe(older.requestId);
            expect(admitted.toOrdinal).toBe(1);
            answer(callbacks, latest, admitted);
            const measured = measuredAssistantSuffix(
              store.getState(),
              reader.messageId,
              rowId,
            );
            const text = measured.text?.join("\n") ?? "";
            expect(text).toContain(witness);
            expect.soft(measured.proof).toBe(false);
            expect.soft(text.match(/Sibling text/gu)).toHaveLength(1);
            expect.soft(text).toContain(expectedText);
            expect(measured.interviews).toEqual([
              { outcome: null, status: "streaming" },
              { outcome: "answered", status: "completed" },
            ]);
            return;
          }
          seatSnapshot(current, 3);
          check(true);
          return;
        }
        check(!pending);
        if (pending) {
          // A second pending serve still owes the same durable decision.
          publishTail(harness, transcript([reader, wire], null), 2, true);
          check(false);
          seatSnapshot(current, 3);
          check(true);
        }
      } finally {
        harness.handle.dispose();
      }
    },
  );

  const pendingDelivery: InterviewSettlement = {
    settlementId: "served-gui-settlement",
    source: "gui",
    outcome: "answered",
    answers: [
      {
        questionId: null,
        question: "Which database?",
        values: ["SQLite"],
        notes: null,
        selection: null,
      },
    ],
    draftAnswers: [],
    reason: null,
    diagnostic: null,
    delivery: {
      deliveryId: "served-delivery",
      status: "pending",
      generation: 0,
      retryable: true,
    },
    timestamp: 7,
  };

  function settledInterviewBlock(
    base: InterviewBlock,
    change: InterviewSettlement,
  ): InterviewBlock {
    return { ...base, ...applyInterviewSettlement(base, change).patch };
  }

  function publishInterviewSettlement(
    cb: ChatStreamCallbacks,
    change: InterviewSettlement,
  ) {
    const base = {
      hasBinaryPayload: false as const,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      blockId: waitingInterview.blockId,
      settlementId: change.settlementId,
      settlementSource: change.source,
      delivery: change.delivery,
      resolvedAt: change.timestamp,
    };
    if (change.outcome === "answered") {
      cb.onInterviewAnswered({
        ...base,
        kind: "interviewAnswered",
        answers: change.answers,
      });
      return;
    }
    cb.onInterviewErrored({
      ...base,
      kind: "interviewErrored",
      outcome: change.outcome,
      draftAnswers: change.draftAnswers,
      reason: change.reason ?? "Interview unavailable",
    });
  }

  function prepareInterviewReply(
    harness: WindowedHarness,
    version: number | undefined,
  ) {
    const store = harness.handle.store;
    const cb = harness.callbacks();
    const reader = userMessage("served-reader", 1);
    const steer = userMessage("served-steer", 3);
    const assistantId = "served-assistant";
    const turnId = "served-turn";
    const view = (
      text: string,
      interview: InterviewBlock,
      blocksVersion: number | undefined,
    ) => {
      const record = assistantWithBlocks(assistantId, 2, turnId, [
        textBlock("served-prefix", "Same prefix"),
        steerBlock(steer.messageId, 3),
        {
          ...textBlock("served-after-steer", text),
          timestamp: 4,
          status: "streaming",
        },
        interview,
      ]);
      if (record.role !== "assistant") throw new Error("expected assistant");
      return transcript(
        [
          reader,
          blocksVersion === undefined ? record : { ...record, blocksVersion },
          steer,
        ],
        null,
      );
    };
    const indexed = view("Indexed text", waitingInterview, version);
    openConfirmedTranscript(
      harness,
      view("Earlier text", waitingInterview, version),
    );
    return {
      cb,
      store,
      reader,
      steer,
      turnId,
      indexed,
      view,
      start: (active: boolean) => {
        if (active) raiseActiveTurn(cb, turnId);
        publishTail(harness, indexed, null, true);
        deliverChunk(cb, 0, indexed.entries, true);
        expect(indexed.entries).toHaveLength(4);
        expect(
          store.getState().transcriptWindow.passiveFollowBodyFences.get(3),
        ).toBe(indexed.entries[3].rowId);
      },
      installed: () =>
        blockOf(
          store
            .getState()
            .messages.find((message) => message.messageId === assistantId),
          waitingInterview.blockId,
        ),
      proof: () => {
        const window = store.getState().transcriptWindow;
        const rowId = indexed.entries[3].rowId;
        return currentWindowCanProveRow(window, window, {
          key: rowId,
          ordinal: 3,
          model: { id: rowId },
        });
      },
      ask: () =>
        store.getState().requestPassiveFollowBodyProof(3, reader.messageId),
    };
  }

  const deliveredAnswer = {
    deliveryId: "served-delivery",
    status: "delivered",
    generation: 0,
    retryable: false,
  } as const;

  it.each([
    "current version only",
    "comparable versions",
    "canonical GUI answer",
  ] as const)("late served authority after idle (%s)", (scenario) => {
    const harness = createWindowedHarness();
    try {
      const initialVersion = scenario === "comparable versions" ? 4 : undefined;
      const fixture = prepareInterviewReply(harness, initialVersion);
      fixture.start(true);
      const count = harness.rangeRequests.length;
      fixture.ask();
      const original = latestRequest(harness);
      expect(harness.rangeRequests).toHaveLength(count + 1);
      expect(original).toMatchObject({ fromOrdinal: 3, toOrdinal: 3 });
      const observed: InterviewSettlement =
        scenario === "canonical GUI answer"
          ? {
              ...pendingDelivery,
              settlementId: "served-runtime-failure",
              source: "runtime",
              outcome: "failed",
              reason: "Runtime stopped",
              answers: [],
              delivery: null,
            }
          : pendingDelivery;
      fixture.cb.onBlockDelta({
        kind: "blockDelta",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        event: {
          type: "text.delta",
          blockId: "served-after-steer",
          timestamp: 6,
          delta: " with live text",
        },
      });
      completeActiveTurn(fixture.cb);
      expect(fixture.store.getState().activeTurn).toBeNull();
      publishInterviewSettlement(fixture.cb, observed);
      expect(fixture.installed()).toMatchObject({
        outcome: observed.outcome,
        delivery: observed.delivery,
      });
      const persisted = settledInterviewBlock(
        settledInterviewBlock(waitingInterview, observed),
        {
          ...pendingDelivery,
          delivery: deliveredAnswer,
          timestamp: 8,
        },
      );
      const servedVersion = scenario === "comparable versions" ? 9 : 5;
      if (scenario === "comparable versions") {
        const held = fixture.store
          .getState()
          .messages.find((message) => message.messageId === "served-assistant");
        expect(held?.role === "assistant" && held.blocksVersion).toBeLessThan(
          servedVersion,
        );
      }
      const wire = fixture.view(
        "Indexed text with live text",
        persisted,
        servedVersion,
      );
      const served = answer(fixture.cb, wire, original);
      expect(served.rowIds).toEqual([fixture.indexed.entries[3].rowId]);
      expect(served.incompleteRowIds).toEqual([]);
      expect(
        blockOf(
          served.messages.find(({ role }) => role === "assistant"),
          waitingInterview.blockId,
        ),
      ).toMatchObject({ outcome: "answered", delivery: deliveredAnswer });
      expect(fixture.installed()).toMatchObject({
        outcome: "answered",
        settlement: { settlementId: pendingDelivery.settlementId },
        delivery: deliveredAnswer,
      });
      const selected = fixture.store
        .getState()
        .messages.find(({ messageId }) => messageId === "served-assistant");
      expect(blockOf(selected, "served-after-steer")).toMatchObject({
        text:
          scenario === "comparable versions"
            ? "Indexed text with live text"
            : "Earlier text with live text",
      });
      expect(fixture.proof()).toBe(scenario === "comparable versions");
    } finally {
      harness.handle.dispose();
    }
  });

  it.each([
    "original first",
    "current first",
    "current first with both versions",
  ] as const)("two real served interview bodies (%s)", (order) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const harness = createWindowedHarness();
    try {
      const fixture = prepareInterviewReply(harness, undefined);
      fixture.start(false);
      expect(fixture.store.getState().activeTurn).toBeNull();
      const count = harness.rangeRequests.length;
      fixture.ask();
      const older = latestRequest(harness);
      expect(harness.rangeRequests).toHaveLength(count + 1);
      publishInterviewSettlement(fixture.cb, pendingDelivery);
      expect(fixture.installed()).toMatchObject({
        delivery: pendingDelivery.delivery,
      });
      const earliest = settledInterviewBlock(waitingInterview, pendingDelivery);
      const latest = settledInterviewBlock(earliest, {
        ...pendingDelivery,
        delivery: deliveredAnswer,
        timestamp: 8,
      });
      const oldWire = fixture.view(
        "Indexed text",
        earliest,
        order === "current first with both versions" ? 4 : undefined,
      );
      const currentWire = fixture.view("Indexed text", latest, 5);
      vi.advanceTimersByTime(2 * HYDRATION_REQUEST_TIMEOUT_MS + 1);
      fixture.ask();
      const newer = latestRequest(harness);
      expect(harness.rangeRequests).toHaveLength(count + 2);
      expect(newer).toMatchObject({
        fromOrdinal: older.fromOrdinal,
        toOrdinal: older.toOrdinal,
      });
      expect(newer.requestId).not.toBe(older.requestId);
      const deliver = (
        source: PublishedTranscript,
        request: ChatLoadRangeRequest,
      ) => {
        const served = answer(fixture.cb, source, request);
        expect(served.rowIds).toEqual([fixture.indexed.entries[3].rowId]);
        expect(served.incompleteRowIds).toEqual([]);
      };
      if (order === "original first") {
        deliver(oldWire, older);
        expect(fixture.installed()).toMatchObject({
          delivery: pendingDelivery.delivery,
        });
        deliver(currentWire, newer);
      } else {
        deliver(currentWire, newer);
        expect(fixture.installed()).toMatchObject({
          delivery: deliveredAnswer,
        });
        expect(fixture.proof()).toBe(true);
        deliver(oldWire, older);
      }
      expect(fixture.proof()).toBe(true);
      expect(fixture.installed()).toMatchObject({ delivery: deliveredAnswer });
      expect(harness.rangeRequests).toHaveLength(count + 2);
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it.each(["overtaken", "current"] as const)(
    "idle lifecycle passive reply (%s)",
    (replyBody) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const harness = createWindowedHarness();
      try {
        const fixture = prepareInterviewReply(harness, undefined);
        fixture.start(false);
        const count = harness.rangeRequests.length;
        expect(fixture.store.getState().activeTurn).toBeNull();
        expect(
          planTranscriptHydration(
            fixture.store.getState().transcriptWindow,
            null,
            [],
          ),
        ).toBeNull();
        fixture.ask();
        const original = latestRequest(harness);
        expect(harness.rangeRequests).toHaveLength(count + 1);
        publishInterviewSettlement(fixture.cb, pendingDelivery);
        const current = fixture.view(
          "Indexed text",
          settledInterviewBlock(waitingInterview, pendingDelivery),
          5,
        );
        const served = answer(
          fixture.cb,
          replyBody === "current" ? current : fixture.indexed,
          original,
        );
        expect(served.rowIds).toEqual([fixture.indexed.entries[3].rowId]);
        expect(served.incompleteRowIds).toEqual([]);
        expect(fixture.installed()).toMatchObject({ outcome: "answered" });
        expect(fixture.proof()).toBe(replyBody === "current");
        vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
        if (replyBody === "current") {
          expect(harness.rangeRequests).toHaveLength(count + 1);
          return;
        }
        expect(harness.rangeRequests).toHaveLength(count + 2);
        const replacement = latestRequest(harness);
        expect(replacement.requestId).not.toBe(original.requestId);
        expect(replacement).toMatchObject({ fromOrdinal: 3, toOrdinal: 3 });
        answer(fixture.cb, current, replacement);
        expect(fixture.installed()).toMatchObject({ outcome: "answered" });
        expect(fixture.proof()).toBe(true);
        vi.advanceTimersByTime(4 * HYDRATION_REQUEST_TIMEOUT_MS);
        expect(harness.rangeRequests).toHaveLength(count + 2);
      } finally {
        harness.handle.dispose();
        vi.useRealTimers();
      }
    },
  );

  it.each(["pending", "runtime resolved"] as const)(
    "replay GUI settlement into a higher-version reply (%s)",
    (wireOutcome) => {
      const harness = createWindowedHarness();
      try {
        const fixture = prepareInterviewReply(harness, 4);
        fixture.start(false);
        const count = harness.rangeRequests.length;
        fixture.ask();
        const original = latestRequest(harness);
        expect(harness.rangeRequests).toHaveLength(count + 1);
        const runtime: InterviewSettlement = {
          ...pendingDelivery,
          settlementId: "served-runtime-settlement",
          source: "runtime",
          outcome: "answered",
          answers: [
            {
              questionId: null,
              question: "Which database?",
              values: ["PostgreSQL"],
              notes: null,
              selection: null,
            },
          ],
          delivery: null,
          timestamp: 6,
        };
        const oldBlock =
          wireOutcome === "pending"
            ? waitingInterview
            : settledInterviewBlock(waitingInterview, runtime);
        const expected = settledInterviewBlock(oldBlock, pendingDelivery);
        expect(expected).toMatchObject({
          answers: pendingDelivery.answers,
          delivery: pendingDelivery.delivery,
        });
        publishInterviewSettlement(fixture.cb, pendingDelivery);
        expect(fixture.installed()).toMatchObject({
          answers: pendingDelivery.answers,
          delivery: pendingDelivery.delivery,
        });
        const wire = fixture.view(
          "Indexed text with a later sibling",
          oldBlock,
          5,
        );
        const served = answer(fixture.cb, wire, original);
        expect(served.rowIds).toEqual([fixture.indexed.entries[3].rowId]);
        expect(served.incompleteRowIds).toEqual([]);
        expect(
          served.messages.find(({ role }) => role === "assistant"),
        ).toMatchObject({ blocksVersion: 5 });
        const selected = fixture.store
          .getState()
          .messages.find(({ messageId }) => messageId === "served-assistant");
        expect(blockOf(selected, "served-after-steer")).toMatchObject({
          text: "Indexed text with a later sibling",
        });
        expect({
          installed: fixture.installed(),
          proof: fixture.proof(),
        }).toMatchObject({
          installed: {
            outcome: "answered",
            answers: pendingDelivery.answers,
            settlement: { settlementId: pendingDelivery.settlementId },
            delivery: pendingDelivery.delivery,
          },
          proof: false,
        });
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it("replay stays with the record that owns the exact settlement", () => {
    const harness = createWindowedHarness();
    try {
      const cb = harness.callbacks();
      const store = harness.handle.store;
      const reader = userMessage("owner-reader", 1);
      const steer = userMessage("owner-steer", 3);
      const ownerPending = settledInterviewBlock(
        waitingInterview,
        pendingDelivery,
      );
      const pendingTwin = {
        ...waitingInterview,
        timestamp: 8,
        questions: waitingInterview.questions.map((question) => ({
          ...question,
          question: "Which server?",
        })),
      };
      const view = (text: string) =>
        transcript(
          [
            reader,
            assistantWithBlocks("exact-owner", 2, "shared-owner-turn", [
              ownerPending,
              steerBlock(steer.messageId, 3),
            ]),
            steer,
            assistantWithBlocks("pending-twin", 4, "shared-owner-turn", [
              { ...textBlock("owner-later-text", text), timestamp: 6 },
              pendingTwin,
            ]),
          ],
          null,
        );
      const earlier = view("Earlier body");
      const indexed = view("Indexed body");
      openConfirmedTranscript(harness, earlier);
      publishTail(harness, indexed, null, true);
      deliverChunk(cb, 0, indexed.entries, true);
      expect(indexed.entries).toHaveLength(4);
      expect(
        store.getState().transcriptWindow.passiveFollowBodyFences.get(3),
      ).toBe(indexed.entries[3].rowId);
      const before = harness.rangeRequests.length;
      store.getState().requestPassiveFollowBodyProof(3, reader.messageId);
      const original = latestRequest(harness);
      expect(harness.rangeRequests).toHaveLength(before + 1);
      expect(original).toMatchObject({ fromOrdinal: 3, toOrdinal: 3 });
      const installed = (id: string) =>
        blockOf(
          store.getState().messages.find(({ messageId }) => messageId === id),
          waitingInterview.blockId,
        );
      publishInterviewSettlement(cb, {
        ...pendingDelivery,
        delivery: deliveredAnswer,
      });
      expect(installed("exact-owner")).toMatchObject({
        delivery: deliveredAnswer,
      });
      expect(installed("pending-twin")).toEqual(pendingTwin);
      const served = answer(cb, indexed, original);
      expect(served.rowIds).toEqual([indexed.entries[3].rowId]);
      expect(served.incompleteRowIds).toEqual([]);
      expect(
        served.messages
          .filter(({ role }) => role === "assistant")
          .map(({ messageId }) => messageId),
      ).toEqual(["exact-owner", "pending-twin"]);
      expect(installed("pending-twin")).toEqual(pendingTwin);
      expect(installed("exact-owner")).toMatchObject({
        delivery: deliveredAnswer,
      });
    } finally {
      harness.handle.dispose();
    }
  });

  it.each([
    { source: "gui", order: "requested during turn" },
    { source: "gui", order: "requested after idle" },
    { source: "runtime", order: "requested during turn" },
  ] as const)(
    "keeps the provisional answer when an older $source interview shares the opening ($order)",
    ({ source, order }) => {
      const harness = createWindowedHarness();
      try {
        const callbacks = harness.callbacks();
        const store = harness.handle.store;
        const reader = userMessage("repeat-reader", 1);
        const turnId = "repeat-turn";
        openConfirmedTranscript(harness, transcript([reader], null));
        raiseActiveTurn(callbacks, turnId);
        const first = settledInterviewBlock(waitingInterview, {
          ...pendingDelivery,
          settlementId: "earlier-accepted",
          source,
          answers: pendingDelivery.answers.map((answer) => ({
            ...answer,
            values: ["SQLite"],
          })),
          delivery: null,
          timestamp: 5,
        });
        const previous = assistantWithBlocks("earlier-durable", 2, turnId, [
          first,
        ]);
        const prior = transcript([reader, previous], null);
        const requestEarlierBody = () => {
          callbacks.onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            rowCount: 2,
            indexRevision: 1,
            changes: [{ type: "appended", entries: [prior.entries[1]] }],
          });
          const request = latestRequest(harness);
          expect(request).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
          return request;
        };
        const pending =
          order === "requested during turn" ? requestEarlierBody() : null;
        expect(
          store.getState().messages.some(({ role }) => role === "assistant"),
        ).toBe(false);
        callbacks.onBlockDelta({
          kind: "blockDelta",
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          hasBinaryPayload: false,
          event: {
            type: "interview.requested",
            blockId: first.blockId,
            timestamp: 7,
            toolName: "AskUserQuestion",
            questions: first.questions,
          },
        });
        callbacks.onInterviewRequested({
          kind: "interviewRequested",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          blockId: first.blockId,
          requestedAt: 7,
        });
        publishInterviewSettlement(callbacks, {
          ...pendingDelivery,
          settlementId: "latest-accepted",
          answers: pendingDelivery.answers.map((answer) => ({
            ...answer,
            values: ["PostgreSQL"],
          })),
          delivery: null,
          timestamp: 8,
        });
        completeActiveTurn(callbacks);
        const provisional = store
          .getState()
          .messages.find(({ role }) => role === "assistant");
        expect(blockOf(provisional, first.blockId)).toMatchObject({
          answers: [{ values: ["PostgreSQL"] }],
          settlement: { settlementId: "latest-accepted" },
        });
        const raw = answer(callbacks, prior, pending ?? requestEarlierBody());
        expect(raw.messages).toEqual([previous]);
        expect(raw.incompleteRowIds).toEqual([]);
        const observed = store
          .getState()
          .messages.flatMap((message) =>
            message.role === "assistant" ? message.blocks : [],
          )
          .filter((block) => block.type === "interview");
        const measured = measuredAssistantSuffix(
          store.getState(),
          reader.messageId,
          prior.entries[1].rowId,
        );
        const latest = {
          settlementId: "latest-accepted",
          values: ["PostgreSQL"],
        };
        expect({
          proof: measured.proof,
          answers: observed.map(({ settlement, answers }) => ({
            settlementId: settlement?.settlementId,
            values: answers.flatMap(({ values }) => values),
          })),
        }).toEqual({
          proof: false,
          answers:
            source === "runtime"
              ? [latest]
              : [
                  { settlementId: "earlier-accepted", values: ["SQLite"] },
                  latest,
                ],
        });
        const currentBlock = blockOf(provisional, first.blockId);
        if (currentBlock?.type !== "interview")
          throw new Error("Missing provisional interview");
        const durable =
          source === "gui"
            ? [
                previous,
                assistantWithBlocks("current-durable", 6, turnId, [
                  currentBlock,
                ]),
              ]
            : [
                assistantWithBlocks(previous.messageId, 2, turnId, [
                  currentBlock,
                ]),
              ];
        const current = transcript([reader, ...durable], null);
        expect(current.entries).toHaveLength(2);
        deliverUpdate(callbacks, current.entries.length, 1, current.entries[1]);
        store.getState().requestPassiveFollowBodyProof(0, reader.messageId);
        expect(
          answer(callbacks, current, latestRequest(harness)).messages,
        ).toEqual(durable);
        const installed = store
          .getState()
          .messages.filter(({ role }) => role === "assistant");
        expect(installed).toEqual(durable);
        expect(
          measuredAssistantSuffix(
            store.getState(),
            reader.messageId,
            current.entries[1].rowId,
          ),
        ).toMatchObject({
          proof: true,
          interviews: durable.map(() => ({
            outcome: "answered",
            status: "completed",
          })),
        });
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it.each(["older last", "older last, versioned", "older first"] as const)(
    "keeps repaired runtime answers under their original settlement (%s)",
    (order) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const harness = createWindowedHarness();
      try {
        const versioned = order === "older last, versioned";
        const fixture = prepareInterviewReply(
          harness,
          versioned ? 3 : undefined,
        );
        fixture.start(false);
        const count = harness.rangeRequests.length;
        fixture.ask();
        const original = latestRequest(harness);
        const first = {
          type: "interview.resolved" as const,
          timestamp: 6,
          blockId: waitingInterview.blockId,
          answers: [],
        };
        const firstRuntime = accumulateTurnContent(
          { blocks: [waitingInterview], blocksVersion: 3 },
          first,
        );
        const filled = accumulateTurnContent(firstRuntime, {
          ...first,
          timestamp: 7,
          answers: pendingDelivery.answers,
        });
        const emptyBlock = firstRuntime.blocks[0];
        const filledBlock = filled.blocks[0];
        if (
          emptyBlock.type !== "interview" ||
          filledBlock.type !== "interview" ||
          emptyBlock.settlement === null
        )
          throw new Error("Expected runtime interview facts");
        expect(emptyBlock).toMatchObject({ outcome: "answered", answers: [] });
        expect(filledBlock).toMatchObject({
          settlement: emptyBlock.settlement,
          answers: pendingDelivery.answers,
        });
        publishInterviewSettlement(fixture.cb, {
          ...pendingDelivery,
          timestamp: first.timestamp,
          settlementId: emptyBlock.settlement.settlementId,
          source: "runtime",
          delivery: null,
          answers: [],
        });
        expect(fixture.installed()).toEqual(emptyBlock);
        const older = fixture.view(
          "Indexed text",
          emptyBlock,
          versioned ? firstRuntime.blocksVersion : undefined,
        );
        const current = fixture.view(
          "Indexed text",
          filledBlock,
          versioned ? filled.blocksVersion : undefined,
        );
        vi.advanceTimersByTime(2 * HYDRATION_REQUEST_TIMEOUT_MS + 1);
        fixture.ask();
        const replacement = latestRequest(harness);
        expect(harness.rangeRequests).toHaveLength(count + 2);
        expect(replacement.requestId).not.toBe(original.requestId);
        expect([original, replacement]).toMatchObject([
          { fromOrdinal: 3, toOrdinal: 3 },
          { fromOrdinal: 3, toOrdinal: 3 },
        ]);
        const deliver = (
          wire: PublishedTranscript,
          request: ChatLoadRangeRequest,
        ) => {
          const served = answer(fixture.cb, wire, request);
          expect(served.rowIds).toEqual([fixture.indexed.entries[3].rowId]);
          expect(served.incompleteRowIds).toEqual([]);
        };
        if (order === "older first") deliver(older, original);
        deliver(current, replacement);
        expect({ block: fixture.installed(), proof: fixture.proof() }).toEqual({
          block: filledBlock,
          proof: true,
        });
        if (order !== "older first") deliver(older, original);
        const measured = measuredAssistantSuffix(
          fixture.store.getState(),
          fixture.reader.messageId,
          fixture.indexed.entries[3].rowId,
        );
        expect({ block: fixture.installed(), ...measured }).toEqual({
          block: filledBlock,
          interviews: [{ outcome: "answered", status: "completed" }],
          text: ["Indexed text"],
          proof: true,
        });
      } finally {
        harness.handle.dispose();
        vi.useRealTimers();
      }
    },
  );

  it.each([
    {
      name: "first overtaken",
      before: [],
      during: [1],
      end: 2,
      replies: [[1, 1]],
      twice: false,
    },
    {
      name: "second overtaken",
      before: [],
      during: [2],
      end: 2,
      replies: [[2, 2]],
      twice: false,
    },
    {
      name: "second overtaken twice",
      before: [],
      during: [2],
      end: 2,
      replies: [[2, 2]],
      twice: true,
    },
    {
      name: "both overtaken, then second overtaken again",
      before: [],
      during: [1, 2],
      end: 2,
      replies: [[1, 2]],
      twice: true,
    },
    {
      name: "both current",
      before: [],
      during: [2],
      end: 2,
      replies: [],
      twice: false,
    },
    {
      name: "later overtaken behind pre-settled first",
      before: [1],
      during: [2],
      end: 2,
      replies: [[2, 2]],
      twice: false,
    },
    {
      name: "second retry is lost behind a spent first row",
      before: [1],
      during: [2, 3],
      end: 3,
      replies: [[3, 3]],
      twice: false,
      lost: true,
    },
    {
      name: "final retry is lost after a required find displaces its wait",
      before: [1],
      during: [2, 3],
      end: 3,
      replies: [[3, 3]],
      twice: false,
      lost: true,
      displace: "find reply",
    },
    {
      name: "final retry is lost after a find is cancelled",
      before: [1],
      during: [2, 3],
      end: 3,
      replies: [[3, 3]],
      twice: false,
      lost: true,
      displace: "cancel",
    },
    {
      name: "late original while the resumed replacement owns the wait",
      before: [1],
      during: [2, 3],
      end: 3,
      replies: [[3, 3]],
      twice: false,
      lost: true,
      displace: "find reply",
      lateBeforeNext: true,
    },
    {
      name: "a second lost continuation releases a fourth row",
      before: [1],
      during: [2, 3, 4],
      end: 4,
      replies: [[4, 4]],
      twice: false,
      lost: true,
      displace: "cancel",
      chainLoss: true,
    },
    {
      name: "two later retries behind pre-settled first",
      before: [1],
      during: [2, 3],
      end: 3,
      replies: [
        [2, 2],
        [3, 3],
      ],
      twice: false,
    },
  ])(
    "retries the affected row of a passive idle range ($name)",
    ({
      before,
      during,
      end,
      replies,
      twice,
      lost,
      displace,
      lateBeforeNext,
      chainLoss,
    }) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const harness = createWindowedHarness();
      try {
        const cb = harness.callbacks();
        const store = harness.handle.store;
        const reader = userMessage("passive-idle-reader", 1);
        const findPrefix: OpenMessage | null =
          displace === undefined
            ? null
            : {
                role: "user",
                messageId: "older-find-record",
                sender: { type: "user", userId: OWNER_ID },
                message: {
                  kind: "user",
                  content: {
                    type: "doc",
                    content: [
                      {
                        type: "paragraph",
                        content: [
                          {
                            type: "text",
                            text: "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES + 1),
                          },
                        ],
                      },
                    ],
                  },
                  browserAnnotations: [],
                },
                timestamp: 0,
                sessionAnchor: null,
              };
        const shift = findPrefix === null ? 0 : 1;
        const wireOrdinal = (ordinal: number) => ordinal + shift;
        const ordinals = Array.from({ length: end }, (_, index) => index + 1);
        const targets = [...before, ...during];
        const target = during[during.length - 1];
        const waiting = (ordinal: number) => ({
          ...waitingInterview,
          blockId: "passive-idle-interview-" + ordinal,
        });
        const settled = settledInterviewBlock(waiting(target), pendingDelivery);
        const publish = (ordinal: number, change: InterviewSettlement) =>
          cb.onInterviewAnswered({
            kind: "interviewAnswered",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            blockId: waiting(ordinal).blockId,
            answers: change.answers,
            settlementId: change.settlementId,
            settlementSource: change.source,
            delivery: change.delivery,
            resolvedAt: change.timestamp,
          });
        const blocksFor = (
          ordinal: number,
          prefix: string,
          lifecycle: InterviewSettlement | null,
        ) => {
          const text = textBlock(
            "passive-idle-text-" + ordinal,
            prefix + ordinal,
          );
          if (!targets.includes(ordinal)) return [text];
          const opening = waiting(ordinal);
          return [
            text,
            lifecycle === null
              ? opening
              : settledInterviewBlock(opening, lifecycle),
          ];
        };
        const view = (prefix: string, lifecycle: InterviewSettlement | null) =>
          transcript(
            [
              ...(findPrefix === null ? [] : [findPrefix]),
              reader,
              ...ordinals.map((ordinal) =>
                assistantWithBlocks(
                  "passive-idle-assistant-" + ordinal,
                  ordinal + 1,
                  "passive-idle-turn-" + ordinal,
                  blocksFor(ordinal, prefix, lifecycle),
                ),
              ),
            ],
            null,
          );
        const earlier = view("Earlier ", null);
        const confirmInitialReader = () => {
          if (findPrefix === null) {
            openConfirmedTranscript(harness, earlier);
          } else {
            publishTail(harness, earlier, null, true);
            deliverChunk(cb, 0, earlier.entries, true);
            for (let pass = 0; pass < earlier.entries.length; pass += 1) {
              if (
                store.getState().transcriptWindow.passiveFollowBodyFences
                  .size === 0
              )
                break;
              store
                .getState()
                .requestPassiveFollowBodyProof(shift, reader.messageId);
              answer(cb, earlier, latestRequest(harness));
            }
            expect(
              store.getState().transcriptWindow.passiveFollowBodyFences.size,
            ).toBe(0);
            expect(
              store
                .getState()
                .transcriptWindow.records.messages.has(findPrefix.messageId),
            ).toBe(false);
          }
        };
        confirmInitialReader();
        const indexed = view("Indexed ", null);
        publishTail(harness, indexed, null, true);
        deliverChunk(cb, 0, indexed.entries, true);
        const windowAt = () => store.getState().transcriptWindow;
        const rowId = indexed.entries[wireOrdinal(target)].rowId;
        const fences = () =>
          [...windowAt().passiveFollowBodyFences.keys()]
            .map((ordinal) => ordinal - shift)
            .sort();
        const proof = () =>
          currentWindowCanProveRow(windowAt(), windowAt(), {
            key: rowId,
            ordinal: wireOrdinal(target),
            model: { id: rowId },
          });
        expect(fences()).toEqual(ordinals);
        expect(store.getState().activeTurn).toBeNull();
        expect(planTranscriptHydration(windowAt(), null, [])).toBeNull();
        for (const ordinal of before) publish(ordinal, pendingDelivery);
        const count = harness.rangeRequests.length;
        store
          .getState()
          .requestPassiveFollowBodyProof(wireOrdinal(1), reader.messageId);
        const original = latestRequest(harness);
        expect(harness.rangeRequests).toHaveLength(count + 1);
        expect(original).toMatchObject({
          fromOrdinal: wireOrdinal(1),
          toOrdinal: wireOrdinal(end),
        });
        for (const ordinal of during) publish(ordinal, pendingDelivery);
        const installed = () =>
          blockOf(
            store
              .getState()
              .messages.find(
                ({ messageId }) =>
                  messageId === "passive-idle-assistant-" + target,
              ),
            waiting(target).blockId,
          );
        const fresh = view("Indexed ", pendingDelivery);
        const served = answer(
          cb,
          replies.length === 0 ? fresh : indexed,
          original,
        );
        expect(served.rowIds).toEqual(
          indexed.entries.slice(wireOrdinal(1)).map(({ rowId }) => rowId),
        );
        expect(served.incompleteRowIds).toEqual([]);
        expect(installed()).toEqual(settled);
        expect(fences()).toEqual(replies.length === 0 ? [] : targets);
        expect(planTranscriptHydration(windowAt(), null, [])).toBeNull();
        const lostRetry =
          lost === true ? harness.rangeRequests[count + 1] : undefined;
        const displaceRetryWithFind = () => {
          if (findPrefix !== null) {
            expect(windowAt().records.messages.has(findPrefix.messageId)).toBe(
              false,
            );
            store.getState().requestFindReadOrdinal(0);
            const find = latestRequest(harness);
            expect(find).toMatchObject({ fromOrdinal: 0, toOrdinal: 0 });
            expect(find.requestId).not.toBe(lostRetry?.requestId);
            if (displace === "find reply") {
              expect(answer(cb, indexed, find).incompleteRowIds).toEqual([]);
              expect(
                windowAt().records.messages.has(findPrefix.messageId),
              ).toBe(true);
            }
            const beforeRelease = windowAt();
            store.getState().requestFindReadOrdinal(null);
            expect(windowAt()).toBe(beforeRelease);
            expect(planTranscriptHydration(windowAt(), null, [])).toBeNull();
            expect(fences()).toEqual(targets);
          }
        };
        const waitForContinuation = () => {
          if (lost === true) {
            expect(lostRetry).toMatchObject({
              fromOrdinal: wireOrdinal(2),
              toOrdinal: wireOrdinal(2),
            });
            displaceRetryWithFind();
            if (displace === undefined) {
              vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS - 1);
              expect(harness.rangeRequests).toHaveLength(count + 2 + shift);
              vi.advanceTimersByTime(1);
            } else if (lateBeforeNext === true) {
              const next = harness.rangeRequests[count + 3];
              expect(next).toMatchObject({
                fromOrdinal: wireOrdinal(3),
                toOrdinal: wireOrdinal(3),
              });
              if (lostRetry === undefined)
                throw new Error("Expected a displaced reply");
              const sent = harness.rangeRequests.length;
              answer(cb, fresh, lostRetry);
              const seated = windowAt();
              answer(cb, fresh, lostRetry);
              expect(windowAt()).toBe(seated);
              store
                .getState()
                .requestPassiveFollowBodyProof(
                  wireOrdinal(1),
                  reader.messageId,
                );
              expect(harness.rangeRequests).toHaveLength(sent);
              expect(fences()).toEqual([1, 3]);
            } else if (chainLoss === true) {
              const next = harness.rangeRequests[count + 3];
              expect(next).toMatchObject({
                fromOrdinal: wireOrdinal(3),
                toOrdinal: wireOrdinal(3),
              });
              vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS - 1);
              expect(harness.rangeRequests).toHaveLength(count + 4);
              vi.advanceTimersByTime(1);
              expect(planTranscriptHydration(windowAt(), null, [])).toBeNull();
            } else {
              vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
            }
          } else {
            vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
          }
        };
        waitForContinuation();
        const delivery = {
          ...pendingDelivery,
          delivery: deliveredAnswer,
          timestamp: 8,
        };
        for (const [offset, [fromOrdinal, toOrdinal]] of replies.entries()) {
          const retry =
            harness.rangeRequests[
              count +
                1 +
                Number(lost === true) +
                shift +
                Number(chainLoss === true) +
                offset
            ];
          expect(retry).toMatchObject({
            fromOrdinal: wireOrdinal(fromOrdinal),
            toOrdinal: wireOrdinal(toOrdinal),
          });
          expect(retry.requestId).not.toBe(original.requestId);
          if (twice) publish(target, delivery);
          answer(cb, fresh, retry);
        }
        expect(installed()).toEqual(
          twice ? settledInterviewBlock(settled, delivery) : settled,
        );
        if (lostRetry !== undefined && lateBeforeNext !== true) {
          expect(fences()).toEqual(chainLoss === true ? [1, 2, 3] : [1, 2]);
          expect(planTranscriptHydration(windowAt(), null, [])).toBeNull();
          answer(cb, fresh, lostRetry);
          expect(fences()).toEqual(chainLoss === true ? [1, 3] : [1]);
        }
        expect(proof()).toBe(!twice);
        expect(
          measuredAssistantSuffix(store.getState(), reader.messageId, rowId)
            .proof,
        ).toBe(!twice && before.length === 0);
        vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
        expect(harness.rangeRequests).toHaveLength(
          count +
            1 +
            replies.length +
            Number(lost === true) +
            shift +
            Number(chainLoss === true),
        );
      } finally {
        harness.handle.dispose();
        vi.useRealTimers();
      }
    },
  );

  it("keeps two settlements separate when a durable record repeats a block id", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const harness = createWindowedHarness();
    try {
      const cb = harness.callbacks();
      const store = harness.handle.store;
      const reader = userMessage("reuse-question-reader", 1);
      const owner = "reuse-question-record";
      const turn = "reuse-question-turn";
      const otherQuestion = {
        ...waitingInterview.questions[0],
        question: "Which migration?",
      };
      const otherInterview: InterviewBlock = {
        ...waitingInterview,
        questions: [...waitingInterview.questions, otherQuestion],
        timestamp: 8,
      };
      const firstResolution = settledInterviewBlock(waitingInterview, {
        ...pendingDelivery,
        settlementId: "first-runtime-settlement",
        source: "runtime",
        delivery: null,
      });
      const secondAnswer: InterviewSettlement = {
        ...pendingDelivery,
        timestamp: 9,
        answers: [
          { ...pendingDelivery.answers[0], values: ["Postgres"] },
          {
            ...pendingDelivery.answers[0],
            question: otherQuestion.question,
            values: ["Alembic"],
          },
        ],
      };
      const view = (text: string, blocks: readonly InterviewBlock[]) =>
        transcript(
          [
            reader,
            openAssistantMessageSchema.parse(
              assistantWithBlocks(owner, 2, turn, [
                textBlock("reuse-sibling", text),
                ...blocks,
              ]),
            ),
          ],
          null,
        );
      const stale = view("Stale range still has the first opening", [
        waitingInterview,
      ]);
      const current = view("New range has two interviews", [
        firstResolution,
        otherInterview,
      ]);
      openConfirmedTranscript(
        harness,
        view("Before index change", [waitingInterview]),
      );
      publishTail(harness, stale, null, true);
      deliverChunk(cb, 0, stale.entries, true);
      const count = harness.rangeRequests.length;
      const ask = () =>
        store.getState().requestPassiveFollowBodyProof(1, reader.messageId);
      ask();
      const original = latestRequest(harness);
      vi.advanceTimersByTime(2 * HYDRATION_REQUEST_TIMEOUT_MS + 1);
      ask();
      const replacement = latestRequest(harness);
      expect(harness.rangeRequests).toHaveLength(count + 2);
      expect([original, replacement]).toMatchObject([
        { fromOrdinal: 1, toOrdinal: 1 },
        { fromOrdinal: 1, toOrdinal: 1 },
      ]);
      expect(answer(cb, current, replacement).incompleteRowIds).toEqual([]);
      cb.onInterviewRequested({
        kind: "interviewRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        blockId: waitingInterview.blockId,
        requestedAt: otherInterview.timestamp,
      });
      publishInterviewSettlement(cb, secondAnswer);
      const read = () => {
        const record = store
          .getState()
          .messages.find(({ messageId }) => messageId === owner);
        if (record?.role !== "assistant") throw new Error("Expected assistant");
        return record.blocks.filter((block) => block.type === "interview");
      };
      expect(read()).toEqual([
        firstResolution,
        settledInterviewBlock(otherInterview, secondAnswer),
      ]);
      expect(answer(cb, stale, original).incompleteRowIds).toEqual([]);
      expect(read()).toEqual([
        firstResolution,
        settledInterviewBlock(otherInterview, secondAnswer),
      ]);
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it("keeps the narrower settled questions and text from the higher version", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const harness = createWindowedHarness();
    try {
      const cb = harness.callbacks();
      const store = harness.handle.store;
      const reader = userMessage("contracted-question-reader", 1);
      const owner = "contracted-question-record";
      const turn = "contracted-question-turn";
      const opening = {
        type: "interview.requested" as const,
        blockId: waitingInterview.blockId,
        timestamp: 3,
        toolName: "AskUserQuestion",
        questions: [
          ...waitingInterview.questions,
          {
            ...waitingInterview.questions[0],
            question: "Removed before answer",
          },
        ],
      };
      const earlier = accumulateTurnContent(
        { blocks: [], blocksVersion: 0 },
        opening,
      );
      const later = accumulateTurnContent(earlier, {
        ...opening,
        timestamp: 4,
        questions: waitingInterview.questions,
      });
      const view = (text: string, body: typeof earlier) => {
        const message = assistantWithBlocks(owner, 2, turn, [
          textBlock("contracted-sibling", text),
          ...body.blocks,
        ]);
        if (message.role !== "assistant") throw new Error("Expected assistant");
        return transcript(
          [reader, { ...message, blocksVersion: body.blocksVersion }],
          null,
        );
      };
      const stale = view("Old range contains earlier framing", earlier);
      const current = view("Retained text at the larger version", later);
      openConfirmedTranscript(harness, view("Before index change", earlier));
      publishTail(harness, current, null, true);
      deliverChunk(cb, 0, current.entries, true);
      const count = harness.rangeRequests.length;
      const ask = () =>
        store.getState().requestPassiveFollowBodyProof(1, reader.messageId);
      ask();
      const original = latestRequest(harness);
      vi.advanceTimersByTime(2 * HYDRATION_REQUEST_TIMEOUT_MS + 1);
      ask();
      const replacement = latestRequest(harness);
      expect(harness.rangeRequests).toHaveLength(count + 2);
      expect([original, replacement]).toMatchObject([
        { fromOrdinal: 1, toOrdinal: 1 },
        { fromOrdinal: 1, toOrdinal: 1 },
      ]);
      expect(answer(cb, current, replacement).incompleteRowIds).toEqual([]);
      cb.onInterviewRequested({
        kind: "interviewRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        blockId: waitingInterview.blockId,
        requestedAt: 4,
      });
      publishInterviewSettlement(cb, pendingDelivery);
      const read = () =>
        store.getState().messages.find(({ messageId }) => messageId === owner);
      expect(read()).toMatchObject({ blocksVersion: later.blocksVersion });
      expect(blockOf(read(), waitingInterview.blockId)).toMatchObject({
        outcome: "answered",
        questions: waitingInterview.questions,
      });
      expect(answer(cb, stale, original).incompleteRowIds).toEqual([]);
      expect({
        interview: blockOf(read(), waitingInterview.blockId),
        text: blockOf(read(), "contracted-sibling"),
        windowValid: !store.getState().transcriptWindow.invalidated,
      }).toMatchObject({
        interview: {
          outcome: "answered",
          questions: waitingInterview.questions,
          answers: pendingDelivery.answers,
        },
        text: { text: "Retained text at the larger version" },
        windowValid: true,
      });
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it.each([
    "enriched questions",
    "expanded questions",
    "same questions",
  ] as const)(
    "preserves the durable answer across a pending-body reply (%s)",
    (scenario) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const harness = createWindowedHarness();
      try {
        const cb = harness.callbacks();
        const store = harness.handle.store;
        const reader = userMessage("interview-framing-reader", 1);
        const owner = "interview-framing-record";
        const turn = "interview-framing-turn";
        const questions =
          scenario === "expanded questions"
            ? [
                ...waitingInterview.questions,
                {
                  ...waitingInterview.questions[0],
                  question: "Which migration?",
                },
              ]
            : waitingInterview.questions;
        const settlement = {
          ...pendingDelivery,
          answers:
            scenario === "expanded questions"
              ? [
                  ...pendingDelivery.answers,
                  {
                    ...pendingDelivery.answers[0],
                    question: "Which migration?",
                    values: ["Alembic"],
                  },
                ]
              : pendingDelivery.answers,
        };
        const firstRequest = {
          type: "interview.requested" as const,
          blockId: waitingInterview.blockId,
          timestamp: 3,
          toolName: "AskUserQuestion",
          questions:
            scenario === "enriched questions" ? [] : waitingInterview.questions,
        };
        const partial = accumulateTurnContent(
          { blocks: [], blocksVersion: 0 },
          firstRequest,
        );
        const full = accumulateTurnContent(partial, {
          ...firstRequest,
          timestamp: 4,
          questions,
        });
        const before = partial.blocks[0];
        const after = full.blocks[0];
        if (before.type !== "interview" || after.type !== "interview")
          throw new Error("Expected interview");
        expect(before.questions).toEqual(firstRequest.questions);
        expect(after.questions).toEqual(questions);
        const view = (text: string, block: InterviewBlock) =>
          transcript(
            [
              reader,
              assistantWithBlocks(owner, 2, turn, [
                textBlock("framing-text", text),
                block,
              ]),
            ],
            null,
          );
        const indexed = view("Current text", before);
        openConfirmedTranscript(harness, view("Earlier text", before));
        publishTail(harness, indexed, null, true);
        deliverChunk(cb, 0, indexed.entries, true);
        const count = harness.rangeRequests.length;
        const ask = () =>
          store.getState().requestPassiveFollowBodyProof(1, reader.messageId);
        ask();
        const original = latestRequest(harness);
        vi.advanceTimersByTime(2 * HYDRATION_REQUEST_TIMEOUT_MS + 1);
        ask();
        const current = latestRequest(harness);
        expect(harness.rangeRequests).toHaveLength(count + 2);
        expect(current.requestId).not.toBe(original.requestId);
        const read = () =>
          blockOf(
            store
              .getState()
              .messages.find(({ messageId }) => messageId === owner),
            waitingInterview.blockId,
          );
        expect(
          answer(cb, view("Current text", after), current).incompleteRowIds,
        ).toEqual([]);
        expect(read()).toEqual(after);
        cb.onInterviewRequested({
          kind: "interviewRequested",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          blockId: waitingInterview.blockId,
          requestedAt: 4,
        });
        publishInterviewSettlement(cb, settlement);
        expect(read()).toEqual(settledInterviewBlock(after, settlement));
        expect(store.getState().pendingInterviews).toEqual([]);
        const old = answer(cb, indexed, original);
        expect(old.rowIds).toEqual([indexed.entries[1].rowId]);
        expect(old.incompleteRowIds).toEqual([]);
        const measured = measuredAssistantSuffix(
          store.getState(),
          reader.messageId,
          indexed.entries[1].rowId,
        );
        expect({
          installed: read(),
          rendered: measured.interviews,
        }).toMatchObject({
          installed: {
            status: "completed",
            outcome: "answered",
            answers: settlement.answers,
            questions,
          },
          rendered: [{ status: "completed", outcome: "answered" }],
        });
      } finally {
        harness.handle.dispose();
        vi.useRealTimers();
      }
    },
  );

  it.each(["overtaken", "in-order", "overtaken twice"] as const)(
    "recovers a fenced opening with a bounded read when its reply is %s",
    (scenario) => {
      const harness = createWindowedHarness();
      try {
        const cb = harness.callbacks();
        const store = harness.handle.store;
        const reader = userMessage("overtaken-reader", 1);
        const steer = userMessage("overtaken-steered", 3);
        const make = (first: string, last: string) =>
          assistantWithBlocks("overtaken-assistant", 2, "t-9", [
            textBlock("overtaken-prefix", first),
            steerBlock(steer.messageId, 3),
            {
              ...textBlock("overtaken-last", last),
              status: "streaming",
              timestamp: 4,
            },
          ]);
        const old = make("Stale opening", "Streaming suffix");
        const current = make("Indexed opening", "Streaming suffix");
        const afterLive = make("Indexed opening", "Streaming suffix and live");
        const before = transcript([reader, old, steer], null);
        const indexed = transcript([reader, current, steer], null);
        const live = transcript([reader, afterLive, steer], null);
        expect(indexed.entries).toHaveLength(4);
        expect(indexed.entries[1].bodyDigest).not.toBe(
          before.entries[1].bodyDigest,
        );
        expect(live.entries[1].bodyDigest).toBe(indexed.entries[1].bodyDigest);
        openConfirmedTranscript(harness, before);
        raiseActiveTurn(cb, "t-9");
        publishTail(harness, indexed, null, true);
        deliverChunk(cb, 0, indexed.entries, true);
        const readBody = (id: string) =>
          blockOf(
            store
              .getState()
              .messages.find(
                (message) => message.messageId === current.messageId,
              ),
            id,
          );
        expect(readBody("overtaken-prefix")).toMatchObject({
          text: "Stale opening",
        });
        const ordinal = 1;
        const rowId = indexed.entries[ordinal].rowId;
        const proof = () => {
          const window = store.getState().transcriptWindow;
          return currentWindowCanProveRow(window, window, {
            key: rowId,
            ordinal,
            model: { id: rowId },
          });
        };
        const probe = () =>
          store
            .getState()
            .requestPassiveFollowBodyProof(ordinal, reader.messageId);
        const writeSuffix = (delta: string, timestamp: number): void => {
          cb.onBlockDelta({
            kind: "blockDelta",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            event: {
              type: "text.delta",
              blockId: "overtaken-last",
              timestamp,
              delta,
            },
          });
        };
        const beforeRequests = harness.rangeRequests.length;
        expect(proof()).toBe(false);
        probe();
        const first = latestRequest(harness);
        expect(first).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
        expect(harness.rangeRequests).toHaveLength(beforeRequests + 1);
        if (scenario !== "in-order") writeSuffix(" and live", 7);
        answer(cb, indexed, first);
        if (scenario === "in-order") {
          expect(readBody("overtaken-prefix")).toMatchObject({
            text: "Indexed opening",
          });
          expect(proof()).toBe(true);
          return;
        }
        expect(readBody("overtaken-last")).toMatchObject({
          text: "Streaming suffix and live",
        });
        const after = store.getState().transcriptWindow;
        expect(readBody("overtaken-prefix")).toMatchObject({
          text: "Stale opening",
        });
        expect(proof()).toBe(false);
        expect(
          planTranscriptHydration(after, { fromOrdinal: 0, toOrdinal: 4 }, []),
        ).toBeNull();
        probe();
        expect(harness.rangeRequests).toHaveLength(beforeRequests + 2);
        if (scenario === "overtaken twice") {
          writeSuffix(" again", 8);
          answer(cb, live, latestRequest(harness));
          expect(readBody("overtaken-last")).toMatchObject({
            text: "Streaming suffix and live again",
          });
          expect(proof()).toBe(false);
          probe();
        } else {
          answer(cb, live, latestRequest(harness));
          expect(readBody("overtaken-prefix")).toMatchObject({
            text: "Indexed opening",
          });
          expect(readBody("overtaken-last")).toMatchObject({
            text: "Streaming suffix and live",
          });
          expect(proof()).toBe(true);
        }
        expect(harness.rangeRequests).toHaveLength(beforeRequests + 2);
      } finally {
        harness.handle.dispose();
      }
    },
  );
  it.each([
    "quiet retry",
    "late overtaken original",
    "turn settled before original",
  ] as const)(
    "retains live writes without an ordinary hydration gap (%s)",
    (scenario) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const harness = createWindowedHarness();
      try {
        const cb = harness.callbacks();
        const store = harness.handle.store;
        const reader = userMessage("overtaken-reader", 1);
        const steer = userMessage("overtaken-steered", 3);
        const make = (first: string, last: string) =>
          assistantWithBlocks("overtaken-assistant", 2, "t-9", [
            textBlock("overtaken-prefix", first),
            steerBlock(steer.messageId, 3),
            {
              ...textBlock("overtaken-last", last),
              status: "streaming",
              timestamp: 4,
            },
          ]);
        const old = make("Stale opening", "Streaming suffix");
        const current = make("Indexed opening", "Streaming suffix");
        const afterLive = make("Indexed opening", "Streaming suffix and live");
        const before = transcript([reader, old, steer], null);
        const indexed = transcript([reader, current, steer], null);
        const live = transcript([reader, afterLive, steer], null);
        expect(indexed.entries).toHaveLength(4);
        expect(indexed.entries[1].bodyDigest).not.toBe(
          before.entries[1].bodyDigest,
        );
        expect(live.entries[1].bodyDigest).toBe(indexed.entries[1].bodyDigest);
        openConfirmedTranscript(harness, before);
        raiseActiveTurn(cb, "t-9");
        publishTail(harness, indexed, null, true);
        deliverChunk(cb, 0, indexed.entries, true);
        const readBody = (id: string) =>
          blockOf(
            store
              .getState()
              .messages.find(
                (message) => message.messageId === current.messageId,
              ),
            id,
          );
        expect(readBody("overtaken-prefix")).toMatchObject({
          text: "Stale opening",
        });
        const ordinal = 1;
        const rowId = indexed.entries[ordinal].rowId;
        const proof = () => {
          const window = store.getState().transcriptWindow;
          return currentWindowCanProveRow(window, window, {
            key: rowId,
            ordinal,
            model: { id: rowId },
          });
        };
        const probe = () =>
          store
            .getState()
            .requestPassiveFollowBodyProof(ordinal, reader.messageId);
        const writeSuffix = (delta: string, timestamp: number): void => {
          cb.onBlockDelta({
            kind: "blockDelta",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            event: {
              type: "text.delta",
              blockId: "overtaken-last",
              timestamp,
              delta,
            },
          });
        };
        const beforeRequests = harness.rangeRequests.length;
        expect(proof()).toBe(false);
        probe();
        const first = latestRequest(harness);
        expect(first).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
        expect(harness.rangeRequests).toHaveLength(beforeRequests + 1);
        writeSuffix(" and live", 7);
        if (scenario === "turn settled before original") completeActiveTurn(cb);
        if (scenario === "late overtaken original") {
          vi.advanceTimersByTime(2 * HYDRATION_REQUEST_TIMEOUT_MS + 1);
          expect(harness.rangeRequests).toHaveLength(beforeRequests + 2);
        }
        answer(cb, indexed, first);
        expect(readBody("overtaken-last")).toMatchObject({
          text: "Streaming suffix and live",
        });
        const after = store.getState().transcriptWindow;
        expect(after.passiveFollowBodyFences.get(ordinal)).toBe(rowId);
        expect(proof()).toBe(false);
        expect(
          planTranscriptHydration(after, { fromOrdinal: 0, toOrdinal: 4 }, []),
        ).toBeNull();
        // There has been no re-probe since the overtaken reply. Its own
        // settlement must have opened the bounded retry if it was not pending.
        expect(harness.rangeRequests).toHaveLength(beforeRequests + 2);
        const fresh = latestRequest(harness);
        expect(fresh.requestId).not.toBe(first.requestId);
        answer(cb, live, fresh);
        expect(proof()).toBe(true);
        answer(cb, indexed, first);
        expect(proof()).toBe(true);
        expect(readBody("overtaken-prefix")).toMatchObject({
          text: "Indexed opening",
        });
        expect(readBody("overtaken-last")).toMatchObject({
          text: "Streaming suffix and live",
        });
        expect(harness.rangeRequests).toHaveLength(beforeRequests + 2);
      } finally {
        harness.handle.dispose();
        vi.useRealTimers();
      }
    },
  );
  interface InterviewProgressCase {
    readonly name: string;
    readonly layout?: "steered" | "stopped" | "unrelated";
    readonly index?: "partial" | "complete-before-reply";
    readonly held?: boolean;
    readonly authority?:
      | "runtime"
      | "runtime settlement"
      | "GUI settlement"
      | "GUI settlement after framing"
      | "different settlement"
      | "different delivery item";
    readonly retireOriginal?: boolean;
    readonly sameTurnReusedBlock?: boolean;
    readonly intermediate?:
      | "runtime failure"
      | "pending delivery"
      | "reconciled delivery"
      | "reconciled delivered item"
      | "reconciled delivering item"
      | "same delivering item"
      | "cached delivered item corrected to delivering";
  }

  const interviewProgressCases: readonly InterviewProgressCase[] = [
    { name: "evicted" },
    { name: "held", held: true },
    { name: "sibling range", layout: "steered" },
    { name: "cold sibling range", layout: "steered", index: "partial" },
    {
      name: "cold sibling completes after delivered",
      layout: "steered",
      index: "complete-before-reply",
    },
    { name: "stopped sibling range", layout: "stopped" },
    { name: "stopped sibling still held", layout: "stopped", held: true },
    { name: "unrelated range", layout: "unrelated" },
    { name: "range entry evicted", layout: "steered", retireOriginal: true },
    { name: "runtime answer evicted", authority: "runtime" },
    {
      name: "runtime settlement evicted before a pending reply",
      authority: "runtime settlement",
    },
    {
      name: "runtime answers in a cold stopped sibling",
      authority: "runtime",
      layout: "stopped",
      index: "partial",
    },
    {
      name: "GUI settlement and delivery evicted before a pending reply",
      authority: "GUI settlement",
    },
    {
      name: "accepted GUI answer replaces an earlier acquired runtime failure",
      authority: "GUI settlement",
      intermediate: "runtime failure",
    },
    {
      name: "an acquired GUI answer advances to delivered before eviction",
      authority: "GUI settlement",
      intermediate: "pending delivery",
    },
    {
      name: "host-reconciled delivery item survives eviction",
      authority: "GUI settlement",
      intermediate: "reconciled delivery",
    },
    {
      name: "a newer delivered item replaces an older delivered identity before eviction",
      authority: "GUI settlement",
      intermediate: "reconciled delivered item",
    },
    {
      name: "reconciled item survives eviction while delivery is in progress",
      authority: "GUI settlement",
      intermediate: "reconciled delivering item",
    },
    {
      name: "a superseded delivered item cannot certify delivery of the replacement",
      authority: "GUI settlement",
      intermediate: "cached delivered item corrected to delivering",
    },
    {
      name: "same item delivery progress survives eviction",
      authority: "GUI settlement",
      intermediate: "same delivering item",
    },
    {
      name: "GUI settlement evicted before a partial pending opening",
      authority: "GUI settlement after framing",
    },
    {
      name: "GUI settlement cannot carry to an unrelated pending interview",
      authority: "GUI settlement",
      layout: "unrelated",
      index: "partial",
    },
    { name: "runtime answer held", authority: "runtime", held: true },
    {
      name: "reused block and settlement in different records of one turn",
      authority: "runtime",
      sameTurnReusedBlock: true,
    },
    {
      name: "unindexed unrelated runtime interview",
      authority: "runtime",
      layout: "unrelated",
      index: "partial",
    },
    { name: "different settlement", authority: "different settlement" },
    { name: "different delivery item", authority: "different delivery item" },
  ];

  function interviewProgressBlocks(
    authority: InterviewProgressCase["authority"],
  ) {
    if (authority === "runtime" || authority === "runtime settlement") {
      const event = {
        type: "interview.resolved" as const,
        timestamp: 6,
        blockId: waitingInterview.blockId,
        answers: [],
      };
      const first = accumulateTurnContent(
        { blocks: [waitingInterview], blocksVersion: 3 },
        event,
      );
      const second = accumulateTurnContent(first, {
        ...event,
        timestamp: 7,
        answers: pendingDelivery.answers,
      });
      const waiting = first.blocks[0];
      const learned = second.blocks[0];
      if (waiting.type !== "interview" || learned.type !== "interview")
        throw new Error("Expected runtime interview");
      expect(waiting).toMatchObject({ outcome: "answered", answers: [] });
      expect(learned).toMatchObject({
        settlement: waiting.settlement,
        answers: pendingDelivery.answers,
      });
      expect(learned.settlement?.source).toBe("runtime");
      return {
        waiting:
          authority === "runtime settlement" ? waitingInterview : waiting,
        learned,
      };
    }
    if (
      authority === "GUI settlement" ||
      authority === "GUI settlement after framing"
    )
      return {
        waiting:
          authority === "GUI settlement after framing"
            ? { ...waitingInterview, questions: [] }
            : waitingInterview,
        learned: settledInterviewBlock(waitingInterview, {
          ...pendingDelivery,
          delivery: deliveredAnswer,
          timestamp: 8,
        }),
      };
    if (pendingDelivery.delivery === null)
      throw new Error("Expected pending delivery fixture");
    return {
      waiting: settledInterviewBlock(waitingInterview, {
        ...pendingDelivery,
        settlementId:
          authority === "different settlement"
            ? "old-settlement"
            : pendingDelivery.settlementId,
        delivery:
          authority === "different delivery item"
            ? { ...pendingDelivery.delivery, deliveryId: "other-delivery" }
            : pendingDelivery.delivery,
      }),
      learned: settledInterviewBlock(waitingInterview, {
        ...pendingDelivery,
        delivery: deliveredAnswer,
        timestamp: 8,
      }),
    };
  }

  interface InterviewProgressFixture {
    readonly reader: OpenMessage;
    readonly owner: string;
    readonly gapId: string;
    readonly tail: OpenMessage;
    readonly waiting: InterviewBlock;
    readonly learned: InterviewBlock;
    readonly old: PublishedTranscript;
    readonly fresh: PublishedTranscript;
    readonly intermediate: {
      readonly block: InterviewBlock;
      readonly view: PublishedTranscript;
    } | null;
    readonly originalOrdinal: number;
    readonly currentOrdinal: number;
  }

  function interviewProgressFixture(
    scenario: InterviewProgressCase,
  ): InterviewProgressFixture {
    const reader = userMessage("range-delivery-reader", 1);
    const owner = "range-delivery-record";
    const turnId = "range-delivery-turn";
    const gapId = "range-delivery-gap";
    const tail = userMessage("range-delivery-tail", 4);
    const gapText = textBlock(
      "separate-delivery-tail",
      "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES + 1),
    );
    const steer = userMessage("range-delivery-steer", 3);
    const stopped = scenario.layout === "stopped";
    const stop: OpenChatEvent = {
      type: "turn.stopped",
      eventId: "range-delivery-stop",
      timestamp: 3,
      clientActionId: null,
      actor: null,
      message: null,
      turnId,
      messageId: reader.messageId,
      queueItemId: null,
      approvalId: null,
      blockId: null,
      severity: "info",
      metadata: null,
    };
    const { waiting, learned: latest } = interviewProgressBlocks(
      scenario.authority,
    );
    const delivering = [
      "reconciled delivering item",
      "same delivering item",
      "cached delivered item corrected to delivering",
    ].some((stage) => stage === scenario.intermediate);
    const finalDelivery = delivering
      ? { ...deliveredAnswer, status: "delivering" as const }
      : deliveredAnswer;
    const learned = delivering
      ? settledInterviewBlock(waitingInterview, {
          ...pendingDelivery,
          timestamp: 8,
          delivery: finalDelivery,
        })
      : latest;
    const view = (block: InterviewBlock, text: string) => {
      const blocks: AssistantBlocks[number][] = [
        textBlock("delivery-range-text", text),
        block,
      ];
      const marker = steerBlock(steer.messageId, 3);
      if (stopped) blocks.push(marker);
      else if (scenario.layout !== undefined)
        blocks.unshift(textBlock("delivery-range-opening", "Opening"), marker);
      const gapBlocks =
        scenario.layout === "unrelated" ? [gapText, block] : [gapText];
      return transcriptWithEvents(
        [
          reader,
          assistantWithBlocks(owner, 2, turnId, blocks),
          ...(scenario.sameTurnReusedBlock === true
            ? [
                assistantWithBlocks("another-interview-owner", 2, turnId, [
                  waiting,
                ]),
              ]
            : []),
          ...(scenario.layout === undefined ? [] : [steer]),
          assistantWithBlocks(gapId, 3, "range-delivery-gap-turn", gapBlocks),
          tail,
        ],
        null,
        stopped ? [stop] : [],
      );
    };
    let intermediateBlock: InterviewBlock | null = null;
    if (
      scenario.intermediate === "reconciled delivery" ||
      scenario.intermediate === "reconciled delivered item" ||
      delivering
    ) {
      if (pendingDelivery.delivery === null)
        throw new Error("Expected pending delivery");
      intermediateBlock = settledInterviewBlock(waitingInterview, {
        ...pendingDelivery,
        delivery: {
          ...(scenario.intermediate === "reconciled delivered item" ||
          scenario.intermediate ===
            "cached delivered item corrected to delivering"
            ? deliveredAnswer
            : pendingDelivery.delivery),
          deliveryId:
            scenario.intermediate === "same delivering item"
              ? finalDelivery.deliveryId
              : "superseded-cached-item",
        },
      });
      const corrected = reconcileInterviewDelivery(intermediateBlock, {
        settlementId: pendingDelivery.settlementId,
        delivery: finalDelivery,
        timestamp: 8,
      });
      expect(corrected.changed).toBe(true);
      expect({ ...intermediateBlock, ...corrected.patch }).toEqual(learned);
    } else if (scenario.intermediate !== undefined) {
      intermediateBlock = settledInterviewBlock(
        waitingInterview,
        scenario.intermediate === "pending delivery"
          ? pendingDelivery
          : {
              ...pendingDelivery,
              source: "runtime",
              settlementId: "runtime-lifecycle-failure",
              outcome: "failed",
              reason: "Provider concluded the request.",
              answers: [],
              delivery: null,
              timestamp: 6,
            },
      );
      expect(
        settledInterviewBlock(intermediateBlock, {
          ...pendingDelivery,
          delivery: deliveredAnswer,
          timestamp: 8,
        }),
      ).toEqual(learned);
    }
    const originalOrdinal = { plain: 1, steered: 2, stopped: 3, unrelated: 4 }[
      scenario.layout ?? "plain"
    ];
    return {
      reader,
      owner,
      gapId,
      tail,
      waiting,
      learned,
      old: view(waiting, "Text on the original"),
      fresh: view(learned, "Text on the replacement"),
      intermediate:
        intermediateBlock === null
          ? null
          : {
              block: intermediateBlock,
              view: view(intermediateBlock, "Text on the first replacement"),
            },
      originalOrdinal,
      currentOrdinal: stopped ? 2 : 1,
    };
  }

  function interviewInStore(harness: WindowedHarness, messageId: string) {
    return blockOf(
      harness.handle.store
        .getState()
        .messages.find((message) => message.messageId === messageId),
      waitingInterview.blockId,
    );
  }

  function proveInterviewAfterTailRead(
    harness: WindowedHarness,
    fixture: InterviewProgressFixture,
  ): void {
    const { old, fresh, tail, originalOrdinal } = fixture;
    const store = harness.handle.store;
    const tailOrdinal = old.entries.length - 1;
    const rowIsCurrent = (ordinal: number) => {
      const window = store.getState().transcriptWindow;
      const key = old.entries[ordinal].rowId;
      return currentWindowCanProveRow(window, window, {
        key,
        ordinal,
        model: { id: key },
      });
    };
    if (!rowIsCurrent(tailOrdinal)) {
      const count = harness.rangeRequests.length;
      store
        .getState()
        .requestPassiveFollowBodyProof(tailOrdinal, tail.messageId);
      expect(harness.rangeRequests).toHaveLength(count + 1);
      const tailRequest = latestRequest(harness);
      expect(tailRequest).toMatchObject({
        fromOrdinal: tailOrdinal,
        toOrdinal: tailOrdinal,
      });
      answer(harness.callbacks(), fresh, tailRequest);
    }
    expect(rowIsCurrent(originalOrdinal)).toBe(true);
  }

  function checkLateInterviewRange(input: {
    readonly scenario: InterviewProgressCase;
    readonly harness: WindowedHarness;
    readonly original: ChatLoadRangeRequest;
    readonly fixture: InterviewProgressFixture;
  }): void {
    const { scenario, harness, original, fixture } = input;
    const { owner, gapId, waiting, learned, old, originalOrdinal } = fixture;
    const store = harness.handle.store;
    const served = answer(harness.callbacks(), old, original);
    expect(served.rowIds).toEqual([old.entries[originalOrdinal].rowId]);
    expect(served.incompleteRowIds).toEqual([]);
    if (
      scenario.index === "complete-before-reply" ||
      scenario.retireOriginal === true
    ) {
      expect(
        store.getState().transcriptWindow.records.messages.has(owner),
      ).toBe(false);
      return;
    }
    if (scenario.layout === "unrelated") {
      expect(
        store.getState().transcriptWindow.records.messages.has(owner),
      ).toBe(false);
      expect(interviewInStore(harness, gapId)).toEqual(waiting);
      return;
    }
    const learnedSettlement =
      scenario.authority === "runtime settlement" ||
      scenario.authority === "GUI settlement" ||
      scenario.authority === "GUI settlement after framing";
    if (
      (scenario.authority === "runtime" || learnedSettlement) &&
      scenario.held !== true &&
      scenario.index === undefined
    )
      proveInterviewAfterTailRead(harness, fixture);
    if (learnedSettlement) {
      // Seat the rest of the suffix with narrow reads that cannot replace the
      // interview's record. Measurement must use the actual replayed body.
      const cb = harness.callbacks();
      for (const ordinal of [0, old.entries.length - 2]) {
        store.getState().requestFindReadOrdinal(ordinal);
        const request = latestRequest(harness);
        expect(request).toMatchObject({
          fromOrdinal: ordinal,
          toOrdinal: ordinal,
        });
        answer(cb, old, request);
      }
      store.getState().requestFindReadOrdinal(null);
      expect(
        measuredAssistantSuffix(
          store.getState(),
          fixture.reader.messageId,
          old.entries[originalOrdinal].rowId,
        ),
      ).toMatchObject({
        proof: true,
        interviews: [{ outcome: "answered", status: "completed" }],
      });
    }
    if (scenario.sameTurnReusedBlock === true)
      expect(interviewInStore(harness, "another-interview-owner")).toEqual(
        waiting,
      );
    const differentAuthority =
      scenario.authority === "different settlement" ||
      scenario.authority === "different delivery item";
    expect(interviewInStore(harness, owner)).toEqual(
      differentAuthority ? waiting : learned,
    );
    expect(
      blockOf(
        store.getState().messages.find(({ messageId }) => messageId === owner),
        "delivery-range-text",
      ),
    ).toMatchObject({ text: "Text on the original" });
  }

  it.each([
    { caseName: "no write", written: false, projected: true },
    { caseName: "write and current decision", written: true, projected: true },
    {
      caseName: "write and pending projection",
      written: true,
      projected: false,
    },
  ])(
    "old shared reply after an acknowledged interview ($caseName)",
    ({ written, projected }) => {
      const harness = createWindowedHarness();
      const cb = harness.callbacks();
      const store = harness.handle.store;
      try {
        const fixture = interviewProgressFixture({
          name: "late shared body",
          layout: "steered",
          authority: "GUI settlement",
        });
        const {
          owner,
          old,
          fresh,
          learned,
          waiting,
          originalOrdinal,
          currentOrdinal,
        } = fixture;
        const turnId = "range-delivery-turn";
        const committed = (view: PublishedTranscript) =>
          [...view.lookup.messagesById.values()].find(
            (m) => m.messageId === owner,
          );
        const currentOwner = committed(fresh);
        if (currentOwner?.role !== "assistant")
          throw new Error("missing current owner");
        const answerText = "Text after the streaming write";
        const current = transcript(
          [...fresh.lookup.messagesById.values()].map((message) =>
            message === currentOwner
              ? {
                  ...currentOwner,
                  blocks: currentOwner.blocks.map((block) => {
                    if (
                      block.type === "text" &&
                      block.blockId === "delivery-range-text"
                    )
                      return { ...block, text: answerText };
                    return !projected && block.type === "interview"
                      ? waiting
                      : block;
                  }),
                }
              : message,
          ),
          null,
        );
        openConfirmedTranscript(harness, old);
        expect(store.getState().transcriptWindow.skeletonComplete).toBe(true);
        expect(
          store.getState().transcriptWindow.records.messages.has(owner),
        ).toBe(false);

        raiseActiveTurn(cb, turnId);
        store.getState().requestFindReadOrdinal(originalOrdinal);
        const original = latestRequest(harness);
        store.getState().requestFindReadOrdinal(currentOrdinal);
        const delivery = latestRequest(harness);
        store.getState().requestFindReadOrdinal(null);
        expect(original).toMatchObject({
          fromOrdinal: originalOrdinal,
          toOrdinal: originalOrdinal,
        });
        expect(delivery).toMatchObject({
          fromOrdinal: currentOrdinal,
          toOrdinal: currentOrdinal,
        });
        expect(delivery.requestId).not.toBe(original.requestId);

        const learnedServe = answerDecodedRange(cb, fresh, delivery);
        expect(learnedServe.rowIds).toEqual([
          fresh.entries[currentOrdinal].rowId,
        ]);
        expect(learnedServe.messages).toContainEqual(currentOwner);
        expect(interviewInStore(harness, owner)).toEqual(learned);
        const assistantRow = current.entries[originalOrdinal + 1];
        expect(assistantRow.role).toBe("assistant");
        expect(assistantRow.bodyDigest).not.toBe(
          fresh.entries[originalOrdinal + 1].bodyDigest,
        );

        const accountant = getProcessMemoryRuntime().accountant;
        const planeId = BUDGET_PLANE_IDS.chatWindows;
        const pressureId = "review-written-after-decision";
        const plane = accountant
          .snapshot()
          .planes.find((entry) => entry.planeId === planeId);
        if (plane === undefined) throw new Error("missing budget");
        try {
          accountant.settle(planeId, pressureId, plane.softLimitBytes);
          accountant.reconcile(planeId);
          expect(
            store.getState().transcriptWindow.records.messages.has(owner),
          ).toBe(false);
        } finally {
          accountant.release(planeId, pressureId);
        }

        if (written) {
          deliverUpdate(
            cb,
            current.entries.length,
            originalOrdinal + 1,
            assistantRow,
          );
          expect(
            store.getState().transcriptWindow.skeleton[originalOrdinal + 1],
          ).toEqual(assistantRow);
        }
        completeActiveTurn(cb);
        expect(store.getState().activeTurn).toBeNull();
        const obsolete = answerDecodedRange(cb, old, original);
        expect(obsolete.rowIds).toEqual([old.entries[originalOrdinal].rowId]);
        expect(obsolete.incompleteRowIds).toEqual([]);
        expect(obsolete.messages).toContainEqual(committed(old));
        const hasSteerSpan = () =>
          store
            .getState()
            .transcriptWindow.spans.some(({ rowIds }) =>
              rowIds.includes(old.entries[originalOrdinal].rowId),
            );
        if (!written) {
          expect(hasSteerSpan()).toBe(true);
          expect(interviewInStore(harness, owner)).toEqual(learned);
          return;
        }
        const installed = store
          .getState()
          .transcriptWindow.records.messages.get(owner)?.record;
        expect({
          hydrated: hasSteerSpan(),
          text: blockOf(installed, "delivery-range-text"),
        }).toEqual({ hydrated: false, text: undefined });
        store.getState().requestFindReadOrdinal(originalOrdinal);
        const retry = latestRequest(harness);
        expect(retry).toMatchObject({
          fromOrdinal: originalOrdinal,
          toOrdinal: originalOrdinal,
        });
        expect(retry.requestId).not.toBe(original.requestId);
        answerDecodedRange(cb, current, retry);
        expect(hasSteerSpan()).toBe(true);
        expect(interviewInStore(harness, owner)).toEqual(learned);
        expect(
          blockOf(
            store.getState().transcriptWindow.records.messages.get(owner)
              ?.record,
            "delivery-range-text",
          ),
        ).toMatchObject({ text: answerText });
        if (!projected) {
          expect(blockOf(committed(current), waiting.blockId)).toEqual(waiting);
          const ordinal = originalOrdinal + 1;
          const rowId = assistantRow.rowId;
          const provesBody = () => {
            const { transcriptWindow } = store.getState();
            return currentWindowCanProveRow(
              transcriptWindow,
              transcriptWindow,
              {
                key: rowId,
                ordinal,
                model: { id: rowId },
              },
            );
          };
          expect(
            store
              .getState()
              .transcriptWindow.passiveFollowBodyFences.get(ordinal),
          ).toBe(rowId);
          store.getState().requestFindReadOrdinal(ordinal);
          answerDecodedRange(cb, current, latestRequest(harness));
          expect(interviewInStore(harness, owner)).toEqual(learned);
          expect(provesBody()).toBe(false);
          const confirmed = transcript(
            [...current.lookup.messagesById.values()].map((message) =>
              message.role === "assistant" && message.messageId === owner
                ? {
                    ...message,
                    blocks: message.blocks.map((block) =>
                      block.type === "interview" ? learned : block,
                    ),
                  }
                : message,
            ),
            null,
          );
          cb.onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            rowCount: confirmed.entries.length,
            indexRevision: 2,
            changes: [
              {
                type: "updated",
                entries: [{ ordinal, entry: confirmed.entries[ordinal] }],
              },
            ],
          });
          expect(store.getState().transcriptWindow.skeleton[ordinal]).toEqual(
            confirmed.entries[ordinal],
          );
          answerDecodedRange(cb, confirmed, latestRequest(harness));
          expect(interviewInStore(harness, owner)).toEqual(learned);
          expect(provesBody()).toBe(true);
        }
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it.each(interviewProgressCases)(
    "keeps interview progress first learned from a newer range ($name)",
    (scenario) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const harness = createWindowedHarness();
      const accountant = getProcessMemoryRuntime().accountant;
      const planeId = BUDGET_PLANE_IDS.chatWindows;
      const pressureId = "interview-delivery-range-pressure";
      try {
        const cb = harness.callbacks();
        const store = harness.handle.store;
        const fixture = interviewProgressFixture(scenario);
        const {
          reader,
          owner,
          tail,
          learned,
          old,
          fresh,
          originalOrdinal,
          currentOrdinal,
        } = fixture;
        const window = () => store.getState().transcriptWindow;
        const slice = sliceTranscriptTail(
          old.rows,
          old.lookup,
          TRANSCRIPT_TAIL_MAX_BYTES,
          null,
        );
        expect(slice.rowIds).toEqual([tail.messageId]);
        const opening = windowedSnapshot({
          epoch: 1,
          rowCount: old.entries.length,
          tailFromOrdinal: slice.fromOrdinal,
          tailMessages: slice.messages,
          accumulatedFileChangeCount: 0,
        });
        cb.onWindowedSnapshot({
          ...opening,
          snapshot: {
            ...opening.snapshot,
            tail: {
              ...slice,
              rowIds: [...slice.rowIds],
              messages: [...slice.messages],
              events: [...slice.events],
              incompleteRowIds: [...slice.incompleteRowIds],
            },
          },
        });
        const partial = scenario.index !== undefined;
        deliverChunk(
          cb,
          0,
          partial ? old.entries.slice(0, 2) : old.entries,
          !partial,
        );
        expect(window().records.messages.has(owner)).toBe(false);
        if (partial) expect(window().skeleton[originalOrdinal]).toBeUndefined();
        if (scenario.layout === "stopped")
          expect(old.rows[originalOrdinal].source).toMatchObject({
            kind: "assistant-slice",
            synthesizedBoundary: true,
          });
        const count = harness.rangeRequests.length;
        const ask = () =>
          store.getState().requestPassiveFollowBodyProof(1, reader.messageId);
        if (scenario.layout === undefined) ask();
        else store.getState().requestFindReadOrdinal(originalOrdinal);
        const original = latestRequest(harness);
        if (scenario.layout === undefined) {
          vi.advanceTimersByTime(2 * HYDRATION_REQUEST_TIMEOUT_MS + 1);
          ask();
        } else {
          store.getState().requestFindReadOrdinal(currentOrdinal);
          store.getState().requestFindReadOrdinal(null);
        }
        const current = latestRequest(harness);
        expect(harness.rangeRequests).toHaveLength(count + 2);
        expect(current.requestId).not.toBe(original.requestId);
        expect([original, current]).toMatchObject([
          { fromOrdinal: originalOrdinal, toOrdinal: originalOrdinal },
          { fromOrdinal: currentOrdinal, toOrdinal: currentOrdinal },
        ]);
        const evict = () => {
          const plane = accountant
            .snapshot()
            .planes.find((entry) => entry.planeId === planeId);
          if (plane === undefined)
            throw new Error("Expected transcript budget");
          const skeleton = window().skeleton;
          accountant.settle(planeId, pressureId, plane.softLimitBytes);
          accountant.reconcile(planeId);
          expect(window().records.messages.has(owner)).toBe(false);
          expect(window().skeleton).toBe(skeleton);
          accountant.release(planeId, pressureId);
        };
        const intermediate = fixture.intermediate;
        if (intermediate !== null) {
          expect(
            answer(cb, intermediate.view, current).incompleteRowIds,
          ).toEqual([]);
          expect(interviewInStore(harness, owner)).toEqual(intermediate.block);
          evict();
          store.getState().requestFindReadOrdinal(currentOrdinal);
          const finalRead = latestRequest(harness);
          expect(finalRead).toMatchObject({
            fromOrdinal: currentOrdinal,
            toOrdinal: currentOrdinal,
          });
          expect(finalRead.requestId).not.toEqual(current.requestId);
          store.getState().requestFindReadOrdinal(null);
          expect(answer(cb, fresh, finalRead).incompleteRowIds).toEqual([]);
        } else {
          const accepted = answer(cb, fresh, current);
          expect(accepted.incompleteRowIds).toEqual([]);
          if (scenario.layout === "stopped")
            expect(accepted.events).toEqual([]);
        }
        expect(interviewInStore(harness, owner)).toEqual(learned);
        if (scenario.held !== true) evict();
        if (scenario.index === "complete-before-reply") {
          deliverChunk(cb, 2, old.entries.slice(2), true);
          expect(window().skeletonComplete).toBe(true);
        }
        if (scenario.retireOriginal === true) {
          // Same-range reads reuse their live wait. Expire each wait so the
          // ledger cap is exercised with genuinely new requests.
          for (let index = 0; index < 8; index += 1) {
            store.getState().requestFindReadOrdinal(index % 2 === 0 ? 0 : 3);
            vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
          }
          store.getState().requestFindReadOrdinal(null);
        }
        checkLateInterviewRange({ scenario, harness, original, fixture });
      } finally {
        accountant.release(planeId, pressureId);
        harness.handle.dispose();
        vi.useRealTimers();
      }
    },
  );
  it.each(["persisted steer", "assistant slice", "current steer"] as const)(
    "proves the shared assistant body only after a current serve (%s)",
    (seat) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const harness = createWindowedHarness();
      try {
        const cb = harness.callbacks();
        const store = harness.handle.store;
        const fixture = interviewProgressFixture({
          name: seat,
          layout: "steered",
          authority: "GUI settlement",
        });
        const { owner, reader, tail } = fixture;
        const rewrite = (
          view: PublishedTranscript,
          change: (
            record: Extract<OpenMessage, { role: "assistant" }>,
          ) => OpenMessage,
        ) =>
          transcriptWithEvents(
            [...view.lookup.messagesById.values()].map((record) =>
              record.role === "assistant" && record.messageId === owner
                ? change(record)
                : record,
            ),
            null,
            [...view.lookup.eventsById.values()],
          );
        const before = rewrite(fixture.old, (record) => ({
          ...record,
          blocks: record.blocks.filter(({ type }) => type !== "interview"),
        }));
        const after = rewrite(fixture.fresh, (record) => ({
          ...record,
          blocksVersion: 2,
        }));
        const oldOrdinal =
          seat === "assistant slice"
            ? fixture.currentOrdinal
            : fixture.originalOrdinal;
        const slice = sliceTranscriptTail(
          before.rows,
          before.lookup,
          TRANSCRIPT_TAIL_MAX_BYTES,
          null,
        );
        expect(slice.rowIds).toEqual([tail.messageId]);
        const opening = windowedSnapshot({
          epoch: 1,
          rowCount: before.entries.length,
          tailFromOrdinal: slice.fromOrdinal,
          tailMessages: slice.messages,
          accumulatedFileChangeCount: 0,
        });
        cb.onWindowedSnapshot({
          ...opening,
          snapshot: {
            ...opening.snapshot,
            tail: {
              ...slice,
              rowIds: [...slice.rowIds],
              messages: [...slice.messages],
              events: [...slice.events],
              incompleteRowIds: [...slice.incompleteRowIds],
            },
          },
        });
        deliverChunk(cb, 0, before.entries, true);
        const ask = (ordinal: number) => {
          store.getState().requestFindReadOrdinal(ordinal);
          const request = latestRequest(harness);
          expect(request).toMatchObject({
            fromOrdinal: ordinal,
            toOrdinal: ordinal,
          });
          store.getState().requestFindReadOrdinal(null);
          return request;
        };
        const late = ask(oldOrdinal);
        for (let ordinal = 0; ordinal < slice.fromOrdinal; ordinal += 1) {
          if (ordinal !== oldOrdinal)
            expect(
              answerDecodedRange(cb, after, ask(ordinal)).incompleteRowIds,
            ).toEqual([]);
        }
        expect(interviewInStore(harness, owner)).toEqual(fixture.learned);
        const tailReadCount = harness.rangeRequests.length;
        store
          .getState()
          .requestPassiveFollowBodyProof(slice.fromOrdinal, tail.messageId);
        expect(harness.rangeRequests).toHaveLength(tailReadCount + 1);
        const tailRead = latestRequest(harness);
        expect(tailRead).toMatchObject({
          fromOrdinal: slice.fromOrdinal,
          toOrdinal: slice.fromOrdinal,
        });
        expect(
          answerDecodedRange(cb, after, tailRead).incompleteRowIds,
        ).toEqual([]);
        const oldReply = answerDecodedRange(
          cb,
          seat === "current steer" ? after : before,
          late,
        );
        expect(oldReply.incompleteRowIds).toEqual([]);
        expect(
          oldReply.messages.some(({ messageId }) => messageId === owner),
        ).toBe(true);
        const laterSlice = fixture.originalOrdinal + 1;
        const measure = () =>
          measuredAssistantSuffix(
            store.getState(),
            reader.messageId,
            after.entries[laterSlice].rowId,
          );
        const window = () => store.getState().transcriptWindow;
        if (seat !== "current steer") {
          expect(measure().proof).toBe(false);
          const repairs = [fixture.currentOrdinal, laterSlice];
          expect([...window().passiveFollowBodyFences.keys()].sort()).toEqual(
            repairs,
          );
          const nextTurn = slice.fromOrdinal - 1;
          const key = before.entries[nextTurn].rowId;
          expect(
            currentWindowCanProveRow(window(), window(), {
              key,
              ordinal: nextTurn,
              model: { id: key },
            }),
          ).toBe(true);

          for (const ordinal of repairs) {
            const count = harness.rangeRequests.length;
            store
              .getState()
              .requestPassiveFollowBodyProof(
                fixture.currentOrdinal,
                reader.messageId,
              );
            expect(harness.rangeRequests).toHaveLength(count + 1);
            const repair = latestRequest(harness);
            expect(repair).toMatchObject({
              fromOrdinal: ordinal,
              toOrdinal: ordinal,
            });
            expect(
              answerDecodedRange(cb, after, repair).incompleteRowIds,
            ).toEqual([]);
          }
        }
        expect(window().passiveFollowBodyFences.size).toBe(0);
        expect(interviewInStore(harness, owner)).toEqual(fixture.learned);
        expect(measure().proof).toBe(true);
      } finally {
        harness.handle.dispose();
        vi.useRealTimers();
      }
    },
  );

  function answerDecodedRange(
    cb: ChatStreamCallbacks,
    source: PublishedTranscript,
    request: ChatLoadRangeRequest,
  ) {
    const served = sliceTranscriptRange(
      source.rows,
      source.lookup,
      request,
      null,
    );
    const range = openChatRangeResponseSchema.parse({
      ...served,
      requestId: request.requestId,
      epoch: request.epoch,
    });
    cb.onRange({
      kind: "range",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      range,
    });
    return served;
  }

  function withInterviewRangeReplies(
    initial: readonly InterviewBlock[],
    stopped: boolean,
    run: (fixture: {
      readonly view: (
        interviews: readonly InterviewBlock[],
        text: string,
      ) => PublishedTranscript;
      readonly original: ChatLoadRangeRequest;
      readonly replacement: () => ChatLoadRangeRequest;
      readonly cb: ChatStreamCallbacks;
      readonly read: () => readonly InterviewBlock[];
      readonly evict: () => void;
      readonly old: PublishedTranscript;
      readonly siblingText: () => AssistantBlocks[number] | undefined;
      readonly imageState: () => string | undefined;
      readonly measure: () => MeasuredAssistantSuffix;
      readonly passiveProof: () => void;
      readonly readOrdinal: (ordinal: number) => ChatLoadRangeRequest;
      readonly rebase: (source: PublishedTranscript, epoch: number) => void;
      readonly requests: readonly ChatLoadRangeRequest[];
      readonly window: () => ChatSessionState["transcriptWindow"];
    }) => void,
  ): void {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const harness = createWindowedHarness();
    const accountant = getProcessMemoryRuntime().accountant;
    const planeId = BUDGET_PLANE_IDS.chatWindows;
    const pressure = "review-interview-pressure";
    try {
      const reader = userMessage("review-reader", 1);
      const owner = "review-interview-record";
      const turn = "review-interview-turn";
      const steer = userMessage("review-steer", 3);
      const tail = userMessage("review-tail", 6);
      const gap = assistantWithBlocks("review-gap", 5, "review-gap-turn", [
        textBlock("review-bulk", "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES + 1)),
      ]);
      const stoppedEvents: OpenChatEvent[] = stopped
        ? [
            {
              type: "turn.stopped",
              eventId: "review-stop",
              timestamp: 3,
              clientActionId: null,
              actor: null,
              message: null,
              turnId: turn,
              messageId: reader.messageId,
              queueItemId: null,
              approvalId: null,
              blockId: null,
              severity: "info",
              metadata: null,
            },
          ]
        : [];
      const view = (interviews: readonly InterviewBlock[], text: string) =>
        transcriptWithEvents(
          [
            reader,
            openAssistantMessageSchema.parse(
              assistantWithBlocks(owner, 2, turn, [
                textBlock("review-sibling", text),
                ...interviews,
                ...(stopped ? [steerBlock(steer.messageId, 3)] : []),
              ]),
            ),
            ...(stopped ? [steer] : []),
            gap,
            tail,
          ],
          null,
          stoppedEvents,
        );
      const old = view(initial, "Original sibling");
      const cb = harness.callbacks();
      const store = harness.handle.store;
      const publishIndex = (
        source: PublishedTranscript,
        epoch: number,
        entryCount: number,
      ) => {
        const tailSlice = sliceTranscriptTail(
          source.rows,
          source.lookup,
          TRANSCRIPT_TAIL_MAX_BYTES,
          null,
        );
        expect(tailSlice.rowIds).toEqual([tail.messageId]);
        const opening = windowedSnapshot({
          epoch,
          rowCount: source.entries.length,
          tailFromOrdinal: tailSlice.fromOrdinal,
          tailMessages: tailSlice.messages,
          accumulatedFileChangeCount: 0,
        });
        cb.onWindowedSnapshot({
          ...opening,
          snapshot: {
            ...opening.snapshot,
            tail: {
              ...tailSlice,
              rowIds: [...tailSlice.rowIds],
              messages: [...tailSlice.messages],
              events: [...tailSlice.events],
              incompleteRowIds: [...tailSlice.incompleteRowIds],
            },
          },
        });
        cb.onSkeletonChunk({
          kind: "skeletonChunk",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          chunk: {
            epoch,
            fromOrdinal: 0,
            entries: source.entries.slice(0, entryCount),
            isFinal: entryCount === source.entries.length,
          },
        });
      };
      publishIndex(old, 1, stopped ? 2 : old.entries.length);
      const readOrdinal = (ordinal: number) => {
        const count = harness.rangeRequests.length;
        store.getState().requestFindReadOrdinal(ordinal);
        const request = latestRequest(harness);
        expect(harness.rangeRequests).toHaveLength(count + 1);
        expect(request).toMatchObject({
          fromOrdinal: ordinal,
          toOrdinal: ordinal,
        });
        store.getState().requestFindReadOrdinal(null);
        return request;
      };
      const originalOrdinal = stopped ? 3 : 1;
      if (stopped) {
        expect(
          store.getState().transcriptWindow.skeleton[originalOrdinal],
        ).toBeUndefined();
        expect(old.rows[originalOrdinal].source).toMatchObject({
          synthesizedBoundary: true,
        });
      }
      const original = readOrdinal(originalOrdinal);
      const replacement = () => {
        vi.advanceTimersByTime(2 * HYDRATION_REQUEST_TIMEOUT_MS + 1);
        const request = readOrdinal(stopped ? 2 : 1);
        expect(request.requestId).not.toBe(original.requestId);
        return request;
      };
      const record = () =>
        store.getState().messages.find(({ messageId }) => messageId === owner);
      const read = () => {
        const message = record();
        if (message?.role !== "assistant")
          throw new Error("Expected range to seat the record");
        return message.blocks.filter((block) => block.type === "interview");
      };
      const evict = () => {
        const plane = accountant
          .snapshot()
          .planes.find((entry) => entry.planeId === planeId);
        if (plane === undefined) throw new Error("Expected transcript budget");
        const skeleton = store.getState().transcriptWindow.skeleton;
        expect(
          store.getState().transcriptWindow.records.messages.has(owner),
        ).toBe(true);
        accountant.settle(planeId, pressure, plane.softLimitBytes);
        accountant.reconcile(planeId);
        expect(
          store.getState().transcriptWindow.records.messages.has(owner),
        ).toBe(false);
        expect(store.getState().transcriptWindow.skeleton).toBe(skeleton);
        accountant.release(planeId, pressure);
      };
      run({
        view,
        original,
        replacement,
        cb,
        read,
        evict,
        old,
        siblingText: () => blockOf(record(), "review-sibling"),
        passiveProof: () =>
          store
            .getState()
            .requestPassiveFollowBodyProof(originalOrdinal, reader.messageId),
        readOrdinal,
        rebase: (source, epoch) =>
          publishIndex(source, epoch, source.entries.length),
        requests: harness.rangeRequests,
        window: () => store.getState().transcriptWindow,
        imageState: () => {
          const message = record();
          return message?.role === "assistant"
            ? message.imageResolutions[0]?.state
            : undefined;
        },
        measure: () => {
          const tailOrdinal = old.entries.length - 1;
          const current = (ordinal: number) => {
            const window = store.getState().transcriptWindow;
            const key = old.entries[ordinal].rowId;
            return currentWindowCanProveRow(window, window, {
              key,
              ordinal,
              model: { id: key },
            });
          };
          if (!current(tailOrdinal)) {
            const requests = harness.rangeRequests.length;
            store
              .getState()
              .requestPassiveFollowBodyProof(tailOrdinal, tail.messageId);
            expect(harness.rangeRequests).toHaveLength(requests + 1);
            const request = latestRequest(harness);
            expect(request).toMatchObject({
              fromOrdinal: tailOrdinal,
              toOrdinal: tailOrdinal,
            });
            answerDecodedRange(cb, old, request);
          }
          for (const ordinal of [0, tailOrdinal - 1])
            if (!current(ordinal))
              answerDecodedRange(cb, old, readOrdinal(ordinal));
          return measuredAssistantSuffix(
            store.getState(),
            reader.messageId,
            old.entries[originalOrdinal].rowId,
          );
        },
      });
    } finally {
      accountant.release(planeId, pressure);
      harness.handle.dispose();
      vi.useRealTimers();
    }
  }

  function runtimeInterviewAnswer(base: InterviewBlock): InterviewBlock {
    const { blocks } = accumulateTurnContent(
      { blocks: [base], blocksVersion: 0 },
      {
        type: "interview.resolved",
        blockId: base.blockId,
        timestamp: 6,
        answers: pendingDelivery.answers,
      },
    );
    const [block] = blocks;
    if (block.type !== "interview") throw new Error("Expected runtime answer");
    return block;
  }

  it.each(["answered", "skipped"] as const)(
    "an evicted GUI %s supersedes the prior runtime authority",
    (outcome) => {
      const runtime = runtimeInterviewAnswer(waitingInterview);
      const gui = settledInterviewBlock(runtime, {
        ...pendingDelivery,
        outcome,
        answers:
          outcome === "answered"
            ? [{ ...pendingDelivery.answers[0], values: ["Postgres"] }]
            : [],
        draftAnswers: outcome === "skipped" ? pendingDelivery.answers : [],
        reason: outcome === "skipped" ? "I will decide later" : null,
        delivery: outcome === "answered" ? deliveredAnswer : null,
      });
      expect(gui.settlement?.source).toBe("gui");
      withInterviewRangeReplies(
        [runtime],
        false,
        ({ view, original, replacement, cb, read, evict, old, measure }) => {
          expect(
            answerDecodedRange(
              cb,
              view([gui], "New GUI decision"),
              replacement(),
            ).incompleteRowIds,
          ).toEqual([]);
          expect(read()).toEqual([gui]);
          evict();
          expect(
            answerDecodedRange(cb, old, original).incompleteRowIds,
          ).toEqual([]);
          expect(read()[0]).toMatchObject({
            settlement: gui.settlement,
            outcome,
            answers: gui.answers,
            draftAnswers: gui.draftAnswers,
            error: gui.error,
            delivery: gui.delivery,
          });
          expect(measure()).toMatchObject({
            proof: true,
            interviews: [{ outcome, status: gui.status }],
          });
        },
      );
    },
  );

  it("later runtime framing for the same settlement survives eviction", () => {
    const partial: InterviewBlock = { ...waitingInterview, questions: [] };
    const bare = runtimeInterviewAnswer(partial);
    const { blocks } = accumulateTurnContent(
      { blocks: [bare], blocksVersion: 2 },
      {
        type: "interview.requested",
        blockId: partial.blockId,
        timestamp: 8,
        toolName: "AskUserQuestion",
        questions: waitingInterview.questions,
      },
    );
    const [framed] = blocks;
    if (framed.type !== "interview")
      throw new Error("Expected enriched framing");
    expect(framed.questions).toEqual(waitingInterview.questions);
    expect(framed.settlement).toEqual(bare.settlement);
    withInterviewRangeReplies(
      [partial],
      false,
      ({ view, original, replacement, cb, read, evict, old, measure }) => {
        expect(
          answerDecodedRange(
            cb,
            view([bare], "First runtime answer"),
            replacement(),
          ).incompleteRowIds,
        ).toEqual([]);
        expect(read()).toEqual([bare]);
        evict();
        expect(
          answerDecodedRange(
            cb,
            view([framed], "Framed runtime answer"),
            replacement(),
          ).incompleteRowIds,
        ).toEqual([]);
        expect(read()).toEqual([framed]);
        evict();
        expect(answerDecodedRange(cb, old, original).incompleteRowIds).toEqual(
          [],
        );
        expect(read()[0]).toMatchObject({
          outcome: "answered",
          settlement: bare.settlement,
          answers: bare.answers,
          questions: framed.questions,
        });
        expect(measure()).toMatchObject({ proof: true });
      },
    );
  });

  it("settled runtime framing survives a rewritten question header in an obsolete opening", () => {
    const request = {
      type: "interview.requested" as const,
      blockId: waitingInterview.blockId,
      toolName: "AskUserQuestion",
      timestamp: 4,
      questions: [{ ...waitingInterview.questions[0], header: "Before" }],
    };
    const first = accumulateTurnContent(
      { blocks: [], blocksVersion: 0 },
      request,
    );
    const updated = accumulateTurnContent(first, {
      ...request,
      timestamp: 5,
      questions: waitingInterview.questions,
    });
    const [earlier] = first.blocks;
    const [later] = updated.blocks;
    if (earlier.type !== "interview" || later.type !== "interview")
      throw new Error("Expected same pending interview");
    const settled = runtimeInterviewAnswer(later);
    withInterviewRangeReplies(
      [earlier],
      false,
      ({ view, original, replacement, cb, read, evict, old, measure }) => {
        expect(
          answerDecodedRange(
            cb,
            view([settled], "Answered after the host changed the header"),
            replacement(),
          ).incompleteRowIds,
        ).toEqual([]);
        expect(read()).toEqual([settled]);
        evict();
        expect(answerDecodedRange(cb, old, original).incompleteRowIds).toEqual(
          [],
        );
        expect(read()[0]).toMatchObject({
          settlement: settled.settlement,
          outcome: "answered",
          answers: settled.answers,
          questions: settled.questions,
        });
        expect(measure()).toMatchObject({ proof: true });
      },
    );
  });

  it("accepted GUI Skip preserves its reason and draft through a cold stopped sibling", () => {
    const skipped = settledInterviewBlock(waitingInterview, {
      ...pendingDelivery,
      outcome: "skipped",
      answers: [],
      draftAnswers: pendingDelivery.answers,
      reason: "Review the defaults later",
      delivery: null,
    });
    withInterviewRangeReplies(
      [waitingInterview],
      true,
      ({ view, original, replacement, cb, read, evict, old, siblingText }) => {
        const current = answerDecodedRange(
          cb,
          view([skipped], "Later Skip"),
          replacement(),
        );
        expect(current.events).toEqual([]);
        expect(current.incompleteRowIds).toEqual([]);
        expect(read()).toEqual([skipped]);
        evict();
        const delayed = answerDecodedRange(cb, old, original);
        expect(delayed.events.map(({ type }) => type)).toContain(
          "turn.stopped",
        );
        expect(delayed.incompleteRowIds).toEqual([]);
        expect(read()).toEqual([skipped]);
        expect(siblingText()).toMatchObject({ text: "Original sibling" });
      },
    );
  });

  it.each([
    { outcome: "answered", evicted: false },
    { outcome: "skipped", evicted: false },
    { outcome: "answered", evicted: true },
  ] as const)(
    "does not transfer $outcome across schema-valid reused blocks (evicted=$evicted)",
    ({ outcome, evicted }) => {
      const first: InterviewBlock = {
        ...waitingInterview,
        questions: [
          { ...waitingInterview.questions[0], question: "Which region?" },
        ],
        timestamp: 6,
      };
      const second: InterviewBlock = { ...waitingInterview, timestamp: 7 };
      const settlement: InterviewSettlement = {
        ...pendingDelivery,
        outcome,
        settlementId: "later-owner",
        answers:
          outcome === "answered"
            ? [{ ...pendingDelivery.answers[0], values: ["Postgres"] }]
            : [],
        draftAnswers: outcome === "skipped" ? pendingDelivery.answers : [],
        reason: outcome === "skipped" ? "Skip only the second interview" : null,
        delivery: outcome === "answered" ? deliveredAnswer : null,
        timestamp: 9,
      };
      withInterviewRangeReplies(
        [waitingInterview],
        false,
        ({ view, original, replacement, cb, read, old, evict, measure }) => {
          expect(
            answerDecodedRange(
              cb,
              view([first, second], "Two interviews on the latest record"),
              replacement(),
            ).incompleteRowIds,
          ).toEqual([]);
          expect(read()).toEqual([first, second]);
          cb.onInterviewRequested({
            kind: "interviewRequested",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            blockId: second.blockId,
            requestedAt: second.timestamp,
          });
          publishInterviewSettlement(cb, settlement);
          const current = [first, settledInterviewBlock(second, settlement)];
          expect(read()).toEqual(current);
          if (evicted) evict();
          expect(
            answerDecodedRange(cb, old, original).incompleteRowIds,
          ).toEqual([]);
          expect(read()).toEqual(evicted ? [waitingInterview] : current);
          expect(measure().proof).toBe(false);
        },
      );
    },
  );

  it.each(["current repair", "lost repair", "ambiguous repair"] as const)(
    "rechecks an ambiguous evicted opening without an ordinary gap (%s)",
    (repair) => {
      const other = {
        ...waitingInterview,
        questions: [
          { ...waitingInterview.questions[0], question: "Which region?" },
        ],
        timestamp: 7,
      };
      const first = runtimeInterviewAnswer(waitingInterview);
      const second = settledInterviewBlock(other, {
        ...pendingDelivery,
        settlementId: "other-interview",
        answers: [
          {
            ...pendingDelivery.answers[0],
            question: "Which region?",
            values: ["Europe"],
          },
        ],
        delivery: null,
        timestamp: 8,
      });
      withInterviewRangeReplies([waitingInterview], false, (fixture) => {
        const {
          view,
          original,
          cb,
          read,
          evict,
          old,
          passiveProof,
          readOrdinal,
          requests,
          window,
          measure,
        } = fixture;
        expect(answerDecodedRange(cb, old, original).incompleteRowIds).toEqual(
          [],
        );
        evict();
        const openingCount = requests.length;
        passiveProof();
        expect(requests).toHaveLength(openingCount + 1);
        const originalPassive = requests[openingCount];
        expect(originalPassive).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
        vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
        const complete = view([first, second], "Both opening bodies");
        const ordinary = readOrdinal(1);
        expect(ordinary.requestId).not.toBe(originalPassive.requestId);
        expect(
          answerDecodedRange(cb, complete, ordinary).incompleteRowIds,
        ).toEqual([]);
        expect(read()).toEqual([first, second]);
        evict();
        // Measure the surrounding rows before the ambiguous reply can start its repair.
        expect(measure().proof).toBe(false);
        const stillUnconfirmed = requests.length;
        expect(
          answerDecodedRange(cb, old, originalPassive).incompleteRowIds,
        ).toEqual([]);
        expect(read()).toEqual([waitingInterview]);
        expect(measure().proof).toBe(false);
        expect(planTranscriptHydration(window(), null, [])).toBeNull();
        expect(requests.slice(stillUnconfirmed)).toEqual([
          expect.objectContaining({ fromOrdinal: 1, toOrdinal: 1 }),
        ]);
        const retry = requests[stillUnconfirmed];
        expect(retry.requestId).not.toBe(originalPassive.requestId);
        const beforeDuplicate = window();
        answerDecodedRange(cb, old, originalPassive);
        expect(window()).toBe(beforeDuplicate);
        if (repair === "current repair") {
          answerDecodedRange(cb, complete, retry);
          expect(read()).toEqual([first, second]);
          expect(measure().proof).toBe(true);
        }
        if (repair === "ambiguous repair") {
          answerDecodedRange(cb, old, retry);
          expect(read()).toEqual([waitingInterview]);
        }
        vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
        if (repair !== "current repair") {
          passiveProof();
          expect(measure().proof).toBe(false);
        }
        expect(requests).toHaveLength(stillUnconfirmed + 1);
      });
    },
  );

  it("in-place GUI answer and delivery frames survive eviction", () => {
    withInterviewRangeReplies(
      [waitingInterview],
      false,
      ({ view, original, replacement, cb, read, evict, old }) => {
        expect(
          answerDecodedRange(
            cb,
            view([waitingInterview], "Pending response"),
            replacement(),
          ).incompleteRowIds,
        ).toEqual([]);
        cb.onInterviewRequested({
          kind: "interviewRequested",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          blockId: waitingInterview.blockId,
          requestedAt: waitingInterview.timestamp,
        });
        publishInterviewSettlement(cb, pendingDelivery);
        expect(read()).toEqual([
          settledInterviewBlock(waitingInterview, pendingDelivery),
        ]);
        const delivered = {
          ...pendingDelivery,
          delivery: deliveredAnswer,
          timestamp: 9,
        };
        publishInterviewSettlement(cb, delivered);
        const expected = settledInterviewBlock(waitingInterview, delivered);
        expect(read()).toEqual([expected]);
        evict();
        expect(answerDecodedRange(cb, old, original).incompleteRowIds).toEqual(
          [],
        );
        expect(read()).toEqual([expected]);
      },
    );
  });

  it("an identical settlement id from another source cannot import delivery", () => {
    const runtime = runtimeInterviewAnswer(waitingInterview);
    if (runtime.settlement === null)
      throw new Error("Expected runtime authority");
    const gui = settledInterviewBlock(waitingInterview, {
      ...pendingDelivery,
      settlementId: runtime.settlement.settlementId,
      delivery: deliveredAnswer,
      timestamp: 9,
    });
    withInterviewRangeReplies(
      [runtime],
      false,
      ({ view, original, replacement, cb, read, evict, old }) => {
        expect(
          answerDecodedRange(cb, view([gui], "Distinct source"), replacement())
            .incompleteRowIds,
        ).toEqual([]);
        expect(read()).toEqual([gui]);
        evict();
        expect(answerDecodedRange(cb, old, original).incompleteRowIds).toEqual(
          [],
        );
        expect(read()).toEqual([runtime]);
      },
    );
  });
  describe("cold authority", () => {
    function versionedInterviewOwner(
      messageId: string,
      turnId: string,
      block: InterviewBlock,
      blocksVersion: number,
    ): OpenMessage {
      return openAssistantMessageSchema.parse({
        ...assistantWithBlocks(messageId, 4, turnId, [
          textBlock("review-fixed-text", "Fixed assistant body"),
          block,
        ]),
        blocksVersion,
      });
    }

    function interviewDecisionEvents(
      turnId: string,
      outcome: "answered" | "skipped",
    ): {
      readonly opened: OpenChatEvent;
      readonly resolved: OpenChatEvent;
      readonly decision: InterviewSettlement;
      readonly accepted: InterviewBlock;
    } {
      const decision: InterviewSettlement = {
        ...pendingDelivery,
        outcome,
        answers: outcome === "answered" ? pendingDelivery.answers : [],
        draftAnswers: outcome === "skipped" ? pendingDelivery.answers : [],
        reason: outcome === "skipped" ? "Save the draft" : null,
        delivery: outcome === "answered" ? pendingDelivery.delivery : null,
      };
      const opened: OpenChatEvent = {
        type: "interview.requested",
        eventId: "review-read-lifetime-opened",
        timestamp: waitingInterview.timestamp,
        clientActionId: null,
        actor: null,
        message: null,
        turnId,
        messageId: null,
        queueItemId: null,
        approvalId: null,
        blockId: waitingInterview.blockId,
        severity: "info",
        metadata: null,
      };
      const resolved: OpenChatEvent = {
        ...opened,
        type:
          outcome === "answered" ? "interview.resolved" : "interview.errored",
        eventId: "review-read-lifetime-settled",
        timestamp: decision.timestamp,
        clientActionId: "review-read-lifetime-action",
        actor: { type: "user", userId: OWNER_ID },
        message:
          outcome === "answered"
            ? "Interview completed."
            : "Interview skipped.",
        turnId: null,
        severity: outcome === "answered" ? "info" : "warning",
        metadata: { interviewSettlement: decision },
      };
      return {
        opened,
        resolved,
        decision,
        accepted: settledInterviewBlock(waitingInterview, decision),
      };
    }

    function publishNamedInterviewTail(
      cb: ChatStreamCallbacks,
      source: PublishedTranscript,
      location: {
        readonly from: number;
        readonly epoch: number;
        readonly revision: number | null;
      },
    ) {
      const { from, epoch, revision } = location;
      const slice = sliceTranscriptTail(
        source.rows.slice(from),
        source.lookup,
        TRANSCRIPT_TAIL_MAX_BYTES,
        null,
      );
      const fromOrdinal = from + slice.fromOrdinal;
      const frame = windowedSnapshot({
        epoch,
        indexRevision: revision,
        rowCount: source.entries.length,
        tailFromOrdinal: fromOrdinal,
        tailMessages: slice.messages,
        accumulatedFileChangeCount: 0,
      });
      cb.onWindowedSnapshot({
        ...frame,
        snapshot: {
          ...frame.snapshot,
          tail: {
            ...slice,
            fromOrdinal,
            rowIds: [...slice.rowIds],
            messages: [...slice.messages],
            events: [...slice.events],
            incompleteRowIds: [...slice.incompleteRowIds],
          },
        },
      });
      return { ...slice, fromOrdinal };
    }

    function emitInterviewDecision(
      cb: ChatStreamCallbacks,
      resolved: OpenChatEvent,
      decision: InterviewSettlement,
    ): void {
      cb.onInterviewRequested({
        kind: "interviewRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        requestedAt: waitingInterview.timestamp,
        blockId: waitingInterview.blockId,
      });
      cb.onEventAppended({
        kind: "eventAppended",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        event: resolved,
      });
      publishInterviewSettlement(cb, decision);
    }

    function evictInterviewAfterAppend(
      harness: WindowedHarness,
      append: PublishedTranscript,
      owner: string,
    ): void {
      const cb = harness.callbacks();
      const window = () => harness.handle.store.getState().transcriptWindow;
      // The append leaves the old inline span outside the protected tail.
      const requestOffset = harness.rangeRequests.length;
      const before = window();
      cb.onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        epoch: before.epoch,
        indexRevision: before.indexRevision + 1,
        rowCount: append.entries.length,
        changes: [{ type: "appended", entries: append.entries.slice(-1) }],
      });
      expect(window().rowCount).toBe(append.entries.length);
      evictInterviewRecords(harness, [owner]);
      if (harness.rangeRequests.length === requestOffset)
        vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
      expect(harness.rangeRequests).toHaveLength(requestOffset + 1);
      const newTail = latestRequest(harness);
      const last = append.entries.length - 1;
      expect(newTail).toMatchObject({ fromOrdinal: last, toOrdinal: last });
      expect(answerDecodedRange(cb, append, newTail).incompleteRowIds).toEqual(
        [],
      );
      const afterRetirement = window();
      answerDecodedRange(cb, append, newTail);
      expect(window()).toBe(afterRetirement);
    }

    it.each([
      { lifetime: "never", outcome: "answered", seat: "held", body: "pending" },
      { lifetime: "never", outcome: "answered", seat: "held", body: "current" },
      {
        lifetime: "never",
        outcome: "skipped",
        seat: "evicted",
        body: "pending",
      },
      {
        lifetime: "never",
        outcome: "skipped",
        seat: "evicted",
        body: "current",
      },
      {
        lifetime: "retired",
        outcome: "answered",
        seat: "evicted",
        body: "pending",
      },
      {
        lifetime: "retired",
        outcome: "answered",
        seat: "evicted",
        body: "current",
      },
      {
        lifetime: "retired",
        outcome: "skipped",
        seat: "held",
        body: "pending",
      },
      {
        lifetime: "retired",
        outcome: "skipped",
        seat: "held",
        body: "current",
      },
      {
        lifetime: "open",
        outcome: "answered",
        seat: "evicted",
        body: "pending",
      },
      { lifetime: "open", outcome: "skipped", seat: "held", body: "pending" },
      {
        lifetime: "never",
        outcome: "answered",
        seat: "held",
        body: "pending through range",
      },
      {
        lifetime: "retired",
        outcome: "skipped",
        seat: "evicted",
        body: "pending through range",
      },
      {
        lifetime: "never",
        outcome: "skipped",
        seat: "evicted",
        body: "different record",
      },
    ] as const)(
      "retains a live $outcome through a $body named tail ($lifetime read, $seat)",
      ({ lifetime, outcome, seat, body }) => {
        vi.useFakeTimers({
          toFake: ["setTimeout", "clearTimeout", "performance"],
        });
        const harness = createWindowedHarness();
        try {
          const owner = "review-read-lifetime-owner";
          const turn = "review-read-lifetime-turn";
          const reader = userMessage("review-read-lifetime-reader", 3);
          const tail = userMessage("review-read-lifetime-tail", 6);
          const largePrefix = assistantWithBlocks(
            "review-unchanged-prefix",
            2,
            "review-unchanged-prefix-turn",
            [
              textBlock(
                "review-unchanged-prefix-text",
                "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES + 1),
              ),
            ],
          );
          const appended = userMessage("review-read-lifetime-append", 8);
          const { opened, resolved, decision, accepted } =
            interviewDecisionEvents(turn, outcome);
          const source = (
            block: InterviewBlock,
            events: OpenChatEvent[],
            next: OpenMessage[],
          ) =>
            transcriptWithEvents(
              [
                largePrefix,
                reader,
                versionedInterviewOwner(
                  owner,
                  turn,
                  block,
                  block === accepted ? 4 : 3,
                ),
                tail,
                ...next,
              ],
              null,
              events,
            );
          const initial = source(waitingInterview, [opened], []);
          const cb = harness.callbacks();
          const store = harness.handle.store;
          const window = () => store.getState().transcriptWindow;
          const assistant = initial.entries[2].rowId;
          const indexProof = () =>
            currentWindowCanProveRow(window(), window(), {
              ordinal: 2,
              key: assistant,
              model: { id: assistant },
            });
          publishTail(harness, initial, null, true);
          deliverChunk(cb, 0, initial.entries, true);
          expect(window().skeletonComplete).toBe(true);
          publishTail(harness, initial, window().indexRevision, true);
          expect(indexProof()).toBe(true);
          expect(store.getState().activeTurn).toBeNull();
          expect(interviewInStore(harness, owner)).toEqual(waitingInterview);
          expect(harness.rangeRequests).toHaveLength(0);

          const earlier =
            lifetime === "never" ? null : readInterviewRange(harness, 0);
          emitInterviewDecision(cb, resolved, decision);
          expect(interviewInStore(harness, owner)).toEqual(accepted);
          expect(window().passiveFollowBodyFences.size).toBe(0);
          expect(harness.rangeRequests).toHaveLength(earlier === null ? 0 : 1);
          if (lifetime === "retired") {
            const closed = latestRequest(harness);
            expect(
              answerDecodedRange(cb, initial, closed).incompleteRowIds,
            ).toEqual([]);
            const afterRetirement = window();
            answerDecodedRange(cb, initial, closed);
            expect(window()).toBe(afterRetirement);
            expect(harness.rangeRequests).toEqual([closed]);
          }

          if (seat === "evicted")
            evictInterviewAfterAppend(
              harness,
              source(waitingInterview, [opened], [appended]),
              owner,
            );

          const stage = window();
          expect(stage.skeletonComplete).toBe(true);
          expect(stage.passiveFollowBodyFences.size).toBe(0);
          const suffix = seat === "evicted" ? [appended] : [];
          const pending = source(waitingInterview, [opened, resolved], suffix);
          const current = source(accepted, [opened, resolved], suffix);
          const replacementId = "replacement-interview-owner";
          let publication = body === "current" ? current : pending;
          if (body === "different record")
            publication = transcriptWithEvents(
              [...pending.lookup.messagesById.values()].map((record) =>
                record.messageId === owner
                  ? { ...record, messageId: replacementId }
                  : record,
              ),
              null,
              [opened, resolved],
            );
          expect(pending.entries[2].bodyDigest).not.toBe(
            stage.skeleton[2]?.bodyDigest,
          );
          const publish = (view: PublishedTranscript) =>
            publishNamedInterviewTail(cb, view, {
              from: 2,
              epoch: stage.epoch,
              revision: window().indexRevision,
            });
          const served = publish(publication);
          expect(served.fromOrdinal).toBe(2);
          expect(served.incompleteRowIds).toEqual([]);
          expect(served.rowIds).toContain(assistant);
          expect(served.events).toContainEqual(resolved);
          expect(window().indexRevision).toBe(stage.indexRevision);

          if (seat === "evicted")
            expect(
              answerDecodedRange(cb, initial, readInterviewRange(harness, 1))
                .incompleteRowIds,
            ).toEqual([]);
          const observedDecision = () => {
            const measured = measuredAssistantSuffix(
              store.getState(),
              reader.messageId,
              assistant,
            );
            return {
              installed: interviewInStore(
                harness,
                body === "different record" ? replacementId : owner,
              ),
              indexed: indexProof(),
              measured: measured.proof,
              rendered: measured.interviews,
              fence: window().passiveFollowBodyFences.get(2),
            };
          };
          const initialDecision = observedDecision();
          const confirmed = body === "current" || body === "different record";
          const installed =
            body === "different record" ? waitingInterview : accepted;
          const expected = {
            installed,
            indexed: confirmed,
            measured: confirmed,
            rendered: [
              { outcome: installed.outcome, status: installed.status },
            ],
            fence: confirmed ? undefined : assistant,
          };
          if (body === "pending through range") {
            store
              .getState()
              .reportVisibleTranscriptRange({ fromOrdinal: 2, toOrdinal: 3 });
            const beforeUpdate = harness.rangeRequests.length;
            cb.onIndexChanged({
              kind: "indexChanged",
              hasBinaryPayload: false,
              epicId: EPIC_ID,
              chatId: CHAT_ID,
              epoch: stage.epoch,
              indexRevision: stage.indexRevision + 1,
              rowCount: pending.entries.length,
              changes: [
                {
                  type: "updated",
                  entries: [{ ordinal: 2, entry: pending.entries[2] }],
                },
              ],
            });
            expect(harness.rangeRequests).toHaveLength(beforeUpdate + 1);
            expect(window().skeleton[2]?.bodyDigest).toBe(
              pending.entries[2].bodyDigest,
            );
            const ranged = latestRequest(harness);
            expect(ranged.fromOrdinal).toBeLessThanOrEqual(2);
            expect(ranged.toOrdinal).toBeGreaterThanOrEqual(2);
            expect(
              answerDecodedRange(cb, pending, ranged).incompleteRowIds,
            ).toEqual([]);
            expect(observedDecision()).toEqual(expected);
            const passiveOffset = harness.rangeRequests.length;
            store.getState().requestPassiveFollowBodyProof(2, reader.messageId);
            expect(harness.rangeRequests).toHaveLength(passiveOffset + 1);
            const passive = latestRequest(harness);
            expect(passive).toMatchObject({ fromOrdinal: 2, toOrdinal: 2 });
            expect(
              answerDecodedRange(cb, pending, passive).incompleteRowIds,
            ).toEqual([]);
            expect(observedDecision()).toEqual(expected);
            vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
            store.getState().requestPassiveFollowBodyProof(2, reader.messageId);
            expect(harness.rangeRequests).toHaveLength(passiveOffset + 1);
            publish(current);
            expect(observedDecision()).toEqual({
              ...expected,
              indexed: true,
              measured: true,
              fence: undefined,
            });
          }
          expect(initialDecision).toEqual(expected);

          if (body === "current") {
            // A confirmed fact cannot challenge a later, different opening in the same record.
            const opening = {
              ...waitingInterview,
              blockId: "next-interview-opening",
            };
            const next = source(opening, [], suffix);
            const later = transcriptWithEvents(
              [...next.lookup.messagesById.values()].map((record) =>
                record.role === "assistant" && record.messageId === owner
                  ? { ...record, blocksVersion: 5 }
                  : record,
              ),
              null,
              [],
            );
            publish(later);
            expect(
              blockOf(
                store
                  .getState()
                  .messages.find(({ messageId }) => messageId === owner),
                opening.blockId,
              ),
            ).toEqual(opening);
            expect(indexProof()).toBe(true);
            expect(window().passiveFollowBodyFences.has(2)).toBe(false);
          }
        } finally {
          harness.handle.dispose();
          vi.useRealTimers();
        }
      },
    );

    function answerRebuildProofRead(
      harness: WindowedHarness,
      source: PublishedTranscript,
      ordinal: number,
      reader: string,
    ): boolean {
      const offset = harness.rangeRequests.length;
      harness.handle.store
        .getState()
        .requestPassiveFollowBodyProof(ordinal, reader);
      if (harness.rangeRequests.length === offset) return false;
      expect(harness.rangeRequests).toHaveLength(offset + 1);
      const reply = latestRequest(harness);
      expect(reply.fromOrdinal).toBeLessThanOrEqual(ordinal);
      expect(reply.toOrdinal).toBeGreaterThanOrEqual(ordinal);
      expect(
        answerDecodedRange(harness.callbacks(), source, reply).incompleteRowIds,
      ).toEqual([]);
      return true;
    }

    function requestInterviewRebuild(
      harness: WindowedHarness,
      source: PublishedTranscript,
      epoch: number,
      restart: "same epoch" | "requested" | "reindexed" | "new epoch",
    ): void {
      if (restart === "same epoch") return;
      const store = harness.handle.store;
      const stage = store.getState().transcriptWindow;
      const before = harness.resnapshotCount();
      harness.callbacks().onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        epoch,
        rowCount: source.entries.length,
        indexRevision: stage.indexRevision + (restart === "reindexed" ? 1 : 2),
        changes:
          restart === "reindexed"
            ? [{ type: "reindexed" }]
            : [
                {
                  type: "updated",
                  entries: [{ ordinal: 2, entry: source.entries[2] }],
                },
              ],
      });
      expect(harness.resnapshotCount()).toBe(before + 1);
      expect(store.getState().transcriptWindow).toMatchObject({
        epoch,
        invalidated: true,
      });
    }

    function completeInterviewRebuild(
      harness: WindowedHarness,
      source: PublishedTranscript,
      input: {
        readonly epoch: number;
        readonly oldRequest: ChatLoadRangeRequest | null;
        readonly readerId: string;
      },
    ): void {
      const cb = harness.callbacks();
      const window = () => harness.handle.store.getState().transcriptWindow;
      cb.onSkeletonChunk({
        kind: "skeletonChunk",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: input.epoch,
          fromOrdinal: 0,
          entries: [...source.entries],
          isFinal: true,
        },
      });
      expect(window().skeletonComplete).toBe(true);
      if (input.oldRequest !== null) {
        const rebuilt = window();
        const reply = answerDecodedRange(cb, source, input.oldRequest);
        expect(reply.incompleteRowIds).toEqual([]);
        expect(window()).toBe(rebuilt);
      }

      const from = window().passiveFollowBodyFences.has(1) ? 1 : 2;
      answerRebuildProofRead(harness, source, from, input.readerId);
    }

    it.each([
      ...(["answered", "skipped"] as const).flatMap((outcome) =>
        [false, true].map((unrelatedRead) => ({
          outcome,
          body: "pending" as const,
          unrelatedRead,
        })),
      ),
      { outcome: "answered", body: "current", unrelatedRead: false },
      { outcome: "skipped", body: "different owner", unrelatedRead: true },
    ] as const)(
      "checks a concrete $body tail during index recovery after a live $outcome (unrelated read=$unrelatedRead)",
      ({ outcome, body, unrelatedRead }) => {
        const harness = createWindowedHarness();
        try {
          const cb = harness.callbacks();
          const store = harness.handle.store;
          const window = () => store.getState().transcriptWindow;
          const owner = "concrete-rebuild-owner";
          const turn = "concrete-rebuild-turn";
          const reader = userMessage("concrete-rebuild-reader", 3);
          const tail = userMessage("concrete-rebuild-tail", 6);
          const prefix = assistantWithBlocks(
            "concrete-rebuild-prefix",
            2,
            "concrete-rebuild-prefix-turn",
            [
              textBlock(
                "concrete-rebuild-prefix-text",
                "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES + 1),
              ),
            ],
          );
          const { opened, resolved, decision, accepted } =
            interviewDecisionEvents(turn, outcome);
          const source = (
            messageId: string,
            block: InterviewBlock,
            events: OpenChatEvent[],
          ) =>
            transcriptWithEvents(
              [
                prefix,
                reader,
                versionedInterviewOwner(
                  messageId,
                  turn,
                  block,
                  block === accepted ? 4 : 3,
                ),
                tail,
              ],
              null,
              events,
            );
          const sameOwner = body !== "different owner";
          const publishedOwner = sameOwner
            ? owner
            : "replacement-concrete-rebuild-owner";
          const initial = source(owner, waitingInterview, [opened]);
          const current = source(owner, accepted, [opened, resolved]);
          const publication =
            body === "current"
              ? current
              : source(
                  publishedOwner,
                  waitingInterview,
                  sameOwner ? [opened, resolved] : [opened],
                );
          const rowId = initial.entries[2].rowId;
          const observe = () => {
            const suffix = measuredAssistantSuffix(
              store.getState(),
              reader.messageId,
              rowId,
            );
            return {
              installed: interviewInStore(harness, publishedOwner),
              rendered: suffix.interviews,
              indexed: currentWindowCanProveRow(window(), window(), {
                ordinal: 2,
                key: rowId,
                model: { id: rowId },
              }),
              measured: suffix.proof,
            };
          };

          publishTail(harness, initial, null, true);
          deliverChunk(cb, 0, initial.entries, true);
          publishTail(harness, initial, window().indexRevision, true);
          expect(observe().measured).toBe(true);
          expect(harness.rangeRequests).toHaveLength(0);
          const oldRequest = unrelatedRead
            ? readInterviewRange(harness, 0)
            : null;
          const epoch = window().epoch;
          requestInterviewRebuild(harness, publication, epoch, "requested");
          const revision = window().indexRevision;
          emitInterviewDecision(cb, resolved, decision);
          expect(interviewInStore(harness, owner)).toEqual(accepted);

          const concrete = publishNamedInterviewTail(cb, publication, {
            from: 0,
            epoch,
            revision,
          });
          expect(concrete.rowIds).toContain(rowId);
          expect(concrete.incompleteRowIds).toEqual([]);
          expect(
            concrete.events.some(({ eventId }) => eventId === resolved.eventId),
          ).toBe(sameOwner);
          expect(window()).toMatchObject({
            invalidated: false,
            skeletonComplete: false,
            indexRevision: revision,
          });
          const atConcrete = observe();

          publishNamedInterviewTail(cb, publication, {
            from: 0,
            epoch,
            revision: null,
          });
          const atRebuild = observe();
          completeInterviewRebuild(harness, publication, {
            epoch,
            oldRequest,
            readerId: reader.messageId,
          });
          const afterRead = observe();

          const installed = sameOwner ? accepted : waitingInterview;
          const beforeProof = {
            installed,
            rendered: [
              { outcome: installed.outcome, status: installed.status },
            ],
            indexed: false,
            measured: false,
          };
          expect(atRebuild).toEqual(beforeProof);
          if (body === "pending") {
            publishNamedInterviewTail(cb, current, {
              from: 2,
              epoch,
              revision: window().indexRevision,
            });
            expect(observe()).toEqual({
              ...beforeProof,
              indexed: true,
              measured: true,
            });
          }
          expect(afterRead).toEqual({
            ...beforeProof,
            indexed: body !== "pending",
            measured: body !== "pending",
          });
          expect(atConcrete).toEqual(beforeProof);
        } finally {
          harness.handle.dispose();
        }
      },
    );

    const beforeRebuildDecisions = [
      {
        outcome: "answered",
        seat: "held",
        body: "pending",
        restart: "same epoch",
      },
      {
        outcome: "skipped",
        seat: "held",
        body: "pending",
        restart: "same epoch",
      },
      {
        outcome: "answered",
        seat: "evicted",
        body: "pending",
        restart: "same epoch",
      },
      {
        outcome: "skipped",
        seat: "evicted",
        body: "pending",
        restart: "same epoch",
      },
      {
        outcome: "answered",
        seat: "held",
        body: "pending",
        restart: "requested",
      },
      {
        outcome: "skipped",
        seat: "held",
        body: "pending",
        restart: "requested",
      },
      {
        outcome: "answered",
        seat: "evicted",
        body: "pending",
        restart: "requested",
      },
      {
        outcome: "skipped",
        seat: "evicted",
        body: "pending",
        restart: "requested",
      },
      {
        outcome: "answered",
        seat: "held",
        body: "current",
        restart: "requested",
      },
      {
        outcome: "skipped",
        seat: "evicted",
        body: "current",
        restart: "same epoch",
      },
      {
        outcome: "answered",
        seat: "evicted",
        body: "pending",
        restart: "new epoch",
      },
      {
        outcome: "skipped",
        seat: "evicted",
        body: "different owner",
        restart: "same epoch",
      },
    ] as const;

    const duringRebuildDecisions = [
      ...(["requested", "reindexed"] as const).flatMap((restart) =>
        (["answered", "skipped"] as const).flatMap((outcome) =>
          [false, true].map((unrelatedRead) => ({
            outcome,
            restart,
            body: "pending" as const,
            decisionAt: "void" as const,
            unrelatedRead,
          })),
        ),
      ),
      {
        outcome: "answered",
        restart: "requested",
        body: "current",
        decisionAt: "void",
        unrelatedRead: false,
      },
      {
        outcome: "skipped",
        restart: "reindexed",
        body: "current",
        decisionAt: "void",
        unrelatedRead: true,
      },
      {
        outcome: "answered",
        restart: "reindexed",
        body: "pending",
        decisionAt: "skeleton",
        unrelatedRead: false,
      },
      {
        outcome: "skipped",
        restart: "requested",
        body: "pending",
        decisionAt: "skeleton",
        unrelatedRead: true,
      },
      {
        outcome: "answered",
        restart: "new epoch",
        body: "pending",
        decisionAt: "void",
        unrelatedRead: true,
      },
      {
        outcome: "skipped",
        restart: "reindexed",
        body: "different owner",
        decisionAt: "void",
        unrelatedRead: false,
      },
    ] as const;

    it.each([
      ...beforeRebuildDecisions.map((test) => ({
        ...test,
        decisionAt: "before" as const,
        unrelatedRead: test.restart === "requested",
      })),
      ...duringRebuildDecisions.map((test) => ({
        ...test,
        seat: "held" as const,
      })),
    ])(
      "checks a $body rebuild tail for a live $outcome (decision=$decisionAt, $restart, $seat, unrelated read=$unrelatedRead)",
      ({ outcome, seat, body, restart, decisionAt, unrelatedRead }) => {
        vi.useFakeTimers({
          toFake: ["setTimeout", "clearTimeout", "performance"],
        });
        const harness = createWindowedHarness();
        try {
          const owner = "review-read-lifetime-owner";
          const turn = "review-read-lifetime-turn";
          const reader = userMessage("review-read-lifetime-reader", 3);
          const tail = userMessage("review-read-lifetime-tail", 6);
          const largePrefix = assistantWithBlocks(
            "review-unchanged-prefix",
            2,
            "review-unchanged-prefix-turn",
            [
              textBlock(
                "review-unchanged-prefix-text",
                "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES + 1),
              ),
            ],
          );
          const appended = userMessage("review-read-lifetime-append", 8);
          const { opened, resolved, decision, accepted } =
            interviewDecisionEvents(turn, outcome);
          const source = (
            block: InterviewBlock,
            events: OpenChatEvent[],
            next: OpenMessage[],
          ) =>
            transcriptWithEvents(
              [
                largePrefix,
                reader,
                versionedInterviewOwner(
                  owner,
                  turn,
                  block,
                  block === accepted ? 4 : 3,
                ),
                tail,
                ...next,
              ],
              null,
              events,
            );
          const initial = source(waitingInterview, [opened], []);
          const cb = harness.callbacks();
          const store = harness.handle.store;
          const window = () => store.getState().transcriptWindow;
          const assistant = initial.entries[2].rowId;
          const indexProof = () =>
            currentWindowCanProveRow(window(), window(), {
              ordinal: 2,
              key: assistant,
              model: { id: assistant },
            });
          publishTail(harness, initial, null, true);
          deliverChunk(cb, 0, initial.entries, true);
          expect(window().skeletonComplete).toBe(true);
          publishTail(harness, initial, window().indexRevision, true);
          expect(indexProof()).toBe(true);
          expect(store.getState().activeTurn).toBeNull();
          expect(interviewInStore(harness, owner)).toEqual(waitingInterview);
          expect(harness.rangeRequests).toHaveLength(0);

          const settleInterview = () => {
            expect(interviewInStore(harness, owner)).toEqual(waitingInterview);
            emitInterviewDecision(cb, resolved, decision);
            expect(interviewInStore(harness, owner)).toEqual(accepted);
          };
          if (decisionAt === "before") {
            settleInterview();
            expect(window().passiveFollowBodyFences.size).toBe(0);
            expect(harness.rangeRequests).toHaveLength(0);
          }

          if (seat === "evicted")
            evictInterviewAfterAppend(
              harness,
              source(waitingInterview, [opened], [appended]),
              owner,
            );

          const stage = window();
          const epoch = restart === "new epoch" ? stage.epoch + 1 : stage.epoch;
          const sameOwner = body !== "different owner";
          const sameAuthority = sameOwner && epoch === stage.epoch;
          const suffix = seat === "evicted" ? [appended] : [];
          const pending = source(waitingInterview, [opened, resolved], suffix);
          const current = source(accepted, [opened, resolved], suffix);
          const replacementId = "rebuild-interview-owner";
          let publication = body === "current" ? current : pending;
          if (!sameOwner)
            publication = transcriptWithEvents(
              [...pending.lookup.messagesById.values()].map((record) =>
                record.messageId === owner
                  ? { ...record, messageId: replacementId }
                  : record,
              ),
              null,
              [opened, resolved],
            );

          const oldRequest = unrelatedRead
            ? readInterviewRange(harness, 0)
            : null;
          requestInterviewRebuild(harness, publication, epoch, restart);
          if (decisionAt === "void") settleInterview();

          const packed = publishNamedInterviewTail(cb, publication, {
            from: 0,
            epoch,
            revision: null,
          });
          expect(packed.rowIds).toContain(assistant);
          expect(packed.events).toContainEqual(resolved);
          expect(packed.incompleteRowIds).toEqual([]);
          expect(window().epoch).toBe(epoch);
          expect(window().skeletonComplete).toBe(false);
          if (decisionAt === "skeleton") settleInterview();
          const installedAtSnapshot = interviewInStore(
            harness,
            sameOwner ? owner : replacementId,
          );
          completeInterviewRebuild(harness, publication, {
            epoch,
            oldRequest,
            readerId: reader.messageId,
          });
          const observed = () => ({
            installed: interviewInStore(
              harness,
              sameOwner ? owner : replacementId,
            ),
            indexed: indexProof(),
            measured: measuredAssistantSuffix(
              store.getState(),
              reader.messageId,
              assistant,
            ).proof,
            fence: window().passiveFollowBodyFences.get(2),
          });
          const afterRestream = observed();
          const stale = body === "pending" && sameAuthority;
          if (stale) {
            answerRebuildProofRead(harness, publication, 2, reader.messageId);
            const requests = harness.rangeRequests.length;
            vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
            expect(harness.rangeRequests).toHaveLength(requests);
            expect(
              answerRebuildProofRead(harness, publication, 2, reader.messageId),
            ).toBe(false);
            publishNamedInterviewTail(cb, current, {
              from: 2,
              epoch,
              revision: window().indexRevision,
            });
            expect(observed()).toEqual({
              installed: accepted,
              indexed: true,
              measured: true,
              fence: undefined,
            });
          }
          const installed = sameAuthority ? accepted : waitingInterview;
          expect(afterRestream).toEqual({
            installed,
            indexed: !stale,
            measured: !stale,
            fence: stale ? assistant : undefined,
          });
          expect(installedAtSnapshot).toEqual(installed);
        } finally {
          harness.handle.dispose();
          vi.useRealTimers();
        }
      },
    );

    it.each([
      { outcome: "answered", body: "pending" },
      { outcome: "answered", body: "current" },
      { outcome: "skipped", body: "pending" },
      { outcome: "skipped", body: "current" },
    ] as const)(
      "a named $body tail checks a live $outcome before the first fence",
      ({ outcome, body }) => {
        withInterviewRangeReplies(
          [waitingInterview],
          false,
          ({
            cb,
            old,
            view,
            replacement,
            read,
            evict,
            measure,
            window,
            original,
            passiveProof,
            readOrdinal,
            requests,
          }) => {
            const decision = {
              ...pendingDelivery,
              outcome,
              answers: outcome === "answered" ? pendingDelivery.answers : [],
              draftAnswers:
                outcome === "skipped" ? pendingDelivery.answers : [],
              reason: outcome === "skipped" ? "Save the draft for later" : null,
              delivery:
                outcome === "answered" ? pendingDelivery.delivery : null,
            };
            const accepted = settledInterviewBlock(waitingInterview, decision);
            const opened: OpenChatEvent = {
              type: "interview.requested",
              eventId: "cold-before-fence-request",
              timestamp: waitingInterview.timestamp,
              clientActionId: null,
              actor: null,
              message: null,
              turnId: "review-interview-turn",
              messageId: null,
              queueItemId: null,
              approvalId: null,
              blockId: waitingInterview.blockId,
              severity: "info",
              metadata: null,
            };
            const resolved: OpenChatEvent = {
              ...opened,
              type: "interview.resolved",
              eventId: "cold-before-fence-resolution",
              turnId: null,
              timestamp: decision.timestamp,
              metadata: { interviewSettlement: decision },
            };
            const openingRange = replacement();
            expect(openingRange.requestId).not.toBe(original.requestId);
            expect(
              answerDecodedRange(cb, old, openingRange).incompleteRowIds,
            ).toEqual([]);
            cb.onInterviewRequested({
              kind: "interviewRequested",
              hasBinaryPayload: false,
              epicId: EPIC_ID,
              chatId: CHAT_ID,
              requestedAt: waitingInterview.timestamp,
              blockId: waitingInterview.blockId,
            });
            for (const event of [opened, resolved]) {
              cb.onEventAppended({
                kind: "eventAppended",
                hasBinaryPayload: false,
                epicId: EPIC_ID,
                chatId: CHAT_ID,
                event,
              });
            }
            publishInterviewSettlement(cb, decision);
            expect(read()).toEqual([accepted]);
            evict();
            const stage = window();
            expect(stage.skeletonComplete).toBe(true);
            expect(stage.passiveFollowBodyFences.has(1)).toBe(false);

            const publication = (
              block: InterviewBlock,
              later: OpenMessage | null,
            ) => {
              const projected = view([block], "Original sibling");
              // A shorter later row lets this bounded snapshot include the
              // interview that was outside the initial tail.
              const messages = [...projected.lookup.messagesById.values()].map(
                (message) =>
                  message.role === "assistant" &&
                  message.messageId === "review-gap"
                    ? {
                        ...message,
                        blocks: [textBlock("review-bulk", "Shorter tail")],
                      }
                    : message,
              );
              if (later !== null) messages.push(later);
              return transcriptWithEvents(messages, null, [opened, resolved]);
            };
            const auxiliary = (source: PublishedTranscript) => {
              const slice = sliceTranscriptTail(
                source.rows,
                source.lookup,
                TRANSCRIPT_TAIL_MAX_BYTES,
                null,
              );
              expect(slice.rowIds).toContain(old.entries[1].rowId);
              expect(slice.incompleteRowIds).toEqual([]);
              expect(slice.events.map(({ eventId }) => eventId)).toContain(
                resolved.eventId,
              );
              const frame = windowedSnapshot({
                epoch: stage.epoch,
                indexRevision: window().indexRevision,
                rowCount: source.entries.length,
                tailFromOrdinal: slice.fromOrdinal,
                tailMessages: slice.messages,
                accumulatedFileChangeCount: 0,
              });
              cb.onWindowedSnapshot({
                ...frame,
                snapshot: {
                  ...frame.snapshot,
                  tail: {
                    ...slice,
                    rowIds: [...slice.rowIds],
                    messages: [...slice.messages],
                    events: [...slice.events],
                    incompleteRowIds: [...slice.incompleteRowIds],
                  },
                },
              });
            };
            const pending = publication(waitingInterview, null);
            const current = publication(accepted, null);
            expect(pending.entries[1].bodyDigest).not.toBe(
              stage.skeleton[1]?.bodyDigest,
            );
            auxiliary(body === "current" ? current : pending);
            expect(window().indexRevision).toBe(stage.indexRevision);
            expect({
              proof: measure().proof,
              installed: read(),
              fence: window().passiveFollowBodyFences.get(1),
            }).toEqual({
              proof: body === "current",
              installed: [accepted],
              fence: body === "current" ? undefined : old.entries[1].rowId,
            });
            if (body === "pending") {
              // The snapshot is the first challenge. Retiring the old read
              // cannot retire the decision while the snapshot stays fenced.
              expect(
                answerDecodedRange(cb, pending, original).incompleteRowIds,
              ).toEqual([]);
              expect(read()).toEqual([accepted]);
              expect(measure().proof).toBe(false);
              const offset = requests.length;
              passiveProof();
              expect(requests).toHaveLength(offset + 1);
              const reread = requests[offset];
              expect(reread).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
              expect(
                answerDecodedRange(cb, pending, reread).incompleteRowIds,
              ).toEqual([]);
              expect(read()).toEqual([accepted]);
              vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
              passiveProof();
              expect(requests).toHaveLength(offset + 1);
              expect(window().passiveFollowBodyFences.get(1)).toBe(
                old.entries[1].rowId,
              );

              // The append leaves the old inline span outside the protected tail.
              const later = userMessage("cold-before-fence-later", 7);
              const appended = publication(waitingInterview, later);
              const beforeAppend = requests.length;
              cb.onIndexChanged({
                kind: "indexChanged",
                hasBinaryPayload: false,
                epicId: EPIC_ID,
                chatId: CHAT_ID,
                epoch: stage.epoch,
                indexRevision: stage.indexRevision + 1,
                rowCount: appended.entries.length,
                changes: [
                  { type: "appended", entries: appended.entries.slice(-1) },
                ],
              });
              expect(requests).toHaveLength(beforeAppend + 1);
              const tailRead = requests[beforeAppend];
              expect(tailRead).toMatchObject({ fromOrdinal: 4, toOrdinal: 4 });
              evict();
              answerDecodedRange(cb, appended, tailRead);
              const find = readOrdinal(1);
              expect(
                answerDecodedRange(cb, appended, find).incompleteRowIds,
              ).toEqual([]);
              expect(read()).toEqual([accepted]);
              expect(window().passiveFollowBodyFences.get(1)).toBe(
                old.entries[1].rowId,
              );

              auxiliary(publication(accepted, later));
              expect(read()).toEqual([accepted]);
              expect(measure().proof).toBe(true);
              expect(window().passiveFollowBodyFences.has(1)).toBe(false);
              const confirmed = window();
              answerDecodedRange(cb, pending, reread);
              expect(window()).toBe(confirmed);
            }
          },
        );
      },
    );

    it.each([
      { outcome: "answered", feed: "range", body: "pending" },
      { outcome: "skipped", feed: "range", body: "pending" },
      { outcome: "answered", feed: "range", body: "current" },
      { outcome: "skipped", feed: "range", body: "current" },
      { outcome: "answered", feed: "snapshot", body: "pending" },
      { outcome: "skipped", feed: "snapshot", body: "pending" },
    ] as const)(
      "retains the $outcome interview while a $body $feed checks the indexed body",
      ({ outcome, feed, body }) => {
        vi.useFakeTimers({
          toFake: ["setTimeout", "clearTimeout", "performance"],
        });
        const harness = createWindowedHarness();
        try {
          const reader = userMessage("fenced-reader", 1);
          const owner = "fenced-assistant";
          const tail = userMessage("fenced-tail", 6);
          const gap = assistantWithBlocks("fenced-gap", 5, "fenced-gap-turn", [
            textBlock(
              "fenced-gap-text",
              "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES + 1),
            ),
          ]);
          const decision: InterviewSettlement = {
            ...pendingDelivery,
            outcome,
            answers: outcome === "answered" ? pendingDelivery.answers : [],
            draftAnswers: outcome === "skipped" ? pendingDelivery.answers : [],
            reason: outcome === "skipped" ? "Keep the draft" : null,
            delivery: outcome === "answered" ? deliveredAnswer : null,
          };
          const accepted = settledInterviewBlock(waitingInterview, decision);
          const view = (
            interview: InterviewBlock,
            text: string,
            version: number,
          ) =>
            transcript(
              [
                reader,
                openAssistantMessageSchema.parse({
                  ...assistantWithBlocks(owner, 2, "fenced-turn", [
                    textBlock("fenced-text", text),
                    interview,
                  ]),
                  blocksVersion: version,
                }),
                gap,
                tail,
              ],
              null,
            );
          const warm = view(waitingInterview, "Old text", 1);
          const pending = view(waitingInterview, "Indexed text", 2);
          const current = view(accepted, "Indexed text", 3);
          const cb = harness.callbacks();
          const store = harness.handle.store;
          const window = () => store.getState().transcriptWindow;
          const installed = () => {
            const record = window().records.messages.get(owner)?.record;
            if (record?.role !== "assistant")
              throw new Error("Missing assistant");
            return record.blocks.find(
              (block): block is InterviewBlock => block.type === "interview",
            );
          };
          openConfirmedTranscript(harness, warm);
          expect(
            answerDecodedRange(cb, warm, readInterviewRange(harness, 1))
              .incompleteRowIds,
          ).toEqual([]);
          publishTail(harness, pending, null, true);
          deliverChunk(cb, 0, pending.entries, true);
          const rowId = pending.entries[1].rowId;
          const proof = () =>
            currentWindowCanProveRow(window(), window(), {
              ordinal: 1,
              key: rowId,
              model: { id: rowId },
            });
          expect(window().passiveFollowBodyFences.get(1)).toBe(rowId);
          const beginProof = () => {
            const rangeCount = harness.rangeRequests.length;
            store.getState().requestPassiveFollowBodyProof(1, reader.messageId);
            const original = latestRequest(harness);
            expect(harness.rangeRequests).toHaveLength(rangeCount + 1);
            expect(original).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
            return original;
          };
          const original = feed === "range" ? beginProof() : null;

          cb.onInterviewRequested({
            kind: "interviewRequested",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            requestedAt: waitingInterview.timestamp,
            blockId: waitingInterview.blockId,
          });
          expect(installed()).toEqual(waitingInterview);
          publishInterviewSettlement(cb, decision);
          expect(installed()).toEqual(accepted);

          if (original === null) {
            const publish = (source: PublishedTranscript) => {
              const records = [...source.lookup.messagesById.values()].map(
                (record) =>
                  record.role === "assistant" &&
                  record.messageId === gap.messageId
                    ? {
                        ...record,
                        blocks: [textBlock("fenced-gap-text", "Shorter tail")],
                      }
                    : record,
              );
              publishTail(
                harness,
                transcript(records, null),
                window().indexRevision,
                true,
              );
            };
            publish(pending);
            expect(installed()).toEqual(accepted);
            expect(
              measuredAssistantSuffix(store.getState(), reader.messageId, rowId)
                .proof,
            ).toBe(false);
            publish(current);
            expect(installed()).toEqual(accepted);
            expect(
              measuredAssistantSuffix(store.getState(), reader.messageId, rowId)
                .proof,
            ).toBe(true);
            expect(window().passiveFollowBodyFences.has(1)).toBe(false);
            return;
          }
          const retryCount = harness.rangeRequests.length;
          expect(
            answerDecodedRange(cb, pending, original).incompleteRowIds,
          ).toEqual([]);
          expect(installed()).toEqual(accepted);
          expect(proof()).toBe(false);
          expect(window().passiveFollowBodyFences.get(1)).toBe(rowId);
          expect(harness.rangeRequests).toHaveLength(retryCount + 1);
          const retry = latestRequest(harness);
          expect(retry.requestId).not.toBe(original.requestId);
          expect(retry).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
          evictInterviewRecords(harness, [owner]);

          const confirmed = body === "current";
          expect(
            answerDecodedRange(cb, confirmed ? current : pending, retry)
              .incompleteRowIds,
          ).toEqual([]);
          for (const ordinal of [0, 2, 3]) {
            const key = current.entries[ordinal].rowId;
            if (
              currentWindowCanProveRow(window(), window(), {
                ordinal,
                key,
                model: { id: key },
              })
            )
              continue;
            expect(
              answerDecodedRange(
                cb,
                pending,
                readInterviewRange(harness, ordinal),
              ).incompleteRowIds,
            ).toEqual([]);
          }
          expect({
            indexed: proof(),
            measured: measuredAssistantSuffix(
              store.getState(),
              reader.messageId,
              rowId,
            ).proof,
            block: installed(),
            fence: window().passiveFollowBodyFences.get(1),
          }).toEqual({
            indexed: confirmed,
            measured: confirmed,
            block: accepted,
            fence: confirmed ? undefined : rowId,
          });
          const spent = harness.rangeRequests.length;
          vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
          store.getState().requestPassiveFollowBodyProof(1, reader.messageId);
          expect(harness.rangeRequests).toHaveLength(spent);
        } finally {
          harness.handle.dispose();
          vi.useRealTimers();
        }
      },
    );

    it.each(["pending", "current"] as const)(
      "checks a retained decision against a %s range after an event-only digest change",
      (kind) => {
        withInterviewRangeReplies(
          [waitingInterview],
          false,
          ({
            old,
            original,
            replacement,
            cb,
            view,
            read,
            readOrdinal,
            evict,
            measure,
            window,
          }) => {
            const decision = { ...pendingDelivery, delivery: deliveredAnswer };
            const accepted = settledInterviewBlock(waitingInterview, decision);
            const opened: OpenChatEvent = {
              type: "interview.requested",
              eventId: "review-digest-open",
              timestamp: waitingInterview.timestamp,
              clientActionId: null,
              actor: null,
              message: null,
              turnId: "review-interview-turn",
              messageId: null,
              queueItemId: null,
              approvalId: null,
              blockId: waitingInterview.blockId,
              severity: "info",
              metadata: null,
            };
            const resolved: OpenChatEvent = {
              ...opened,
              type: "interview.resolved",
              eventId: "review-digest-resolve",
              turnId: null,
              timestamp: decision.timestamp,
              metadata: { interviewSettlement: decision },
            };
            const events = [opened, resolved];
            const pendingRecords = [...old.lookup.messagesById.values()];
            const pending = transcriptWithEvents(pendingRecords, null, events);
            const current = transcriptWithEvents(
              [
                ...view(
                  [accepted],
                  "Original sibling",
                ).lookup.messagesById.values(),
              ],
              null,
              events,
            );
            const row = old.entries[1];
            expect(pending.entries[1]).toMatchObject({
              rowId: row.rowId,
              role: row.role,
            });
            expect(pending.entries[1].bodyDigest).not.toBe(row.bodyDigest);
            expect([...pending.lookup.messagesById.values()]).toEqual(
              pendingRecords,
            );

            expect(
              answerDecodedRange(cb, old, replacement()).incompleteRowIds,
            ).toEqual([]);
            cb.onInterviewRequested({
              kind: "interviewRequested",
              hasBinaryPayload: false,
              epicId: EPIC_ID,
              chatId: CHAT_ID,
              requestedAt: waitingInterview.timestamp,
              blockId: waitingInterview.blockId,
            });
            for (const event of events) {
              cb.onEventAppended({
                kind: "eventAppended",
                hasBinaryPayload: false,
                epicId: EPIC_ID,
                chatId: CHAT_ID,
                event,
              });
            }
            publishInterviewSettlement(cb, decision);
            expect(read()).toEqual([accepted]);
            evict();
            const preopening = view([], "Original sibling");
            expect(
              answerDecodedRange(cb, preopening, original).incompleteRowIds,
            ).toEqual([]);
            expect(window().passiveFollowBodyFences.get(1)).toBe(row.rowId);
            expect(window().skeleton[1]?.bodyDigest).toBe(row.bodyDigest);
            expect(read()).toEqual([]);
            evict();

            const confirmed = kind === "current";
            const body = confirmed ? current : pending;
            deliverUpdate(cb, old.entries.length, 1, body.entries[1]);
            expect(window().epoch).toBe(original.epoch);
            expect(window().skeleton[1]).toMatchObject({
              rowId: row.rowId,
              bodyDigest: body.entries[1].bodyDigest,
            });
            const range = answerDecodedRange(cb, body, readOrdinal(1));
            expect(range.rowIds).toEqual([row.rowId]);
            expect(range.incompleteRowIds).toEqual([]);
            expect(range.events.map(({ eventId }) => eventId)).toContain(
              resolved.eventId,
            );
            expect({ proof: measure().proof, block: read()[0] }).toEqual({
              proof: confirmed,
              block: accepted,
            });
          },
        );
      },
    );

    it.each([
      { outcome: "answered", body: "pending", source: "live" },
      { outcome: "skipped", body: "pre-opening", source: "live" },
      { outcome: "answered", body: "current", source: "live" },
      { outcome: "skipped", body: "current", source: "live" },
      { outcome: "skipped", body: "pre-opening", source: "range" },
      { outcome: "skipped", body: "distinct opening", source: "live" },
      { outcome: "skipped", body: "current then late range", source: "range" },
    ] as const)(
      "checks a named auxiliary tail after a $source $outcome ($body)",
      ({ outcome, body, source }) => {
        withInterviewRangeReplies(
          [],
          false,
          ({
            cb,
            old,
            view,
            original,
            replacement,
            read,
            evict,
            passiveProof,
            requests,
            measure,
            window,
          }) => {
            const decision = {
              ...pendingDelivery,
              outcome,
              answers: outcome === "answered" ? pendingDelivery.answers : [],
              draftAnswers:
                outcome === "skipped" ? pendingDelivery.answers : [],
              reason: outcome === "skipped" ? "Save the draft for later" : null,
              delivery: outcome === "answered" ? deliveredAnswer : null,
            };
            const installed = settledInterviewBlock(waitingInterview, decision);
            const pending = view([waitingInterview], "Pending");
            const current = view([installed], "Current");
            if (source === "live") {
              expect(
                answerDecodedRange(cb, pending, replacement()).incompleteRowIds,
              ).toEqual([]);
              cb.onInterviewRequested({
                kind: "interviewRequested",
                hasBinaryPayload: false,
                epicId: EPIC_ID,
                chatId: CHAT_ID,
                blockId: waitingInterview.blockId,
                requestedAt: waitingInterview.timestamp,
              });
              publishInterviewSettlement(cb, decision);
            } else {
              expect(
                answerDecodedRange(cb, current, replacement()).incompleteRowIds,
              ).toEqual([]);
            }
            expect(read()).toEqual([installed]);
            evict();
            expect(
              answerDecodedRange(cb, old, original).incompleteRowIds,
            ).toEqual([]);
            expect(read()).toEqual([]);
            expect(measure().proof).toBe(false);
            const stage = window();
            expect(stage.skeletonComplete).toBe(true);
            expect(stage.passiveFollowBodyFences.get(1)).toBe(
              old.entries[1].rowId,
            );

            const auxiliary = (source: PublishedTranscript) => {
              // A smaller later row lets the same-epoch snapshot serve the earlier
              // assistant in its bounded tail.
              const records = [...source.lookup.messagesById.values()].map(
                (record) =>
                  record.role === "assistant" &&
                  record.messageId === "review-gap"
                    ? {
                        ...record,
                        blocks: [textBlock("review-bulk", "Shorter tail")],
                      }
                    : record,
              );
              const next = transcript(records, null);
              const slice = sliceTranscriptTail(
                next.rows,
                next.lookup,
                TRANSCRIPT_TAIL_MAX_BYTES,
                null,
              );
              expect(slice.rowIds).toContain(old.entries[1].rowId);
              expect(slice.incompleteRowIds).toEqual([]);
              const frame = windowedSnapshot({
                epoch: stage.epoch,
                indexRevision: stage.indexRevision,
                rowCount: stage.rowCount,
                tailFromOrdinal: slice.fromOrdinal,
                tailMessages: slice.messages,
                accumulatedFileChangeCount: 0,
              });
              cb.onWindowedSnapshot({
                ...frame,
                snapshot: {
                  ...frame.snapshot,
                  tail: {
                    ...slice,
                    rowIds: [...slice.rowIds],
                    messages: [...slice.messages],
                    events: [...slice.events],
                    incompleteRowIds: [...slice.incompleteRowIds],
                  },
                },
              });
              expect(window().epoch).toBe(stage.epoch);
              expect(window().indexRevision).toBe(stage.indexRevision);
              return measure();
            };
            if (body === "distinct opening") {
              const opening = {
                ...waitingInterview,
                blockId: "distinct-interview",
              };
              const replacementId = "replacement-interview-record";
              const distinct = view([opening], "A different opening");
              const replacement = transcript(
                [...distinct.lookup.messagesById.values()].map((record) =>
                  record.messageId === "review-interview-record"
                    ? { ...record, messageId: replacementId }
                    : record,
                ),
                null,
              );
              expect(auxiliary(replacement)).toMatchObject({
                proof: true,
                interviews: [{ outcome: null, status: opening.status }],
              });
              const seated =
                window().records.messages.get(replacementId)?.record;
              expect(
                seated?.role === "assistant"
                  ? seated.blocks.filter(({ type }) => type === "interview")
                  : [],
              ).toEqual([opening]);
              expect(window().passiveFollowBodyFences.has(1)).toBe(false);
              return;
            }
            if (body === "pending" || body === "pre-opening") {
              const earlier = auxiliary(body === "pending" ? pending : old);
              expect(earlier.proof).toBe(false);
              expect(window().passiveFollowBodyFences.get(1)).toBe(
                old.entries[1].rowId,
              );
              expect(read()).toEqual(body === "pending" ? [installed] : []);
            }
            const unresolved = () => {
              const offset = requests.length;
              passiveProof();
              expect(requests).toHaveLength(offset + 1);
              return requests[offset];
            };
            const late =
              body === "current then late range" ? unresolved() : null;
            expect(auxiliary(current)).toMatchObject({
              proof: true,
              interviews: [{ outcome, status: installed.status }],
            });
            expect(read()).toEqual([installed]);
            expect(window().passiveFollowBodyFences.has(1)).toBe(false);
            if (late !== null) {
              const appended = transcript(
                [
                  ...current.lookup.messagesById.values(),
                  userMessage("new-tail-row", 11),
                ],
                null,
              );
              cb.onIndexChanged({
                kind: "indexChanged",
                hasBinaryPayload: false,
                epicId: EPIC_ID,
                chatId: CHAT_ID,
                epoch: stage.epoch,
                indexRevision: stage.indexRevision + 1,
                rowCount: appended.entries.length,
                changes: [
                  { type: "appended", entries: appended.entries.slice(-1) },
                ],
              });
              evict();
              expect(
                answerDecodedRange(cb, pending, late).incompleteRowIds,
              ).toEqual([]);
              expect(read()).toEqual([installed]);
            }
          },
        );
      },
    );

    it.each([
      { source: "live", outcome: "answered", body: "earlier", read: "passive" },
      { source: "live", outcome: "answered", body: "current", read: "passive" },
      { source: "live", outcome: "skipped", body: "earlier", read: "passive" },
      { source: "live", outcome: "skipped", body: "current", read: "passive" },
      { source: "live", outcome: "skipped", body: "earlier", read: "find" },
      { source: "live", outcome: "skipped", body: "current", read: "find" },
      { source: "live", outcome: "skipped", body: "rebased", read: "passive" },
      { source: "range", outcome: "skipped", body: "earlier", read: "passive" },
      { source: "range", outcome: "skipped", body: "earlier", read: "find" },
    ] as const)(
      "keeps proof fenced until a current body confirms a $source GUI $outcome ($read, $body)",
      ({ source, outcome, body, read: readKind }) => {
        withInterviewRangeReplies(
          [],
          false,
          ({
            old,
            original,
            replacement,
            cb,
            view,
            read,
            evict,
            passiveProof,
            readOrdinal,
            rebase,
            requests,
            measure,
            window,
          }) => {
            const before = updateColdRecord(old, (record) => ({
              ...record,
              blocksVersion: 1,
            }));
            const decision = {
              ...pendingDelivery,
              outcome,
              answers: outcome === "answered" ? pendingDelivery.answers : [],
              draftAnswers:
                outcome === "skipped" ? pendingDelivery.answers : [],
              reason: outcome === "skipped" ? "Keep this draft" : null,
              delivery: outcome === "answered" ? deliveredAnswer : null,
            };
            const accepted = settledInterviewBlock(waitingInterview, decision);
            const current = updateColdRecord(
              view([accepted], "Current decision"),
              (record) => ({
                ...record,
                blocksVersion: 3,
              }),
            );
            if (source === "live") {
              const pending = updateColdRecord(
                view([waitingInterview], "Pending"),
                (record) => ({
                  ...record,
                  blocksVersion: 2,
                }),
              );
              expect(
                answerDecodedRange(cb, pending, replacement()).incompleteRowIds,
              ).toEqual([]);
              cb.onInterviewRequested({
                kind: "interviewRequested",
                hasBinaryPayload: false,
                epicId: EPIC_ID,
                chatId: CHAT_ID,
                blockId: waitingInterview.blockId,
                requestedAt: waitingInterview.timestamp,
              });
              publishInterviewSettlement(cb, decision);
            } else {
              expect(
                answerDecodedRange(cb, current, replacement()).incompleteRowIds,
              ).toEqual([]);
            }
            expect(read()).toEqual([accepted]);
            evict();

            expect(
              answerDecodedRange(cb, before, original).incompleteRowIds,
            ).toEqual([]);
            expect(read()).toEqual([]);
            expect(window().passiveFollowBodyFences.get(1)).toBe(
              before.entries[1].rowId,
            );
            if (readKind === "passive") expect(measure().proof).toBe(false);

            const offset = requests.length;
            if (readKind === "find") {
              evict();
              readOrdinal(1);
            } else {
              passiveProof();
            }
            expect(requests).toHaveLength(offset + 1);
            const repair = requests[offset];
            expect(repair.requestId).not.toBe(original.requestId);
            expect(repair).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
            if (body === "rebased") {
              const epoch = 2;
              rebase(before, epoch);
              expect(window().epoch).toBe(epoch);
              const fresh = readOrdinal(1);
              expect(fresh.requestId).not.toBe(repair.requestId);
              const beforeLate = window();
              answerDecodedRange(cb, current, { ...repair, epoch });
              expect(window()).toBe(beforeLate);
              expect(
                answerDecodedRange(cb, before, fresh).incompleteRowIds,
              ).toEqual([]);
              expect(read()).toEqual([]);
              expect(measure().proof).toBe(true);
              expect(window().passiveFollowBodyFences.size).toBe(0);
              const settledCount = requests.length;
              vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
              expect(requests).toHaveLength(settledCount);
              return;
            }
            const shouldProve = body === "current";
            expect(
              answerDecodedRange(cb, shouldProve ? current : before, repair)
                .incompleteRowIds,
            ).toEqual([]);
            expect(read()).toEqual(shouldProve ? [accepted] : []);
            expect(measure()).toMatchObject(
              shouldProve
                ? {
                    proof: true,
                    interviews: [{ outcome, status: accepted.status }],
                  }
                : { proof: false },
            );
            expect(window().passiveFollowBodyFences.get(1)).toBe(
              shouldProve ? undefined : before.entries[1].rowId,
            );
            const settledCount = requests.length;
            const proved = window();
            answerDecodedRange(cb, before, original);
            expect(window()).toBe(proved);
            vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
            if (readKind === "passive") passiveProof();
            expect(requests).toHaveLength(settledCount);
            expect(measure().proof).toBe(shouldProve);
          },
        );
      },
    );

    it.each([
      { outcome: "answered", body: "current", rebase: false },
      { outcome: "skipped", body: "current", rebase: false },
      { outcome: "answered", body: "pre-opening", rebase: false },
      { outcome: "skipped", body: "pre-opening", rebase: false },
      { outcome: "skipped", body: "pre-opening", rebase: true },
    ] as const)(
      "shared assistant rereads preserve proof authority after a steer reply ($outcome, $body, rebase=$rebase)",
      ({ outcome, body, rebase }) => {
        vi.useFakeTimers({
          toFake: ["setTimeout", "clearTimeout", "performance"],
        });
        const harness = createWindowedHarness();
        try {
          const { owner, old, fresh, reader, learned, tail } =
            interviewProgressFixture({
              name: "persisted steer with a passive continuation",
              layout: "steered",
              authority: "GUI settlement",
            });
          const accepted =
            outcome === "answered"
              ? learned
              : settledInterviewBlock(waitingInterview, {
                  ...pendingDelivery,
                  outcome: "skipped",
                  answers: [],
                  draftAnswers: pendingDelivery.answers,
                  reason: "Retain the draft",
                  delivery: null,
                });
          const before = transcriptWithEvents(
            [...old.lookup.messagesById.values()].map((record) =>
              record.role === "assistant" && record.messageId === owner
                ? openAssistantMessageSchema.parse({
                    ...record,
                    blocks: record.blocks.filter(
                      ({ type }) => type !== "interview",
                    ),
                    blocksVersion: undefined,
                  })
                : record,
            ),
            null,
            [...old.lookup.eventsById.values()],
          );
          const current = transcriptWithEvents(
            [...fresh.lookup.messagesById.values()].map((record) =>
              record.role === "assistant" && record.messageId === owner
                ? {
                    ...record,
                    blocksVersion: 4,
                    blocks: record.blocks.map((block) =>
                      block.type === "interview" ? accepted : block,
                    ),
                  }
                : record,
            ),
            null,
            [...fresh.lookup.eventsById.values()],
          );
          const steer = before.rows.findIndex(
            ({ source }) => source.kind === "steer",
          );
          const ownerSlices = [steer - 1, steer + 1];
          expect(steer).toBe(2);
          expect(before.entries.map(({ rowId }) => rowId)).toEqual(
            current.entries.map(({ rowId }) => rowId),
          );
          const store = harness.handle.store;
          const cb = harness.callbacks();
          const window = () => store.getState().transcriptWindow;
          const measure = () =>
            measuredAssistantSuffix(
              store.getState(),
              reader.messageId,
              current.entries[steer + 1].rowId,
            );
          const currentRow = (ordinal: number) => {
            const key = before.entries[ordinal].rowId;
            return currentWindowCanProveRow(window(), window(), {
              key,
              ordinal,
              model: { id: key },
            });
          };
          const ordinary = (ordinal: number) =>
            answerDecodedRange(
              cb,
              current,
              readInterviewRange(harness, ordinal),
            );
          const demand = (ordinal: number, readerId: string) =>
            store.getState().requestPassiveFollowBodyProof(ordinal, readerId);

          publishTail(harness, before, null, true);
          deliverChunk(cb, 0, before.entries, true);
          const originalOffset = harness.rangeRequests.length;
          demand(steer, reader.messageId);
          expect(harness.rangeRequests).toHaveLength(originalOffset + 1);
          const original = latestRequest(harness);
          expect(original).toMatchObject({
            fromOrdinal: steer,
            toOrdinal: steer,
          });
          expect(ordinary(steer - 1).incompleteRowIds).toEqual([]);
          expect(interviewInStore(harness, owner)).toEqual(accepted);
          evictInterviewRecords(harness, [owner]);
          vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
          const tailOrdinal = before.entries.length - 1;
          for (let ordinal = 0; ordinal < tailOrdinal; ordinal += 1)
            expect(ordinary(ordinal).incompleteRowIds).toEqual([]);
          if (!currentRow(tailOrdinal)) {
            demand(tailOrdinal, tail.messageId);
            expect(
              answerDecodedRange(cb, current, latestRequest(harness))
                .incompleteRowIds,
            ).toEqual([]);
          }
          expect(interviewInStore(harness, owner)).toEqual(accepted);
          expect(measure()).toMatchObject({
            proof: true,
            interviews: [{ outcome, status: accepted.status }],
          });

          const oldSteer = answerDecodedRange(cb, before, original);
          expect(oldSteer.rowIds).toEqual([before.entries[steer].rowId]);
          expect(oldSteer.incompleteRowIds).toEqual([]);
          expect(oldSteer.messages).toContainEqual(
            before.lookup.messagesById.get(owner),
          );
          expect(interviewInStore(harness, owner)).toBeUndefined();
          expect(measure().proof).toBe(false);
          expect([...window().passiveFollowBodyFences.keys()].sort()).toEqual(
            ownerSlices,
          );

          const latest = body === "current";
          const rereadOffset = harness.rangeRequests.length;
          for (const ordinal of ownerSlices) {
            demand(ordinal, reader.messageId);
            const repair = latestRequest(harness);
            expect(repair.requestId).not.toBe(original.requestId);
            expect(repair).toMatchObject({
              fromOrdinal: ordinal,
              toOrdinal: ordinal,
            });
            expect(
              answerDecodedRange(cb, latest ? current : before, repair)
                .incompleteRowIds,
            ).toEqual([]);
          }
          expect(harness.rangeRequests).toHaveLength(
            rereadOffset + ownerSlices.length,
          );
          expect(interviewInStore(harness, owner)).toEqual(
            latest ? accepted : undefined,
          );
          expect(measure().proof).toBe(latest);
          expect(measure().interviews).toEqual(
            latest ? [{ outcome, status: accepted.status }] : undefined,
          );
          expect(ownerSlices.map(currentRow)).toEqual([latest, latest]);
          expect([...window().passiveFollowBodyFences.keys()].sort()).toEqual(
            latest ? [] : ownerSlices,
          );
          vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
          expect(harness.rangeRequests).toHaveLength(
            rereadOffset + ownerSlices.length,
          );
          if (rebase) {
            const slice = sliceTranscriptTail(
              before.rows,
              before.lookup,
              TRANSCRIPT_TAIL_MAX_BYTES,
              null,
            );
            const snapshot = windowedSnapshot({
              epoch: 2,
              rowCount: before.entries.length,
              tailFromOrdinal: slice.fromOrdinal,
              tailMessages: slice.messages,
              accumulatedFileChangeCount: 0,
            });
            cb.onWindowedSnapshot({
              ...snapshot,
              snapshot: {
                ...snapshot.snapshot,
                tail: {
                  ...slice,
                  rowIds: [...slice.rowIds],
                  messages: [...slice.messages],
                  events: [...slice.events],
                  incompleteRowIds: [...slice.incompleteRowIds],
                },
              },
            });
            cb.onSkeletonChunk({
              kind: "skeletonChunk",
              hasBinaryPayload: false,
              epicId: EPIC_ID,
              chatId: CHAT_ID,
              chunk: {
                epoch: 2,
                fromOrdinal: 0,
                entries: [...before.entries],
                isFinal: true,
              },
            });
            expect(window().epoch).toBe(2);
            for (let ordinal = 0; ordinal < tailOrdinal; ordinal += 1) {
              if (!currentRow(ordinal))
                expect(
                  answerDecodedRange(
                    cb,
                    before,
                    readInterviewRange(harness, ordinal),
                  ).incompleteRowIds,
                ).toEqual([]);
            }
            if (!currentRow(tailOrdinal)) {
              demand(tailOrdinal, tail.messageId);
              expect(
                answerDecodedRange(cb, before, latestRequest(harness))
                  .incompleteRowIds,
              ).toEqual([]);
            }
            expect(interviewInStore(harness, owner)).toBeUndefined();
            expect(window().passiveFollowBodyFences.size).toBe(0);
            expect(measure().proof).toBe(true);
          }
        } finally {
          harness.handle.dispose();
          vi.useRealTimers();
        }
      },
    );

    it.each([
      { boundary: "truncated", body: "earlier" },
      { boundary: "truncated", body: "current" },
      { boundary: "full", body: "earlier" },
    ] as const)(
      "retains a newer decision on the second turn of a $boundary reread ($body)",
      ({ boundary, body }) => {
        vi.useFakeTimers({
          toFake: ["setTimeout", "clearTimeout", "performance"],
        });
        const harness = createWindowedHarness();
        try {
          const reader = userMessage("overlap-reader", 1);
          const tail = userMessage("overlap-tail", 6);
          const owners = ["overlap-first", "overlap-second"] as const;
          const gap = assistantWithBlocks(
            "overlap-gap",
            5,
            "overlap-gap-turn",
            [textBlock("overlap-gap-text", "x".repeat(1024 * 1024 + 1))],
          );
          const answer = settledInterviewBlock(
            waitingInterview,
            pendingDelivery,
          );
          const skip = settledInterviewBlock(
            { ...waitingInterview, blockId: "overlap-skip" },
            {
              ...pendingDelivery,
              settlementId: "overlap-skip-settlement",
              outcome: "skipped",
              answers: [],
              draftAnswers: pendingDelivery.answers,
              reason: "Review the draft",
              delivery: null,
            },
          );
          const finalAnswer = settledInterviewBlock(
            { ...waitingInterview, blockId: "overlap-final-answer" },
            {
              ...pendingDelivery,
              settlementId: "overlap-final-settlement",
              delivery: deliveredAnswer,
              timestamp: 9,
            },
          );
          const view = (
            label: string,
            decisions: readonly [
              readonly InterviewBlock[],
              readonly InterviewBlock[],
            ],
            pad: boolean,
          ) =>
            transcript(
              [
                reader,
                ...owners.map((owner, index) =>
                  openAssistantMessageSchema.parse({
                    ...assistantWithBlocks(owner, 2 + index, owner + "-turn", [
                      textBlock(owner + "-text", label),
                      ...decisions[index],
                      ...(pad
                        ? [textBlock(owner + "-pad", "x".repeat(560_000))]
                        : []),
                    ]),
                    blocksVersion: 1 + 2 * decisions[index].length,
                  }),
                ),
                gap,
                tail,
              ],
              null,
            );
          const warm = view("Warm", [[], []], false);
          const before = view("Pre-opening", [[], []], false);
          const accepted = view("Accepted", [[answer], [skip]], false);
          const newer = view(
            "Both accepted",
            [[answer], [skip, finalAnswer]],
            false,
          );
          const store = harness.handle.store;
          const cb = harness.callbacks();
          const window = () => store.getState().transcriptWindow;
          const currentRow = (ordinal: number) => {
            const key = before.entries[ordinal].rowId;
            return currentWindowCanProveRow(window(), window(), {
              key,
              ordinal,
              model: { id: key },
            });
          };
          const measure = () =>
            measuredAssistantSuffix(
              store.getState(),
              reader.messageId,
              before.entries[2].rowId,
            );
          const seated = (index: 0 | 1) => {
            const record = window().records.messages.get(owners[index])?.record;
            if (record?.role !== "assistant")
              throw new Error("Missing seated assistant");
            return record.blocks.filter(({ type }) => type === "interview");
          };
          const read = (ordinal: number, source: PublishedTranscript) =>
            answerDecodedRange(
              cb,
              source,
              readInterviewRange(harness, ordinal),
            );
          const restoreUnchanged = () => {
            for (const ordinal of [0, 3])
              if (!currentRow(ordinal))
                expect(read(ordinal, before).incompleteRowIds).toEqual([]);
          };
          const demand = (ordinal: number) =>
            store
              .getState()
              .requestPassiveFollowBodyProof(ordinal, reader.messageId);

          openConfirmedTranscript(harness, warm);
          for (const [index, owner] of owners.entries())
            if (!window().records.messages.has(owner)) read(index + 1, warm);
          publishTail(harness, before, null, true);
          deliverChunk(cb, 0, before.entries, true);
          expect([...window().passiveFollowBodyFences.keys()].sort()).toEqual([
            1, 2,
          ]);
          if (!currentRow(0)) read(0, before);
          const originalOffset = harness.rangeRequests.length;
          demand(0);
          expect(harness.rangeRequests).toHaveLength(originalOffset + 1);
          const original = latestRequest(harness);
          expect(original).toMatchObject({ fromOrdinal: 1, toOrdinal: 2 });
          vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
          for (const ordinal of [1, 2])
            expect(read(ordinal, accepted).incompleteRowIds).toEqual([]);
          expect(seated(0)).toEqual([answer]);
          expect(seated(1)).toEqual([skip]);
          evictInterviewRecords(harness, owners);
          restoreUnchanged();

          const retryOffset = harness.rangeRequests.length;
          expect(
            answerDecodedRange(cb, before, original).incompleteRowIds,
          ).toEqual([]);
          expect(harness.rangeRequests).toHaveLength(retryOffset + 1);
          const retry = latestRequest(harness);
          expect(retry.requestId).not.toBe(original.requestId);
          expect(retry).toMatchObject({ fromOrdinal: 1, toOrdinal: 2 });

          // While the replacement is outstanding, accept a distinct interview
          // on row two, then evict the body without changing its index identity.
          evictInterviewRecords(harness, owners);
          restoreUnchanged();
          const oldSecond = readInterviewRange(harness, 2);
          vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
          expect(read(2, newer).incompleteRowIds).toEqual([]);
          expect(seated(1)).toEqual([skip, finalAnswer]);
          evictInterviewRecords(harness, [owners[1]]);
          restoreUnchanged();
          expect(
            answerDecodedRange(cb, accepted, oldSecond).incompleteRowIds,
          ).toEqual([]);
          expect(seated(1)).toEqual([skip]);
          expect(currentRow(2)).toBe(false);
          expect(measure().proof).toBe(false);

          const continuationOffset = harness.rangeRequests.length;
          const prefix = answerDecodedRange(
            cb,
            boundary === "truncated"
              ? view("Replacement", [[answer], [skip]], true)
              : accepted,
            retry,
          );
          if (boundary === "truncated") {
            expect(prefix.truncatedAtOrdinal).toBe(2);
            expect(prefix.rowIds).toEqual([before.entries[1].rowId]);
            expect(harness.rangeRequests).toHaveLength(continuationOffset + 1);
            const continuation = latestRequest(harness);
            expect(continuation.requestId).not.toBe(retry.requestId);
            expect(continuation).toMatchObject({
              fromOrdinal: 2,
              toOrdinal: 2,
            });
            expect(
              answerDecodedRange(
                cb,
                body === "current" ? newer : accepted,
                continuation,
              ).incompleteRowIds,
            ).toEqual([]);
          } else {
            expect(prefix.truncatedAtOrdinal).toBeUndefined();
            expect(prefix.rowIds).toEqual(
              before.entries.slice(1, 3).map(({ rowId }) => rowId),
            );
            expect(harness.rangeRequests).toHaveLength(continuationOffset);
          }
          expect(seated(0)).toEqual([answer]);
          const latest = body === "current";
          expect(seated(1)).toEqual(latest ? [skip, finalAnswer] : [skip]);
          expect(measure()).toMatchObject({
            proof: latest,
            interviews: [
              { outcome: "skipped", status: skip.status },
              ...(latest
                ? [{ outcome: "answered", status: finalAnswer.status }]
                : []),
            ],
          });
          expect(currentRow(2)).toBe(latest);
          const finished = harness.rangeRequests.length;
          vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
          if (!latest) demand(2);
          expect(harness.rangeRequests).toHaveLength(finished);
        } finally {
          harness.handle.dispose();
          vi.useRealTimers();
        }
      },
    );

    it.each([
      { outcome: "answered", replacementBody: "earlier" },
      { outcome: "skipped", replacementBody: "earlier" },
      { outcome: "answered", replacementBody: "current" },
    ] as const)(
      "preserves GUI authority through a passive timeout after $outcome ($replacementBody)",
      ({ outcome, replacementBody }) => {
        withInterviewRangeReplies([], false, (fixture) => {
          const {
            old,
            original,
            cb,
            view,
            read,
            evict,
            passiveProof,
            requests,
            readOrdinal,
            measure,
            window,
          } = fixture;
          const before = updateColdRecord(old, (record) => ({
            ...record,
            blocksVersion: 1,
          }));
          const accepted = settledInterviewBlock(waitingInterview, {
            ...pendingDelivery,
            outcome,
            answers: outcome === "answered" ? pendingDelivery.answers : [],
            draftAnswers: outcome === "skipped" ? pendingDelivery.answers : [],
            reason: outcome === "skipped" ? "Retain the draft" : null,
            delivery: outcome === "answered" ? deliveredAnswer : null,
          });
          const current = updateColdRecord(
            view([accepted], "Decision"),
            (record) => ({
              ...record,
              blocksVersion: 3,
            }),
          );
          answerDecodedRange(cb, before, original);
          evict();

          const firstOffset = requests.length;
          passiveProof();
          expect(requests).toHaveLength(firstOffset + 1);
          const first = requests[firstOffset];
          expect(first).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
          vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);

          const later = readOrdinal(1);
          expect(later.requestId).not.toBe(first.requestId);
          expect(
            answerDecodedRange(cb, current, later).incompleteRowIds,
          ).toEqual([]);
          expect(read()).toEqual([accepted]);
          evict();
          expect(measure().proof).toBe(false);

          const retryOffset = requests.length;
          vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS);
          expect(requests).toHaveLength(retryOffset + 1);
          const retry = requests[retryOffset];
          expect(retry).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
          expect(retry.requestId).not.toBe(first.requestId);
          expect(
            answerDecodedRange(cb, before, first).incompleteRowIds,
          ).toEqual([]);
          expect(read()).toEqual([]);
          expect(measure().proof).toBe(false);
          expect(planTranscriptHydration(window(), null, [])).toBeNull();
          expect(requests).toHaveLength(retryOffset + 1);

          const retryBody = replacementBody === "current" ? current : before;
          expect(
            answerDecodedRange(cb, retryBody, retry).incompleteRowIds,
          ).toEqual([]);
          if (replacementBody === "current") {
            expect(read()).toEqual([accepted]);
            expect(measure().proof).toBe(true);
          } else {
            expect(read()).toEqual([]);
            expect(measure().proof).toBe(false);
          }
          vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
          expect(requests).toHaveLength(retryOffset + 1);
        });
      },
    );

    function readInterviewRange(harness: WindowedHarness, ordinal: number) {
      const store = harness.handle.store;
      const count = harness.rangeRequests.length;
      store.getState().requestFindReadOrdinal(ordinal);
      const request = latestRequest(harness);
      store.getState().requestFindReadOrdinal(null);
      expect(harness.rangeRequests).toHaveLength(count + 1);
      expect(request).toMatchObject({
        fromOrdinal: ordinal,
        toOrdinal: ordinal,
      });
      return request;
    }

    function evictInterviewRecords(
      harness: WindowedHarness,
      owners: readonly string[],
    ) {
      const accountant = getProcessMemoryRuntime().accountant;
      const planeId = BUDGET_PLANE_IDS.chatWindows;
      const pressure = "passive-interview-range-pressure";
      const window = () => harness.handle.store.getState().transcriptWindow;
      const plane = accountant
        .snapshot()
        .planes.find((entry) => entry.planeId === planeId);
      if (plane === undefined) throw new Error("Missing transcript budget");
      for (const owner of owners)
        expect(window().records.messages.has(owner)).toBe(true);
      const skeleton = window().skeleton;
      try {
        accountant.settle(planeId, pressure, plane.softLimitBytes);
        accountant.reconcile(planeId);
        for (const owner of owners)
          expect(window().records.messages.has(owner)).toBe(false);
        expect(window().skeleton).toBe(skeleton);
      } finally {
        accountant.release(planeId, pressure);
      }
    }

    it.each([
      { retryBody: "current", firstToAnswer: "narrow" },
      { retryBody: "current", firstToAnswer: "wide" },
      { retryBody: "pre-opening", firstToAnswer: "narrow" },
      { retryBody: "pre-opening", firstToAnswer: "wide" },
    ] as const)(
      "a narrowed passive reread retains the overlapping evidence ($retryBody, $firstToAnswer answers first)",
      ({ retryBody, firstToAnswer }) => {
        vi.useFakeTimers({
          toFake: ["setTimeout", "clearTimeout", "performance"],
        });
        const harness = createWindowedHarness();
        try {
          const reader = userMessage("review-adjacent-reader", 1);
          const tail = userMessage("review-adjacent-tail", 6);
          const owners = [
            "review-adjacent-first",
            "review-adjacent-second",
          ] as const;
          const gap = assistantWithBlocks(
            "review-adjacent-gap",
            5,
            "review-adjacent-gap-turn",
            [
              textBlock(
                "review-adjacent-bulk",
                "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES + 1),
              ),
            ],
          );
          const first = settledInterviewBlock(
            waitingInterview,
            pendingDelivery,
          );
          const second = settledInterviewBlock(
            {
              ...waitingInterview,
              blockId: "review-adjacent-second-interview",
            },
            {
              ...pendingDelivery,
              settlementId: "review-adjacent-second-settlement",
              delivery: null,
            },
          );
          const view = (label: string, decisions: readonly boolean[]) =>
            transcript(
              [
                reader,
                ...owners.map((owner, index) =>
                  openAssistantMessageSchema.parse({
                    ...assistantWithBlocks(owner, index + 2, owner + "-turn", [
                      textBlock(owner + "-text", label),
                      ...(decisions[index]
                        ? [index === 0 ? first : second]
                        : []),
                    ]),
                    blocksVersion: decisions[index] ? 4 : 1,
                  }),
                ),
                gap,
                tail,
              ],
              null,
            );
          const warm = view("First body", [false, false]);
          const indexed = view("Body before either interview opened", [
            false,
            false,
          ]);
          const fresh = view("Current body", [true, true]);
          const stillUnconfirmed = view("Retry body", [true, false]);
          const store = harness.handle.store;
          const cb = harness.callbacks();
          const window = () => store.getState().transcriptWindow;
          const currentRow = (ordinal: number) => {
            const key = indexed.entries[ordinal].rowId;
            return currentWindowCanProveRow(window(), window(), {
              key,
              ordinal,
              model: { id: key },
            });
          };
          const proof = () =>
            measuredAssistantSuffix(
              store.getState(),
              reader.messageId,
              indexed.entries[2].rowId,
            ).proof;

          openConfirmedTranscript(harness, warm);
          for (const ordinal of [1, 2])
            if (!window().records.messages.has(owners[ordinal - 1]))
              answerDecodedRange(
                cb,
                warm,
                readInterviewRange(harness, ordinal),
              );
          expect(
            owners.every((owner) => window().records.messages.has(owner)),
          ).toBe(true);

          publishTail(harness, indexed, null, true);
          deliverChunk(cb, 0, indexed.entries, true);
          expect([...window().passiveFollowBodyFences.keys()].sort()).toEqual([
            1, 2,
          ]);
          if (!currentRow(0))
            answerDecodedRange(cb, indexed, readInterviewRange(harness, 0));
          expect(currentRow(0)).toBe(true);
          const firstOffset = harness.rangeRequests.length;
          store.getState().requestPassiveFollowBodyProof(0, reader.messageId);
          expect(harness.rangeRequests).toHaveLength(firstOffset + 1);
          const original = latestRequest(harness);
          expect(original).toMatchObject({ fromOrdinal: 1, toOrdinal: 2 });
          vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
          const oldSingle = readInterviewRange(harness, 2);
          expect(oldSingle.requestId).not.toBe(original.requestId);
          // Main reuses an unchanged in-flight read. Let that wait expire so
          // the next read really is a distinct overlapping request.
          const beforeReuse = harness.rangeRequests.length;
          store.getState().requestFindReadOrdinal(2);
          expect(harness.rangeRequests).toHaveLength(beforeReuse);
          store.getState().requestFindReadOrdinal(null);
          vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
          for (const ordinal of [1, 2]) {
            const serve = answerDecodedRange(
              cb,
              fresh,
              readInterviewRange(harness, ordinal),
            );
            expect(serve.incompleteRowIds).toEqual([]);
          }
          expect(interviewInStore(harness, owners[0])).toEqual(first);
          expect(
            store
              .getState()
              .messages.find(({ messageId }) => messageId === owners[1]),
          ).toMatchObject({
            blocks: [expect.objectContaining({ type: "text" }), second],
          });
          evictInterviewRecords(harness, owners);
          for (const ordinal of [0, 1, 3])
            if (!currentRow(ordinal))
              answerDecodedRange(
                cb,
                fresh,
                readInterviewRange(harness, ordinal),
              );
          expect(currentRow(1)).toBe(true);
          expect(
            answerDecodedRange(cb, indexed, oldSingle).incompleteRowIds,
          ).toEqual([]);
          expect([...window().passiveFollowBodyFences.keys()]).toEqual([2]);
          expect(planTranscriptHydration(window(), null, [])).toBeNull();
          expect(proof()).toBe(false);

          const retryOffset = harness.rangeRequests.length;
          // The mounted, fenced second row is now the first proof failure.
          store.getState().requestPassiveFollowBodyProof(2, reader.messageId);
          expect(harness.rangeRequests).toHaveLength(retryOffset + 1);
          const retry = latestRequest(harness);
          expect(retry.requestId).not.toBe(original.requestId);
          expect(retry).toMatchObject({ fromOrdinal: 2, toOrdinal: 2 });
          const deliverWide = () => {
            const count = harness.rangeRequests.length;
            expect(
              answerDecodedRange(cb, indexed, original).incompleteRowIds,
            ).toEqual([]);
            expect(harness.rangeRequests).toHaveLength(count);
          };
          if (firstToAnswer === "wide") {
            deliverWide();
            expect(currentRow(2)).toBe(false);
          }
          const retrySource =
            retryBody === "current" ? fresh : stillUnconfirmed;
          expect(
            answerDecodedRange(cb, retrySource, retry).incompleteRowIds,
          ).toEqual([]);
          expect(interviewInStore(harness, owners[0])).toEqual(first);
          const seatedSecond = window().records.messages.get(owners[1])?.record;
          expect(seatedSecond).toMatchObject({
            role: "assistant",
            blocks: [
              expect.objectContaining({ type: "text" }),
              ...(retryBody === "current" ? [second] : []),
            ],
          });
          expect(currentRow(1)).toBe(true);
          expect({ secondCurrent: currentRow(2), proof: proof() }).toEqual({
            secondCurrent: retryBody === "current",
            proof: retryBody === "current",
          });
          if (firstToAnswer === "narrow") deliverWide();
          expect(currentRow(1)).toBe(true);
          if (retryBody === "pre-opening") {
            const confirm = latestRequest(harness);
            expect(confirm.requestId).not.toBe(retry.requestId);
            expect(confirm).toMatchObject({ fromOrdinal: 2, toOrdinal: 2 });
            expect(harness.rangeRequests).toHaveLength(retryOffset + 2);
            expect(
              answerDecodedRange(cb, fresh, confirm).incompleteRowIds,
            ).toEqual([]);
          } else {
            expect(harness.rangeRequests).toHaveLength(retryOffset + 1);
          }
          expect(
            window().records.messages.get(owners[1])?.record,
          ).toMatchObject({
            blocks: [expect.objectContaining({ type: "text" }), second],
          });
          expect(proof()).toBe(true);
          const done = harness.rangeRequests.length;
          vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
          expect(harness.rangeRequests).toHaveLength(done);
        } finally {
          harness.handle.dispose();
          vi.useRealTimers();
        }
      },
    );

    it.each([
      "current",
      "second pre-opening",
      "lost retry",
      "truncated retry",
    ] as const)(
      "a contiguous passive retry keeps interview authority on both turns (%s)",
      (retryBody) => {
        vi.useFakeTimers({
          toFake: ["setTimeout", "clearTimeout", "performance"],
        });
        const harness = createWindowedHarness();
        try {
          const reader = userMessage("review-adjacent-reader", 1);
          const tail = userMessage("review-adjacent-tail", 6);
          const owners = [
            "review-adjacent-first",
            "review-adjacent-second",
          ] as const;
          const gap = assistantWithBlocks(
            "review-adjacent-gap",
            5,
            "review-adjacent-gap-turn",
            [
              textBlock(
                "review-adjacent-bulk",
                "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES + 1),
              ),
            ],
          );
          const first = settledInterviewBlock(
            waitingInterview,
            pendingDelivery,
          );
          const second = settledInterviewBlock(
            {
              ...waitingInterview,
              blockId: "review-adjacent-second-interview",
            },
            {
              ...pendingDelivery,
              settlementId: "review-adjacent-second-settlement",
              delivery: null,
            },
          );
          const view = (label: string, decisions: readonly boolean[]) =>
            transcript(
              [
                reader,
                ...owners.map((owner, index) =>
                  openAssistantMessageSchema.parse({
                    ...assistantWithBlocks(owner, index + 2, owner + "-turn", [
                      textBlock(owner + "-text", label),
                      ...(decisions[index]
                        ? [index === 0 ? first : second]
                        : []),
                    ]),
                    blocksVersion: decisions[index] ? 4 : 1,
                  }),
                ),
                gap,
                tail,
              ],
              null,
            );
          const warm = view("First body", [false, false]);
          const indexed = view("Body before either interview opened", [
            false,
            false,
          ]);
          const fresh = view("Current body", [true, true]);
          const stillUnconfirmed = view("Retry body", [true, false]);
          const store = harness.handle.store;
          const cb = harness.callbacks();
          const window = () => store.getState().transcriptWindow;
          const currentRow = (ordinal: number) => {
            const key = indexed.entries[ordinal].rowId;
            return currentWindowCanProveRow(window(), window(), {
              key,
              ordinal,
              model: { id: key },
            });
          };
          const proof = () =>
            measuredAssistantSuffix(
              store.getState(),
              reader.messageId,
              indexed.entries[2].rowId,
            ).proof;

          openConfirmedTranscript(harness, warm);
          for (const ordinal of [1, 2])
            if (!window().records.messages.has(owners[ordinal - 1]))
              answerDecodedRange(
                cb,
                warm,
                readInterviewRange(harness, ordinal),
              );
          expect(
            owners.every((owner) => window().records.messages.has(owner)),
          ).toBe(true);

          publishTail(harness, indexed, null, true);
          deliverChunk(cb, 0, indexed.entries, true);
          expect([...window().passiveFollowBodyFences.keys()].sort()).toEqual([
            1, 2,
          ]);
          if (!currentRow(0))
            answerDecodedRange(cb, indexed, readInterviewRange(harness, 0));
          expect(currentRow(0)).toBe(true);
          const firstOffset = harness.rangeRequests.length;
          store.getState().requestPassiveFollowBodyProof(0, reader.messageId);
          expect(harness.rangeRequests).toHaveLength(firstOffset + 1);
          const original = latestRequest(harness);
          expect(original).toMatchObject({ fromOrdinal: 1, toOrdinal: 2 });
          vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
          for (const ordinal of [1, 2]) {
            const serve = answerDecodedRange(
              cb,
              fresh,
              readInterviewRange(harness, ordinal),
            );
            expect(serve.incompleteRowIds).toEqual([]);
          }
          expect(interviewInStore(harness, owners[0])).toEqual(first);
          expect(
            store
              .getState()
              .messages.find(({ messageId }) => messageId === owners[1]),
          ).toMatchObject({
            blocks: [expect.objectContaining({ type: "text" }), second],
          });
          evictInterviewRecords(harness, owners);
          for (const ordinal of [0, 3])
            if (!currentRow(ordinal))
              answerDecodedRange(
                cb,
                indexed,
                readInterviewRange(harness, ordinal),
              );

          expect(proof()).toBe(false);
          const retryOffset = harness.rangeRequests.length;
          expect(
            answerDecodedRange(cb, indexed, original).incompleteRowIds,
          ).toEqual([]);
          expect(
            [1, 2].map((ordinal) =>
              window().passiveFollowBodyFences.get(ordinal),
            ),
          ).toEqual(indexed.entries.slice(1, 3).map(({ rowId }) => rowId));
          expect(planTranscriptHydration(window(), null, [])).toBeNull();
          expect(harness.rangeRequests).toHaveLength(retryOffset + 1);
          const retry = latestRequest(harness);
          expect(retry.requestId).not.toBe(original.requestId);

          if (retryBody === "lost retry") {
            vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
            store.getState().requestPassiveFollowBodyProof(0, reader.messageId);
            expect(harness.rangeRequests).toHaveLength(retryOffset + 1);
            expect(proof()).toBe(false);
            return;
          }
          const shouldProve = retryBody !== "second pre-opening";
          const retrySource = shouldProve ? fresh : stillUnconfirmed;
          expect(
            answerDecodedRange(
              cb,
              retrySource,
              retryBody === "truncated retry"
                ? { ...retry, maxBytes: 1 }
                : retry,
            ).incompleteRowIds,
          ).toEqual([]);
          expect(retry).toMatchObject({ fromOrdinal: 1, toOrdinal: 2 });
          if (retryBody === "truncated retry") {
            expect(currentRow(1)).toBe(true);
            expect(currentRow(2)).toBe(false);
            const continuation = latestRequest(harness);
            expect(continuation.requestId).not.toBe(retry.requestId);
            expect(continuation).toMatchObject({
              fromOrdinal: 2,
              toOrdinal: 2,
            });
            expect(
              answerDecodedRange(cb, fresh, continuation).incompleteRowIds,
            ).toEqual([]);
          }
          expect(interviewInStore(harness, owners[0])).toEqual(first);
          const seatedSecond = window().records.messages.get(owners[1])?.record;
          expect(seatedSecond).toMatchObject({
            role: "assistant",
            blocks: [
              expect.objectContaining({ type: "text" }),
              ...(shouldProve ? [second] : []),
            ],
          });
          expect(currentRow(1)).toBe(true);
          expect({ secondCurrent: currentRow(2), proof: proof() }).toEqual({
            secondCurrent: shouldProve,
            proof: shouldProve,
          });
          vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
          if (!shouldProve)
            store.getState().requestPassiveFollowBodyProof(0, reader.messageId);
          expect(harness.rangeRequests).toHaveLength(
            retryOffset + (retryBody === "truncated retry" ? 2 : 1),
          );
        } finally {
          harness.handle.dispose();
          vi.useRealTimers();
        }
      },
    );

    it.each(["answered", "skipped"] as const)(
      "replays installed GUI %s after runtime authority and two evictions",
      (outcome) => {
        const partial = { ...waitingInterview, questions: [] };
        const runtime = runtimeInterviewAnswer(partial);
        const { blocks } = accumulateTurnContent(
          { blocks: [runtime], blocksVersion: 2 },
          {
            type: "interview.requested",
            blockId: runtime.blockId,
            questions: waitingInterview.questions,
            toolName: "AskUserQuestion",
            timestamp: 7,
          },
        );
        const [enriched] = blocks;
        if (enriched.type !== "interview")
          throw new Error("Expected enriched runtime interview");
        const gui = settledInterviewBlock(enriched, {
          ...pendingDelivery,
          outcome,
          answers:
            outcome === "answered"
              ? [{ ...pendingDelivery.answers[0], values: ["Postgres"] }]
              : [],
          draftAnswers: outcome === "skipped" ? pendingDelivery.answers : [],
          reason: outcome === "skipped" ? "Keep my draft" : null,
          delivery: deliveredAnswer,
          timestamp: 8,
        });
        withInterviewRangeReplies(
          [partial],
          false,
          ({ view, original, replacement, cb, read, evict, old, measure }) => {
            expect(
              answerDecodedRange(
                cb,
                view([runtime], "First runtime decision"),
                replacement(),
              ).incompleteRowIds,
            ).toEqual([]);
            expect(read()).toEqual([runtime]);
            evict();
            expect(
              answerDecodedRange(
                cb,
                view([gui], "Accepted GUI decision"),
                replacement(),
              ).incompleteRowIds,
            ).toEqual([]);
            expect(read()).toEqual([gui]);
            evict();
            expect(
              answerDecodedRange(cb, old, original).incompleteRowIds,
            ).toEqual([]);
            expect(read()).toEqual([gui]);
            expect(measure()).toMatchObject({
              proof: true,
              interviews: [{ outcome, status: gui.status }],
            });
          },
        );
      },
    );
    it.each([
      { status: "pending", versioned: false },
      { status: "failed", versioned: false },
      { status: "delivered", versioned: false },
      { status: "delivering", versioned: true },
    ] as const)(
      "retains a host-reconciled $status delivery identity after eviction (versioned=$versioned)",
      ({ status, versioned }) => {
        const first = settledInterviewBlock(waitingInterview, pendingDelivery);
        const delivery = {
          deliveryId: "interview-delivery:account-move:served-gui-settlement",
          status,
          generation: 0,
          retryable: status !== "delivered",
        };
        const correction = reconcileInterviewDelivery(first, {
          settlementId: pendingDelivery.settlementId,
          delivery,
          timestamp: versioned ? first.timestamp : 8,
        });
        expect(correction.changed).toBe(true);
        const reconciled: InterviewBlock = { ...first, ...correction.patch };
        withInterviewRangeReplies(
          [waitingInterview],
          false,
          ({ view, original, replacement, cb, read, evict, old, measure }) => {
            const originalItem = view([first], "First outbox projection");
            const reconciledItem = view([reconciled], "Outbox replacement");
            const firstView = versioned
              ? updateColdRecord(originalItem, (record) => ({
                  ...record,
                  blocksVersion: 1,
                }))
              : originalItem;
            const currentView = versioned
              ? updateColdRecord(reconciledItem, (record) => ({
                  ...record,
                  blocksVersion: 2,
                }))
              : reconciledItem;
            answerDecodedRange(cb, firstView, replacement());
            expect(read()).toEqual([first]);
            evict();
            answerDecodedRange(cb, currentView, replacement());
            expect(read()).toEqual([reconciled]);
            evict();
            if (versioned) {
              // The wire still explicitly names this item. Its older record
              // version cannot reverse the established correction for replay.
              const late = { ...first, timestamp: first.timestamp + 1 };
              answerDecodedRange(
                cb,
                updateColdRecord(
                  view([late], "Older outbox projection"),
                  (record) => ({
                    ...record,
                    blocksVersion: 1,
                  }),
                ),
                replacement(),
              );
              expect(read()[0].delivery).toEqual(first.delivery);
              evict();
            }
            answerDecodedRange(cb, old, original);
            expect({ block: read()[0], proof: measure().proof }).toMatchObject({
              block: {
                settlement: reconciled.settlement,
                outcome: "answered",
                delivery,
              },
              proof: true,
            });
          },
        );
      },
    );

    it.each([false, true])(
      "withholds a singleton after range-only duplicate evidence has no unique exact authority (shared settlement=%s)",
      (sharedSettlement) => {
        const first: InterviewBlock = {
          ...waitingInterview,
          questions: [
            {
              ...waitingInterview.questions[0],
              header: "First current opening",
            },
          ],
          timestamp: 6,
        };
        const second: InterviewBlock = { ...waitingInterview, timestamp: 7 };
        const complete = sharedSettlement
          ? [first, second].map((opening) =>
              settledInterviewBlock(opening, pendingDelivery),
            )
          : [first, second];
        withInterviewRangeReplies(
          [waitingInterview],
          false,
          ({ view, original, replacement, cb, read, evict, old, measure }) => {
            answerDecodedRange(
              cb,
              view(complete, "Both same-ID interview blocks"),
              replacement(),
            );
            expect(read()).toEqual(complete);
            evict();
            answerDecodedRange(cb, old, original);
            expect(read()).toEqual([waitingInterview]);
            expect(measure().proof).toBe(false);
          },
        );
      },
    );

    it.each([false, true])(
      "requires distinguishable delivery across an intermediate duplicate group (same settlement=%s)",
      (sharedSettlement) => {
        const first: InterviewBlock = {
          ...waitingInterview,
          questions: [
            { ...waitingInterview.questions[0], header: "First opening" },
          ],
        };
        const second: InterviewBlock = { ...waitingInterview, timestamp: 7 };
        const prior = settledInterviewBlock(first, pendingDelivery);
        const latest = settledInterviewBlock(prior, {
          ...pendingDelivery,
          delivery: deliveredAnswer,
          timestamp: 9,
        });
        withInterviewRangeReplies(
          sharedSettlement ? [prior] : [prior, second],
          false,
          ({
            view,
            original,
            replacement,
            cb,
            read,
            evict,
            old,
            measure,
            window: currentWindow,
          }) => {
            const middle = replacement();
            const current = replacement();
            answerDecodedRange(
              cb,
              view([latest, second], "Delivered"),
              current,
            );
            expect(read()).toEqual([latest, second]);
            evict();
            const intermediate = sharedSettlement
              ? [prior, settledInterviewBlock(second, pendingDelivery)]
              : [first, second];
            answerDecodedRange(
              cb,
              view(intermediate, "Older complete group"),
              middle,
            );
            expect(read()).toEqual(intermediate);
            const key = old.entries[1].rowId;
            const window = currentWindow();
            if (!sharedSettlement)
              expect(
                currentWindowCanProveRow(window, window, {
                  key,
                  ordinal: 1,
                  model: { id: key },
                }),
              ).toBe(false);
            evict();
            answerDecodedRange(cb, old, original);
            expect({ blocks: read(), proof: measure().proof }).toMatchObject({
              blocks: sharedSettlement ? [prior] : [latest, second],
              proof: !sharedSettlement,
            });
          },
        );
      },
    );

    function updateColdRecord(
      source: PublishedTranscript,
      write: (
        record: Extract<OpenMessage, { role: "assistant" }>,
      ) => OpenMessage,
    ): PublishedTranscript {
      return transcriptWithEvents(
        [...source.lookup.messagesById.values()].map((record) =>
          record.role === "assistant" &&
          record.messageId === "review-interview-record"
            ? write(record)
            : record,
        ),
        null,
        [...source.lookup.eventsById.values()],
      );
    }

    it.each([
      { evicted: false, outcome: "answered" },
      { evicted: true, outcome: "answered" },
      { evicted: true, outcome: "skipped" },
    ] as const)(
      "does not prove a lower-version copy before the host opened the GUI $outcome (evicted=$evicted)",
      ({ evicted, outcome }) => {
        withInterviewRangeReplies(
          [],
          false,
          ({
            original,
            replacement,
            cb,
            read,
            evict,
            old,
            measure,
            passiveProof,
            requests,
          }) => {
            const obsolete = updateColdRecord(old, (record) => ({
              ...record,
              blocksVersion: 1,
            }));
            const fresh = updateColdRecord(obsolete, (record) => {
              const opened = accumulateTurnContent(
                { blocks: record.blocks, blocksVersion: 1 },
                {
                  type: "interview.requested",
                  blockId: waitingInterview.blockId,
                  questions: waitingInterview.questions,
                  toolName: "AskUserQuestion",
                  timestamp: 5,
                },
              );
              const interview = opened.blocks.find(
                (block) => block.type === "interview",
              );
              if (interview === undefined)
                throw new Error("Expected runtime opening");
              const settled = settledInterviewBlock(interview, {
                ...pendingDelivery,
                outcome,
                reason: outcome === "skipped" ? "Keep the defaults" : null,
                draftAnswers:
                  outcome === "skipped" ? pendingDelivery.answers : [],
                delivery: outcome === "answered" ? deliveredAnswer : null,
              });
              return {
                ...record,
                blocksVersion: opened.blocksVersion + 1,
                blocks: opened.blocks.map((block) =>
                  block === interview ? settled : block,
                ),
              };
            });
            expect(
              answerDecodedRange(cb, fresh, replacement()).incompleteRowIds,
            ).toEqual([]);
            expect(read()).toMatchObject([
              { outcome, settlement: { source: "gui" } },
            ]);
            if (evicted) evict();
            expect(
              answerDecodedRange(cb, obsolete, original).incompleteRowIds,
            ).toEqual([]);
            if (!evicted) {
              expect(read()).toMatchObject([
                { outcome, settlement: { source: "gui" } },
              ]);
              expect(measure().proof).toBe(true);
              return;
            }
            expect(measure().proof).toBe(false);
            const count = requests.length;
            passiveProof();
            expect(requests).toHaveLength(count + 1);
            const current = requests[count];
            expect(current).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
            answerDecodedRange(cb, fresh, current);
            expect(read()).toMatchObject([
              {
                outcome,
                settlement: { source: "gui" },
                ...(outcome === "answered"
                  ? {
                      answers: pendingDelivery.answers,
                      delivery: deliveredAnswer,
                    }
                  : {
                      draftAnswers: pendingDelivery.answers,
                      error: "Keep the defaults",
                    }),
              },
            ]);
            expect(measure().proof).toBe(true);
          },
        );
      },
    );

    it.each([
      { wireVersion: undefined, retained: true },
      { wireVersion: 2, retained: true },
      { wireVersion: 3, retained: false },
    ])(
      "uses the complete held record for an incomparable or equal reused-ID reply (version=$wireVersion)",
      ({ wireVersion, retained }) => {
        const first = settledInterviewBlock(waitingInterview, pendingDelivery);
        const second: InterviewBlock = {
          ...waitingInterview,
          questions: [
            { ...waitingInterview.questions[0], header: "Other opening" },
          ],
        };
        const complete: readonly InterviewBlock[] = [first, second];
        const image = {
          source: "figure.png",
          canonicalSource: "figure.png",
          state: "resolved" as const,
          attachmentHash: "a".repeat(64),
          mediaType: "image/png" as const,
          width: 10,
          height: 10,
        };
        const delivered = settledInterviewBlock(first, {
          ...pendingDelivery,
          delivery: deliveredAnswer,
          timestamp: 9,
        });
        withInterviewRangeReplies(
          [first],
          false,
          ({
            view,
            original,
            replacement,
            cb,
            read,
            siblingText,
            imageState,
            measure,
          }) => {
            const current = updateColdRecord(
              view(complete, "Complete held sibling"),
              (record) => ({
                ...record,
                blocksVersion: 2,
                imageResolutions: [image],
              }),
            );
            const wire = updateColdRecord(
              view([delivered], "Text on singleton wire"),
              (record) => ({
                ...record,
                ...(wireVersion === undefined
                  ? {}
                  : { blocksVersion: wireVersion }),
                imageResolutions: [
                  {
                    ...image,
                    state: "consent-required",
                    attachmentHash: null,
                    mediaType: null,
                  },
                ],
              }),
            );
            expect(
              answerDecodedRange(cb, current, replacement()).incompleteRowIds,
            ).toEqual([]);
            expect(read()).toEqual(complete);
            expect(
              answerDecodedRange(cb, wire, original).incompleteRowIds,
            ).toEqual([]);
            expect(read()).toEqual(
              retained ? [delivered, second] : [delivered],
            );
            expect(siblingText()).toMatchObject({
              text: retained
                ? "Complete held sibling"
                : "Text on singleton wire",
            });
            expect(imageState()).toBe(
              retained ? "resolved" : "consent-required",
            );
            expect(measure().proof).toBe(!retained);
          },
        );
      },
    );

    it("coalesces repeated same-ID interview requests through the production accumulator", () => {
      const request = {
        type: "interview.requested" as const,
        blockId: waitingInterview.blockId,
        toolName: "AskUserQuestion",
        timestamp: 5,
        questions: waitingInterview.questions,
      };
      const first = accumulateTurnContent(
        { blocks: [], blocksVersion: 0 },
        request,
      );
      const questions = [
        { ...request.questions[0], header: "Edited in place" },
      ];
      const second = accumulateTurnContent(first, {
        ...request,
        timestamp: 6,
        questions,
      });
      expect(second.blocks).toMatchObject([
        { type: "interview", questions, status: "streaming" },
      ]);
      const settled = accumulateTurnContent(second, {
        type: "interview.resolved",
        blockId: request.blockId,
        timestamp: 7,
        answers: pendingDelivery.answers,
      });
      expect(
        accumulateTurnContent(settled, { ...request, timestamp: 8 }).blocks,
      ).toEqual(settled.blocks);
      expect(settled.blocks).toMatchObject([
        { type: "interview", questions, outcome: "answered" },
      ]);
    });
  });
});
