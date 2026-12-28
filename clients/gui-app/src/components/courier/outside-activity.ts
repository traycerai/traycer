import {
  EAGER_TAIL_ROW_COUNT,
  skeletonOrdinalByRowId,
} from "@/stores/chats/transcript-window";
import { activityTargetOrdinal } from "./outside-fold-open";
import { formatCount } from "@/lib/format-count";
import {
  connectorProviderLabel,
  savedWriterName,
} from "@traycer/protocol/environment/connector-provider-labels";
import type {
  OutsideArrival,
  OutsidePost,
  RowSkeletonEntry,
} from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type {
  BotSend,
  TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";

export type ActivitySource = Exclude<TranscriptListRow, { kind: "fold" }>;
export interface OutsidePart {
  readonly row: ActivitySource;
  readonly at: number;
  readonly arrival: OutsideArrival | null;
  readonly post: OutsidePost | null;
  /** The index represents folded work beside a post by the post alone. */
  readonly placementPost?: OutsidePost;
  /** An explicit reply on a folded block, independent of the turn input. */
  readonly stampedAnswer?: string;
  readonly answers: string | undefined;
  readonly send: BotSend | null;
  /** A failed send can answer a writer on the other side of a line boundary. */
  readonly recipient?: OutsidePart;
}

export interface Conversation {
  readonly id: string;
  readonly place: string;
  readonly name: string;
  readonly provider: string;
  readonly parts: OutsidePart[];
  at: number;
  count: number;
  answered: number;
  resolved: number;
  unanswered: number;
  held?: number;
  active: number;
  failed: number;
}

export interface ActivityLine {
  readonly id: string;
  readonly day: number;
  readonly providers: readonly string[];
  readonly name: string;
  readonly counts: readonly string[];
  readonly conversations: readonly Conversation[];
  readonly answered: number;
  readonly unanswered: number;
  readonly count: number;
  readonly held?: number;
  readonly active: number;
  readonly failed: number;
  readonly complete: boolean;
  readonly replySearchAfter: number | null;
}

export interface Delivery {
  readonly arrivals: Map<string, OutsidePart>;
  readonly posted: Set<string>;
  readonly stampedAnswers: Set<string>;
  readonly checking: Set<string>;
  readonly failed: Set<string>;
}

export function deliveries(): Delivery {
  return {
    arrivals: new Map(),
    posted: new Set(),
    stampedAnswers: new Set(),
    checking: new Set(),
    failed: new Set(),
  };
}

/** Older posts and turn fallbacks can name the row, explicit replies the delivery. */
export function hasReplyFor(
  ids: ReadonlySet<string>,
  arrival: OutsideArrival,
): boolean {
  return (
    ids.has(arrival.messageId) ||
    (arrival.deliveryId !== undefined && ids.has(arrival.deliveryId))
  );
}

export function recordDelivery(
  index: Delivery,
  post: Pick<OutsidePost, "answers" | "status">,
): void {
  if (post.answers !== undefined && post.status !== "dismissed")
    index[post.status].add(post.answers);
}

function placeNoun(provider: string): string {
  switch (provider) {
    case "github":
    case "gitlab":
      return "repositories";
    case "linear":
    case "jira":
      return "issues";
    case "sentry":
      return "projects";
    case "pagerduty":
      return "services";
    case "slack":
    case "discord":
      return "channels";
    default:
      return "places";
  }
}

type LinePlace = Pick<Conversation, "provider" | "name">;

function lineName(
  places: ReadonlyMap<string, LinePlace>,
  providers: readonly string[],
  posted: number,
  complete: boolean,
): string {
  const first = places.values().next().value;
  if (!first) return "Activity";
  if (!complete && places.size > 1) return "Activity";
  if (providers.length > 3) return `${formatCount(providers.length)} services`;
  if (providers.length > 1) {
    const names = providers.map((provider) => connectorProviderLabel(provider));
    const last = names.pop();
    return `${names.join(", ")} and ${last}`;
  }
  if (places.size > 1) {
    let known = 0;
    for (const place of places.values()) if (place.name) known++;
    return known > 1
      ? `${formatCount(known)} ${placeNoun(first.provider)}`
      : connectorProviderLabel(first.provider);
  }
  const name = first.name || connectorProviderLabel(first.provider);
  if (!complete || posted === 0) return name;
  return posted === 1
    ? `Sent to ${name}`
    : `Sent ${formatCount(posted)} messages to ${name}`;
}

type CountKind = OutsideArrival["category"] | "alert";

function postCountKind(
  { provider, conversation }: OutsideArrival,
  id: string | null | undefined,
): CountKind {
  // Linear's issue/session thread can start with an assignment or mention.
  // Ordinary comment threads use issue#comment.
  if (provider === "linear" && conversation.includes("/")) return "event";
  if (provider === "jira") {
    if (!id || id.startsWith("asked:")) return "event";
    if (id.startsWith("issue:") || id.startsWith("assigned:")) return "issue";
  }
  // Descriptions and review bodies have different anchors from comments.
  if (
    provider === "github" &&
    (!id || /^(?:issue-|discussion-|#\d+\/pullrequestreview-)/.test(id))
  )
    return "event";
  return "comment";
}

function cardCountKind(provider: string, kind: string | undefined): CountKind {
  if (provider === "sentry" && kind === "Alert triggered") return "alert";
  if (provider === "jira" && kind?.startsWith("Comment ")) return "comment";
  if (provider === "linear" && kind?.startsWith("Session ")) return "event";
  return "issue";
}

/** Refine the count without changing the category used to track replies. */
function countKind(part: OutsidePart, arrival: OutsideArrival): CountKind {
  const { category, provider } = arrival;
  const external =
    part.row.kind === "hydrated" ? part.row.model.externalMessage : undefined;
  if (category === "comment")
    return postCountKind(arrival, external?.place?.message);
  if (category !== "issue") return category;
  // The index alone has neither the post id nor the event card's facts.
  if (!external && (provider === "jira" || provider === "sentry"))
    return "event";
  const kind = external?.event?.facts[0];
  return cardCountKind(provider, kind);
}

function noun(kinds: ReadonlySet<CountKind>, count: number): string {
  const first = kinds.values().next().value;
  let kind = kinds.size === 1 ? first : "event";
  if (kinds.size === 2 && kinds.has("comment") && kinds.has("message"))
    kind = "message";
  return `${formatCount(count)} ${kind ?? "event"}${count === 1 ? "" : "s"}`;
}

function partSource(
  part: OutsidePart,
  index: Delivery,
  post: OutsidePost | null,
) {
  const answers = post ? post.answers : part.answers;
  const target =
    answers === undefined ? undefined : index.arrivals.get(answers)?.arrival;
  const samePlace =
    target &&
    post &&
    post.provider === target.provider &&
    post.placeId === target.placeId;
  return part.arrival ?? (samePlace ? target : post) ?? target;
}

interface ReplyPosition {
  readonly line: OutsidePart[];
  last: OutsidePart;
}

function replyPosition(
  part: OutsidePart,
  index: Delivery,
  questions: ReadonlyMap<OutsideArrival, ReplyPosition>,
) {
  if (part.stampedAnswer) {
    const question = index.arrivals.get(part.stampedAnswer)?.arrival;
    return question ? questions.get(question) : undefined;
  }
  const post = part.post ?? part.placementPost;
  if (post?.status !== "posted" || post.answers === undefined) return;
  const source = partSource(part, index, post);
  return source && "messageId" in source ? questions.get(source) : undefined;
}

// Cut intervals first so a moved answer cannot change the next line's anchor.
// Indexed and loaded rows must give the same answer the same position.
export function groupPostedAnswers(
  order: readonly (TranscriptListRow | { parts: OutsidePart[] })[],
  index: Delivery,
): void {
  if (!index.posted.size && !index.stampedAnswers.size) return;
  const questions = new Map<OutsideArrival, ReplyPosition>();
  const moves = new Map<OutsidePart, OutsidePart[]>();
  for (const item of order) {
    if ("kind" in item) continue;
    for (const part of item.parts) {
      const { arrival } = part;
      if (
        arrival &&
        (hasReplyFor(index.posted, arrival) ||
          hasReplyFor(index.stampedAnswers, arrival))
      )
        questions.set(arrival, { line: item.parts, last: part });
      const earlier = replyPosition(part, index, questions);
      if (!earlier) continue;
      // An indexed reply on this line still precedes any later answers.
      if (earlier.line === item.parts) {
        earlier.last = part;
        continue;
      }
      const replies = moves.get(earlier.last);
      if (replies) replies.push(part);
      else moves.set(earlier.last, [earlier.last, part]);
      moves.set(part, []);
    }
  }
  if (!moves.size) return;
  for (const item of order) {
    if ("kind" in item || !item.parts.some((part) => moves.has(part))) continue;
    item.parts = item.parts.flatMap((part) => moves.get(part) ?? part);
  }
}

function conversationSource(part: OutsidePart, index: Delivery) {
  // A missing question still rules out the first post's conversation.
  if (part.stampedAnswer)
    return index.arrivals.get(part.stampedAnswer)?.arrival;
  return partSource(part, index, part.post ?? part.placementPost ?? null);
}

function conversationFor(
  part: OutsidePart,
  index: Delivery,
  groups: Map<string, Conversation>,
): Conversation {
  const source = conversationSource(part, index);
  const provider = source?.provider ?? "";
  const place = JSON.stringify([provider, source?.placeId]);
  const id = JSON.stringify([
    place,
    source?.conversation ?? part.answers ?? part.row.key,
  ]);
  const known = groups.get(id);
  if (known) return known;
  // A saved Slack direct title can predate removal of account ids.
  const name =
    source?.provider === "slack" && source.placeId.startsWith("D")
      ? savedWriterName({ provider, displayName: source.name })
      : source?.name;
  const group: Conversation = {
    id,
    place,
    provider,
    name: name || (provider ? connectorProviderLabel(provider) : "Activity"),
    parts: [],
    at: part.at,
    count: 0,
    answered: 0,
    resolved: 0,
    unanswered: 0,
    active: 0,
    failed: 0,
  };
  groups.set(id, group);
  return group;
}

function priority(group: Conversation): number {
  if (group.failed) return 0;
  return group.active || group.held ? 1 : 2;
}

// A channel post can answer a message even when direct replies are unavailable.
export function canHaveActivityReply(arrival: OutsideArrival): boolean {
  return arrival.replyable || arrival.category === "message";
}

function countMessage(
  group: Conversation,
  arrival: OutsideArrival,
  index: Delivery,
): void {
  const { activity, replyable, count } = arrival;
  const answered =
    arrival.workerAnswer !== undefined || hasReplyFor(index.posted, arrival);
  // Older indexes marked every trigger delivery active, even after its turn.
  const active =
    (activity === "active" &&
      (arrival.category === "message" || arrival.category === "comment")) ||
    hasReplyFor(index.checking, arrival);
  if (active) group.active += count;
  if (answered) group.answered += count;
  else if (
    replyable &&
    !active &&
    activity === "ended" &&
    !hasReplyFor(index.failed, arrival)
  )
    group.unanswered += count;
}

interface Interval {
  id: string;
  day: number;
  parts: readonly OutsidePart[];
  replySearchAfter: number | null;
  complete: boolean;
}

interface Incident {
  at: number;
  resolved: boolean;
  group: Conversation;
}

function countIncidents(
  group: Conversation,
  arrival: OutsideArrival,
  incidents: Map<string, Incident>,
): boolean {
  const known = arrival.incidents ?? [];
  for (const incident of known) {
    const key = JSON.stringify([group.place, incident.id]);
    const prior = incidents.get(key);
    if (prior) group.count--;
    if (!prior || prior.at <= incident.at)
      incidents.set(key, {
        ...incident,
        group,
      });
  }
  return known.length >= arrival.count;
}

function recordPart(group: Conversation, part: OutsidePart, index: Delivery) {
  const { post } = part;
  const recipient =
    post?.status === "failed" && part.answers !== undefined
      ? index.arrivals.get(part.answers)
      : undefined;
  group.parts.push(recipient ? { ...part, recipient } : part);
  group.at = Math.max(group.at, part.at);
  if (post?.status === "failed") group.failed++;
  if (
    post?.status === "checking" &&
    (part.answers === undefined || !index.arrivals.has(part.answers))
  )
    group.active++;
}

function countIncidentStates(
  incidents: Iterable<Incident>,
  knownResolution: boolean,
): void {
  for (const incident of incidents) {
    if (knownResolution && incident.resolved) incident.group.resolved++;
  }
}

function recordPlace(
  places: Map<string, LinePlace>,
  group: Conversation,
  source: OutsideArrival | OutsidePost,
): void {
  // A name can arrive on any thread, even after the tab heading was set.
  if (places.get(group.place)?.name) return;
  let name = source.name.trim();
  if (name && source.provider === "slack" && source.placeId.startsWith("D"))
    name = group.name;
  places.set(group.place, { provider: group.provider, name });
}

function collect(parts: readonly OutsidePart[], index: Delivery) {
  const groups = new Map<string, Conversation>();
  const places = new Map<string, LinePlace>();
  const kinds = new Set<CountKind>();
  const incidents = new Map<string, Incident>();
  const counted = new Set<string>();
  let posted = 0;
  let postsOnly = true;
  let knownResolution = true;
  for (const part of parts) {
    const group = conversationFor(part, index, groups);
    recordPart(group, part, index);
    const { arrival, post } = part;
    const source = arrival ?? post;
    if (!source) continue;
    recordPlace(places, group, source);
    if (post?.status === "posted") posted++;
    else postsOnly = false;
    if (!arrival) continue;
    const delivery = arrival.deliveryId ?? arrival.messageId;
    if (counted.has(delivery)) continue;
    counted.add(delivery);
    if (arrival.count > 0) kinds.add(countKind(part, arrival));
    group.count += arrival.count;
    if (part.row.kind === "hydrated" && part.row.model.heldOutside) {
      group.held = (group.held ?? 0) + arrival.count;
    } else if (arrival.category === "incident") {
      if (index.checking.has(arrival.messageId)) group.active++;
      if (!countIncidents(group, arrival, incidents)) knownResolution = false;
    } else countMessage(group, arrival, index);
  }
  countIncidentStates(incidents.values(), knownResolution);
  return { groups, places, kinds, posted, postsOnly };
}

function activityCounts(
  conversations: readonly Conversation[],
  kinds: ReadonlySet<CountKind>,
  complete: boolean,
) {
  const sum = (
    field:
      | "resolved"
      | "answered"
      | "unanswered"
      | "count"
      | "active"
      | "failed",
  ) => conversations.reduce((n, group) => n + group[field], 0);
  const count = sum("count"),
    resolved = sum("resolved"),
    answered = sum("answered"),
    unanswered = sum("unanswered"),
    active = sum("active"),
    failed = sum("failed");

  const held = conversations.reduce((n, group) => n + (group.held ?? 0), 0);
  const counts: string[] = [];
  if (complete) {
    if (count) counts.push(noun(kinds, count));
    if (answered) counts.push(`${formatCount(answered)} answered`);
    if (resolved) counts.push(`${formatCount(resolved)} resolved`);
    if (held) counts.push(`${formatCount(held)} held`);
    if (active) counts.push(`${formatCount(active)} in progress`);
    if (failed) counts.push(`${formatCount(failed)} not sent`);
  } else if (failed) counts.push("Not sent");
  return {
    counts,
    count,
    answered,
    unanswered,
    active,
    failed,
    ...(held ? { held } : {}),
  };
}

export function activityLine(
  { id, day, parts, complete, replySearchAfter }: Interval,
  index: Delivery,
): ActivityLine {
  const { groups, places, kinds, posted, postsOnly } = collect(parts, index);
  if (!places.size) {
    for (const group of groups.values())
      if (group.provider) places.set(group.place, group);
  }
  const providers = [
    ...new Set([...places.values()].map((place) => place.provider)),
  ];
  const conversations = [...groups.values()].sort(
    (a, b) => priority(a) - priority(b) || b.at - a.at,
  );
  const totals = activityCounts(conversations, kinds, complete);
  return {
    id,
    day,
    providers,
    name: lineName(places, providers, postsOnly ? posted : 0, complete),
    ...totals,
    replySearchAfter:
      totals.answered === totals.count ? null : replySearchAfter,
    conversations,
    complete,
  };
}

function byPlace(groups: readonly Conversation[]): Map<string, Conversation[]> {
  const places = new Map<string, Conversation[]>();
  for (const group of groups) {
    const list = places.get(group.place);
    if (list) list.push(group);
    else places.set(group.place, [group]);
  }
  return places;
}

/** The tab gives failed sends their own section, then each place one heading. */
export function orderedConversations(
  groups: readonly Conversation[],
): Conversation[] {
  const newest = groups.toSorted((a, b) => b.at - a.at);
  const places = byPlace(newest.filter((group) => !group.failed));
  return [
    ...newest.filter((group) => group.failed),
    ...Array.from(places.values()).flat(),
  ];
}

export interface ActivityPreview {
  readonly group: Conversation;
  readonly latest: OutsidePart;
  readonly failure: OutsidePart | null;
}

export interface ActivityCard {
  readonly group: Conversation;
  readonly counts: readonly string[];
  readonly rows: readonly ActivityPreview[];
}

function newest(parts: readonly OutsidePart[]): OutsidePart {
  return parts.reduce((a, b) => (a.at > b.at ? a : b));
}

/** A later answer or background step must not displace the incoming message. */
function previewRow(groups: readonly Conversation[]): ActivityPreview {
  const parts = groups.flatMap((group) => group.parts);
  const arrivals = parts.filter((part) => part.arrival);
  const messages = arrivals.length
    ? arrivals
    : parts.filter((part) => part.post);
  const latest = newest(messages.length ? messages : parts);
  const failed = parts.filter((part) => part.post?.status === "failed");
  const failure = failed.length ? newest(failed) : null;
  return { group: groups[0], latest, failure };
}

function byPriority(a: ActivityPreview, b: ActivityPreview): number {
  return priority(a.group) - priority(b.group) || b.latest.at - a.latest.at;
}

export function previewConversations(line: ActivityLine): ActivityCard[] {
  // A bot step can lack a target until its body arrives. Keep it in Show all,
  // but only make cards for places the index or the loaded messages identify.
  const placed = line.conversations.filter((group) => group.provider !== "");
  const places = byPlace(placed);
  if (places.size === 1) {
    const rows = placed
      .map((group) => previewRow([group]))
      .sort(byPriority)
      .slice(0, 3);
    return [{ group: rows[0].group, counts: [], rows }];
  }
  return Array.from(places.values(), previewRow)
    .sort(byPriority)
    .slice(0, 4)
    .map((row) => {
      const groups = places.get(row.group.place) ?? [];
      const kinds = new Set<CountKind>();
      for (const group of groups) {
        for (const part of group.parts) {
          const { arrival } = part;
          if (arrival?.count) kinds.add(countKind(part, arrival));
        }
      }
      const { counts } = activityCounts(groups, kinds, line.complete);
      return { group: row.group, counts, rows: [row] };
    });
}

export interface ActivityItem {
  readonly line: ActivityLine;
  readonly open: boolean;
  readonly content:
    | { kind: "head"; sends: readonly BotSend[] }
    | {
        kind: "preview";
        cards: readonly ActivityCard[];
        expanded: ReadonlySet<string>;
        more: boolean;
      }
    | { kind: "thread"; group: Conversation };
  readonly demand: readonly number[];
}

/** Without activity facts the saved source must load first. Once found,
 * hold the line and its boundaries only where the index cannot describe them. */
export function activityTabOrdinals(
  line: ActivityLine | undefined,
  rows: readonly TranscriptListRow[],
  skeleton: readonly (RowSkeletonEntry | undefined)[] | undefined,
  legacyMember: string | undefined,
): number[] {
  if (!skeleton) return [];
  const saved =
    legacyMember === undefined
      ? undefined
      : activityTargetOrdinal(skeletonOrdinalByRowId(skeleton), legacyMember);
  if (!line && legacyMember !== undefined)
    return saved === undefined ? [] : [saved];
  if (!line)
    return skeleton.flatMap((entry, at) =>
      entry?.outside?.kind === "mixed" ? [at] : [],
    );
  const needed = new Set<number>();
  const include = (row: TranscriptListRow | undefined) => {
    const at = row?.ordinal;
    if (
      at !== null &&
      at !== undefined &&
      (legacyMember !== undefined || skeleton[at]?.outside?.kind === "mixed")
    )
      needed.add(at);
  };
  for (const group of line.conversations)
    for (const part of group.parts) include(part.row);
  const head = rows.findIndex((row) => row.key === line.id);
  if (head >= 0) {
    include(rows[head - 1]);
    let after = head + 1;
    while (after < rows.length) {
      const row = rows[after];
      if (row.kind !== "hydrated" || row.activity?.line !== line) break;
      after++;
    }
    include(rows[after]);
    if (saved !== undefined) {
      // The store combines consecutive holds into a single range. A loaded
      // boundary already tells us where the line ends.
      const includePage = (start: number, step: -1 | 1) => {
        for (let i = 0; i < EAGER_TAIL_ROW_COUNT; i++) {
          const index = start + i * step;
          if (index < 0 || index >= rows.length) break;
          const row = rows[index];
          if (row.kind !== "placeholder" || row.unavailable || !row.entry)
            break;
          needed.add(row.ordinal);
          // Check the row just after the saved member on its own. It may be
          // the person's message separating this activity from a later one.
          if (row.ordinal === saved + 1) break;
        }
      };
      includePage(head - 1, -1);
      includePage(after, 1);
    }
  }
  return [...needed];
}

export function activityTabWaiting(
  rows: readonly TranscriptListRow[],
  demand: readonly number[],
  indexComplete: boolean,
): boolean {
  if (!indexComplete) return true;
  if (!demand.length) return false;
  const needed = new Set(demand);
  return rows.some(
    (row) =>
      row.kind === "placeholder" && !row.unavailable && needed.has(row.ordinal),
  );
}

export function conversationPreviewParts(group: Conversation) {
  const first = group.parts.find((part) => part.arrival) ?? group.parts[0];
  const question = first.arrival;
  const reply =
    question === null
      ? undefined
      : group.parts.findLast(
          (part) =>
            part.post?.status === "posted" &&
            part.answers !== undefined &&
            (part.answers === question.messageId ||
              part.answers === question.deliveryId),
        );
  return { first, reply };
}

export function conversationDemand(
  group: Conversation,
  expanded: boolean,
): number[] {
  const { first, reply } = conversationPreviewParts(group);
  const needed = expanded
    ? group.parts
    : group.parts.filter(
        (p) => p === first || p === reply || p.post?.status === "failed",
      );
  return [
    ...new Set(
      needed.flatMap(({ row }) => (row.ordinal === null ? [] : [row.ordinal])),
    ),
  ];
}

type HoldRows = (ordinals: readonly number[]) => () => void;

/** Legend mounts and recycles several conversations in one commit. Publish
 * their union once, so no intermediate subset starts a required read. */
export function activityTabDemand(hold: HoldRows): HoldRows {
  const mounted = new Set<readonly number[]>();
  let release: (() => void) | undefined;
  let scheduled = false;
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      release?.();
      const rows = new Set<number>();
      for (const ordinals of mounted)
        for (const ordinal of ordinals) rows.add(ordinal);
      release = rows.size ? hold([...rows]) : undefined;
    });
  }
  return (ordinals) => {
    mounted.add(ordinals);
    schedule();
    return () => {
      mounted.delete(ordinals);
      schedule();
    };
  };
}
