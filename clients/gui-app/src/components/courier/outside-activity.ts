import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import type { OutsideArrival, OutsidePost } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type { BotSend, TranscriptListRow } from "@/stores/chats/transcript-list-rows";

export type ActivitySource = Exclude<TranscriptListRow, {kind:"fold"}>;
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
  return {arrivals:new Map(), posted:new Set(), checking:new Set(), failed:new Set()};
}

export function recordDelivery(index:Delivery, post: OutsidePost):void {
  if (post.answers !== undefined && post.status !== "dismissed") index[post.status].add(post.answers);
}

function placeNoun(provider:string): string {
  switch(provider) {
    case "github":
    case "gitlab": return "repositories";
    case "linear":
    case "jira": return "issues";
    case "sentry": return "projects";
    case "pagerduty": return "services";
    case "slack":
    case "discord": return "channels";
    default: return "places";
  }
}

function lineName(places: ReadonlyMap<string,Conversation>, providers: readonly string[], postsOnly:boolean, posted:number):string {
  const first = places.values().next().value;
  if (!first) return "Activity";
  if (providers.length > 3) return `${String(providers.length)} services`;
  if (providers.length > 1) {
    const names = providers.map(provider=>connectorProviderLabel(provider));
    const last = names.pop();
    return `${names.join(", ")} and ${last}`;
  }
  if (places.size > 1) return `${String(places.size)} ${placeNoun(first.provider)}`;
  if (!postsOnly || posted === 0) return first.name;
  return posted === 1 ? `Sent to ${first.name}` : `Sent ${String(posted)} messages to ${first.name}`;
}

function noun(kinds:ReadonlySet<OutsideArrival["category"]>, count:number):string {
  const first = kinds.values().next().value;
  const kind = kinds.size === 1 ? first : kinds.size === 2 && kinds.has("comment") && kinds.has("message") ? "message" : "event";
  return `${String(count)} ${kind ?? "event"}${count === 1 ? "" : "s"}`;
}

function conversationFor(part:OutsidePart, index:Delivery, groups:Map<string,Conversation>):Conversation {
  const target = part.answers === undefined ? undefined : index.arrivals.get(part.answers);
  const source = part.arrival ?? target ?? part.post;
  const provider = source?.provider ?? "";
  const place = JSON.stringify([provider,source?.placeId]);
  const id = JSON.stringify([place,source?.conversation ?? part.answers ?? part.row.key]);
  const known = groups.get(id);
  if (known) return known;
  const group:Conversation = {id,place,provider,name:source?.name || (provider ? connectorProviderLabel(provider) : "Activity"),parts:[],at:part.at,count:0,answered:0,unanswered:0,active:0,failed:0};
  groups.set(id,group);
  return group;
}

function priority(group:Conversation):number {
  if (group.failed) return 0;
  return group.active ? 1 : 2;
}

function countMessage(group:Conversation, arrival:OutsideArrival, index:Delivery):void {
  const {messageId,activity,replyable,count} = arrival;
  const answered = index.posted.has(messageId);
  const active = activity === "active" || index.checking.has(messageId);
  if (active) group.active += count;
  if (!replyable) return;
  if (answered) group.answered += count;
  else if (!active && activity === "ended" && !index.failed.has(messageId)) group.unanswered += count;
}

export function activityLine(id:string,day:number,parts:readonly OutsidePart[],index:Delivery,complete:boolean):ActivityLine {
  const groups = new Map<string,Conversation>();
  const places = new Map<string,Conversation>();
  const kinds = new Set<OutsideArrival["category"]>();
  const incidents = new Map<string,{at:number;resolved:boolean}>();
  const counted = new Set<string>();
  let posted = 0;
  let postsOnly = true;
  let knownResolution = true;
  for(const part of parts) {
    const group = conversationFor(part,index,groups);
    group.parts.push(part);
    group.at = Math.max(group.at,part.at);
    if (group.provider) places.set(group.place,group);
    const {arrival,post} = part;
    if(post?.status === "posted") posted++;
    else postsOnly = false;
    if(post?.status === "failed") group.failed++;
    if(post?.status === "checking" && (part.answers === undefined || !index.arrivals.has(part.answers))) group.active++;
    if (!arrival || counted.has(arrival.messageId)) continue;
    counted.add(arrival.messageId);
    if(arrival.count > 0) kinds.add(arrival.category);
    group.count += arrival.count;
    if(arrival.category === "incident") {
      if ((arrival.incidents?.length ?? 0) < arrival.count) knownResolution = false;
      for(const incident of arrival.incidents ?? []) {
        const key = JSON.stringify([group.place,incident.id]);
        const prior = incidents.get(key);
        if (prior) group.count--;
        if (!prior || prior.at <= incident.at) incidents.set(key,incident);
      }
    }
    countMessage(group,arrival,index);
  }
  const providers = [...new Set([...places.values()].map(place=>place.provider))];
  const conversations = [...groups.values()].sort((a,b)=>priority(a)-priority(b) || b.at-a.at);
  const sum = (field:"answered"|"unanswered"|"count"|"active"|"failed") => conversations.reduce((n,group)=>n+group[field],0);
  const count=sum("count"), answered=sum("answered"), unanswered=sum("unanswered"), active=sum("active"),failed=sum("failed");
  const resolved = knownResolution ? [...incidents.values()].filter(i=>i.resolved).length : 0;
  const counts:string[] = [];
  if (complete) {
    if(count) counts.push(noun(kinds,count));
    if(answered) counts.push(`${String(answered)} answered`);
    if(resolved) counts.push(`${String(resolved)} resolved`);
    if(active) counts.push(`${String(active)} in progress`);
    if(failed) counts.push(`${String(failed)} not sent`);
  }
  return {id,day,providers,name:lineName(places,providers,postsOnly && complete,posted),counts,conversations,count,answered,unanswered,active,failed,complete};
}

/** A thread with an unanswered follow-up still shows its last answer. */
export function previewConversations(line:ActivityLine, opened:ReadonlySet<string>):Conversation[] {
  const available = line.conversations.filter(c=> c.failed || c.active || c.answered || !c.unanswered || opened.has(c.id));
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
  return available.filter(group=>picked.has(group) || opened.has(group.id));
}

export interface ActivityItem {
  readonly line: ActivityLine;
  readonly open: boolean;
  readonly content: {kind:"head"; sends:readonly BotSend[]} | {kind:"preview"; group:Conversation;heading:boolean;expanded:boolean} | {kind:"thread"} | {kind:"more";all:boolean};
  readonly first: boolean;
  readonly last: boolean;
  readonly demand: readonly number[];
}
