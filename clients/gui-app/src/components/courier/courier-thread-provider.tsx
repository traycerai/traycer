import { use, useCallback, useEffect, useMemo, type ReactNode } from "react";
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
import { chatRow } from "@/components/task-bots/chat-rows";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useCourierGroupChat,
  useCourierGroupChatStore,
} from "@/stores/courier/courier-group-chat-store";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import { DrawnGreetingAtContext } from "@/components/task-bots/drawn-greeting-context";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";

type PullRequestsByAnchor = ReadonlyMap<string, ReadonlyArray<PrLightItem>>;

/**
 * Where the chat's pull request cards go: by bubble, by row, above a row, or
 * on their own while the conversation draws no row.
 */
interface PullRequestPlacement {
  readonly byBubble: PullRequestsByAnchor;
  readonly byMessageId: PullRequestsByAnchor;
  readonly aboveMessageId: PullRequestsByAnchor;
  readonly standalone: ReadonlyArray<PrLightItem>;
}

const NO_PULL_REQUEST_CARDS: PullRequestPlacement = {
  byBubble: new Map(),
  byMessageId: new Map(),
  aboveMessageId: new Map(),
  standalone: [],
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
  /**
   * In an old chat folded once the person wrote again, which rows are the old
   * conversation: a pull request one of them opened stays with them in the
   * fold, and one with no call below the fold gets no card. `null` for every
   * other chat.
   */
  readonly isOldMessage: ((message: ChatMessage) => boolean) | null;
  readonly children: ReactNode;
}) {
  const { rows, sourceRows, epicId, hostId, chatId, isOldMessage } = props;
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
    () => pullRequestAnchors(sourceRows, rows, pullRequests, isOldMessage),
    [sourceRows, rows, pullRequests, isOldMessage],
  );
  // The day of the fixed greeting drawn above the conversation, if one is.
  const greetedAt = use(DrawnGreetingAtContext);
  const shownGroup = useCourierGroupChat(chatId);
  const viewerUserId = useAuthStore((s) => s.profile?.userId ?? null);
  // Read where a task is open; a conversation drawn outside one names no owner.
  const ownerUserId = useMaybeEpicStore(
    (s) => chatRow(s.chats.byId, chatId)?.userId ?? null,
    null,
  );
  const marks = useMemo(
    () =>
      courierThreadMarks(rows, {
        now: today,
        unseen,
        endCards: new Set(placement.byMessageId.keys()),
        greetedAt,
        group: shownGroup,
        viewerUserId,
        ownerUserId,
      }),
    [
      rows,
      today,
      unseen,
      placement,
      greetedAt,
      shownGroup,
      viewerUserId,
      ownerUserId,
    ],
  );
  const markGroup = useCourierGroupChatStore((s) => s.markGroup);
  useEffect(() => {
    if (marks.group) markGroup(chatId);
  }, [chatId, markGroup, marks.group]);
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
  if (segment.kind === "tool" && OPENS_PULL_REQUEST_TOOL.test(segment.toolName))
    return true;
  return OPENS_PULL_REQUEST.test(commandOf(segment));
}

/** The command line a call ran, or `""` for a call that is not one. */
function commandOf(segment: MessageSegment): string {
  if (segment.kind === "command") return segment.command;
  if (segment.kind !== "tool") return "";
  return segment.inputDetail?.kind === "command"
    ? segment.inputDetail.command
    : (segment.inputSummary ?? "");
}

/** `gh`'s `--repo` / `-R` and its value: `OWNER/REPO`, a host or a URL before it. */
const REPOSITORY_FLAG = /(?:^|\s)(?:--repo|-R)(?:=|\s+)["']?([^\s"']+)/;

/**
 * The repository a call that opened a pull request names: `gh pr create`'s
 * `--repo` or `-R`, or a create tool's `owner` and `repo`. `null` when it
 * names none; the directory a command ran in is not read for one.
 */
function namedRepository(segment: MessageSegment): string | null {
  if (segment.kind === "tool" && segment.inputDetail?.kind === "fields") {
    const { entries } = segment.inputDetail;
    const field = (key: string): string | null =>
      entries.find((entry) => entry.key.toLowerCase() === key)?.value ?? null;
    const owner = field("owner");
    const repo = field("repo") ?? field("repository");
    if (repo === null) return null;
    return repositoryKey(owner === null ? repo : `${owner}/${repo}`);
  }
  const flag = REPOSITORY_FLAG.exec(commandOf(segment));
  return flag === null ? null : repositoryKey(flag[1]);
}

/** `owner/repo` in lower case, from its last two path parts; `null` without both. */
function repositoryKey(text: string): string | null {
  const parts = text
    .replace(/\.git$/, "")
    .split("/")
    .filter((part) => part.length > 0);
  if (parts.length < 2) return null;
  return parts.slice(-2).join("/").toLowerCase();
}

/**
 * A card's place: after a bubble, by its segment key, at a row's end, or
 * above the first drawn row, by their message ids.
 */
interface PullRequestAnchor {
  readonly under: "bubble" | "turn" | "above";
  readonly key: string;
}

/** A call that opened a pull request: where its card goes, and the repository it names. */
interface PullRequestCall {
  readonly anchor: PullRequestAnchor;
  /** `owner/repo` in lower case, or `null` when the call names none. */
  readonly repository: string | null;
  /** Whether the call is in an old chat's folded old conversation. */
  readonly old: boolean;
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
    if (row.kind !== "hydrated") continue;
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

/**
 * The turn a bot row belongs to: the host's turn id, which every row of a
 * turn a steer split shares, or the row itself on a record from before turns
 * had ids.
 */
function turnOf(message: ChatMessage): string {
  return message.turnId ?? message.id;
}

/**
 * One place per call that opened a pull request, in order, so a call's slot
 * is never dropped. A call's card stays with its own turn, across a steer
 * inside it: the first drawn row of that turn at or after the call, after the
 * first bubble that row draws after the call, or at its end when it draws
 * none; else that turn's last drawn row. A turn the bot view draws nothing
 * of, which one that ends on the agent's own prose is, puts it after the last
 * row drawn before the call, the person's message most often, and with no
 * row drawn before it, above the first row drawn. A card never goes under a
 * later row of another turn.
 */
function callAnchors(
  sourceRows: ReadonlyArray<ChatMessage>,
  drawn: DrawnTurns,
  isOldMessage: ((message: ChatMessage) => boolean) | null,
): PullRequestCall[] {
  const first = sourceRows.find((message) => drawn.rows.has(message.id));
  if (first === undefined) return [];
  const calls: PullRequestCall[] = [];
  sourceRows.forEach((message, index) => {
    if (message.role !== "assistant") return;
    message.segments.forEach((segment, at) => {
      if (!opensPullRequest(segment)) return;
      calls.push({
        anchor: callAnchor(sourceRows, drawn, { index, at }) ?? {
          under: "above",
          key: first.id,
        },
        repository: namedRepository(segment),
        old: isOldMessage?.(message) === true,
      });
    });
  });
  return calls;
}

/**
 * Where the call at segment `at` of row `index` puts its card, or `null`
 * when no row is drawn before it and its turn draws none.
 */
function callAnchor(
  sourceRows: ReadonlyArray<ChatMessage>,
  drawn: DrawnTurns,
  call: { readonly index: number; readonly at: number },
): PullRequestAnchor | null {
  const turn = turnOf(sourceRows[call.index]);
  const ofTurn = (message: ChatMessage): boolean =>
    message.role === "assistant" &&
    turnOf(message) === turn &&
    drawn.turns.has(message.id);
  for (let index = call.index; index < sourceRows.length; index += 1) {
    const row = sourceRows[index];
    if (!ofTurn(row)) continue;
    const after =
      index === call.index ? row.segments.slice(call.at + 1) : row.segments;
    const bubble = after
      .map((segment) => courierSegmentKey(row.id, segment.id))
      .find((key) => drawn.bubbles.has(key));
    return bubble === undefined
      ? { under: "turn", key: row.id }
      : { under: "bubble", key: bubble };
  }
  const before = sourceRows.slice(0, call.index);
  const row =
    before.findLast(ofTurn) ??
    before.findLast((message) => drawn.rows.has(message.id));
  return row === undefined ? null : { under: "turn", key: row.id };
}

/**
 * Where each pull request's card goes: where the call that opened it puts it
 * ({@link callAnchors}), matching calls to pull requests within the
 * repository a call names, then the rest in order of their numbers
 * ({@link pairedAnchors}). A pull request with no such call loaded, or more
 * than there are calls, goes where the newest call's card does, or at the
 * end of the newest drawn bot turn when none of the loaded turns opened one,
 * or of the newest drawn row when no bot turn is drawn. While the
 * conversation draws no row
 * at all, as a thread another agent started and the bot answered only in its
 * own prose does not, every card is drawn on its own (`standalone`), even
 * while placeholders of history not loaded yet stand in the list; the first
 * drawn row then places them as above. A card never depends on the agent's
 * prose being drawn.
 */
function pullRequestAnchors(
  sourceRows: ReadonlyArray<ChatMessage>,
  rows: ReadonlyArray<TranscriptListRow>,
  pullRequests: ReadonlyArray<PrLightItem>,
  isOldMessage: ((message: ChatMessage) => boolean) | null,
): PullRequestPlacement {
  if (pullRequests.length === 0) return NO_PULL_REQUEST_CARDS;
  const ordered = pullRequests.toSorted(
    (a, b) => (a.base?.prNumber ?? 0) - (b.base?.prNumber ?? 0),
  );
  const drawn = drawnTurns(rows);
  const newest =
    sourceRows.findLast(
      (message) => message.role === "assistant" && drawn.turns.has(message.id),
    ) ?? sourceRows.findLast((message) => drawn.rows.has(message.id));
  if (newest === undefined) {
    return { ...NO_PULL_REQUEST_CARDS, standalone: ordered };
  }
  const fallback: PullRequestAnchor = { under: "turn", key: newest.id };
  const anchorOf = pairedAnchors(
    ordered,
    callAnchors(sourceRows, drawn, isOldMessage),
    fallback,
    isOldMessage !== null,
  );
  const maps = {
    bubble: new Map<string, PrLightItem[]>(),
    turn: new Map<string, PrLightItem[]>(),
    above: new Map<string, PrLightItem[]>(),
  };
  ordered.forEach((pr) => {
    const paired = anchorOf.get(pr);
    if (paired === null) return;
    const anchor = paired ?? fallback;
    const map = maps[anchor.under];
    const list = map.get(anchor.key);
    if (list === undefined) map.set(anchor.key, [pr]);
    else list.push(pr);
  });
  return {
    byBubble: maps.bubble,
    byMessageId: maps.turn,
    aboveMessageId: maps.above,
    standalone: [],
  };
}

/**
 * Which call each pull request (`ordered`, by number) goes with, the calls
 * taken in the order they ran, each taking the lowest-numbered pull request
 * it may still have. A call that names a repository takes from that
 * repository. One that names none takes the lowest of those no later call
 * names a repository for, so within one repository the order is the number
 * order, as it was before any call named one. A pull request left over goes
 * where the newest call that names no repository or its own puts its card,
 * never under a call naming another while such a call exists; else where the
 * newest call's card does, or `fallback` with no call.
 *
 * In a folded old chat (`folding`), a pull request an old call opened keeps
 * its place in the pairing but gets no card here, its card being in the fold,
 * and one left over gets none either: the conversation shows only pull
 * requests a call below the fold opened. Its anchor is then `null`.
 */
function pairedAnchors(
  ordered: ReadonlyArray<PrLightItem>,
  calls: ReadonlyArray<PullRequestCall>,
  fallback: PullRequestAnchor,
  folding: boolean,
): ReadonlyMap<PrLightItem, PullRequestAnchor | null> {
  const remaining = new Map<string, PrLightItem[]>();
  for (const pr of ordered) {
    const repository = repositoryOfPullRequest(pr);
    const prs = remaining.get(repository);
    if (prs === undefined) remaining.set(repository, [pr]);
    else prs.push(pr);
  }
  // How many calls still to come name each repository: what they reserve.
  const namedAhead = new Map<string, number>();
  for (const call of calls) {
    if (call.repository === null) continue;
    namedAhead.set(call.repository, (namedAhead.get(call.repository) ?? 0) + 1);
  }
  const placed = new Map<PrLightItem, PullRequestAnchor | null>();
  for (const call of calls) {
    let pr: PrLightItem | undefined;
    if (call.repository === null) {
      pr = takeUnreserved(remaining, namedAhead);
    } else {
      namedAhead.set(
        call.repository,
        (namedAhead.get(call.repository) ?? 1) - 1,
      );
      pr = remaining.get(call.repository)?.shift();
    }
    if (pr !== undefined) placed.set(pr, call.old ? null : call.anchor);
  }
  for (const pr of ordered) {
    if (placed.has(pr)) continue;
    placed.set(pr, folding ? null : leftoverAnchor(pr, calls, fallback));
  }
  return placed;
}

/** Where a pull request no call took puts its card: see {@link pairedAnchors}. */
function leftoverAnchor(
  pr: PrLightItem,
  calls: ReadonlyArray<PullRequestCall>,
  fallback: PullRequestAnchor,
): PullRequestAnchor {
  const repository = repositoryOfPullRequest(pr);
  const home = calls.findLast(
    (call) => call.repository === null || call.repository === repository,
  );
  return (home ?? calls.at(-1))?.anchor ?? fallback;
}

function repositoryOfPullRequest(pr: PrLightItem): string {
  return `${pr.repoIdentifier.owner}/${pr.repoIdentifier.repo}`.toLowerCase();
}

/**
 * The lowest-numbered pull request left that no call still to come names a
 * repository for: a repository keeps as many as those calls, its highest.
 * Taken out of `remaining`; `undefined` when every one left is reserved.
 */
function takeUnreserved(
  remaining: ReadonlyMap<string, PrLightItem[]>,
  namedAhead: ReadonlyMap<string, number>,
): PrLightItem | undefined {
  let best: PrLightItem[] | undefined;
  for (const [repository, prs] of remaining) {
    if (prs.length <= (namedAhead.get(repository) ?? 0)) continue;
    if (best === undefined || prNumberOf(prs[0]) < prNumberOf(best[0])) {
      best = prs;
    }
  }
  return best?.shift();
}

function prNumberOf(pr: PrLightItem): number {
  return pr.base?.prNumber ?? 0;
}
