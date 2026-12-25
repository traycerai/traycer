import type { ChatFindSearch } from "@/components/chat/chat-find-index";
import { drawnComposerText } from "@/components/chat/composer/content-renderer/drawn-composer-text";
import {
  externalSenderName,
  slackSenderName,
} from "@/components/chat/external-sender-label";
import { COURIER_QUOTE_BLOCKS_SHOWN } from "@/components/courier/courier-reply-quote";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { findTextMatches } from "@traycer/protocol/common/find-text";
import { plainText } from "../parse-markdown";
import type { ListItem } from "../segments/items";
import {
  agentMessagePlace,
  findWork,
  type WorkPlace,
} from "../segments/work/find";
import { cardTexts } from "./card-text";

/** An item of the list that shows the searched text. */
export interface LoadedMatch {
  readonly key: string;
  /** The stored records it is drawn from, which is what the computer names. */
  readonly records: readonly string[];
  readonly ordinal: number | null;
  /** What to open inside the item to see the text, or null when it shows it. */
  readonly place: WorkPlace | null;
}

type Found = Pick<LoadedMatch, "place">;
const SHOWN: Found = { place: null };

/** Searches the list's items, reading an item it has already read only once. */
export function itemSearch(): (
  items: readonly ListItem[],
  search: ChatFindSearch,
) => readonly LoadedMatch[] {
  let answers = new WeakMap<ListItem, Found | null>();
  let last: ChatFindSearch | null = null;
  return (items, search) => {
    if (search !== last) answers = new WeakMap();
    last = search;
    const found = items.flatMap((item) => {
      let answer = answers.get(item);
      if (answer === undefined) {
        answer = lookIn(item, search);
        answers.set(item, answer);
      }
      return answer === null ? [] : [{ item, place: answer.place }];
    });
    if (found.length === 0) return [];
    const records = recordsByRow(items);
    return found.map(({ item, place }) => ({
      key: item.key,
      records: records.get(item.rowId) ?? [item.rowId],
      ordinal: item.ordinal,
      place,
    }));
  };
}

/** A turn's cards and work name no record, but its other items do. */
function recordsByRow(
  items: readonly ListItem[],
): ReadonlyMap<string, readonly string[]> {
  const records = new Map<string, readonly string[]>();
  for (const item of items) {
    if (records.has(item.rowId)) continue;
    if ("message" in item) {
      const { turnMessageIds, persistentMessageId, id } = item.message;
      records.set(item.rowId, turnMessageIds ?? [persistentMessageId ?? id]);
    }
  }
  for (const item of items)
    if (
      "turn" in item &&
      item.turn.messageId !== null &&
      !records.has(item.rowId)
    )
      records.set(item.rowId, [item.turn.messageId]);
  return records;
}

const MARKS = /[*_~`\\[\]]/g;

/** Whether an item shows the text, reading as little of it as it can. */
function lookIn(item: ListItem, search: ChatFindSearch): Found | null {
  const { query, matchCase } = search;
  const matches = (text: string) =>
    findTextMatches(text, query, matchCase).length > 0;
  // Laying Markdown out is the slow part, so its source is asked first.
  const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const matchesMarkdown = (markdown: string) => {
    const source = markdown.replace(MARKS, "").toLowerCase();
    return (
      words.every((word) => source.includes(word)) &&
      matches(plainText(markdown))
    );
  };
  switch (item.kind) {
    case "reply":
      return matchesMarkdown(item.text) || item.nextSteps.some(matches)
        ? SHOWN
        : null;
    case "prose":
      return matchesMarkdown(item.text) ? SHOWN : null;
    case "person": {
      const { message } = item;
      if (matches(senderOf(message))) return SHOWN;
      // A long message is folded past its first lines.
      const id = `person:${item.key}`;
      return matches(wordsOf(message))
        ? { place: { blockId: id, rows: [id] } }
        : null;
    }
    case "work": {
      const place = findWork(item.item, {
        words: matches,
        markdown: matchesMarkdown,
      });
      return place && { place };
    }
    case "agent-message":
      return matchesMarkdown(item.message.content)
        ? { place: agentMessagePlace(item.message) }
        : null;
    case "card":
    case "notice":
      return cardTexts(item.segment).some(matches) ? SHOWN : null;
    case "answer":
    case "system":
      return matches(item.message.content) ? SHOWN : null;
    default:
      return null;
  }
}

function senderOf({ externalMessage, slackMessage }: ChatMessage): string {
  if (externalMessage !== undefined)
    return externalSenderName(externalMessage.sender);
  return slackMessage === undefined ? "" : slackSenderName(slackMessage);
}

function wordsOf(message: ChatMessage): string {
  return message.structuredContent === null
    ? message.content
    : drawnComposerText(message.structuredContent, COURIER_QUOTE_BLOCKS_SHOWN);
}
