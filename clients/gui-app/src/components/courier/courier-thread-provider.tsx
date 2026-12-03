import { useCallback, useMemo, type ReactNode } from "react";
import type { PrLightItem } from "@traycer/protocol/host/pr-schemas";
import {
  CourierChatIdContext,
  CourierPullRequestCardsContext,
  CourierThreadContext,
  type CourierPullRequestCards,
} from "@/components/courier/courier-thread-context";
import {
  courierSegmentKey,
  courierThreadMarks,
} from "@/components/courier/courier-thread-marks";
import { useCourierUnseenOnShow } from "@/components/courier/use-courier-chat";
import { showTaskPanel } from "@/components/task-bots/task-panel/task-panel-open";
import { useOwnerPrItems } from "@/hooks/pr/use-owner-pr-references";
import { useSampledNow } from "@/lib/relative-time";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import { useChatGreeting } from "@/stores/task-bots/chat-greeting-store";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";

type PullRequestsByAnchor = ReadonlyMap<string, ReadonlyArray<PrLightItem>>;

/** Where the chat's pull request cards go, by bubble or by turn. */
interface PullRequestPlacement {
  readonly byBubble: PullRequestsByAnchor;
  readonly byMessageId: PullRequestsByAnchor;
}

const NO_PULL_REQUEST_CARDS: PullRequestPlacement = {
  byBubble: new Map(),
  byMessageId: new Map(),
};

/**
 * A bot chat's groups and separators over the rows the list draws, and
 * the pull requests the chat opened, for the rows to read. Its own component
 * so the clock it reads re-renders only this provider: the marks change only
 * when the rows, the local day or the pull requests' places do, and
 * `children` is the same element on a tick, so nothing below re-renders for
 * one.
 */
export function CourierThreadProvider(props: {
  /** What the list draws: the projected rows. */
  readonly rows: ReadonlyArray<TranscriptListRow>;
  /** The rendered rows before projection, which hold the calls that opened a PR. */
  readonly sourceRows: ReadonlyArray<ChatMessage>;
  readonly epicId: string;
  /** The chat's bound host; with none, no pull request cards are drawn. */
  readonly hostId: string | null;
  readonly chatId: string;
  readonly children: ReactNode;
}) {
  const { rows, sourceRows, epicId, hostId, chatId } = props;
  const now = useSampledNow();
  const today = new Date(now).setHours(0, 0, 0, 0);
  const unseen = useCourierUnseenOnShow(chatId);
  const pullRequests = useOwnerPrItems({
    hostId: hostId ?? "",
    epicId,
    ownerId: chatId,
    ownerKind: "chat",
    enabled: hostId !== null,
  });
  const open = useCallback(() => {
    showTaskPanel(epicId, "changes", null);
  }, [epicId]);
  const placement = useMemo(
    () => pullRequestAnchors(sourceRows, rows, pullRequests),
    [sourceRows, rows, pullRequests],
  );
  const greetedAt = useChatGreeting(chatId)?.at ?? null;
  const marks = useMemo(
    () =>
      courierThreadMarks(rows, {
        now: today,
        unseen,
        endCards: new Set(placement.byMessageId.keys()),
        greetedAt,
      }),
    [rows, today, unseen, placement, greetedAt],
  );
  const cards = useMemo<CourierPullRequestCards>(
    () => ({ ...placement, open }),
    [placement, open],
  );
  return (
    <CourierThreadContext value={marks}>
      <CourierPullRequestCardsContext value={cards}>
        <CourierChatIdContext value={chatId}>
          {props.children}
        </CourierChatIdContext>
      </CourierPullRequestCardsContext>
    </CourierThreadContext>
  );
}

const OPENS_PULL_REQUEST = /\bgh\s+pr\s+create\b/;
const OPENS_PULL_REQUEST_TOOL = /create_pull_request|pull_request_create/i;

/** A call in a turn that opened a pull request. */
function opensPullRequest(segment: MessageSegment): boolean {
  if (segment.kind === "command") {
    return OPENS_PULL_REQUEST.test(segment.command);
  }
  if (segment.kind !== "tool") return false;
  if (OPENS_PULL_REQUEST_TOOL.test(segment.toolName)) return true;
  const command =
    segment.inputDetail?.kind === "command"
      ? segment.inputDetail.command
      : (segment.inputSummary ?? "");
  return OPENS_PULL_REQUEST.test(command);
}

/** A card's place: after a bubble, by its segment key, or at a turn's end. */
interface PullRequestAnchor {
  readonly under: "bubble" | "turn";
  readonly key: string;
}

/** The rows the list draws, the bot turns among them, and the bubbles they draw. */
interface DrawnTurns {
  readonly rows: ReadonlySet<string>;
  readonly turns: ReadonlySet<string>;
  readonly bubbles: ReadonlySet<string>;
}

function drawnTurns(rows: ReadonlyArray<TranscriptListRow>): DrawnTurns {
  const drawnRows = new Set<string>();
  const turns = new Set<string>();
  const bubbles = new Set<string>();
  for (const row of rows) {
    if (row.kind === "placeholder") continue;
    drawnRows.add(row.model.id);
    if (row.model.role !== "assistant") continue;
    turns.add(row.model.id);
    for (const segment of row.model.segments) {
      if (segment.kind === "text" && segment.browserSession === undefined) {
        bubbles.add(courierSegmentKey(row.model.id, segment.id));
      }
    }
  }
  return { rows: drawnRows, turns, bubbles };
}

/** A call no bubble has followed yet. */
interface WaitingCall {
  /** The first drawn turn at or after the call's own, once there is one. */
  readonly turn: string | null;
  /** The last row drawn before the call: the person's message, most often. */
  readonly before: string | null;
}

/**
 * One place per call that opened a pull request, in order, within the
 * exchange that made the call (the person's message and the turns up to
 * their next): the first drawn bubble after the call, or, when no bubble
 * follows it, the end of the first drawn turn at or after its own. A call no
 * drawn turn of its exchange follows, which a turn that ends on the agent's
 * own prose leaves undrawn, goes after the last row drawn before it, the
 * person's message most often; a call with no drawn row before it has none.
 * A card never moves past the person's next message.
 */
function callAnchors(
  sourceRows: ReadonlyArray<ChatMessage>,
  drawn: DrawnTurns,
): PullRequestAnchor[] {
  const anchors: PullRequestAnchor[] = [];
  let waiting: WaitingCall[] = [];
  let lastDrawn: string | null = null;
  const settle = (): void => {
    for (const call of waiting) {
      const key = call.turn ?? call.before;
      if (key !== null) anchors.push({ under: "turn", key });
    }
    waiting = [];
  };
  for (const message of sourceRows) {
    if (message.role !== "assistant") {
      // The person's next message closes the exchange: its calls stay in it.
      if (message.role === "user" && message.agentSenderInfo === null) {
        settle();
      }
      if (drawn.rows.has(message.id)) lastDrawn = message.id;
      continue;
    }
    const shown = drawn.turns.has(message.id);
    for (const segment of message.segments) {
      if (opensPullRequest(segment)) {
        waiting.push({ turn: shown ? message.id : null, before: lastDrawn });
        continue;
      }
      const key = courierSegmentKey(message.id, segment.id);
      if (waiting.length === 0 || !drawn.bubbles.has(key)) continue;
      const bubble: PullRequestAnchor = { under: "bubble", key };
      anchors.push(...waiting.map(() => bubble));
      waiting = [];
    }
    if (!shown) continue;
    waiting = waiting.map((call) => ({
      ...call,
      turn: call.turn ?? message.id,
    }));
    lastDrawn = message.id;
  }
  settle();
  return anchors;
}

/**
 * Where each pull request's card goes: after the bubble that follows the call
 * that opened it, matching calls to pull requests in order of their numbers.
 * A pull request with no such call loaded, or more than there are calls, goes
 * where the newest call's card does, or at the end of the newest drawn bot
 * turn when none of the loaded turns opened one, or of the newest drawn row
 * when no bot turn is drawn. A card never depends on the agent's prose being
 * drawn.
 */
function pullRequestAnchors(
  sourceRows: ReadonlyArray<ChatMessage>,
  rows: ReadonlyArray<TranscriptListRow>,
  pullRequests: ReadonlyArray<PrLightItem>,
): PullRequestPlacement {
  if (pullRequests.length === 0) return NO_PULL_REQUEST_CARDS;
  const drawn = drawnTurns(rows);
  const newest =
    sourceRows.findLast(
      (message) => message.role === "assistant" && drawn.turns.has(message.id),
    ) ?? sourceRows.findLast((message) => drawn.rows.has(message.id));
  if (newest === undefined) return NO_PULL_REQUEST_CARDS;
  const anchors = callAnchors(sourceRows, drawn);
  const fallback: PullRequestAnchor = { under: "turn", key: newest.id };
  const ordered = pullRequests.toSorted(
    (a, b) => (a.base?.prNumber ?? 0) - (b.base?.prNumber ?? 0),
  );
  const byBubble = new Map<string, PrLightItem[]>();
  const byMessageId = new Map<string, PrLightItem[]>();
  ordered.forEach((pr, index) => {
    const anchor = anchors.at(Math.min(index, anchors.length - 1)) ?? fallback;
    const map = anchor.under === "bubble" ? byBubble : byMessageId;
    const list = map.get(anchor.key);
    if (list === undefined) map.set(anchor.key, [pr]);
    else list.push(pr);
  });
  return { byBubble, byMessageId };
}
