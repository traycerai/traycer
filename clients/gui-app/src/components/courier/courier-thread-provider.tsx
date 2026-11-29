import { useCallback, useMemo, type ReactNode } from "react";
import type { PrLightItem } from "@traycer/protocol/host/pr-schemas";
import {
  CourierChatIdContext,
  CourierPullRequestCardsContext,
  CourierThreadContext,
  type CourierPullRequestCards,
} from "@/components/courier/courier-thread-context";
import { courierThreadMarks } from "@/components/courier/courier-thread-marks";
import { useCourierUnseenOnShow } from "@/components/courier/use-courier-chat";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { useOwnerPrItems } from "@/hooks/pr/use-owner-pr-references";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { makePrDetailTile } from "@/lib/pr/pr-detail-tile";
import { useSampledNow } from "@/lib/relative-time";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";

const NO_PULL_REQUEST_CARDS: ReadonlyMap<
  string,
  ReadonlyArray<PrLightItem>
> = new Map();

/**
 * A bot chat's groups and separators over the rows the list draws, and
 * the pull requests the chat opened, for the rows to read. Its own component
 * so the clock it reads re-renders only this provider: the marks change only
 * when the rows or the local day do, and `children` is the same element on a
 * tick, so nothing below re-renders for one.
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
  const marks = useMemo(
    () => courierThreadMarks(rows, today, unseen),
    [rows, today, unseen],
  );
  const pullRequests = useOwnerPrItems({
    hostId: hostId ?? "",
    epicId,
    ownerId: chatId,
    ownerKind: "chat",
    enabled: hostId !== null,
  });
  const { openTile } = useEpicTileNavigation();
  const open = useCallback(
    (pr: PrLightItem) => {
      if (hostId === null || pr.base === null || pr.githubHost === null) {
        return;
      }
      openTile(
        tileIntent(
          makePrDetailTile({
            hostId,
            githubHost: pr.githubHost,
            owner: pr.base.owner,
            repo: pr.base.repo,
            prNumber: pr.base.prNumber,
            name: `${pr.base.repo} #${pr.base.prNumber}`,
          }),
          { epicId },
          "explicit",
          "direct_ui",
        ),
        "user",
      );
    },
    [epicId, hostId, openTile],
  );
  const byMessageId = useMemo(
    () => pullRequestAnchors(sourceRows, rows, pullRequests),
    [sourceRows, rows, pullRequests],
  );
  const cards = useMemo<CourierPullRequestCards>(
    () => ({ byMessageId, open }),
    [byMessageId, open],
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

/**
 * Where each pull request's card goes: under the first drawn bot turn at or
 * after the turn whose call opened it, matching calls to pull requests in
 * order of their numbers. A pull request with no such call loaded, or more
 * than there are calls, goes under the newest such turn, or the newest drawn
 * bot turn when none of the loaded turns opened one.
 */
function pullRequestAnchors(
  sourceRows: ReadonlyArray<ChatMessage>,
  rows: ReadonlyArray<TranscriptListRow>,
  pullRequests: ReadonlyArray<PrLightItem>,
): ReadonlyMap<string, ReadonlyArray<PrLightItem>> {
  if (pullRequests.length === 0) return NO_PULL_REQUEST_CARDS;
  const drawn = new Set<string>();
  for (const row of rows) {
    if (row.kind === "placeholder") continue;
    if (row.model.role === "assistant") drawn.add(row.model.id);
  }
  if (drawn.size === 0) return NO_PULL_REQUEST_CARDS;
  const anchors: string[] = [];
  let lastDrawn: string | null = null;
  let waiting = 0;
  for (const message of sourceRows) {
    if (message.role !== "assistant") continue;
    if (message.segments.some(opensPullRequest)) waiting += 1;
    if (!drawn.has(message.id)) continue;
    lastDrawn = message.id;
    for (; waiting > 0; waiting -= 1) anchors.push(message.id);
  }
  if (lastDrawn === null) return NO_PULL_REQUEST_CARDS;
  const newest = lastDrawn;
  const ordered = pullRequests.toSorted(
    (a, b) => (a.base?.prNumber ?? 0) - (b.base?.prNumber ?? 0),
  );
  const byMessageId = new Map<string, PrLightItem[]>();
  ordered.forEach((pr, index) => {
    const anchor = anchors.at(Math.min(index, anchors.length - 1)) ?? newest;
    const list = byMessageId.get(anchor);
    if (list === undefined) byMessageId.set(anchor, [pr]);
    else list.push(pr);
  });
  return byMessageId;
}
