import {
  applyIndexChange,
  applyRangeResponse,
  applySkeletonChunk,
  applyWindowedSnapshot,
  emptyTranscriptWindow,
  EAGER_TAIL_ROW_COUNT,
  evictTranscriptWindowToBudget,
  planTranscriptHydration,
  spanMessages,
  spanEvents,
  TRANSCRIPT_WINDOW_MAX_BYTES,
  type TranscriptWindow,
} from "../../../gui-app/src/stores/chats/transcript-window";
import { resolveSubmitDeliveryPolicy } from "../../../gui-app/src/lib/chats/resolve-steer-submit";
import { decideSteerSettings } from "../../../gui-app/src/lib/chats/decide-steer-settings";
import { chatSubscribeHostHandlesPersonReaction } from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import {
  personReactionContent,
  type PersonReactionWrite,
} from "@traycer/protocol/host/courier/person-reaction";
import { ChatStreamClient } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { IStreamClient } from "@traycer-clients/shared/host-transport/i-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  ChatActiveTurn,
  ChatApprovalState,
  ChatFileEditApprovalState,
  ChatRequest,
  ChatRunSettings,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { deriveToolInputDetail } from "@traycer/protocol/host/agent/gui/tool-input-detail";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { chatRunSettingsStrictSchema } from "@traycer/protocol/persistence/epic/foundation";
import type { Conversation, Thread } from "../client";
import type { OpenChatRangeResponse } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { TRANSCRIPT_RANGE_MAX_BYTES } from "@traycer/protocol/persistence/chat-transcript/read-range";
import { Transcript } from "./transcript";

interface Address {
  epicId: string;
  chatId: string;
  hostId: string;
  userId: string;
}

interface PendingSend {
  actionId: string;
  messageId: string;
  finish(error: Error | null): void;
}

const uncertain = "Delivery unconfirmed. Check the chat before sending again.";
const readOnly = "This chat is read-only on this phone.";
const chatError = "Something went wrong. Check this chat on your computer.";
const ignore = () => undefined;

type Approval = NonNullable<Conversation["approvals"]>[number];
type ActionFields = Pick<
  Extract<ChatSubscribeClientFrame, { kind: "approvalDecision" }>,
  "epicId" | "chatId" | "hasBinaryPayload" | "clientActionId"
>;
interface Card {
  view: Approval;
  action?: (fields: ActionFields, option: string) => ChatSubscribeClientFrame;
}

const desktopOnly = "Open this request on your computer.";
function onComputer(title: string, detail: string): Card {
  return {
    view: {
      id: globalThis.crypto.randomUUID(),
      title,
      detail: [detail, desktopOnly].filter(Boolean).join("\n"),
      options: [],
    },
  };
}

function permissionCard(
  card: ChatApprovalState | ChatFileEditApprovalState,
  requestId: string | null,
  allowOnce: boolean,
): Card | null {
  // A path alone doesn't show the edit. Plans also need their full review UI.
  if ("paths" in card || card.kind === "plan")
    return onComputer(card.toolName, card.description);
  if (card.reviewing != null) return null;
  const { approvalId } = card;
  const input = deriveToolInputDetail(card.toolName, card.input);
  if (!input) return onComputer(card.toolName, card.description);
  // The shared renderer deliberately omits bulk fields such as file contents.
  // Do not offer an approval when some of the input is missing from the card.
  if (
    input.kind === "fields" &&
    card.input &&
    typeof card.input === "object" &&
    input.entries.length !== Object.keys(card.input).length
  )
    return onComputer(card.toolName, card.description);
  const facts =
    card.displayFacts?.map(({ label, value }) => label + ": " + value) ?? [];
  const reason = card.reason ? [card.reason.rule, card.reason.text] : [];
  const description = [
    card.description,
    ...reason,
    ...facts,
    ...(input.kind === "command"
      ? [input.command]
      : input.entries.map(({ label, value }) => label + ": " + value)),
  ]
    .filter(Boolean)
    .join("\n");
  if (description.length > 12_000)
    return onComputer(card.toolName, card.description);
  const options = [{ id: "deny", label: "Deny" }];
  if (allowOnce) options.push({ id: "allowOnce", label: "Allow once" });
  return {
    view: {
      id: globalThis.crypto.randomUUID(),
      title: card.toolName,
      detail: description,
      options,
    },
    action(fields, option) {
      if (requestId !== null)
        return {
          ...fields,
          kind: "requestDecide",
          requestId,
          decision: option === "allowOnce" ? "allowOnce" : "deny",
          note: null,
        };
      return {
        ...fields,
        kind: "approvalDecision",
        approvalId,
        decision: { approved: option === "allowOnce" },
      };
    },
  };
}

function requestCard(request: ChatRequest): Card | null {
  if (request.settlement !== null) return null;
  if (request.kind === "permission") {
    return permissionCard(
      request.payload.approval.card,
      request.id,
      request.payload.allowScopes.includes("once"),
    );
  }
  if (request.kind === "secret") return onComputer("Secret requested", "");
  const { id: requestId, payload } = request;
  const title = payload.title || "Question";
  const [field] = payload.fields;
  if (payload.fields.length !== 1 || field.type !== "choice")
    return onComputer(title, "");
  const { fieldId } = field;
  const options = field.options.map(({ id, label, description, preview }) => ({
    id,
    label: [label, description, preview].filter(Boolean).join("\n"),
  }));
  const supported =
    options.length > 0 &&
    options.every((option) => option.id && option.label.trim()) &&
    new Set(options.map((option) => option.id)).size === options.length &&
    new Set(options.map((option) => option.label.trim())).size ===
      options.length;
  if (!supported) return onComputer(title, field.label);
  return {
    view: {
      id: globalThis.crypto.randomUUID(),
      title,
      detail: [field.label, field.details].filter(Boolean).join("\n"),
      options,
    },
    action(fields, option) {
      return {
        ...fields,
        kind: "requestAnswer",
        requestId,
        answers: [
          {
            fieldId,
            value: { optionIds: [option], text: null },
          },
        ],
      };
    },
  };
}

export function openThread(
  streamClient: IStreamClient<HostStreamRpcRegistry>,
  { epicId, chatId, hostId, userId }: Address,
  onChange: (state: Conversation) => void,
  threads: Set<Thread>,
): Thread {
  const transcript = new Transcript(userId);
  let state: Conversation = {
    messages: [],
    status: "connecting",
    readOnly: false,
    working: false,
    error: null,
  };
  let closed = false;
  let activeTurn: ChatActiveTurn | null = null;
  let hasSnapshot = false;
  let hostSettings: ChatRunSettings | null = null;
  let canAct = false;
  const cards = new Map<string, Card>();
  const requestApprovals = new Map<string, string>();
  const deciding = new Map<string, string>();
  let pending: PendingSend | null = null;
  let windowId = 0;
  let history = emptyTranscriptWindow();
  // The desktop window owns the stream's row identities, coverage and revision.
  // Transcript keeps lightweight bubbles after older record bodies are evicted.
  function seat(next: TranscriptWindow) {
    history = evictTranscriptWindowToBudget(
      next,
      TRANSCRIPT_WINDOW_MAX_BYTES,
      null,
      [],
    );
  }
  function recentGap(start: number) {
    return planTranscriptHydration(
      history,
      {
        fromOrdinal: Math.max(start, history.rowCount - EAGER_TAIL_ROW_COUNT),
        toOrdinal: history.rowCount,
      },
      [],
    );
  }
  function reactionsAvailable() {
    return (
      !!hostSettings &&
      chatSubscribeHostHandlesPersonReaction(
        streamClient.getMethodSchemaVersion("chat.subscribe"),
      )
    );
  }
  function publish(patch: Partial<Conversation>): void {
    if (closed) return;
    // Keep the last complete frame while the initial window is in flight.
    // A delta, queue update or auxiliary snapshot must not expose a half turn.
    const syncing =
      page?.opening === true || (resyncing && state.syncing === true);
    state = {
      ...state,
      ...patch,
      syncing,
      messages: syncing ? state.messages : (patch.messages ?? state.messages),
    };
    if (state.status !== "ready" || state.readOnly) state.approvals = [];
    onChange(state);
  }
  interface Page {
    opening: boolean;
    epoch: number;
    toOrdinal: number;
    next: number;
    parts: OpenChatRangeResponse[];
    requestId: string;
  }
  let page: Page | null = null;
  let pageSequence = 0;
  let pageTimer: number | null = null;
  function cancelPage() {
    page = null;
    if (pageTimer !== null) clearTimeout(pageTimer);
    pageTimer = null;
  }
  function failPage() {
    cancelPage();
    publish({ earlier: "failed", messages: transcript.messages() });
  }
  function sendRange(current: Page) {
    current.requestId = "history-" + ++pageSequence;
    if (pageTimer !== null) clearTimeout(pageTimer);
    pageTimer = setTimeout(failPage, 15000);
    stream.requestTranscriptRange({
      requestId: current.requestId,
      epoch: current.epoch,
      fromOrdinal: current.next,
      toOrdinal: current.toOrdinal,
      maxBytes: TRANSCRIPT_RANGE_MAX_BYTES,
    });
  }
  function preparePage(opening: boolean) {
    const bounds = transcript.earlier();
    if (!bounds) return null;
    const gap = opening ? recentGap(0) : null;
    if (opening && (!gap || gap.fromOrdinal > bounds.toOrdinal)) return null;
    // The shared planner uses a half-open interval. loadRange includes its end.
    const fromOrdinal = gap?.fromOrdinal ?? bounds.fromOrdinal;
    page = {
      epoch: bounds.epoch,
      toOrdinal: bounds.toOrdinal,
      opening,
      requestId: "",
      next: fromOrdinal,
      parts: [],
    };
    return page;
  }
  function loadEarlier() {
    if (closed || !hasSnapshot || state.status !== "ready" || page || resyncing)
      return;
    const request = preparePage(false);
    if (!request) return;
    publish({ earlier: "loading" });
    sendRange(request);
  }
  // A held stream may resume without replaying the body that changed while
  // iOS suspended the app. A revision gap needs a fresh index.
  let resyncing = false;
  let catchUp: { id: string; from: number; to: number; stale: boolean } | null =
    null;
  let catchUpTimer: number | null = null;
  function resetSync() {
    resyncing = false;
    catchUp = null;
    if (catchUpTimer !== null) clearTimeout(catchUpTimer);
    catchUpTimer = null;
  }
  function refresh() {
    if (closed || !hasSnapshot || state.status !== "ready" || resyncing) return;
    resetSync();
    resyncing = true;
    cancelPage();
    catchUpTimer = setTimeout(() => {
      resetSync();
      publish({
        error: "Couldn’t refresh messages. Reopen the chat.",
        earlier: transcript.earlier() ? "available" : null,
      });
    }, 15000);
    stream.requestResnapshot();
  }

  function readMissing(from: number, to: number) {
    if (resyncing || from > to) return;
    if (catchUp) {
      if (catchUp.from <= from && catchUp.to >= to) return;
      from = Math.min(catchUp.from, from);
      to = Math.max(catchUp.to, to);
    }
    if (from < 0 || to - from >= 24) {
      refresh();
      return;
    }
    resetSync();
    const id = "sync-" + ++pageSequence;
    catchUp = { id, from, to, stale: false };
    catchUpTimer = setTimeout(refresh, 15000);
    stream.requestTranscriptRange({
      requestId: id,
      epoch: history.epoch,
      fromOrdinal: from,
      toOrdinal: to,
      maxBytes: TRANSCRIPT_RANGE_MAX_BYTES,
    });
  }

  function approvals(): Approval[] {
    return Array.from(cards)
      .flatMap(([key, card]) => (deciding.has(key) ? [] : [card.view]))
      .sort((a, b) => Number(!a.options.length) - Number(!b.options.length));
  }
  function updateCard(key: string, card: Card | null): void {
    if (card) cards.set(key, card);
    else {
      cards.delete(key);
      deciding.delete(key);
    }
  }
  function setRequest(request: ChatRequest): void {
    const key = "request:" + request.id;
    // A request may mirror a legacy approval. Only the request carries the
    // permitted scopes, so it must be the sole way to answer that prompt.
    if (request.kind === "permission") {
      const legacyKey = "approval:" + request.payload.approval.card.approvalId;
      requestApprovals.set(key, legacyKey);
      cards.delete(legacyKey);
      const pendingId = deciding.get(legacyKey);
      if (pendingId) {
        deciding.delete(legacyKey);
        deciding.set(key, pendingId);
      }
    }
    updateCard(key, requestCard(request));
  }
  function approvalRequested(
    frame: Pick<Address, "epicId" | "chatId"> & {
      approval: ChatApprovalState | ChatFileEditApprovalState;
    },
  ): void {
    if (!matches(frame) || !hasSnapshot) return;
    const key = "approval:" + frame.approval.approvalId;
    if (Array.from(requestApprovals.values()).includes(key)) return;
    updateCard(key, permissionCard(frame.approval, null, true));
    publish({ approvals: approvals() });
  }
  function approvalResolved(
    frame: Pick<Address, "epicId" | "chatId"> & { approvalId: string },
  ): void {
    if (!matches(frame) || !hasSnapshot) return;
    updateCard("approval:" + frame.approvalId, null);
    publish({ approvals: approvals() });
  }
  function decisionFailed(actionId: string): void {
    for (const [key, id] of deciding) {
      if (id !== actionId) continue;
      deciding.delete(key);
      const card = cards.get(key);
      if (card)
        card.view = { ...card.view, id: globalThis.crypto.randomUUID() };
      publish({
        approvals: approvals(),
        error:
          "Couldn’t confirm your answer. Check the request on your computer.",
      });
      return;
    }
  }
  function matches(frame: { epicId: string; chatId: string }): boolean {
    return (
      !closed &&
      state.status !== "closed" &&
      frame.epicId === epicId &&
      frame.chatId === chatId
    );
  }

  const stream = new ChatStreamClient({
    wsStreamClient: streamClient,
    epicId,
    chatId,
    expected: { ownerUserId: userId, publicId: null },
    expectationChecked: false,
    onExpectationChecked: ignore,
    callbacks: {
      onConnectionStatus(status, _reason, _retryCause, continuity) {
        if (closed || state.status === "closed") return;
        if (status !== "open") resetSync();
        if (status === "closed") {
          cancelPage();
          pending?.finish(new Error(uncertain));
          publish({
            status,
            working: false,
            error: "Chat disconnected.",
          });
          return;
        }
        // A held subscription resumes in place. A new subscription needs
        // fresh access and settings from its own snapshot before sending.
        if (status === "open") {
          if (continuity === "continued" && hasSnapshot) {
            publish({ status: "ready", approvals: approvals() });
            refresh();
          }
          return;
        }
        cancelPage();
        if (continuity !== "held") {
          hasSnapshot = false;
          cards.clear();
          requestApprovals.clear();
          deciding.clear();
          pending?.finish(new Error(uncertain));
        }
        publish({ status, earlier: transcript.earlier() ? "available" : null });
      },
      onWindowedSnapshot(frame) {
        if (!matches(frame)) return;
        const { snapshot } = frame;
        const { access, chat } = snapshot;
        if (
          access.ownerUserId !== userId ||
          chat.userId !== userId ||
          chat.hostId !== hostId ||
          chat.id !== chatId
        ) {
          cancelPage();
          publish({
            status: "closed",
            working: false,
            messages: [],
            error: "This chat is unavailable.",
          });
          thread.close();
          return;
        }
        // A fresh subscription can start with the same numeric epoch. Its
        // previous range coverage no longer proves we hold those messages.
        const before = hasSnapshot ? history : emptyTranscriptWindow();
        const next = applyWindowedSnapshot(
          before,
          {
            epoch: snapshot.transcriptEpoch,
            rowCount: snapshot.rowCount,
            indexRevision: snapshot.indexRevision,
            tail: snapshot.tail,
          },
          activeTurn?.turnId ?? null,
          null,
        );
        if (next === before) return;
        seat(next);
        if (next.invalidated) {
          refresh();
          return;
        }
        const disconnectedTail = snapshot.tail.fromOrdinal > before.rowCount;
        const rebuild =
          disconnectedTail ||
          !hasSnapshot ||
          snapshot.indexRevision === null ||
          before.epoch !== next.epoch;
        const replace =
          disconnectedTail ||
          !hasSnapshot ||
          before.epoch !== next.epoch ||
          next.rowCount < before.rowCount ||
          (snapshot.indexRevision === null &&
            snapshot.tail.fromOrdinal === 0) ||
          before.invalidated;
        transcript.snapshot(snapshot, replace);
        if (rebuild) {
          resetSync();
          cancelPage();
          windowId++;
        } else if (page && page.toOrdinal !== transcript.earlier()?.toOrdinal) {
          cancelPage();
        }
        const bubbles = transcript.messages();
        const opening =
          !page && (rebuild || state.syncing) ? preparePage(true) : null;
        // A complete exchange can render while the older portion loads.
        if (
          opening &&
          bubbles.some((m) => m.role === "user" && !m.delivery) &&
          bubbles.some((m) => m.role === "assistant")
        )
          opening.opening = false;
        canAct = access.canAct && access.role === "owner";
        const blocked =
          !canAct ||
          snapshot.chatKind === "agent" ||
          snapshot.personWriteRefusal != null;
        // Auxiliary snapshots repeat the committed tuple while the user is
        // picking settings for a send. A changed host tuple takes precedence.
        const settings =
          !blocked &&
          hasSnapshot &&
          !state.readOnly &&
          JSON.stringify(hostSettings) === JSON.stringify(chat.settings)
            ? (state.settings ?? chat.settings)
            : chat.settings;
        hostSettings = chat.settings;
        hasSnapshot = true;
        activeTurn = snapshot.activeTurn;
        cards.clear();
        requestApprovals.clear();
        for (const item of [
          ...snapshot.pendingApprovals,
          ...snapshot.pendingFileEditApprovals,
        ]) {
          const card = permissionCard(item, null, true);
          if (card) cards.set("approval:" + item.approvalId, card);
        }
        for (const request of snapshot.pendingRequests) setRequest(request);
        for (const key of deciding.keys())
          if (!cards.has(key)) deciding.delete(key);
        if (
          pending &&
          snapshot.tail.messages.some(
            (m) => m.role === "user" && m.messageId === pending?.messageId,
          )
        ) {
          pending.finish(null);
        }
        publish({
          status: "ready",
          windowId,
          reactions: !blocked && reactionsAvailable(),
          messages: bubbles,
          earlier: page ? "loading" : transcript.earlier() ? "available" : null,
          settings,
          working: snapshot.runStatus !== "idle",
          approvals: approvals(),
          readOnly: blocked,
          error: blocked ? readOnly : null,
        });
        if (opening) sendRange(opening);
      },
      onPersonWriteChanged(frame) {
        if (!matches(frame) || !hasSnapshot) return;
        const blocked =
          !canAct ||
          frame.chatKind === "agent" ||
          frame.personWriteRefusal !== null;
        publish({
          readOnly: blocked,
          settings: blocked ? hostSettings : (state.settings ?? null),
          approvals: approvals(),
          error: blocked ? readOnly : null,
        });
      },
      onTurnStateChanged(frame) {
        if (!matches(frame) || !hasSnapshot) return;
        activeTurn = frame.activeTurn;
        transcript.turn(activeTurn?.turnId ?? null);
        publish({ working: frame.runStatus !== "idle" });
      },
      onBlockDelta(frame) {
        if (!matches(frame) || !hasSnapshot) return;
        if (frame.event.type === "error") publish({ error: chatError });
        if (transcript.delta(frame.event)) {
          publish({ messages: transcript.messages() });
        }
      },
      onMessageAccepted(frame) {
        if (!matches(frame) || !hasSnapshot) return;
        if (pending?.messageId === frame.message.messageId)
          pending.finish(null);
        transcript.accept(frame.message);
        publish({ messages: transcript.messages() });
      },
      onQueueChanged(frame) {
        if (!matches(frame) || !hasSnapshot) return;
        transcript.queue(frame.queue);
        publish({ messages: transcript.messages() });
      },
      onActionAck(frame) {
        if (!matches(frame)) return;
        if (frame.action !== "send") {
          if (frame.status !== "accepted") {
            if (frame.action === "stop")
              publish({ error: "Couldn’t stop the reply. Check the chat." });
            else decisionFailed(frame.clientActionId);
          }
          return;
        }
        if (frame.clientActionId !== pending?.actionId) return;
        pending.finish(
          frame.status === "accepted"
            ? null
            : new Error(frame.reason || "Message declined."),
        );
      },
      onErrorNotice(frame) {
        if (!matches(frame) || frame.notice.severity !== "error") return;
        if (pending && frame.notice.clientActionId === pending.actionId)
          pending.finish(new Error(chatError));
        if (frame.notice.clientActionId)
          decisionFailed(frame.notice.clientActionId);
        publish({ error: chatError });
      },
      onIndexChanged(frame) {
        if (!matches(frame) || !hasSnapshot || resyncing) return;
        const next = applyIndexChange(history, {
          ...frame,
          activeTurnId: activeTurn?.turnId ?? null,
        });
        if (next === history) return;
        const pendingRead = catchUp;
        if (
          pendingRead &&
          frame.changes.some(
            (c) =>
              c.type === "updated" &&
              c.entries.some(
                ({ ordinal }) =>
                  ordinal >= pendingRead.from && ordinal <= pendingRead.to,
              ),
          )
        )
          pendingRead.stale = true;
        seat(next);
        if (next.invalidated) {
          refresh();
          return;
        }
        // A live token can accompany an unrelated append in the same frame.
        // Check which rows really lack bodies instead of skipping the frame.
        const previous = transcript.earlier()?.toOrdinal ?? -1;
        const gap = recentGap(previous + 1);
        if (gap)
          readMissing(
            Math.max(previous + 1, gap.fromOrdinal),
            gap.toOrdinal - 1,
          );
      },
      readSkeletonResume: () => null,
      onSnapshot(frame) {
        if (!matches(frame)) return;
        publish({
          status: "closed",
          working: false,
          error: "Update Traycer on your computer to open this chat.",
        });
        thread.close();
      },
      onSkeletonChunk(frame) {
        if (!matches(frame) || !hasSnapshot || resyncing) return;
        history = applySkeletonChunk(history, frame.chunk);
        if (history.invalidated) refresh();
      },
      onRange(frame) {
        const { range } = frame;
        if (
          matches(frame) &&
          hasSnapshot &&
          catchUp &&
          range.requestId === catchUp.id
        ) {
          const request = catchUp;
          resetSync();
          const next = range.fromOrdinal + range.rowIds.length;
          if (
            history.epoch !== range.epoch ||
            range.fromOrdinal !== request.from ||
            next <= request.from ||
            next > request.to + 1 ||
            range.incompleteRowIds?.length
          ) {
            refresh();
            return;
          }
          if (request.stale) {
            readMissing(request.from, request.to);
            return;
          }
          seat(
            applyRangeResponse(
              history,
              range,
              activeTurn?.turnId ?? null,
              null,
            ),
          );
          if (history.invalidated) {
            refresh();
            return;
          }
          for (const record of range.messages)
            transcript.accept(
              history.records.messages.get(record.messageId)?.record ?? record,
            );
          for (const event of range.events) transcript.notice(event);
          publish({ messages: transcript.messages() });
          if (next <= request.to) readMissing(next, request.to);
          return;
        }
        if (
          !matches(frame) ||
          !hasSnapshot ||
          !page ||
          range.requestId !== page.requestId ||
          range.epoch !== page.epoch
        )
          return;
        const next = range.fromOrdinal + range.rowIds.length;
        if (
          range.fromOrdinal !== page.next ||
          next <= page.next ||
          next > page.toOrdinal + 1 ||
          range.incompleteRowIds?.length
        ) {
          failPage();
          return;
        }
        page.parts.push(range);
        if (next <= page.toOrdinal) {
          page.next = next;
          sendRange(page);
          return;
        }
        // Commit all fragments together. An interrupted read must not make
        // the planner skip a prefix that the phone never actually displayed.
        let joined = history;
        for (const part of page.parts) {
          joined = applyRangeResponse(
            joined,
            part,
            activeTurn?.turnId ?? null,
            null,
          );
          if (joined.invalidated) {
            refresh();
            return;
          }
        }
        // The new tail may jump past messages sent while iOS slept. Walk
        // backward only over contiguous, current spans, including the prefix
        // we retained from before suspension. Never bridge an unread hole.
        let cursor = page.toOrdinal + 1;
        for (const span of [...joined.spans].reverse()) {
          if (span.fromOrdinal >= cursor) continue;
          if (span.fromOrdinal + span.rowIds.length < cursor) break;
          transcript.prepend(span.fromOrdinal, spanMessages(joined, span));
          for (const event of spanEvents(joined, span))
            transcript.notice(event);
          cursor = span.fromOrdinal;
        }
        seat(joined);
        cancelPage();
        publish({
          messages: transcript.messages(),
          earlier: transcript.earlier() ? "available" : null,
        });
      },
      onAccumulatedChanges: ignore,
      onMessageDeliveryChanged: ignore,
      onApprovalRequested: approvalRequested,
      onApprovalResolved: approvalResolved,
      onFileEditApprovalRequested: approvalRequested,
      onFileEditApprovalResolved: approvalResolved,
      onInterviewRequested: ignore,
      onInterviewAnswered: ignore,
      onInterviewErrored: ignore,
      onRequestFrame(frame) {
        if (!matches(frame) || !hasSnapshot) return;
        if (frame.kind === "requestClosed") {
          requestApprovals.delete("request:" + frame.requestId);
          updateCard("request:" + frame.requestId, null);
        } else setRequest(frame.request);
        publish({ approvals: approvals() });
      },
      onEventAppended(frame) {
        if (matches(frame) && hasSnapshot && transcript.notice(frame.event))
          publish({ messages: transcript.messages() });
      },
      onRestoreStarted: ignore,
      onRestoreProgress: ignore,
      onRestoreCompleted: ignore,
      onWorktreeStateChanged: ignore,
      onManagedCommandsChanged: ignore,
      onPortForwardsChanged: ignore,
      onHeldUpdatesChanged: ignore,
      onThinkingTokens: ignore,
    },
  });

  async function submit(text: string, reaction: PersonReactionWrite | null) {
    if (closed || state.status !== "ready")
      throw new Error("Wait for the chat to reconnect.");
    if (state.readOnly) throw new Error(readOnly);
    const currentSettings = reaction ? hostSettings : state.settings;
    if (!currentSettings) throw new Error("Choose a model before sending.");
    if (pending) throw new Error("Wait for the last message to send.");
    if (!reaction && !text.trim()) throw new Error("Enter a message.");

    const actionId = globalThis.crypto.randomUUID();
    const messageId = globalThis.crypto.randomUUID();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error(uncertain)), 30_000);
      function finish(error: Error | null): void {
        if (pending?.actionId !== actionId) return;
        clearTimeout(timer);
        pending = null;
        if (error) reject(error);
        else resolve();
      }
      pending = { actionId, messageId, finish };
      try {
        const frame: ChatSubscribeClientFrame = {
          kind: "send",
          epicId,
          chatId,
          hasBinaryPayload: false,
          clientActionId: actionId,
          messageId,
          sender: { type: "user", userId },
          settings: currentSettings,
          accountContext: { type: "PERSONAL" },
          sentFromHostId: null,
          // A follow-up must never silently restart the bot with different settings.
          deliveryPolicy:
            decideSteerSettings(activeTurn, currentSettings).kind ===
            "interrupt_restart"
              ? "auto"
              : resolveSubmitDeliveryPolicy({
                  source: "enter",
                  activeTurnStatus: activeTurn?.status ?? null,
                  steerEnabled: true,
                  steerByDefault: true,
                  steerProtocolSupported:
                    stream.sameTurnSteeringProtocolSupported(),
                }),
          browserAnnotations: [],
          worktreeIntent: null,
          content: reaction
            ? personReactionContent(reaction)
            : {
                type: "doc",
                content: text.split(/\r?\n/).map((line) => ({
                  type: "paragraph",
                  content: line ? [{ type: "text", text: line }] : [],
                })),
              },
        };
        stream.sendAction(
          reaction
            ? guardHostDispatch(
                frame,
                () =>
                  !closed &&
                  pending?.actionId === actionId &&
                  !state.readOnly &&
                  state.status === "ready" &&
                  reactionsAvailable(),
              )
            : frame,
        );
      } catch {
        finish(new Error(uncertain));
      }
    });
  }

  const thread: Thread = {
    loadEarlier,
    refresh,
    selectSettings(next) {
      if (closed || state.status !== "ready" || state.readOnly) return;
      const parsed = chatRunSettingsStrictSchema.safeParse(next);
      if (!parsed.success) {
        publish({ error: "Choose another model." });
        return;
      }
      publish({ settings: parsed.data, error: null });
    },
    answerApproval(id, optionId) {
      if (closed || state.status !== "ready" || state.readOnly) return;
      const entry = Array.from(cards).find(([, card]) => card.view.id === id);
      if (!entry) return;
      const [key, card] = entry;
      if (
        !card.action ||
        deciding.has(key) ||
        !card.view.options.some((option) => option.id === optionId)
      )
        return;
      if (key.startsWith("request:") && !stream.requestsProtocolSupported()) {
        publish({ error: desktopOnly });
        return;
      }
      const clientActionId = globalThis.crypto.randomUUID();
      deciding.set(key, clientActionId);
      publish({ approvals: approvals(), error: null });
      try {
        const frame = card.action(
          { epicId, chatId, hasBinaryPayload: false, clientActionId },
          optionId,
        );
        stream.sendAction(
          guardHostDispatch(
            frame,
            () =>
              !closed &&
              state.status === "ready" &&
              !state.readOnly &&
              cards.get(key) === card &&
              deciding.get(key) === clientActionId,
          ),
        );
      } catch {
        decisionFailed(clientActionId);
      }
    },
    stop() {
      if (closed || state.status !== "ready" || state.readOnly || !activeTurn)
        return;
      try {
        stream.sendAction({
          kind: "stop",
          hasBinaryPayload: false,
          epicId,
          chatId,
          clientActionId: globalThis.crypto.randomUUID(),
          turnId: activeTurn.turnId,
        });
      } catch {
        publish({ error: "Couldn’t stop the reply. Check the chat." });
      }
    },
    send(text) {
      return submit(text, null);
    },
    async react(messageId, emoji) {
      const row = state.messages.find((m) => m.id === messageId);
      if (
        !reactionsAvailable() ||
        !row?.recordId ||
        !row.replyBlockId ||
        row.role !== "assistant"
      )
        throw new Error("Reactions aren’t available for this message.");
      await submit("", {
        onMessageId: row.recordId,
        onBlockId: row.replyBlockId,
        emoji,
      });
    },
    close() {
      if (closed) return;
      closed = true;
      resetSync();
      cancelPage();
      threads.delete(thread);
      pending?.finish(new Error(uncertain));
      stream.close();
    },
  };
  threads.add(thread);
  onChange(state);
  return thread;
}
