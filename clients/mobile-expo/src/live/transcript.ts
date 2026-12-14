import {
  isPersonReactionEmoji,
  personReactionOfContent,
} from "@traycer/protocol/host/courier/person-reaction";
import { notificationAnchorRowSource } from "@traycer/protocol/persistence/chat-transcript/row-order";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/roles";
import type { ChatRequestStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { extractPlainTextFromComposerJSONContent } from "@traycer/protocol/common/composer-plain-text";
import { accumulateEvent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import type {
  OpenContentBlock,
  OpenChatEvent,
  OpenMessage,
  OpenRuntimeEvent,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";
import type {
  OpenChatQueueState,
  OpenChatWindowedSnapshot,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatAttachment, Message } from "../client";

function composerBody(content: JsonContent) {
  const attachments: ChatAttachment[] = [];
  function visit(node: JsonContent) {
    const image = node.type === "imageAttachment";
    if (image || node.type === "fileAttachment") {
      const { fileName, hash, b64content, mimeType } = node.attrs ?? {};
      const name =
        typeof fileName === "string" && fileName.trim()
          ? fileName
          : image
            ? "Image"
            : "File";
      attachments.push({
        name,
        image,
        ...(image && typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash)
          ? { hash }
          : {}),
        ...(image &&
        typeof b64content === "string" &&
        b64content.length > 0 &&
        typeof mimeType === "string" &&
        /^image\/(png|jpeg|webp|gif|heic)$/.test(mimeType)
          ? { uri: "data:" + mimeType + ";base64," + b64content }
          : {}),
      });
    }
    node.content?.forEach(visit);
  }
  visit(content);
  const text = extractPlainTextFromComposerJSONContent(content);
  return attachments.length ? { text, attachments } : { text };
}

const noticeLabels: Partial<Record<OpenChatEvent["type"], string>> = {
  "turn.stopped": "Stopped",
  "turn.interrupted": "Interrupted",
  "checkpoint.restored": "Checkpoint restored",
  "setup.failed": "Setup failed",
  "worktree.missing": "Worktree unavailable",
  "queue.paused": "Queue paused",
  "chat.forked": "Chat branched",
  "chat.imported": "Chat imported",
};

interface Entry extends Message {
  mark?: { target: string; emoji: string | null };
  steer?: boolean;
}

function formatRequest(request: ChatRequestStamp) {
  const decision = request.settlement;
  if (!decision) return "";
  const fields = request.input?.fields ?? [];
  const answers = decision.answers.map((answer) => {
    const field = fields.find((f) => f.fieldId === answer.fieldId);
    return [
      field?.label,
      ...answer.value.optionIds.map(
        (id) => field?.options.find((option) => option.id === id)?.label,
      ),
      answer.value.text,
    ]
      .filter(Boolean)
      .join(" · ");
  });
  const outcome = decision.outcome
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase();
  return [
    request.input?.title,
    ...answers,
    outcome[0].toUpperCase() + outcome.slice(1),
  ]
    .filter(Boolean)
    .join("\n");
}

// One host row can mix work notes with multiple replies to the person.
// Keep their block order and identities across live updates and resnapshots.
function assistantMessages(
  id: string,
  blocks: OpenContentBlock[],
  userId: string,
): Entry[] {
  const result: Entry[] = [];
  for (const block of blocks) {
    const key = JSON.stringify([id, block.blockId]);
    const base = {
      id: key,
      timestamp: block.timestamp,
      role: "participant" as const,
    };
    if (block.type === "steer") {
      const agent = block.sender?.type === "agent";
      const mine =
        block.sender == null ||
        (block.sender.type === "user" && block.sender.userId === userId);
      result.push({
        ...base,
        id: "user:" + block.messageId,
        steer: true,
        role: agent ? "activity" : mine ? "user" : "participant",
        ...(block.sender?.type === "agent"
          ? { author: block.sender.displayName || "Agent" }
          : {}),
        ...composerBody(block.content),
      });
    } else if (block.type === "artifact_operation") {
      result.push({
        ...base,
        card: "file",
        author: { create: "Created", update: "Updated", delete: "Deleted" }[
          block.operation
        ],
        text: block.title || "Artifact",
        artifactId: block.operation === "delete" ? undefined : block.artifactId,
      });
    } else if (
      block.type === "tool_call" &&
      block.artifact &&
      block.status === "completed" &&
      block.error === null
    ) {
      result.push({
        ...base,
        card: "file",
        author: "Artifact",
        artifactId: block.artifact.artifactId,
        text: block.artifact.title || "View artifact",
      });
    } else if (
      (block.type === "tool_call" ||
        block.type === "approval" ||
        block.type === "file_change") &&
      block.request?.settlement &&
      !block.parentBlockId
    ) {
      const request = block.request;
      result.push({
        ...base,
        id: "request:" + request.requestId,
        card: request.input ? "help-circle" : "check-circle",
        timestamp: request.settlement?.at ?? block.timestamp,
        author: request.input
          ? "Question"
          : request.secret
            ? "Request"
            : "Permission",
        text: formatRequest(request),
      });
    } else if (
      block.type === "approval" &&
      block.decision &&
      !block.parentBlockId
    ) {
      result.push({
        ...base,
        card: "check-circle",
        author: block.decision.approved ? "Approved" : "Declined",
        text: block.description || block.toolName || "Permission",
      });
    } else if (
      block.type === "interview" &&
      (block.outcome === "answered" || block.outcome === "skipped") &&
      block.status !== "streaming" &&
      !block.parentBlockId
    ) {
      result.push({
        ...base,
        card: "help-circle",
        author: block.outcome === "skipped" ? "Skipped" : "Answered",
        text: block.questions
          .map((q, i) =>
            [q.question, block.answers[i]?.values.join(", ")]
              .filter(Boolean)
              .join(" · "),
          )
          .join("\n"),
      });
    } else if (
      block.type === "error" &&
      !block.parentBlockId &&
      block === blocks.at(-1)
    ) {
      result.push({
        ...base,
        card: "alert-circle",
        author: "Error",
        text: block.message,
      });
    } else if (
      block.type === "tool_call" &&
      block.personReaction &&
      block.status === "completed" &&
      block.error === null
    ) {
      result.push({
        ...base,
        text: "",
        mark: {
          target: "user:" + block.personReaction.messageId,
          emoji: block.personReaction.emoji,
        },
      });
    } else if (block.type === "text" && !block.parentBlockId && block.text) {
      result.push({
        id: key,
        timestamp: block.timestamp,
        role: block.blockId.startsWith("shell-gate-unchecked:")
          ? "participant"
          : "activity",
        text: block.text,
      });
    } else if (
      block.type === "tool_call" &&
      block.agentMessageSend?.receiverAgentId === COURIER_PERSON_RECIPIENT &&
      block.status === "completed" &&
      block.error === null
    ) {
      result.push({
        id: key,
        timestamp: block.startedAt ?? block.timestamp,
        role: "assistant",
        ...(id.startsWith("assistant:")
          ? {
              recordId: id.slice("assistant:".length),
              replyBlockId: block.blockId,
            }
          : {}),
        text: block.agentMessageSend.message,
        ...(block.quotedPersonMessage
          ? {
              quoted: {
                author:
                  block.quotedPersonMessage.senderUserId === userId
                    ? "You"
                    : "Teammate",
                quote: block.quotedPersonMessage.text,
              },
            }
          : {}),
      });
    }
  }
  return result;
}

export function visibleMessages(
  messages: readonly Message[],
  focused: boolean,
) {
  return focused
    ? messages.filter((message) => message.role !== "activity")
    : messages;
}

// A same-epoch snapshot may contain only changed rows, or no rows at all.
// Keep the recent text and just the blocks needed for the next streaming delta.
export class Transcript {
  private rows = new Map<string, Entry[]>();
  private queued: Message[] = [];
  private notices = new Map<string, Message>();
  private first = 0;
  private epoch: number | null = null;
  private active: {
    turnId: string;
    id: string;
    blocks: OpenContentBlock[];
  } | null = null;

  constructor(private readonly userId: string) {}

  messages(): Message[] {
    const marks = new Map<string, string | null>();
    const rows = new Map<string, Entry>();
    const entries = Array.from(this.rows.values()).flat();
    const steers = new Set(
      entries.filter((item) => item.steer).map((item) => item.id),
    );
    for (const entry of entries) {
      if (!entry.steer && steers.has(entry.id)) continue;
      const item = entry.steer
        ? (this.rows.get(entry.id)?.[0] ?? entry)
        : entry;
      if (item.mark) {
        marks.set(item.mark.target, item.mark.emoji);
        continue;
      }
      if (!item.text && !item.attachments?.length) continue;
      rows.set(item.id, item);
    }
    const messages = Array.from(rows.values()).map((item) => {
      const mark = marks.get(item.id);
      return mark && isPersonReactionEmoji(mark)
        ? { ...item, reaction: mark }
        : item;
    });
    // A notice can arrive on the live stream, in a tail and on a page
    // boundary. Insert its single copy without sorting the rest of the turn.
    for (const notice of this.notices.values()) {
      const next = messages.findIndex(
        (m) => (m.timestamp ?? 0) > (notice.timestamp ?? 0),
      );
      messages.splice(next < 0 ? messages.length : next, 0, notice);
    }
    return messages.concat(
      this.queued.filter(
        (item) => !rows.has(item.id) && !this.rows.has(item.id),
      ),
    );
  }

  notice(event: OpenChatEvent): boolean {
    const failure = notificationAnchorRowSource(event);
    const title = failure ? "Message failed" : noticeLabels[event.type];
    if (!title) return false;
    const id = "event:" + event.eventId;
    this.notices.set(id, {
      id,
      timestamp: event.timestamp,
      role: failure ? "participant" : "activity",
      card: failure || event.severity === "error" ? "alert-circle" : "info",
      author: "Traycer",
      text: failure?.message || event.message?.trim() || title,
    });
    return true;
  }

  snapshot(snapshot: OpenChatWindowedSnapshot): boolean {
    if (
      this.epoch !== null &&
      snapshot.indexRevision !== null &&
      snapshot.transcriptEpoch < this.epoch
    )
      return false;
    if (
      this.epoch !== snapshot.transcriptEpoch ||
      snapshot.indexRevision === null
    ) {
      this.rows.clear();
      this.notices.clear();
      this.active = null;
      this.epoch = snapshot.transcriptEpoch;
      this.first = snapshot.tail.fromOrdinal;
    } else {
      this.first = Math.min(this.first, snapshot.tail.fromOrdinal);
    }
    this.turn(snapshot.activeTurn?.turnId ?? null);
    for (const message of snapshot.tail.messages) this.accept(message);
    for (const event of snapshot.tail.events) this.notice(event);
    this.queue(snapshot.queue);
    return true;
  }

  earlier() {
    if (this.epoch === null || this.first === 0) return null;
    return {
      epoch: this.epoch,
      fromOrdinal: Math.max(0, this.first - 24),
      toOrdinal: this.first - 1,
    };
  }

  prepend(fromOrdinal: number, records: readonly OpenMessage[]) {
    const older = new Transcript(this.userId);
    // A large active turn can be absent from the initial tail. Fold any
    // blocks already streamed into its hydrated record before the next delta.
    const active = this.active;
    const hydrate =
      active && active.id === "live:" + active.turnId
        ? records.findLast(
            (row) => row.role === "assistant" && row.turnId === active.turnId,
          )
        : undefined;
    for (const record of records) {
      const id = record.role + ":" + record.messageId;
      if (this.rows.has(id)) continue;
      if (active && record === hydrate && record.role === "assistant") {
        const byId = new Map(
          record.blocks.map((block) => [block.blockId, block]),
        );
        for (const block of active.blocks) byId.set(block.blockId, block);
        const blocks = [...byId.values()];
        this.rows.delete(active.id);
        this.active = { turnId: active.turnId, id, blocks };
        older.accept({ ...record, blocks });
      } else older.accept(record);
    }
    // Adjacent pages may reuse a whole turn. The current live copy wins.
    this.rows = new Map([...older.rows, ...this.rows]);
    this.first = fromOrdinal;
  }

  queue(queue: OpenChatQueueState): void {
    this.queued = queue.items.flatMap((item) => {
      if (
        item.kind !== "prompt" ||
        item.message.kind !== "user" ||
        item.sender.type !== "user" ||
        item.sender.userId !== this.userId ||
        personReactionOfContent(item.message.content) !== null
      )
        return [];

      return [
        {
          id: "user:" + item.messageId,
          timestamp: item.createdAt,
          role: "user",
          delivery:
            item.status === "paused"
              ? "Paused"
              : item.status !== "fallback" &&
                  (item.delivery === "same_turn" ||
                    item.status === "steer_requested" ||
                    item.status === "steering" ||
                    item.status === "injected")
                ? "Steering"
                : "Queued",
          ...composerBody(item.message.content),
        },
      ];
    });
  }

  turn(turnId: string | null): void {
    if (turnId === this.active?.turnId) return;
    this.active =
      turnId === null ? null : { turnId, id: "live:" + turnId, blocks: [] };
  }

  accept(record: OpenMessage): void {
    if (record.role === "user") {
      const { message, sender } = record;
      const id = "user:" + record.messageId;
      const reaction =
        message.kind === "user" && sender.type === "user"
          ? personReactionOfContent(message.content)
          : null;
      if (reaction) {
        this.put(id, [
          {
            id,
            text: "",
            role: "user",
            mark: {
              target: JSON.stringify([
                "assistant:" + reaction.onMessageId,
                reaction.onBlockId,
              ]),
              emoji: reaction.emoji,
            },
          },
        ]);
        return;
      }
      const system =
        sender.type === "agent" &&
        sender.agentId === TRAYCER_SYSTEM_SENDER_AGENT_ID;
      const worker =
        message.kind === "agent" &&
        !record.messageId.startsWith("request-answer:");
      const mine =
        message.kind === "user" &&
        sender.type === "user" &&
        sender.userId === this.userId;
      const author =
        message.kind === "agent"
          ? message.senderTitle ||
            (sender.type === "agent" && sender.displayName) ||
            "Agent"
          : message.kind === "slack"
            ? message.author.displayName || "Slack"
            : "Teammate";
      this.put(id, [
        {
          id,
          timestamp: record.timestamp,
          recordId: record.messageId,
          role: worker ? "activity" : mine ? "user" : "participant",
          ...(system && worker ? { card: "info" as const } : {}),
          ...(mine
            ? {}
            : {
                author: record.messageId.startsWith("request-answer:")
                  ? "Answer"
                  : system
                    ? "Traycer"
                    : author,
              }),
          ...composerBody(message.content),
        },
      ]);
      return;
    }
    const id = "assistant:" + record.messageId;
    if (record.turnId !== null) {
      this.rows.delete("live:" + record.turnId);
      if (this.active?.turnId === record.turnId) {
        this.active = {
          turnId: record.turnId,
          id,
          blocks: record.blocks,
        };
      }
    }
    this.put(id, assistantMessages(id, record.blocks, this.userId));
  }

  delta(event: OpenRuntimeEvent): boolean {
    if (event.type === "turn.started") this.turn(event.turnId);
    if (!this.active) return false;
    switch (event.type) {
      case "text.delta":
      case "text.completed":
        if (event.parentBlockId) return false;
        break;
      case "tool_call.started":
      case "tool_call.completed":
      case "tool_call.errored":
      case "artifact_operation":
      case "file_change.started":
      case "file_change.completed":
      case "approval.requested":
      case "approval.resolved":
      case "interview.requested":
      case "interview.resolved":
      case "interview.errored":
      case "request.stamped":
      case "steer.submitted":
      case "error":
      case "provider_notice.upsert":
        break;
      default:
        return false;
    }
    const active = this.active;
    active.blocks = accumulateEvent(active.blocks, event);
    if (
      event.type === "tool_call.started" ||
      event.type === "file_change.started"
    )
      return false;
    this.put(
      active.id,
      assistantMessages(active.id, active.blocks, this.userId),
    );
    return true;
  }

  private put(id: string, messages: Entry[]): void {
    this.rows.set(id, messages);
  }
}
