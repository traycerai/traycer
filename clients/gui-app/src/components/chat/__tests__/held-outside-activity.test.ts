import { runningActiveTurn } from "@/stores/chats/__tests__/held-records-host-fixture";
import { event } from "@/components/courier/__tests__/courier-webhook-folds-support";
import { outsideTurnEvents } from "@/components/courier/outside-events";
import { createActivityProjection, foldOutsideActivity } from "@/components/courier/courier-outside-folds";
import { readHeldActivity } from "../held-activity";
import { createActivityGroupOpenStore } from "@/stores/chats/activity-group-open-store-core";
import { conversationId } from "@/components/courier/outside-fold-open";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { stampOf } from "@/stores/chats/__tests__/request-test-support";
import { afterEach, expect, it } from "vitest";
import { cleanup } from "@testing-library/react";
import { heldPresentation } from "../drawn-transcript-screen";
import {
  ALERTS,
  ENG,
  asListed,
  draw,
  drawRun,
  reply,
  outsideRow,
  ownerRow,
  priya,
  posted,
  post,
  eventRow,
  type UserRow,
  type ContentBlock,
  turn,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import {
  forgetDrawnScreens,
  rememberDrawnScreen,
} from "@/stores/chats/drawn-screen";
import {
  model,
  skeletonEntry,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import {
  transcriptListRows,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";

const identity = { epicId: "task", chatId: "chat", tileInstanceId: "support" };

afterEach(() => {
  cleanup();
  forgetDrawnScreens([identity.tileInstanceId]);
});

function visible(rows: readonly TranscriptListRow[]) {
  return rows.map((row) =>
    row.kind === "hydrated" && row.activity
      ? [row.key, row.activity.content.kind, row.activity.line.count]
      : row.key,
  );
}

it.each([false, true])(
  "keeps the saved line and the new arrival while a replacement has gaps (index complete %s)",
  (complete) => {
    const owner = {};
    const messages = [
      ownerRow("a", 1),
      outsideRow(priya("first", 2)),
      outsideRow(priya("second", 3)),
      ownerRow("b", 4),
    ];
    const prior = draw(messages, [], asListed);
    rememberDrawnScreen({
      owner,
      identity,
      rows: prior.rows,
      first: 0,
      last: prior.rows.length - 1,
      epoch: 1,
      atEnd: true,
    });
    const next = draw(
      [...messages, outsideRow({ ...priya("live", 5), ended: false })],
      [],
      asListed,
    );
    const window = windowOf({
      rowCount: 6,
      skeleton: ["a", "first", "second", "gap", "b", "live"].map(skeletonEntry),
      spans: [],
      skeletonComplete: complete,
      invalidated: !complete,
    });
    const gaps = transcriptListRows({
      window,
      rendered: [],
      oldHistory: null,
      splitLongTurns: true,
    });
    const held = heldPresentation({
      owner,
      identity,
      window,
      rows: [next.rows[0], next.rows[1], gaps[4], next.rows[3]],
      rendered: next.rendered,
    });
    expect(visible(held?.rows ?? [])).toEqual(visible(next.rows));
    expect(held?.rows[2]).toMatchObject({kind:"hydrated", model:{id:"b"}});
  },
);

it("keeps a closed line when the replacement has only its unclassified bodies", () => {
  const owner = {};
  const saved = draw(
    [ownerRow("a", 1), outsideRow(priya("one", 2)), ownerRow("b", 3)],
    [],
    asListed,
  );
  rememberDrawnScreen({
    owner,
    identity,
    rows: saved.rows,
    first: 0,
    last: saved.rows.length - 1,
    epoch: 1,
    atEnd: true,
  });
  const held = heldPresentation({
    owner,
    identity,
    window: windowOf({
      rowCount: 3,
      skeleton: [],
      spans: [],
      skeletonComplete: false,
      invalidated: true,
    }),
    rows: saved.listed,
    rendered: saved.rendered,
  });
  expect(visible(held?.rows ?? [])).toEqual(visible(saved.rows));
});

function supportHistory(count: number, answers: number, channels: number) {
  const requests = Array.from({ length: count }, (_, i) =>
    outsideRow(priya("request-" + i, i + 1)),
  );
  const posts = requests.slice(0, answers).map((request, i) =>
    posted("post-" + i, 30 + i, request.messageId),
  );
  const approval = turn("permission", 60, [permission(60)]);
  const arrivals = Array.from({ length: channels }, (_, i) =>
    outsideRow({ ...priya("channel-" + i, 70 + i), place: i ? ALERTS : ENG }),
  );
  return [...requests, turn("posts", 30, posts), approval, ...arrivals, ownerRow("error", 140)];
}

it.each([
  { width: 390, height: 844, line: 55, approval: 100 },
  { width: 1440, height: 960, line: 39, approval: 55 },
])("holds the Support history as one picture at $width px during ten arrivals", ({height, line, approval}) => {
  const owner = {};
  const prior = draw(supportHistory(24, 24, 51), [], asListed);
  expect([...prior.lines.values()].map(({count, answered}) => [count, answered])).toEqual([[24,24],[51,0]]);
  rememberDrawnScreen({
    owner, identity, rows: prior.rows, first: 0, last: prior.rows.length - 1,
    epoch: 1, atEnd: false, tail: {id: "below-viewport", createdAt: 200},
  });
  const partial = draw(supportHistory(22, 21, 50), [], asListed);
  expect([...partial.lines.values()].map(({count, answered}) => [count, answered])).toEqual([[22,21],[50,0]]);
  const fragments = draw([
    ownerRow("split", 90), outsideRow(priya("channel-50", 120)),
  ], [], asListed);
  const window = windowOf({
    rowCount: 797, skeleton: [skeletonEntry("request-0"), skeletonEntry(prior.rows[1].key)], spans: [], skeletonComplete: false, invalidated: false,
  });
  const gaps = transcriptListRows({window, rendered: [], oldHistory: null, splitLongTurns: true});
  // Measurements of the closed lines and approval above the error in Support.
  const measured = new Map(prior.rows.map(row =>
    [row.key, row.kind === "hydrated" && row.activity ? line : approval] satisfies [string,number],
  ));
  const replay = (rows: readonly TranscriptListRow[], complete: boolean) => {
    const held = heldPresentation({owner,identity,window:{...window,skeletonComplete:complete},rows,rendered:partial.rendered,height});
    const drawn = held?.rows ?? rows;
    expect(visible(drawn)).toEqual(visible(prior.rows));
    expect(drawn[1]).toMatchObject({kind:"hydrated",model:{segments:[{kind:"approval",id:"perm"}]}});
    expect(drawn.slice(0,-1).reduce((y,row) =>
      y + (row.kind === "hydrated" ? measured.get(row.key) ?? 0 : 0), 0)).toBe(line * 2 + approval);
    expect(drawn.map(row => row.kind === "hydrated" && row.activity?.line.counts))
      .toEqual(prior.rows.map(row => row.kind === "hydrated" && row.activity?.line.counts));
    return held;
  };
  replay(partial.rows, false);
  const split = [partial.rows[0], gaps[1], ...fragments.rows.slice(1), ...partial.rows.slice(2)];
  replay(split, false);
  replay(split, true);
  expect(replay(prior.rows, true)).toBeNull();
});

function replacing(rows: readonly TranscriptListRow[]) {
  const owner = {};
  rememberDrawnScreen({
    owner, identity, rows, epoch: 1, first: 0, last: rows.length - 1, atEnd: true,
  });
  const window = windowOf({
    rowCount: 80, skeleton: [], spans: [], skeletonComplete: false, invalidated: true,
  });
  const frame = (next: readonly TranscriptListRow[]) => {
    const held = heldPresentation({
      owner, identity, window, rows: next,
      rendered: next.flatMap(row => row.kind === "hydrated" ? [row.model] : []),
    });
    if (!held) throw new Error("Lost the held screen");
    return held;
  };
  return { frame, owner, window };
}

it("holds the saved last line until its new count is known, even across a lost boundary", () => {
  const old = [outsideRow(priya("earlier", 1)), outsideRow(priya("previous", 2))];
  const prior = draw([ownerRow("before", 0), ...old], [], asListed);
  const { frame } = replacing(prior.rows);
  const arrival = outsideRow(priya("latest", 3));
  const expected = [[prior.rows[1].key, "head", 2]];
  for (const source of [[old[1], arrival], [...old, arrival]]) {
    const next = draw(source, [], asListed);
    const picture = frame(next.rows);
    expect(visible(picture.rows)).toEqual(expected);
    const last = picture.rows.at(-1);
    expect(last?.kind === "hydrated" && last.activity?.line.counts).toContain("2 messages");
  }
});

it("shows a local send, question and approval, then the stopped reply during a restream", () => {
  const pending = { ...model("send"), role: "user", createdAt: 5, persistentMessageId: null, statusLabel: "Sending" } satisfies ChatMessage;
  const asking = {
    ...model("reply"), createdAt: 6, runState: "running",
    question: { requestId: "question", questions: [{ text: "Where?", options: [], settlement: null, allowFreeText: true }] },
  } satisfies ChatMessage;
  const stopped = {
    ...asking, runState: null, stopped: { stoppedAt: 8, reason: null, turnHadOutput: true, turnReplySegments: [] },
  };
  const opening = draw([outsideRow(priya("ask", 1))], [], asListed);
  const next = (messages: ChatMessage[]) => transcriptListRows({window: null, rendered: messages, splitLongTurns: true, oldHistory: null});
  const {frame} = replacing(opening.rows);
  const live = [...opening.rows, ...next([pending, asking])];
  expect(visible(frame(live).rows)).toEqual(visible(live));
  const approval = draw(supportHistory(1, 1, 1), [], asListed).rows[1];
  expect(frame([...live, approval]).rows.at(-1)).toMatchObject({model: {segments: [{kind:"approval"}]}});
  const running = replacing(live);
  expect(running.frame([...opening.rows, ...next([pending, stopped])]).rows.at(-1)).toMatchObject({model:{runState:null,stopped:{stoppedAt:8}}});
});

it("preserves every live row past the saved picture", () => {
  const prior = draw([outsideRow(priya("start", 1))], [], asListed);
  const { frame } = replacing(prior.rows);
  const live = draw(Array.from({length: 22}, (_, i) => ownerRow("send-" + i, i + 2)), [], asListed);
  expect(visible(frame([...prior.rows, ...live.rows]).rows)).toEqual(visible([...prior.rows, ...live.rows]));
});

it("opens a saved line and conversation and closes both during a replacement", () => {
  const source = [ownerRow("before", 1), outsideRow(priya("ask", 2))];
  const prior = draw(source, [], asListed);
  const line = prior.rows[1].key;
  const conversation = prior.lines.get(line)?.conversations[0];
  if (!conversation) throw new Error("Expected the Slack conversation");
  const card = conversationId(line, conversation.id);
  const store = createActivityGroupOpenStore(null);
  const {frame} = replacing(prior.rows);
  function check(ids: string[]) {
    const held = frame([]);
    const rows = readHeldActivity(held.rows, [...store.getState().openIds]);
    expect(visible(rows)).toEqual(visible(draw(source, ids, asListed).rows));
  }
  store.getState().setOpen(line, true);
  check([line]);
  store.getState().setOpen(card, true);
  check([line,card]);
  store.getState().setOpen(line, false);
  check([]);
});

it("hands the reader back to a loaded destination during a replacement", () => {
  const prior = draw([outsideRow(priya("ask", 1)), ownerRow("middle", 2), ownerRow("tail", 3)], [], asListed);
  const {owner, window, frame} = replacing(prior.rows);
  const {token} = frame([]);
  const moved = heldPresentation({
    owner, identity, window, rows: prior.rows, rendered: prior.rendered,
    movedReader: {token, key: "middle"},
  });
  expect(moved).toBeNull();
});

it.each([false,true])("keeps a confirmed external copy when the last line grows (across a boundary %s)", (across) => {
  const copy = turn("posted-turn",2,[{
    ...reply("posted-copy",2,"ask"),
    reading: "skippable",
    externalReply: {sendId:"posted-copy",status:"posted"},
  }]);
  const ask = outsideRow(priya("ask",1));
  const events = [event("turn.started","posted-turn","ask",2)];
  const source = across
    ? [ask,ownerRow("cut",1.5),copy]
    : [ask,copy];
  const saved = drawRun(source, {events,activeTurn:null},[],asListed);
  const line = [...saved.lines.values()].at(0);
  expect(line?.answered).toBe(1);
  const {frame} = replacing(saved.rows.slice(0,1));
  const next = draw([outsideRow(priya("new",4))],[],asListed);
  const last = frame(next.rows).rows.at(-1);
  expect(last?.kind === "hydrated" && last.activity?.line).toMatchObject({
    count:1,answered:1,counts:["1 message","1 answered"],
  });
});

it("holds one saved conversation through one hundred arrivals, including a tied timestamp", () => {
  const source = Array.from({length:101},(_, i) =>
    outsideRow({...priya("a"+i, Math.max(i,1)),place:{...ENG,thread:"x"}}));
  const prior = draw(source.slice(0,1), [], asListed);
  const { frame, owner, window } = replacing(prior.rows);
  const line = [...prior.lines.values()][0];
  for (const count of [2,101]) {
    const next = draw(source.slice(0,count), [], asListed);
    const picture = frame(next.rows);
    const shown = readHeldActivity(picture.rows,[line.id, conversationId(line.id, line.conversations[0].id)]);
    expect(shown).toHaveLength(3);
    expect(shown[0].kind === "hydrated" && shown[0].activity?.line).toBe(line);
    expect(heldPresentation({owner,identity,window:{...window,skeletonComplete:true,invalidated:false},rows:next.rows,rendered:next.rendered})).toBeNull();
    expect([...next.lines.values()][0].count).toBe(count);
  }
});

function incident(id: string, at: number, resolved: boolean): UserRow {
  const row = eventRow(id, at, {title:"Down",reference:"INC-7"});
  if (row.message.kind !== "external" || !row.message.event)
    throw new Error("Missing incident");
  return {...row,message:{
    ...row.message,
    occurredAt:at,
    sender:{displayName:null,provider:"pagerduty"},
    event:{...row.message.event,facts:[resolved ? "Incident resolved" : "Incident triggered"]},
  }};
}

function deliveriesAt(status: "checking" | "posted" | "failed") {
  return turn("deliveries", 10, [
    post("delivery",10,"ask",{
      status, cause: status === "failed" ? "no_answer" : null,dismissed:false,
    }),
    post("failed",11,"another",{status:"failed",cause:"no_answer",dismissed:false}),
    post("checking",12,"still",{status:"checking",cause:null,dismissed:false}),
  ]);
}

function lineFacts(rows: readonly TranscriptListRow[]) {
  return rows.flatMap(row => {
    if (row.kind !== "hydrated" || row.activity?.content.kind !== "head") return [];
    const {count, answered, active, failed, unanswered, counts} = row.activity.line;
    return [{count,answered,active,failed,unanswered,counts}];
  });
}

it.each(["checking","posted","failed"] satisfies ("checking" | "posted" | "failed")[])(
  "publishes all full-view counts at once when a post becomes %s during a hold",
  status => {
    const asks = ["ask","another","still"].map((id,i) => outsideRow(priya(id,i+1)));
    const base = [...asks,incident("started",4,false)];
    const previous = draw([...base,deliveriesAt("checking")], [], asListed);
    const { frame, owner, window } = replacing(previous.rows);
    const next = [deliveriesAt(status),incident("ended",13,true),outsideRow(priya("latest",14))];
    for (let count = 1; count <= next.length; count++) {
      const whole = [...base, ...next.slice(0,count)];
      const final = draw(whole,[],asListed);
      for (let cut = 0; cut <= base.length; cut++) {
        const incoming = draw(whole.slice(cut), [], asListed);
        expect(lineFacts(frame(incoming.rows).rows), "cut " + cut + ", length " + count).toEqual(lineFacts(previous.rows));
      }
      const handoff = heldPresentation({owner,identity,window:{...window,skeletonComplete:true,invalidated:false},rows:final.rows,rendered:final.rendered});
      expect(handoff).toBeNull();
      expect(lineFacts(handoff?.rows ?? final.rows)).toEqual(lineFacts(draw(whole, [], asListed).rows));
    }
  },
);

it("does not append earlier same-day groups with later clocks when the final line is temporarily missing", () => {
  const body = ownerRow("boundary", 10);
  const earlier = outsideRow(priya("earlier", 5));
  const latest = outsideRow(priya("tail", 20));
  const prior = draw([earlier, body, latest], [], asListed);
  const {owner, window, frame} = replacing(prior.rows);
  const shifted = draw([outsideRow(priya("old", 50)), ownerRow("boundary", 60)], [], asListed);
  expect(heldPresentation({owner,identity,window,rows:shifted.rows,rendered:shifted.rendered})).toBeNull();
  for (const rows of [prior.rows, [...shifted.rows, prior.rows[2]]])
    expect(visible(frame(rows).rows)).toEqual(visible(prior.rows));
});

function permission(at: number): ContentBlock {
  return {
    type:"approval",blockId:"perm",status:"streaming",timestamp:at,
    toolName:"bash",description:null,inputSummary:null,inputDetail:null,decision:null,
    request:stampOf("perm",null,null),
  };
}

function turnRows(worker: boolean, blocks: ContentBlock[], tail: UserRow[]) {
  const source = [outsideRow(priya("outside",1)),ownerRow("person",2),turn("a",3,blocks),...tail];
  const drawn = drawRun(source, {events:[],activeTurn:{...runningActiveTurn(),turnId:"a",userMessageId:"person",startedAt:3}},[],asListed);
  if (!worker) return drawn.rows;
  return foldOutsideActivity({
    rows: transcriptListRows({window:null,rendered:drawn.rendered,projected:drawn.rendered,splitLongTurns:true,oldHistory:null}),
    turnEvents:outsideTurnEvents(drawn.rendered),skeleton:[],opened:new Set(),
  }).rows;
}

it.each([false,true])("uses each live part exactly once when the same turn gains an approval (worker %s)", worker => {
  const first = reply("first",4,null);
  const full = [first,posted("second",5,null),permission(6)];
  const last = ownerRow("after",9);
  function check(prior:readonly TranscriptListRow[], rows:readonly TranscriptListRow[]) {
    const {owner,window} = replacing(prior);
    const held = heldPresentation({owner,identity,window,rows,rendered:[]});
    const drawn = held ? readHeldActivity(held.rows,[]) : rows;
    expect(visible(drawn)).toEqual(visible(rows));
    return drawn;
  }
  const after = turnRows(worker,full,[]);
  const live = check(turnRows(worker,[first],[]),after);
  expect(live.at(-1)).toMatchObject({model:{segments:[{kind:"approval"}]}});
  check(after,after);
  const prior = turnRows(worker,[first],[last]);
  check(prior,turnRows(worker,full,[last]));
  check(prior,turnRows(worker,[first,permission(6)],[last]));
  check(prior,turnRows(worker,[first],[ownerRow("inserted",7),last]));
});

it.each([false,true])("keeps a pending send, question and approval before 20 later rows (at end %s)", atEnd => {
  const owner = {};
  const old = draw([outsideRow(priya("older",1)), ...Array.from({length:9},(_,i)=>ownerRow("o"+i,2+i))],[],asListed);
  const tail = old.rows.at(-1);
  if (tail?.kind !== "hydrated") throw new Error("No tail");
  rememberDrawnScreen({owner,identity,rows:old.rows,first:0,last:atEnd ? old.rows.length-1 : 1,epoch:1,atEnd,tail:tail.model});
  const messages: ChatMessage[] = [
    {...model("send"),role:"user",createdAt:5,persistentMessageId:null,statusLabel:"Sending"},
    {...model("reply"),createdAt:6,runState:"running",question:{requestId:"question",questions:[{text:"Where?",options:[],settlement:null,allowFreeText:true}]}},
  ];
  const live = [
    ...transcriptListRows({window:null,rendered:messages,splitLongTurns:true,oldHistory:null}),
    ...draw([turn("p",12,[permission(12)]),...Array.from({length:20},(_,i)=>ownerRow("later"+i,15+i))],[],asListed).rows,
  ];
  const rows = [...old.rows,...live];
  const held = heldPresentation({
    owner,identity,window:windowOf({rowCount:80,skeleton:[],spans:[],skeletonComplete:false,invalidated:true}),rows,rendered:messages,
  });
  expect(visible((held?.rows ?? rows).slice(-live.length))).toEqual(visible(live));
});

it("returns an ordinary list by identity", () => {
  const rows = draw([ownerRow("regular", 1)], [], asListed).rows;
  expect(readHeldActivity(rows, [])).toBe(rows);
});

it("lets a renamed send replace its optimistic bubble even at an identical timestamp", () => {
  const before = draw([outsideRow(priya("slack",1))],[],asListed);
  const pending: ChatMessage = {...model("pending"),role:"user",persistentMessageId:null,statusLabel:"Sending",createdAt:2};
  const accepted: ChatMessage = {...model("accepted"),role:"user",createdAt:2};
  const withSend = (send:ChatMessage) => [
    ...before.rows, ...transcriptListRows({window:null,rendered:[send],oldHistory:null,splitLongTurns:true}),
  ];
  const {owner,window} = replacing(withSend(pending));
  const rows = withSend(accepted);
  const held = heldPresentation({owner,identity,window,rows,rendered:[accepted]});
  expect(visible(held?.rows ?? rows)).toEqual(visible(rows));
});

it("releases an unrelated earlier page instead of appending it to the saved tail", () => {
  const prior = draw([ownerRow("cut",10), outsideRow(priya("tail",20))],[],asListed);
  const next = draw([ownerRow("older-person",1),outsideRow(priya("older",5))],[],asListed);
  const {owner,window} = replacing(prior.rows);
  expect(heldPresentation({owner,identity,window,rows:next.rows,rendered:next.rendered})).toBeNull();
});

it.each([300,5000])("keeps ordinary replacement work to the original pass over %i positions", rowCount => {
  const prior: ChatMessage[] = [{...model("owner"),role:"user"},{...model("draft"),runState:"running"}];
  const before = transcriptListRows({window:null,rendered:prior,splitLongTurns:true,oldHistory:null});
  const {owner} = replacing(before);
  const window = windowOf({rowCount,skeleton:[],spans:[],skeletonComplete:false,invalidated:true});
  for (const content of ["x","xy"]) {
    const rendered = [{...prior[1],content}];
    const projected = transcriptListRows({window,rendered,splitLongTurns:true,oldHistory:null});
    let reads = 0;
    const rows = new Proxy(projected,{get(target,key,receiver):unknown{
      if (typeof key === "string" && /^\d+$/.test(key)) reads++;
      return Reflect.get(target,key,receiver);
    }});
    const held = heldPresentation({owner,identity,window,rows,rendered,height:844});
    expect(held?.rows.at(-1)).toMatchObject({model:{content}});
    expect(reads).toBe(rowCount + 62);
  }
});

it("preserves the exact list order of generated chats through invalidation", () => {
  for (let count = 1; count <= 12; count++) {
    const source = Array.from({length:count},(_,i) => [
      outsideRow(priya("ask-"+i, i*10+1)),
      ownerRow("owner-"+i,i*10+2),
      turn("turn-"+i,i*10+3,[
        reply("reply-"+i,i*10+4,null),
        posted("post-"+i,i*10+5,null),
        {...permission(i*10+6),blockId:"approval-"+i},
      ]),
    ]).flat();
    const prior = draw(source,[],asListed);
    const {frame} = replacing(prior.rows);
    expect(visible(frame(prior.rows).rows)).toEqual(visible(prior.rows));
  }
});

it("reads a mixed gap without drawing a new row until its approval arrives", () => {
  const saved = draw([outsideRow(priya("incoming", 1))], [], asListed);
  const approval = draw([turn("followup", 2, [permission(3)])], [], asListed).rows[0];
  const entry = skeletonEntry(approval.key);
  const window = windowOf({
    rowCount: 2,
    spans: [],
    skeleton: [],
    carriedSkeleton: [
      skeletonEntry("incoming"),
      { ...entry, outside: { kind: "mixed", outsideOnly: true } },
    ],
    skeletonComplete: false,
    invalidated: true,
  });
  const gap = transcriptListRows({
    window, rendered: [], splitLongTurns: true, oldHistory: null,
  })[1];
  const { frame, owner } = replacing(saved.rows);
  expect(visible(frame([...saved.rows, gap]).rows)).toEqual(visible(saved.rows));
  const indexed = { ...window, skeleton: window.carriedSkeleton, skeletonComplete: true, invalidated: false };
  const confirmed = transcriptListRows({
    window: indexed, rendered: [], splitLongTurns: true, oldHistory: null,
  })[1];
  const held = heldPresentation({
    owner, identity, window: indexed, height: 844, rows: [...saved.rows, confirmed], rendered: saved.rendered,
  });
  expect(held?.demand?.runs).toEqual([{ fromOrdinal: 1, toOrdinal: 2 }]);
  expect(visible(held?.rows ?? [])).toEqual(visible(saved.rows));
  expect(frame([...saved.rows, approval]).rows.at(-1)).toBe(approval);
});

it.each([true, false])("keeps one saved line above an approval through ten arrivals (named gaps %s)", named => {
  const start = outsideRow(priya("start", 1));
  const approval = turn("permission", 60, [permission(60)]);
  const prior = draw([start, approval], [], asListed);
  const burst = Array.from({ length: 10 }, (_, i) => outsideRow(priya("new-" + i, i * 2 + 3)));
  const all = draw([start, ...burst, approval], [], asListed);
  // A just-accepted arrival can stand at the tail until the index seats it
  // with the other arrivals, ahead of the approval.
  const tail = draw([start, approval, burst[0]], [], rows => [rows[0], rows[2], rows[1]]);
  expect([...tail.lines.values()].map(line => line.count)).toEqual([1, 1]);

  const window = windowOf({
    rowCount: 10, spans: [], skeletonComplete: named, invalidated: !named,
    skeleton: !named ? [] : burst.map((_, i) => ({
      ...skeletonEntry("assistant:work-" + i),
      outside: {kind: "mixed", outsideOnly: true},
    })),
  });
  const pending = transcriptListRows({window,rendered:[],splitLongTurns:true,oldHistory:null});
  for (const saved of [prior, tail]) {
    const project = createActivityProjection();
    const { frame } = replacing(saved.rows);
    const input = {skeleton: window.skeleton, turnEvents: outsideTurnEvents(all.rendered), opened: new Set<string>()};
    project({...input, rows:saved.listed});
    for (let ready = 0; ready < burst.length; ready++) {
      const rows = all.listed.flatMap((row, at) =>
        at > ready && at <= burst.length ? [pending[at - 1], row] : [row]);
      const next = project({...input, rows});
      expect(next.lines.size).toBe(1);
      expect(visible(frame(next.rows).rows)).toEqual(visible(prior.rows));
      const head = next.rows[0];
      expect(head.kind === "hydrated" && head.activity?.demand)
        .toEqual(named ? pending.slice(ready).map(row => row.ordinal) : []);
    }
  }
  expect([...all.lines.values()][0].count).toBe(11);
});

it("keeps real boundaries when the held line is followed by an incomplete line", () => {
  const start = outsideRow(priya("start", 1));
  const saved = draw([start], [], asListed);
  const { frame } = replacing(saved.rows);
  const later = outsideRow(priya("later", 4));
  for (const source of [
    [start, turn("permission", 2, [permission(2)]), later],
    [start, outsideRow(priya("tomorrow", 86_400_001))],
  ]) {
    const live = draw(source, [], asListed);
    const rows = foldOutsideActivity({
      rows: live.listed, skeleton: [], awaitingIndex: true,
      turnEvents: outsideTurnEvents(live.rendered), opened: new Set(),
    }).rows;
    expect(live.lines.size).toBe(2);
    expect(visible(frame(rows).rows)).toEqual(visible(live.rows));
  }
});

it("splits once when a mixed body reveals an approval and keeps that boundary if it goes cold", () => {
  const start = outsideRow(priya("start", 1));
  const later = outsideRow(priya("later", 4));
  const prior = draw([start, later], [], asListed);
  const delivered = draw([start, turn("work", 2, [permission(2)]), later], [], asListed);
  const window = windowOf({
    rowCount: 1,
    spans: [],
    skeleton: [{ ...skeletonEntry("assistant:work"), outside: { kind: "mixed", outsideOnly: true } }],
    skeletonComplete: true, invalidated: false,
  });
  const [gap] = transcriptListRows({window,rendered:[],oldHistory:null,splitLongTurns:true});
  const project = createActivityProjection();
  const present = (rows: readonly TranscriptListRow[]) =>
    project({ rows, skeleton: window.skeleton, turnEvents: outsideTurnEvents(delivered.rendered), opened: new Set() });
  const missing = [prior.listed[0], gap, prior.listed[1]];
  expect(present(prior.listed).lines.size).toBe(1);
  expect(present(missing).lines.size).toBe(1);
  expect(visible(present(delivered.listed).rows)).toEqual(visible(delivered.rows));
  expect(delivered.lines.size).toBe(2);
  const cold = present(missing);
  expect(cold.lines.size).toBe(2);
  const held = replacing(delivered.rows).frame(cold.rows);
  expect(held.rows[1]).toMatchObject({kind:"hydrated",model:{segments:[{kind:"approval"}]}});
});
