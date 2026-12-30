import type { Page } from "@playwright/test";
import type {
  Message,
  ImageResolutionEntry,
} from "@traycer/protocol/persistence/epic/messages";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type { TranscriptTailSlice } from "@traycer/protocol/persistence/chat-transcript/read-range";
import type { TurnManifest } from "@traycer/protocol/host/agent/gui/subscribe-records";
import { active, steer, type View } from "./record-paint";

export type Wire = { kind: string; [field: string]: unknown };
export type Assistant = Extract<Message, { role: "assistant" }>;
declare global {
  interface Window {
    __beside: Window["__recordHost"];
    __recordHost: {
      send: (text: string) => string;
      deliver: (frame: Wire) => void;
      publication: (
        messages: object[],
        activeTurnId: string | null,
      ) => { entries: readonly RowSkeletonEntry[]; tail: TranscriptTailSlice };
      subscribe: () => void;
      disconnect: () => void;
      opening: object;
      sent: () => readonly Wire[];
      bytes: () => number;
      register: (hash: string, value: string) => void;
    };
  }
}

export function message(messageId: string, text: string, timestamp: number) {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: "owner-scroll" },
    timestamp,
    sessionAnchor: null,
    message: {
      kind: "user",
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      },
      browserAnnotations: [],
    },
  };
}

export function reply(
  view: View,
  id: string,
  text: string,
  opts: {
    turn?: string;
    at?: number;
    split?: boolean;
    image?: ImageResolutionEntry;
  },
): Assistant {
  const timestamp = opts.at ?? 110;
  return {
    role: "assistant",
    messageId: id,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "claude",
      displayName: "Claude",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      ...(opts.split
        ? [
            {
              ...steer,
              type: "steer" as const,
              status: "completed" as const,
              mode: "safe_point" as const,
            },
          ]
        : []),
      {
        type: "text",
        blockId: id,
        status: "completed",
        timestamp,
        text,
        providerNotice: null,
        ...(view === "focused"
          ? { externalReply: { sendId: id, status: "posted" as const } }
          : {}),
      },
    ],
    startedAt: timestamp,
    timestamp,
    turnId: opts.turn ?? "first",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: opts.image ? [opts.image] : [],
  };
}

export async function group(
  page: Page,
  messages: Assistant[],
  options: { tag?: string; start?: number; terminal?: boolean },
): Promise<Group> {
  const id = messages[0].turnId;
  if (!id) throw new Error("missing turn");
  const request: { messages: object[]; activeId: string | null } = {
    messages,
    activeId: options.terminal ? null : id,
  };
  const { entries, tail } = await page.evaluate(
    ({ messages, activeId }) =>
      window.__recordHost.publication(messages, activeId),
    request,
  );
  const start = options.start ?? 0;
  const order = messages.map((m) => ({
    kind: "message" as const,
    id: m.messageId,
    tag: options.tag ?? "10",
  }));
  const manifest: TurnManifest = {
    turnId: "t/" + id,
    state: "present",
    order,
    terminal: options.terminal ?? false,
    placement: {
      epoch: 1,
      indexRevision: 1,
      rows: entries.map(({ rowId }, i) => ({
        rowId,
        ordinal: start + i,
        context: tail.rowContext[rowId] ?? {},
        hidden: false,
      })),
    },
  };
  const bodies = {
    messages,
    events: [],
    recordTags: {
      events: {},
      messages: Object.fromEntries(order.map((r) => [r.id, r.tag])),
    },
  };
  return {
    manifest,
    entries,
    tail: { ...tail, ...bodies, fromOrdinal: start },
    bodies,
  };
}

interface Bodies {
  messages: Message[];
  events: never[];
  recordTags: {
    events: Record<string, string>;
    messages: Record<string, string>;
  };
}
export interface Group {
  manifest: TurnManifest;
  entries: readonly RowSkeletonEntry[];
  tail: TranscriptTailSlice & Bodies;
  bodies: Bodies;
}
export async function snapshot(
  page: Page,
  view: View,
  tail: Group | null,
  options: { legacy?: boolean; prefix?: Group; activeId?: string | null },
) {
  const opening = await page.evaluate(() => {
    window.__recordHost.subscribe();
    return window.__recordHost.opening;
  });
  const activeId = options.activeId === undefined ? "first" : options.activeId;
  const entries = [
    ...(options.prefix?.entries ?? []),
    ...(tail?.entries ?? []),
  ];
  const liveTurnIds = activeId ? ["t/" + activeId] : [];
  const payload = tail?.tail ?? {
    messages: [],
    events: [],
    fromOrdinal: 0,
    recordTags: { messages: {}, events: {} },
  };
  const { recordTags: _recordTags, ...legacyTail } = payload;
  const snapshot = {
    ...opening,
    chatRole: { kind: view === "worker" ? "agent" : "bot" },
    accessVerdict: { kind: "allowed" },
    publication: { kind: "published" },
    transcriptEpoch: 1,
    recordIndexRevision: 1,
    activeTurn: activeId ? active(activeId) : null,
    runStatus: activeId ? "running" : "idle",
    rowCount: entries.length,
    ...(options.legacy
      ? { tail: legacyTail }
      : { tail: payload, turns: tail ? [tail.manifest] : [], liveTurnIds }),
  };
  return [
    { kind: "snapshot", snapshot },
    {
      kind: "skeletonChunk",
      chunk: {
        epoch: 1,
        recordIndexRevision: 1,
        fromOrdinal: 0,
        entries,
        isFinal: true,
      },
    },
  ] as const;
}

export function whole(value: Assistant, from: string, to: string) {
  return {
    kind: "record",
    turnId: "t/" + value.turnId,
    recordKind: "message",
    id: value.messageId,
    from,
    to,
    change: { op: "whole", body: { kind: "message", value } },
  };
}
