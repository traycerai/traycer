import type { RuntimeEvent } from "@traycer/protocol/host/agent/gui/agent-runtime";
import { accumulateEvent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import type { ChatLoadRangeRequest } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type {
  ContentBlock,
  Message,
} from "@traycer/protocol/persistence/epic/schemas";

type MakeMessage = (id: string, text: string, timestamp: number) => Message;
interface Host {
  userMessage: MakeMessage;
  assistantMessage: MakeMessage;
  messages: Message[];
  start(turnId: string, prompt: string, timestamp: number): void;
  accept(message: Message): void;
  delta(event: RuntimeEvent): void;
  update(revision: number, ordinals: number[] | null): void;
}

const turnId = "t-new";
const replyId = "new-turn";
const promptId = "new-prompt";

// Match the held-records fixture's 54 rows. Only one assistant record backs
// every odd row from 41 through 53. Padding inside the first paragraph crosses
// the range budget without painting a multi-megabyte wall of text.
function seed(host: Host, at: number) {
  const { messages, userMessage } = host;
  messages.length = 0;
  for (let i = 0; i < 40; i++) {
    messages.push(
      userMessage("u-" + String(i), "Earlier question " + String(i), at + i),
    );
  }
  messages.push(
    userMessage(promptId, "Please work through each checkpoint", at + 50),
  );
  const reply = host.assistantMessage(replyId, "", at + 51);
  if (reply.role !== "assistant") throw new Error("Expected assistant");
  const text = (
    blockId: string,
    body: string,
    timestamp: number,
  ): ContentBlock => ({
    type: "text",
    blockId,
    status: "completed",
    text: body,
    timestamp,
    providerNotice: null,
  });
  const blocks = [
    text("head", "Begin" + " ".repeat(5_200_000) + "done", at + 51),
  ];
  for (let i = 1; i <= 6; i++) {
    const id = "s-" + String(i);
    const timestamp = at + 50 + 2 * i;
    const message = userMessage(id, "Checkpoint " + String(i), timestamp);
    if (message.role !== "user" || message.message.kind !== "user")
      throw new Error("Expected steer");
    // The second steer only exists inside the assistant record.
    if (i !== 2) messages.push(message);
    blocks.push({
      type: "steer",
      blockId: "steer-" + id,
      status: "completed",
      timestamp,
      queueItemId: "q-" + id,
      messageId: id,
      content: message.message.content,
      mode: "safe_point",
      sender: message.sender,
    });
    blocks.push(text("after-" + id, id, timestamp + 1));
  }
  messages.push({ ...reply, turnId, blocks });
  host.start(turnId, promptId, at + 51);
}

export function createRunningTurn(host: Host) {
  const { messages } = host;
  const held: {
    from: number;
    to: number;
    revision: number;
    send: () => void;
  }[] = [];
  let revision = 0;
  let paused = false;
  let start = 0;

  function reply() {
    const index = messages.findIndex((m) => m.messageId === replyId);
    if (index < 0) throw new Error("Missing running reply");
    const record = messages[index];
    if (record.role !== "assistant")
      throw new Error("Expected a running reply");
    return { index, record };
  }

  function write(n: number, steer: boolean) {
    const { index, record } = reply();
    const events: RuntimeEvent[] = [];
    const timestamp = start + 1000 + 2 * n;
    if (steer) {
      const message = host.userMessage(
        "fresh-" + String(n),
        "Live request " + String(n),
        timestamp,
      );
      if (message.role !== "user" || message.message.kind !== "user")
        throw new Error("Expected steer");
      messages.push(message);
      host.accept(message);
      events.push({
        type: "steer.submitted",
        blockId: "live-steer-" + String(n),
        timestamp,
        queueItemId: "live-q-" + String(n),
        messageId: message.messageId,
        content: message.message.content,
        mode: "safe_point",
        sender: message.sender,
      });
    }
    events.push({
      type: "text.delta",
      blockId: steer ? "live-reply-" + String(n) : "live-text",
      timestamp: timestamp + 1,
      delta: "Result " + String(n) + " is ready. ",
    });
    let blocks = record.blocks;
    for (const event of events) {
      blocks = accumulateEvent(blocks, event);
      host.delta(event);
    }
    messages[index] = { ...record, blocks };
    host.update(++revision, null);
  }

  // An index update overtakes the captured whole answer. In the unsplit
  // case the new record also carries usage for 53 before its own echo.
  function correct(split: boolean) {
    const { index, record } = reply();
    const blocks = record.blocks.map((b) =>
      b.type === "text" && b.blockId === "after-s-3"
        ? { ...b, text: "s-3more" }
        : b,
    );
    if (split) {
      messages.splice(
        index,
        1,
        { ...record, blocks: blocks.slice(0, 11) },
        { ...record, messageId: replyId + ":cont:2", blocks: blocks.slice(11) },
      );
      host.update(++revision, [41, 43, 45, 47, 49, 51, 53]);
    } else {
      messages[index] = {
        ...record,
        blocks,
        usage: { inputTokens: 2, outputTokens: 4, totalTokens: 6 },
      };
      host.update(++revision, [47]);
    }
  }
  function answer(index: number) {
    if (index < 0 || index >= held.length) throw new Error("No pending range");
    const [next] = held.splice(index, 1);
    next.send();
  }
  return {
    get revision() {
      return revision;
    },
    capture(request: ChatLoadRangeRequest, send: () => void) {
      if (paused)
        held.push({
          from: request.fromOrdinal,
          to: request.toOrdinal,
          revision,
          send,
        });
      else window.setTimeout(send, 0);
    },
    controls: {
      start(at: number, hold: boolean) {
        start = at;
        paused = hold;
        seed(host, at);
      },
      write,
      correct,
      answer,
      echoUsage: () => host.update(++revision, [53]),
      pending: () =>
        held.map(({ from, to, revision }) => ({ from, to, revision })),
      hold() {
        paused = true;
      },
      release() {
        paused = false;
        for (const read of held.splice(0)) read.send();
      },
    },
  };
}
