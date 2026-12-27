import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { describe, expect, it, vi } from "vitest";
import { BUDGET_PLANE_IDS } from "@traycer-clients/shared/replica-runtime";
import { renderHook } from "@testing-library/react";
import type { ChatLoadRangeRequest } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { buildRowSkeleton } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import {
  buildTranscriptRecordLookup,
  sliceTranscriptRange,
  sliceTranscriptTail,
  TRANSCRIPT_TAIL_MAX_BYTES,
} from "@traycer/protocol/persistence/chat-transcript/read-range";
import { HYDRATION_REQUEST_TIMEOUT_MS } from "@/stores/chats/chat-session-store";
import {
  isTailHydrated,
  planTranscriptHydration,
  TRANSCRIPT_WINDOW_MAX_BYTES,
} from "@/stores/chats/transcript-window";
import {
  currentFollowIndexGapCanBeOmitted,
  currentFollowOmittedOrdinals,
  currentWindowCanProveRow,
} from "@/components/chat/chat-follow-window-proof";
import { getProcessMemoryRuntime } from "@/stores/replica-memory/process-memory-accountant";
import {
  transcriptListRows,
  transcriptRowsForView,
  visibleOrdinalRange,
} from "@/stores/chats/transcript-list-rows";
import { renderedTailIsCurrent } from "@/components/chat/chat-rendered-tail-proof";
import {
  courierHidesUnloadedRow,
  projectCourierTranscript,
} from "@/components/courier/courier-transcript-projection";
import {
  useRenderedMessages,
  type RenderedMessagesDisplayContext,
} from "@/stores/chats/rendered-messages";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import {
  EPIC_ID,
  CHAT_ID,
  userMessage,
  assistantMessage,
  type AssistantBlocks,
  createWindowedHarness,
  windowedSnapshot,
} from "./windowed-session-fixtures";

describe("passive follow repair for hidden bot rows", () => {
  it.each([
    "budget",
    "superseded",
    "control",
    "late",
    "displaced",
    "expired-superseded",
    "superseded-expired",
    "displaced-then-superseded",
  ] as const)("settles a hidden proof read (%s)", (scenario) => {
    const harness = createWindowedHarness();
    const node = document.createElement("div");
    const child = document.createElement("div");
    node.append(child);
    document.body.append(node);
    const box = new DOMRect(0, 0, 100, 100);
    vi.spyOn(child, "getBoundingClientRect").mockReturnValue(box);
    const callbacks = harness.callbacks();
    const store = harness.handle.store;
    const reader = userMessage("only-drawn-reader", 1);
    const base = assistantMessage("large-shared-record", 2);
    if (base.role !== "assistant") throw new Error("Expected assistant record");
    const exceedsBudget =
      scenario === "budget" || scenario === "late" || scenario === "displaced";
    const blockSize = exceedsBudget
      ? TRANSCRIPT_WINDOW_MAX_BYTES + 1
      : TRANSCRIPT_TAIL_MAX_BYTES + 1;
    const hiddenUsers: OpenMessage[] = [];
    const blocks: AssistantBlocks[number][] = [];
    for (let index = 0; index < 12; index += 1) {
      const user = userMessage(`agent-steered-${index}`, 2 * index + 3);
      if (user.role !== "user") throw new Error("Expected user record");
      hiddenUsers.push({
        ...user,
        sender: base.sender,
        message: {
          kind: "agent",
          content: { type: "text", text: "Internal steer" },
          fromAgentId: "agent-2",
          senderTitle: null,
          senderHarnessId: null,
          reply: { expectsReply: false },
        },
      });
      blocks.push({
        type: "text",
        blockId: `invisible-prose-${index}`,
        timestamp: 2 * index + 2,
        status: "completed",
        text: index === 0 ? "x".repeat(blockSize) : "Internal prose",
        providerNotice: null,
      });
      blocks.push({
        type: "steer",
        blockId: `invisible-steer-${index}`,
        timestamp: 2 * index + 3,
        status: "completed",
        queueItemId: `queue-${index}`,
        messageId: user.messageId,
        content: { type: "doc" },
        mode: "safe_point",
        sender: base.sender,
      });
    }
    const assistant: OpenMessage = { ...base, startedAt: null, blocks };
    const input = {
      chatId: CHAT_ID,
      activeTurnId: null,
      messages: [reader, assistant, ...hiddenUsers],
      events: [],
    };
    const entries = buildRowSkeleton(input, () => "", null);
    let projected = projectTranscriptRows(input);
    let lookup = buildTranscriptRecordLookup(input.messages, []);
    const tail = sliceTranscriptTail(
      projected,
      lookup,
      TRANSCRIPT_TAIL_MAX_BYTES,
      null,
    );
    const first = entries[1];
    expect(entries.length).toBe(25);
    expect(courierHidesUnloadedRow(first)).toBe(false);
    expect(courierHidesUnloadedRow(entries.at(-1) ?? null)).toBe(true);
    expect(projected[1].context).toEqual({ legacyRowAnchorAt: 1 });
    expect(tail.rowIds).toEqual([]);
    const display: RenderedMessagesDisplayContext = {
      resolveUserSenderLabel: () => "You",
      resolveUserSenderAvatarUrl: () => null,
      resolveAgentSenderDisplay: () => ({
        senderLabel: "Bot",
        providerLabel: "",
        modelLabel: null,
      }),
      resolveAgentReasoningLabel: () => null,
      resolveAgentServiceTierLabel: () => null,
      contentBlocksPreview: () => "",
    };
    const latest = (): ChatLoadRangeRequest => {
      const request = harness.rangeRequests.at(-1);
      if (request === undefined) throw new Error("Expected request");
      return request;
    };
    const deliver = (request: ChatLoadRangeRequest): void => {
      const reply = sliceTranscriptRange(projected, lookup, request, null);
      expect(reply.incompleteRowIds).toEqual([]);
      callbacks.onRange({
        kind: "range",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        range: {
          ...reply,
          requestId: request.requestId,
          epoch: request.epoch,
          rowIds: [...reply.rowIds],
          messages: [...reply.messages],
          events: [...reply.events],
          incompleteRowIds: [...reply.incompleteRowIds],
        },
      });
    };
    const modelInput = () => {
      const state = store.getState();
      return {
        messages: state.messages,
        events: state.events,
        rowContext: state.transcriptRowContext,
        pendingUserMessages: [],
        withdrawnMessageId: null,
        liveAssistantMessage: null,
        activeTurn: null,
        runStatus: "idle" as const,
        setupCardWindows: [],
        epicId: EPIC_ID,
        ownerId: CHAT_ID,
        ownerKind: "chat" as const,
        viewTabId: "test",
      };
    };
    try {
      const opening = windowedSnapshot({
        epoch: 1,
        rowCount: entries.length,
        tailFromOrdinal: tail.fromOrdinal,
        tailMessages: [],
        accumulatedFileChangeCount: 0,
      });
      callbacks.onWindowedSnapshot({
        ...opening,
        snapshot: {
          ...opening.snapshot,
          tail: {
            ...tail,
            rowIds: [],
            messages: [],
            events: [],
            incompleteRowIds: [],
          },
        },
      });
      callbacks.onSkeletonChunk({
        kind: "skeletonChunk",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 1,
          fromOrdinal: 0,
          entries: [...entries],
          isFinal: true,
        },
      });
      store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 0, toOrdinal: 1 });
      for (let frame = 0; frame < 6; frame += 1) {
        const window = store.getState().transcriptWindow;
        if (
          isTailHydrated(window) &&
          window.records.messages.has(reader.messageId)
        )
          break;
        deliver(latest());
      }
      const initial = store.getState().transcriptWindow;
      expect(isTailHydrated(initial)).toBe(true);
      expect(initial.records.messages.has(assistant.messageId)).toBe(true);
      expect(
        initial.spans.some(({ rowIds }) => rowIds.includes(first.rowId)),
      ).toBe(false);
      expect(
        planTranscriptHydration(initial, { fromOrdinal: 0, toOrdinal: 1 }, []),
      ).toBeNull();
      const initialRequests = harness.rangeRequests.length;
      const proofRequests = () =>
        harness.rangeRequests
          .slice(initialRequests)
          .filter(({ fromOrdinal }) => fromOrdinal >= 1 && fromOrdinal <= 3)
          .map(({ fromOrdinal, toOrdinal }) => [fromOrdinal, toOrdinal]);
      const model = renderHook(
        ({ input }) => useRenderedMessages(input, display),
        {
          initialProps: { input: modelInput() },
        },
      );
      try {
        const prove = () => {
          model.rerender({ input: modelInput() });
          const { transcriptWindow: window, requestPassiveFollowBodyProof } =
            store.getState();
          const messages = model.result.current;
          const drawn = projectCourierTranscript({
            exchangePeers: NO_EXCHANGE_PEERS,
            messages,
            judgingApprovalIds: new Set(),
          });
          const drawnIds = new Set(drawn.map(({ id }) => id));
          const withheldRowIds = new Set(
            messages.filter(({ id }) => !drawnIds.has(id)).map(({ id }) => id),
          );
          expect(withheldRowIds.has(first.rowId)).toBe(true);
          // With a hydrated tail and no greeting or history cut, the production
          // view keeps every undecided placeholder and masks withheld models.
          const rows = transcriptRowsForView(
            transcriptListRows({
              window,
              rendered: drawn,
              splitLongTurns: false,
              oldHistory: null,
            }),
            { withheldRowIds, hidesUnloadedRow: courierHidesUnloadedRow },
          );
          expect(rows.map(({ key }) => key)).toEqual([reader.messageId]);
          expect(visibleOrdinalRange(rows, 0, rows.length)).toEqual({
            fromOrdinal: 0,
            toOrdinal: 1,
          });
          return renderedTailIsCurrent(
            {
              getScrollableNode: () => node,
              getState: () => ({
                data: rows,
                indexByKey: () => 0,
                keyAtIndex: (index) => rows[index].key,
                elementAtIndex: () => child,
                sizeAtIndex: () => 100,
              }),
            },
            rows,
            reader.messageId,
            {
              indexedRowCount: window.rowCount,
              omittedOrdinals: currentFollowOmittedOrdinals(
                window,
                withheldRowIds,
              ),
              isIndexedGapOmitted: (ordinal) =>
                currentFollowIndexGapCanBeOmitted(
                  window,
                  ordinal,
                  courierHidesUnloadedRow,
                  (fromOrdinal) =>
                    requestPassiveFollowBodyProof(
                      fromOrdinal,
                      reader.messageId,
                    ),
                ),
              isCurrent: (row) =>
                row.kind === "hydrated" &&
                currentWindowCanProveRow(window, window, {
                  ...row,
                  hidesIndexedRow: courierHidesUnloadedRow,
                }),
            },
          );
        };
        const deliverDisplacedRead = (): void => {
          const passive = latest();
          expect(proofRequests()).toEqual([[1, 1]]);
          expect(
            initial.spans.some((span) =>
              span.rowIds.includes(entries[2].rowId),
            ),
          ).toBe(false);
          store.getState().requestFindReadOrdinal(2);
          const ordinary = latest();
          expect(proofRequests()).toEqual([
            [1, 1],
            [2, 2],
          ]);
          deliver(passive);
          expect(proofRequests()).toEqual([
            [1, 1],
            [2, 2],
          ]);
          deliver(ordinary);
          expect(
            store
              .getState()
              .transcriptWindow.spans.some((span) =>
                span.rowIds.includes(entries[2].rowId),
              ),
          ).toBe(true);
          expect(
            store
              .getState()
              .transcriptWindow.spans.some((span) =>
                span.rowIds.includes(first.rowId),
              ),
          ).toBe(false);
          expect(proofRequests()).toEqual([
            [1, 1],
            [2, 2],
          ]);
        };
        const displacedFirst = scenario === "displaced-then-superseded";
        const hiddenReads = () =>
          proofRequests().filter(([from]) => from === 1);
        const deliverSupersededRead = (): void => {
          const obsolete = latest();
          if (displacedFirst) {
            store.getState().reportVisibleTranscriptRange(null);
            store.getState().requestFindReadOrdinal(2);
            expect(latest()).toMatchObject({ fromOrdinal: 2, toOrdinal: 2 });
            expect(latest().requestId).not.toBe(obsolete.requestId);
            store.getState().requestFindReadOrdinal(null);
          }
          const oldProjected = projected;
          const oldLookup = lookup;
          const deliverObsolete = () => {
            const currentProjected = projected;
            const currentLookup = lookup;
            projected = oldProjected;
            lookup = oldLookup;
            deliver(obsolete);
            projected = currentProjected;
            lookup = currentLookup;
          };
          const changed = {
            ...assistant,
            blocks: blocks.map((block, index) =>
              index === 0 && block.type === "text"
                ? { ...block, text: block.text + "updated" }
                : block,
            ),
          };
          const next = {
            ...input,
            messages: [reader, changed, ...hiddenUsers],
          };
          const freshEntry = buildRowSkeleton(next, () => "", null)[1];
          expect(freshEntry.bodyDigest).not.toBe(first.bodyDigest);
          callbacks.onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            rowCount: entries.length,
            indexRevision: 1,
            changes: [
              {
                type: "updated",
                entries: [{ ordinal: 1, entry: freshEntry }],
              },
            ],
          });
          // Main invalidates the mounted tail when it shares the changed
          // record. Answer ordinary reads with the current body, while the
          // original passive response still carries its old body.
          projected = projectTranscriptRows(next);
          lookup = buildTranscriptRecordLookup(next.messages, []);
          if (displacedFirst) {
            expect(latest()).toMatchObject({
              fromOrdinal: 5,
              toOrdinal: entries.length - 1,
            });
            expect(hiddenReads()).toEqual([[1, 1]]);
          }
          const served = new Set<string>();
          for (let count = 0; count < 4; count += 1) {
            const request = latest();
            if (
              request.requestId === obsolete.requestId ||
              request.fromOrdinal === 1 ||
              served.has(request.requestId)
            )
              break;
            served.add(request.requestId);
            deliver(request);
          }
          if (expiresLast) {
            expect(isTailHydrated(store.getState().transcriptWindow)).toBe(
              true,
            );
            vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
            // The original response and a new proof check are not needed to
            // wake the displaced, superseded demand.
            expect(hiddenReads()).toEqual([
              [1, 1],
              [1, 1],
            ]);
          }
          const before = store.getState().transcriptWindow;
          deliverObsolete();
          expect(store.getState().transcriptWindow).toBe(before);
          expect(hiddenReads()).toEqual([
            [1, 1],
            [1, 1],
          ]);
          const retry = harness.rangeRequests.findLast(
            ({ fromOrdinal, toOrdinal }) =>
              fromOrdinal === 1 && toOrdinal === 1,
          );
          if (retry === undefined) throw new Error("Expected replacement read");
          expect(retry.requestId).not.toBe(obsolete.requestId);
          deliverObsolete();
          expect(hiddenReads()).toHaveLength(2);
        };
        const expiresFirst =
          scenario === "late" || scenario === "expired-superseded";
        const expiresLast = scenario === "superseded-expired" || displacedFirst;
        const usesTimer = expiresFirst || expiresLast;
        if (usesTimer) vi.useFakeTimers();
        const verifyProofReplies = (): void => {
          expect(prove()).toBe(false);
          if (expiresFirst) {
            vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
            expect(proofRequests()).toEqual([[1, 1]]);
          }
          if (scenario === "late") {
            expect(prove()).toBe(false);
            expect(proofRequests()).toEqual([[1, 1]]);
          }
          if (scenario === "displaced") {
            deliverDisplacedRead();
            return;
          }
          if (
            scenario === "superseded" ||
            scenario === "expired-superseded" ||
            expiresLast
          )
            deliverSupersededRead();
          if (!exceedsBudget) {
            expect(latest()).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
            deliver(latest());
            expect(
              store
                .getState()
                .transcriptWindow.spans.some(({ rowIds }) =>
                  rowIds.includes(first.rowId),
                ),
            ).toBe(true);
            expect(prove()).toBe(false);
            expect(proofRequests().slice(-2)).toEqual([
              [1, 1],
              [3, 3],
            ]);
            deliver(latest());
            const expectedHiddenReads = scenario === "control" ? 2 : 3;
            const findReads = displacedFirst ? 1 : 0;
            expect(proofRequests()).toHaveLength(
              expectedHiddenReads + findReads,
            );
            if (displacedFirst) {
              // Returning to the viewport repairs ordinary rows that were
              // left cold when the Find wait was released. The passive
              // replacement and the next hidden read have already arrived.
              store.getState().reportVisibleTranscriptRange({
                fromOrdinal: 0,
                toOrdinal: 3,
              });
              const served = new Set<string>();
              for (let count = 0; count < 2; count += 1) {
                const request = latest();
                if (
                  request.fromOrdinal === 1 ||
                  request.fromOrdinal === 3 ||
                  served.has(request.requestId)
                )
                  break;
                served.add(request.requestId);
                deliver(request);
              }
            }
            expect(prove()).toBe(true);
            if (displacedFirst) {
              vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
              expect(prove()).toBe(true);
              expect(hiddenReads()).toHaveLength(2);
            }
            return;
          }
          const before = store.getState().transcriptWindow;
          deliver(latest());
          const after = store.getState().transcriptWindow;
          expect(after.records.messages.has(assistant.messageId)).toBe(true);
          expect(after.spans.map(({ rowIds }) => rowIds)).toEqual(
            before.spans.map(({ rowIds }) => rowIds),
          );
          expect(after.spans).not.toBe(before.spans);
          expect(prove()).toBe(false);
          expect(proofRequests()).toEqual([[1, 1]]);
        };
        verifyProofReplies();
      } finally {
        model.unmount();
        vi.useRealTimers();
      }
    } finally {
      node.remove();
      harness.handle.dispose();
    }
  });
  it.each(["one gap fits", "both gaps fit", "eviction after proof"])(
    "limits passive Courier reads to one measured proof attempt (%s)",
    (scenario) => {
      const bothFit = scenario !== "one gap fits";
      const harness = createWindowedHarness();
      const store = harness.handle.store;
      const callbacks = harness.callbacks();
      const reader = userMessage("cycle-reader", 1);
      const makeTurn = (id: string, at: number) => {
        const assistant = assistantMessage(`cycle-${id}`, at);
        const steer = userMessage(`steer-${id}`, at + 1);
        if (assistant.role !== "assistant" || steer.role !== "user")
          throw new Error("Expected an assistant and a steer record");
        const recordedUser: OpenMessage = {
          ...steer,
          sender: assistant.sender,
          message: {
            kind: "agent",
            content: { type: "text", text: "Internal steer" },
            fromAgentId: "agent-2",
            senderTitle: null,
            senderHarnessId: null,
            reply: { expectsReply: false },
          },
        };
        const recordedAssistant: OpenMessage = {
          ...assistant,
          turnId: id,
          startedAt: null,
          blocks: [
            {
              type: "text",
              blockId: `prose-${id}`,
              timestamp: at,
              status: "completed",
              text: "x".repeat(2 * 1024 * 1024),
              providerNotice: null,
            },
            {
              type: "steer",
              blockId: `steer-${id}`,
              timestamp: at + 1,
              status: "completed",
              queueItemId: `queue-${id}`,
              messageId: steer.messageId,
              content: { type: "doc" },
              mode: "safe_point",
              sender: assistant.sender,
            },
          ],
        };
        return [recordedAssistant, recordedUser];
      };
      const a = makeTurn("cycle-a", 2);
      const b = makeTurn("cycle-b", 10);
      const hiddenTail = {
        ...b[1],
        messageId: "hidden-cycle-tail",
        timestamp: 20,
      };
      const messages = [reader, ...a, ...b, hiddenTail];
      const publication = {
        chatId: CHAT_ID,
        activeTurnId: null,
        messages,
        events: [],
      };
      const rows = projectTranscriptRows(publication);
      const entries = buildRowSkeleton(publication, () => "", null);
      const lookup = buildTranscriptRecordLookup(messages, []);
      const first = entries[1],
        second = entries[3];
      const node = document.createElement("div");
      const child = document.createElement("div");
      document.body.append(node);
      node.append(child);
      Object.defineProperty(node, "clientHeight", {
        value: 100,
        configurable: true,
      });
      child.getBoundingClientRect = () =>
        DOMRect.fromRect({ x: 0, y: 0, width: 400, height: 100 });
      node.getBoundingClientRect = () => child.getBoundingClientRect();
      const runtime = getProcessMemoryRuntime();
      const pressureId = "cold-review-other-chat";
      const planeId = BUDGET_PLANE_IDS.chatWindows;
      const releases: (() => void)[] = [];
      const latest = () => {
        const request = harness.rangeRequests.at(-1);
        if (request === undefined) throw new Error("Expected a range request");
        return request;
      };
      const deliver = (request: ChatLoadRangeRequest) => {
        const reply = sliceTranscriptRange(rows, lookup, request, null);
        expect(reply.incompleteRowIds).toEqual([]);
        callbacks.onRange({
          kind: "range",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          range: {
            ...reply,
            requestId: request.requestId,
            epoch: request.epoch,
            rowIds: [...reply.rowIds],
            messages: [...reply.messages],
            events: [...reply.events],
            incompleteRowIds: [...reply.incompleteRowIds],
          },
        });
      };
      const display: RenderedMessagesDisplayContext = {
        resolveUserSenderLabel: () => "You",
        resolveUserSenderAvatarUrl: () => null,
        resolveAgentSenderDisplay: () => ({
          senderLabel: "Bot",
          providerLabel: "",
          modelLabel: null,
        }),
        resolveAgentReasoningLabel: () => null,
        resolveAgentServiceTierLabel: () => null,
        contentBlocksPreview: () => "",
      };
      const modelInput = () => {
        const state = store.getState();
        return {
          messages: state.messages,
          events: state.events,
          rowContext: state.transcriptRowContext,
          pendingUserMessages: [],
          withdrawnMessageId: null,
          liveAssistantMessage: null,
          activeTurn: null,
          runStatus: "idle" as const,
          setupCardWindows: [],
          epicId: EPIC_ID,
          ownerId: CHAT_ID,
          ownerKind: "chat" as const,
          viewTabId: "cycle",
        };
      };
      try {
        expect(entries.map(({ role }) => role)).toEqual([
          "user",
          "assistant",
          "user",
          "assistant",
          "user",
          "user",
        ]);
        expect(courierHidesUnloadedRow(entries[2])).toBe(true);
        expect(courierHidesUnloadedRow(entries[4])).toBe(true);
        const tail = sliceTranscriptTail(
          rows,
          lookup,
          TRANSCRIPT_TAIL_MAX_BYTES,
          null,
        );
        expect(tail.rowIds).toEqual([hiddenTail.messageId]);
        const opening = windowedSnapshot({
          epoch: 1,
          rowCount: entries.length,
          tailFromOrdinal: tail.fromOrdinal,
          tailMessages: tail.messages,
          accumulatedFileChangeCount: 0,
        });
        callbacks.onWindowedSnapshot({
          ...opening,
          snapshot: {
            ...opening.snapshot,
            tail: {
              ...tail,
              rowIds: [...tail.rowIds],
              messages: [...tail.messages],
              events: [...tail.events],
              incompleteRowIds: [...tail.incompleteRowIds],
            },
          },
        });
        callbacks.onSkeletonChunk({
          kind: "skeletonChunk",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          chunk: {
            epoch: 1,
            fromOrdinal: 0,
            entries: [...entries],
            isFinal: true,
          },
        });
        store
          .getState()
          .reportVisibleTranscriptRange({ fromOrdinal: 0, toOrdinal: 1 });
        releases.push(store.getState().holdTranscriptOrdinal(2));
        releases.push(store.getState().holdTranscriptOrdinal(4));
        for (let frame = 0; frame < 12; frame += 1) {
          const window = store.getState().transcriptWindow;
          if (
            isTailHydrated(window) &&
            window.records.messages.has(reader.messageId) &&
            window.spans.some((span) =>
              span.rowIds.includes(entries[2].rowId),
            ) &&
            window.spans.some((span) => span.rowIds.includes(entries[4].rowId))
          )
            break;
          deliver(latest());
        }
        // The visible reader request can be displaced by the two held rows.
        // Main resumes that existing wait instead of sending it a second time.
        if (
          !store
            .getState()
            .transcriptWindow.spans.some((span) =>
              span.rowIds.includes(reader.messageId),
            )
        ) {
          const readerRequest = harness.rangeRequests.find(
            (request) => request.fromOrdinal === 0 && request.toOrdinal === 0,
          );
          if (readerRequest === undefined)
            throw new Error("Missing visible reader request");
          deliver(readerRequest);
        }
        const initial = store.getState().transcriptWindow;
        expect(initial.spans.map(({ fromOrdinal }) => fromOrdinal)).toEqual([
          0, 2, 4, 5,
        ]);
        const plane = runtime.accountant
          .snapshot()
          .planes.find((entry) => entry.planeId === planeId);
        if (!plane) throw new Error("Expected chat-window budget");
        const contextBytes = (ordinal: number) =>
          new TextEncoder().encode(
            JSON.stringify({ [entries[ordinal].rowId]: rows[ordinal].context }),
          ).length;
        const contexts = [contextBytes(1), contextBytes(3)];
        const headroom = bothFit
          ? contexts[0] + contexts[1]
          : Math.max(...contexts);
        runtime.accountant.settle(
          planeId,
          pressureId,
          plane.softLimitBytes - plane.settledBytes - headroom,
        );
        const count = harness.rangeRequests.length;
        const targets = () =>
          harness.rangeRequests
            .slice(count)
            .map(({ fromOrdinal }) => fromOrdinal);
        const model = renderHook(
          ({ input }) => useRenderedMessages(input, display),
          {
            initialProps: { input: modelInput() },
          },
        );
        try {
          const prove = () => {
            model.rerender({ input: modelInput() });
            const { transcriptWindow: window, requestPassiveFollowBodyProof } =
              store.getState();
            const rendered = model.result.current;
            const visible = projectCourierTranscript({
              exchangePeers: NO_EXCHANGE_PEERS,
              messages: rendered,
              judgingApprovalIds: new Set(),
            });
            const drawn = new Set(visible.map(({ id }) => id));
            const withheldRowIds = new Set(
              rendered.filter(({ id }) => !drawn.has(id)).map(({ id }) => id),
            );
            expect(
              withheldRowIds.has(first.rowId) &&
                withheldRowIds.has(second.rowId),
            ).toBe(true);
            const listRows = transcriptRowsForView(
              transcriptListRows({
                window,
                rendered: visible,
                splitLongTurns: false,
                oldHistory: null,
              }),
              { withheldRowIds, hidesUnloadedRow: courierHidesUnloadedRow },
            );
            expect(listRows.map(({ key }) => key)).toEqual([reader.messageId]);
            return renderedTailIsCurrent(
              {
                getScrollableNode: () => node,
                getState: () => ({
                  data: listRows,
                  indexByKey: () => 0,
                  keyAtIndex: (index) => listRows[index].key,
                  elementAtIndex: () => child,
                  sizeAtIndex: () => 100,
                }),
              },
              listRows,
              reader.messageId,
              {
                indexedRowCount: window.rowCount,
                onProven: () =>
                  store
                    .getState()
                    .completePassiveFollowBodyProof(reader.messageId),
                omittedOrdinals: currentFollowOmittedOrdinals(
                  window,
                  withheldRowIds,
                ),
                isIndexedGapOmitted: (ordinal) =>
                  currentFollowIndexGapCanBeOmitted(
                    window,
                    ordinal,
                    courierHidesUnloadedRow,
                    (fromOrdinal) =>
                      requestPassiveFollowBodyProof(
                        fromOrdinal,
                        reader.messageId,
                      ),
                  ),
                isCurrent: (row) =>
                  row.kind === "hydrated" &&
                  currentWindowCanProveRow(window, window, {
                    ...row,
                    hidesIndexedRow: courierHidesUnloadedRow,
                  }),
              },
            );
          };
          const currentWindow = () => store.getState().transcriptWindow;
          const fresh = (ordinal: number) =>
            currentWindow().spans.some(
              (span) =>
                span.rowIds[ordinal - span.fromOrdinal] ===
                entries[ordinal].rowId,
            );
          expect(prove()).toBe(false);
          expect(targets()).toEqual([1]);
          deliver(latest());
          expect([fresh(1), fresh(3)]).toEqual([true, false]);
          expect(prove()).toBe(false);
          expect(targets()).toEqual([1, 3]);
          deliver(latest());
          expect([fresh(1), fresh(3)]).toEqual([bothFit, true]);
          expect(currentWindow().skeleton).toBe(initial.skeleton);
          expect(
            planTranscriptHydration(
              currentWindow(),
              { fromOrdinal: 0, toOrdinal: 1 },
              [2, 4],
            ),
          ).toBeNull();
          expect(prove()).toBe(bothFit);
          if (!bothFit && targets().length > 2) {
            deliver(latest());
            expect([fresh(1), fresh(3)]).toEqual([true, false]);
            expect(prove()).toBe(false);
          }
          expect(targets()).toEqual([1, 3]);

          if (scenario === "eviction after proof") {
            runtime.accountant.settle(
              planeId,
              pressureId,
              plane.softLimitBytes - plane.settledBytes - Math.max(...contexts),
            );
            runtime.accountant.reconcile(planeId);
            const evicted = fresh(1) ? 3 : 1;
            expect([fresh(1), fresh(3)].filter(Boolean)).toHaveLength(1);
            expect(currentWindow().skeleton).toBe(initial.skeleton);
            expect(currentWindow().indexRevision).toBe(initial.indexRevision);
            runtime.accountant.release(planeId, pressureId);
            expect(
              planTranscriptHydration(
                currentWindow(),
                { fromOrdinal: 0, toOrdinal: 1 },
                [2, 4],
              ),
            ).toBeNull();
            expect(prove()).toBe(false);
            expect(targets()).toEqual([1, 3, evicted]);
            deliver(latest());
            expect(prove()).toBe(true);
            expect(targets()).toEqual([1, 3, evicted]);
          }
        } finally {
          model.unmount();
        }
      } finally {
        runtime.accountant.release(planeId, pressureId);
        for (const release of releases) release();
        node.remove();
        harness.handle.dispose();
      }
    },
  );
});
