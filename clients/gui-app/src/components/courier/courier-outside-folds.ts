import {outsideArrival, outsidePost} from "@traycer/protocol/persistence/chat-transcript/outside-activity";
import type {OutsideRow,OutsideArrival} from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {isRecoveryReply} from "@traycer/protocol/persistence/chat-transcript/reply-bubble";
import {personMessageOf} from "@traycer/protocol/persistence/chat-transcript/person-message";
import {courierExchangeOf} from "./courier-bot-exchanges";
import {isCourierLine} from "./courier-lines";
import {courierAnsweredEvent,courierItemTime,courierLocalDay,courierReplyTime,courierRowTime,isCourierPersonSend} from "./courier-transcript-projection";
import {isFinishedOutside,NO_EVENTS,type OutsideTurnEvents} from "./outside-events";
import {activityId,conversationId} from "./outside-fold-open";
import {activityLine,deliveries,previewConversations,recordDelivery,type Delivery,type ActivityItem,type ActivityLine,type ActivitySource,type OutsidePart} from "./outside-activity";
import {assistantTurnPartSegments} from "@/stores/chats/assistant-turn-parts";
import type {TranscriptListRow} from "@/stores/chats/transcript-list-rows";
import type {MessageSegment} from "@/stores/composer/chat-store";
import type {TranscriptWindow} from "@/stores/chats/transcript-window";

type Loaded = Extract<ActivitySource,{kind:"hydrated"}>;
export interface ActivityTarget {readonly line:string;readonly conversation:string;readonly key:string}
export interface FoldedOutsideRows {
  readonly rows: readonly TranscriptListRow[];
  readonly pieces:ReadonlyMap<string,readonly Loaded[]>;
  readonly closedOver: ReadonlyMap<string,string>;
  readonly targets: ReadonlyMap<string,ActivityTarget>;
  readonly hiddenRowIds: ReadonlySet<string>;
  readonly lines: ReadonlyMap<string,ActivityLine>;
}
interface Interval {id:string;day:number;parts:OutsidePart[];complete:boolean}
interface Inputs {
  readonly rows:readonly TranscriptListRow[];
  readonly turnEvents:OutsideTurnEvents;
  readonly skeleton:TranscriptWindow["skeleton"];
  readonly opened:ReadonlySet<string>;
}
type Disposition="fold"|"end"|"quiet";
function disposition(segment:MessageSegment, only:boolean):Disposition {
  if(isCourierLine(segment)) return "quiet";
  switch(segment.kind) {
    case "tool": {
      if(segment.request || segment.sandboxSetupProposal || segment.connectorProposal || segment.triggerProposal || segment.deferredTriggerProposal || segment.webhook || segment.feedbackDraft) return "end";
      if(segment.connectorPost) return "fold";
      const person=personMessageOf(segment);
      if(person) return person.reached && segment.reading==="skippable" && only && segment.externalReply?.status!=="refused" ? "fold":"end";
      if(segment.agentMessageSend || segment.sandbox || segment.connectorLine) return "quiet";
      return only ? "fold":"quiet";
    }
    case "text":
      if(segment.connectorPost) return "fold";
      if(isRecoveryReply(segment) || segment.externalReply?.status==="refused") return "end";
      if(isCourierPersonSend(segment)) return only && segment.reading==="skippable" ? "fold":"end";
      return only || courierAnsweredEvent(segment)!==null ? "fold":"quiet";
    case "approval": case "interview": case "error": case "provider_notice": case "plan": case "setup-card": return "end";
    case "file_change": if(segment.request) return "end"; break;
    case "subagent": if(segment.children.some(child=>disposition(child,only)!=="fold")) return "quiet"; break;
  }
  return only ? "fold":"quiet";
}

function piece(row:Loaded,segments:readonly MessageSegment[],index:number): Loaded {
  if(row.part===null && segments.length===row.model.segments.length) return row;
  const key=index===0 ? row.key : JSON.stringify([row.key,segments[0]?.id ?? "stopped"]);
  return {...row,key,part:null,model:{...row.model,segments,stopped:null,showCompletionFooter:false}};
}

interface Walk {
  readonly index:Delivery;
  readonly pieces:Map<string,Loaded[]>;
  readonly order:(TranscriptListRow|Interval)[];
  current:Interval|null;
  after:string;
  day:number;
  uncertain:boolean;
}

function addPart(walk:Walk,part:OutsidePart):void {
  const day=courierLocalDay(part.at);
  if(!walk.current || day!==walk.day) {
    walk.current={id:activityId(day,walk.after),day,parts:[],complete:!walk.uncertain};
    walk.day=day;
    walk.order.push(walk.current);
  }
  walk.current.parts.push(part);
  if(part.arrival) walk.index.arrivals.set(part.arrival.messageId,part.arrival);
  if(part.post) recordDelivery(walk.index,part.post);
}

function boundary(walk:Walk,row:TranscriptListRow):void {
  walk.current=null;
  walk.after=row.key;
  walk.uncertain=false;
  walk.order.push(row);
}

function cold(walk:Walk,row:Extract<ActivitySource,{kind:"placeholder"}>,fact:OutsideRow|undefined):void {
  if(!fact || fact.kind==="mixed") {
    if (walk.current) walk.current.complete=false;
    boundary(walk,row);
    walk.uncertain=true;
    return;
  }
  if(fact.kind==="end") return boundary(walk,row);
  const at=fact.at ?? row.entry?.createdAt ?? 0;
  if(fact.kind==="arrival") {
    addPart(walk,{row,at,arrival:fact,post:null,answers:undefined,send:null});
    return;
  }
  if(fact.posts?.length) {
    for (const post of fact.posts) addPart(walk,{row,at:post.at,arrival:null,post,answers:post.answers,send:null});
  } else addPart(walk,{row,at,arrival:null,post:null,answers:fact.target,send:null});
}

function incoming(row:Loaded,fact:OutsideRow|undefined):OutsideArrival|null {
  const {externalMessage,id}=row.model;
  if(fact?.kind==="arrival") return fact;
  if(!externalMessage) return null;
  return outsideArrival(externalMessage,id,isFinishedOutside(row.model)?"ended":"unknown");
}

function segmentAt(segment:MessageSegment,at:number):number {
  if(segment.kind==="tool") return segment.startedAt;
  if(segment.kind==="text" && segment.sentAt!==undefined) return segment.sentAt;
  return courierItemTime(segment,at);
}

function assistant(walk:Walk,row:Loaded,fact:OutsideRow|undefined,turnEvents:OutsideTurnEvents):void {
  const model=row.model;
  const events=turnEvents.get(model.id) ?? NO_EVENTS;
  const work = fact?.kind==="work" || fact?.kind==="mixed" ? fact : null;
  const only=work?.outsideOnly ?? events.length>0;
  const target=work ? work.target : events.length===1 ? events[0] : undefined;
  const segments=assistantTurnPartSegments(model.segments,row.part);
  let at=courierRowTime(model);
  const kinds=segments.map(segment=>disposition(segment,only));
  if(!kinds.includes("fold")) {
    if(kinds.includes("end") || model.stopped || model.manualRungAnchorId) boundary(walk,row);
    else walk.order.push(row);
    return;
  }
  const pieces:Loaded[]=[];
  walk.pieces.set(row.key,pieces);
  for(let i=0;i<segments.length;i++) {
    const segment=segments[i];
    at=segmentAt(segment,at);
    const item=piece(row,[segment],i);
    pieces.push(item);
    if(kinds[i]==="end") {boundary(walk,item);continue;}
    if(kinds[i]==="quiet") {walk.order.push(item);continue;}
    const answers=courierAnsweredEvent(segment) ?? target;
    const stamp=segment.kind==="text" || segment.kind==="tool" ? segment.connectorPost : undefined;
    const post=stamp ? outsidePost(stamp,segment.id,at,answers) : null;
    const sent=courierReplyTime(segment,model);
    addPart(walk,{row:item,at,answers,post,arrival:null,send:sent===null?null:{blockId:segment.id,at:sent,rowKey:row.key}});
  }
  if(model.stopped && (!row.part || row.part.index===row.part.count-1)) {
    const stop={...row,key:JSON.stringify([row.key,"stopped"]),part:null,model:{...model,segments:[]}};
    pieces.push(stop);
    boundary(walk,stop);
  }
}

function visit(walk:Walk,row:TranscriptListRow,input:Inputs):void {
  if(row.kind==="fold") return boundary(walk,row);
  const fact=row.ordinal===null ? undefined : input.skeleton[row.ordinal]?.outside;
  if(row.kind==="placeholder") return cold(walk,row,row.entry?.outside);
  if(row.model.role==="assistant") return assistant(walk,row,fact,input.turnEvents);
  if(row.model.agentSenderInfo || courierExchangeOf(row.model)) {walk.order.push(row);return;}
  const arrival=incoming(row,fact);
  if(!arrival) return boundary(walk,row);
  addPart(walk,{row,at:arrival.at ?? courierRowTime(row.model),arrival,post:null,answers:undefined,send:null});
}

function marker(key:string,at:number,activity:ActivityItem):Loaded {
  return {kind:"hydrated",key,ordinal:null,part:null,activity,model:{
    id:key,role:"assistant",content:"",segments:[],structuredContent:null,attachments:[],settings:null,createdAt:at,completedAt:null,stopped:null,persistentMessageId:null,senderLabel:null,assistantMeta:null,statusLabel:null,agentSenderInfo:null,agentMessage:null,runState:null,sessionAnchor:null,steerBadge:null
  }};
}

function materialize(line:ActivityLine,opened:ReadonlySet<string>,rows:TranscriptListRow[],targets:Map<string,ActivityTarget>,closedOver:Map<string,string>):void {
  const open=opened.has(line.id);
  const expanded=new Set<string>();
  const sends=[];
  for(const group of line.conversations) {
    const conversation=conversationId(line.id,group.id);
    const visible = open && opened.has(conversation);
    if (visible) expanded.add(group.id);
    for(const part of group.parts) {
      const row=part.row;
      const target={line:line.id,conversation,key:row.key};
      if(!visible) {
        closedOver.set(row.key,line.id);
        if(part.send) sends.push(part.send);
      }
      if(!targets.has(row.key)) targets.set(row.key,target);
      if(part.post) targets.set(part.post.blockId,target);
      if(row.kind==="hydrated") {
        if(!targets.has(row.model.id)) targets.set(row.model.id,target);
        for(const segment of assistantTurnPartSegments(row.model.segments,row.part)) targets.set(segment.id,target);
      }
    }
  }
  const at=line.conversations[0].at;
  rows.push(marker(line.id,at,{line,open,content:{kind:"head",sends},first:true,last:!open,demand:[]}));
  if(!open) return;
  const preview=previewConversations(line,expanded);
  const all=line.conversations.some(group=>!preview.includes(group) && (!group.unanswered || group.answered || group.active || group.failed));
  const more=all || line.unanswered>0;
  const headings=line.conversations.length>4 || line.conversations.some(c=>c.place!==line.conversations[0].place);
  let place:string|null=null;
  for (const [i,group] of preview.entries()) {
    const key=conversationId(line.id,group.id);
    const showing=expanded.has(group.id);
    const demand=group.parts.flatMap(({row})=>row.ordinal===null ? []:[row.ordinal]);
    const last=i===preview.length-1 && !more;
    const loaded=showing ? group.parts.flatMap(({row})=>row.kind==="hydrated"?[row]:[]) : [];
    rows.push(marker(key,at,{line,open,content:{kind:"preview",group,heading:headings && group.place!==place,expanded:showing},first:i===0,last:last && !loaded.length,demand}));
    place=group.place;
    for(const [j,row] of loaded.entries()) rows.push({...row,activity:{line,open,content:{kind:"thread"},first:false,last:last && j===loaded.length-1,demand:[]}});
  }
  if(more) rows.push(marker(line.id+":more",at,{line,open,content:{kind:"more",all},first:!preview.length,last:true,demand:[]}));
}

export function foldOutsideActivity(input:Inputs):FoldedOutsideRows {
  const walk:Walk={pieces:new Map(),index:deliveries(),order:[],current:null,after:"",day:0,uncertain:false};
  for(const row of input.rows) visit(walk,row,input);
  const rows:TranscriptListRow[]=[];
  const targets=new Map<string,ActivityTarget>();
  const closedOver=new Map<string,string>();
  const lines=new Map<string,ActivityLine>();
  for(const item of walk.order) {
    if("kind" in item) {rows.push(item);continue;}
    const line=activityLine(item.id,item.day,item.parts,walk.index,item.complete);
    lines.set(line.id,line);
    materialize(line,input.opened,rows,targets,closedOver);
  }
  const drawn=new Set(rows.flatMap(row=>row.kind==="hydrated"?[row.model.id]:[]));
  const hiddenRowIds=new Set(input.rows.flatMap(row=>row.kind==="hydrated" && !drawn.has(row.model.id)?[row.model.id]:[]));
  return {rows,pieces:walk.pieces,targets,closedOver,hiddenRowIds,lines};
}
