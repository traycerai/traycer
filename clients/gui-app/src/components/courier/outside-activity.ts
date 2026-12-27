import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import type {
  OutsideArrival,
  OutsidePost,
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
  readonly answers: string | undefined;
  readonly send: BotSend | null;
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
  readonly active: number;
  readonly failed: number;
  readonly complete: boolean;
}

export interface Delivery {
  readonly arrivals: Map<string, OutsideArrival>;
  readonly posted: Set<string>;
  readonly checking: Set<string>;
  readonly failed: Set<string>;
}

export function deliveries(): Delivery {
  return {
    arrivals: new Map(),
    posted: new Set(),
    checking: new Set(),
    failed: new Set(),
  };
}

export function recordDelivery(index: Delivery, post: OutsidePost): void {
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

function lineName(
  places: ReadonlyMap<string, Conversation>,
  providers: readonly string[],
  postsOnly: boolean,
  posted: number,
): string {
  const first = places.values().next().value;
  if (!first) return "Activity";
  if (providers.length > 3) return `${String(providers.length)} services`;
  if (providers.length > 1) {
    const names = providers.map((provider) => connectorProviderLabel(provider));
    const last = names.pop();
    return `${names.join(", ")} and ${last}`;
  }
  if (places.size > 1)
    return `${String(places.size)} ${placeNoun(first.provider)}`;
  if (!postsOnly || posted === 0) return first.name;
  return posted === 1
    ? `Sent to ${first.name}`
    : `Sent ${String(posted)} messages to ${first.name}`;
}

function noun(
  kinds: ReadonlySet<OutsideArrival["category"]>,
  count: number,
): string {
  const first = kinds.values().next().value;
  let kind = kinds.size === 1 ? first : "event";
  if (kinds.size === 2 && kinds.has("comment") && kinds.has("message"))
    kind = "message";
  return `${String(count)} ${kind ?? "event"}${count === 1 ? "" : "s"}`;
}

function partSource(part: OutsidePart, index: Delivery) {
  const target =
    part.answers === undefined ? undefined : index.arrivals.get(part.answers);
  const samePlace =
    target &&
    part.post &&
    part.post.provider === target.provider &&
    part.post.placeId === target.placeId;
  return part.arrival ?? (samePlace ? target : part.post) ?? target;
}

function conversationFor(
  part: OutsidePart,
  index: Delivery,
  groups: Map<string, Conversation>,
): Conversation {
  const source = partSource(part, index);
  const provider = source?.provider ?? "";
  const place = JSON.stringify([provider, source?.placeId]);
  const id = JSON.stringify([
    place,
    source?.conversation ?? part.answers ?? part.row.key,
  ]);
  const known = groups.get(id);
  if (known) return known;
  const group: Conversation = {
    id,
    place,
    provider,
    name:
      source?.name ||
      (provider ? connectorProviderLabel(provider) : "Activity"),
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
  return group.active ? 1 : 2;
}

function countMessage(
  group: Conversation,
  arrival: OutsideArrival,
  index: Delivery,
): void {
  const { messageId, activity, replyable, count } = arrival;
  const answered = index.posted.has(messageId);
  const active = activity === "active" || index.checking.has(messageId);
  if (active) group.active += count;
  if (!replyable) return;
  if (answered) group.answered += count;
  else if (!active && activity === "ended" && !index.failed.has(messageId))
    group.unanswered += count;
}

interface Interval {
  id: string;
  day: number;
  parts: readonly OutsidePart[];
  complete: boolean;
}

interface Incident {
  at: number;
  resolved: boolean;
  active: boolean;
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
        active: arrival.activity === "active",
      });
  }
  return known.length >= arrival.count;
}

function countPost(group: Conversation, part: OutsidePart, index: Delivery) {
  const { post } = part;
  if (post?.status === "failed") group.failed++;
  if (
    post?.status === "checking" &&
    (part.answers === undefined || !index.arrivals.has(part.answers))
  )
    group.active++;
}

function collect(parts: readonly OutsidePart[], index: Delivery) {
  const groups = new Map<string, Conversation>();
  const places = new Map<string, Conversation>();
  const kinds = new Set<OutsideArrival["category"]>();
  const incidents = new Map<string, Incident>();
  const counted = new Set<string>();
  let posted = 0;
  let postsOnly = true;
  let knownResolution = true;
  for (const part of parts) {
    const group = conversationFor(part, index, groups);
    group.parts.push(part);
    group.at = Math.max(group.at, part.at);
    if (group.provider) places.set(group.place, group);
    const { arrival, post } = part;
    if (post?.status === "posted") posted++;
    else postsOnly = false;
    countPost(group, part, index);
    if (!arrival || counted.has(arrival.messageId)) continue;
    counted.add(arrival.messageId);
    if (arrival.count > 0) kinds.add(arrival.category);
    group.count += arrival.count;
    if (arrival.category === "incident") {
      if (!countIncidents(group, arrival, incidents)) knownResolution = false;
    } else countMessage(group, arrival, index);
  }
  for (const incident of incidents.values()) {
    if (incident.active) incident.group.active++;
    if (knownResolution && incident.resolved) incident.group.resolved++;
  }
  return { groups, places, kinds, posted, postsOnly };
}

function activityCounts(
  conversations: readonly Conversation[],
  kinds: ReadonlySet<OutsideArrival["category"]>,
  complete: boolean,
) {
  const sum = (
    field: "resolved" | "answered" | "unanswered" | "count" | "active" | "failed",
  ) => conversations.reduce((n, group) => n + group[field], 0);
  const count = sum("count"),
    resolved = sum("resolved"),
    answered = sum("answered"),
    unanswered = sum("unanswered"),
    active = sum("active"),
    failed = sum("failed");

  const counts: string[] = [];
  if (complete) {
    if (count) counts.push(noun(kinds, count));
    if (answered) counts.push(`${String(answered)} answered`);
    if (resolved) counts.push(`${String(resolved)} resolved`);
    if (active) counts.push(`${String(active)} in progress`);
    if (failed) counts.push(`${String(failed)} not sent`);
  }
  return { counts, count, answered, unanswered, active, failed };
}

export function activityLine(
  { id, day, parts, complete }: Interval,
  index: Delivery,
): ActivityLine {
  const { groups, places, kinds, posted, postsOnly } = collect(
    parts,
    index,
  );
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
    name: lineName(places, providers, postsOnly && complete, posted),
    ...totals,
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
export function orderedConversations(groups: readonly Conversation[]): Conversation[] {
  const newest = groups.toSorted((a, b) => b.at - a.at);
  const places = byPlace(newest.filter((group) => !group.failed));
  return [...newest.filter((group) => group.failed), ...Array.from(places.values()).flat()];
}

/** A thread with an unanswered follow-up still shows its last answer. */
export function previewConversations(
  line: ActivityLine,
  opened: ReadonlySet<string>,
): Conversation[] {
  const available = line.conversations.filter(
    (c) =>
      c.failed || c.active || c.answered || !c.unanswered || opened.has(c.id),
  );
  const picked = new Set<Conversation>();
  const represented = new Set<string>();
  for (const group of available) {
    if (picked.size === 4) break;
    if (group.failed || group.active || !represented.has(group.place)) {
      picked.add(group);
      represented.add(group.place);
    }
  }
  for (const group of available) {
    if (picked.size === 4) break;
    picked.add(group);
  }
  const selected = available.filter(
    (group) => picked.has(group) || opened.has(group.id),
  );
  const places = new Map<string, Conversation[]>();
  for (const group of selected) {
    if (group.failed) continue;
    const list = places.get(group.place) ?? [];
    list.push(group);
    places.set(group.place, list);
  }
  return [
    ...selected.filter((group) => group.failed),
    ...[...places.values()].flatMap((list) => list.sort((a, b) => b.at - a.at)),
  ];
}

export function conversationDemand(
  group: Conversation,
  expanded: boolean,
): number[] {
  const first = group.parts.find((p) => p.arrival) ?? group.parts[0];
  const last = group.parts.findLast((p) => p.post?.status === "posted");
  const needed = expanded
    ? group.parts
    : group.parts.filter(
        (p) => p === first || p === last || p.post?.status === "failed",
      );
  return [
    ...new Set(
      needed.flatMap(({ row }) => (row.ordinal === null ? [] : [row.ordinal])),
    ),
  ];
}

export interface ActivityItem {
  readonly line: ActivityLine;
  readonly open: boolean;
  readonly content:
    | { kind: "head"; sends: readonly BotSend[] }
    | {
        kind: "preview";
        group: Conversation;
        heading: boolean;
        expanded: boolean;
      }
    | { kind: "thread"; group: Conversation }
    | { kind: "more"; all: boolean };
  readonly first: boolean;
  readonly last: boolean;
  readonly demand: readonly number[];
}
