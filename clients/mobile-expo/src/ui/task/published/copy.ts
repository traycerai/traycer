import type { CloudChatSummaryV14 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  readCloudChat,
  type CloudChatRead,
} from "@traycer-clients/shared/cloud-chat/cloud-chat-reader";
import { webCryptoSha256Hex } from "@traycer-clients/shared/cloud-chat/bytes";
import { InMemoryChatPartCache } from "@traycer-clients/shared/cloud-chat/part-cache";
import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { createHostCloudChatReadPort } from "@/lib/chats/cloud-chat-read-port";
import { describeCloudChatRefusal } from "@/lib/chats/cloud-chat-refusal";
import { composeCloudChatTranscriptState } from "@/lib/chats/cloud-chat-transcript-state";
import {
  convertPublishedChat,
  convertReplicaChat,
  createPublishedChatSessionHandle,
  type PublishedChatSessionHandle,
} from "@/lib/chats/published-chat-session";
import type { PublishedCopyRefresh } from "@/components/epic-canvas/renderers/published-chat-lock-reason";
import type { ComputerClient, Thread } from "../../../client";
import { createPlane, type Readable } from "../../../live/directory/plane";
import { accountPeer, call, linkOf } from "../../../live/directory/rpc";
import { copyThread } from "./thread";

/** What the footer says of the copy on screen. */
export interface CopyFacts {
  /** `replica` is the copy this task's computer holds of an unpublished chat. */
  readonly source: "published" | "replica";
  readonly publishedAt: number | null;
  readonly fidelityNotice: string | null;
  readonly unreadableCount: number;
}

export type CopyState =
  | { readonly kind: "loading" }
  | {
      readonly kind: "missing";
      readonly title: string;
      readonly detail: string | null;
      readonly mayRetry: boolean;
    }
  | {
      readonly kind: "ready";
      readonly thread: Thread;
      readonly facts: CopyFacts;
      readonly refresh: PublishedCopyRefresh;
    };

export interface PublishedCopy extends Readable<CopyState> {
  /** Reads again when the owner has published a later copy than the one read. */
  follow(headSha256: string | null): void;
  retry(): void;
}

const LOADING: CopyState = { kind: "loading" };
const IDLE: PublishedCopyRefresh = { kind: "idle" };

type Outcome =
  | { readonly kind: "applied"; readonly facts: CopyFacts }
  | {
      readonly kind: "refused" | "failed";
      readonly title: string;
      readonly detail: string | null;
    };

/**
 * The last copy its owner published of a chat this account cannot reach. It is
 * read while someone watches, and a later copy is put into the same thread.
 */
export function publishedCopy(
  computer: ComputerClient,
  chat: CloudChatSummaryV14,
  chatKind: ChatTitleKind,
): PublishedCopy {
  const { identity } = chat;
  const { taskId, chatId, ownerUserId } = identity;
  const cache = new InMemoryChatPartCache();
  let handle: PublishedChatSessionHandle | null = null;
  let shown: { readonly thread: Thread; readonly facts: CopyFacts } | null =
    null;
  let head = chat.headSha256;
  let run: AbortController | null = null;
  let watched = false;

  function apply(
    next: Parameters<PublishedChatSessionHandle["applyConversion"]>[0],
    createdAt: number,
    facts: CopyFacts,
  ): Outcome {
    if (handle === null) {
      handle = createPublishedChatSessionHandle({
        epicId: taskId,
        chatId,
        ownerUserId,
        createdAt,
        ...next,
      });
      shown = { thread: copyThread(handle), facts };
    } else {
      handle.applyConversion(next);
      if (shown !== null) shown = { ...shown, facts };
    }
    return { kind: "applied", facts };
  }

  function refusal(read: CloudChatRead): Outcome {
    const words = describeCloudChatRefusal(read.outcome, chatKind);
    return {
      kind: "refused",
      title: words?.title ?? "This conversation could not be opened",
      detail: words?.body ?? null,
    };
  }

  /** A chat never published can still be in this computer's copy of the task. */
  async function replica(signal: AbortSignal): Promise<Outcome | null> {
    const { outcome } = await call(
      linkOf(computer),
      "epic.chatReplicaRead",
      { epicId: taskId, chatId },
      signal,
    );
    if (outcome.status !== "ok" || outcome.chat.userId !== ownerUserId)
      return null;
    const conversion = convertReplicaChat(outcome.messages, outcome.events);
    return apply(
      {
        title: outcome.chat.title,
        updatedAt: outcome.chat.updatedAt,
        conversion,
      },
      outcome.chat.createdAt,
      {
        source: "replica",
        publishedAt: null,
        fidelityNotice: null,
        unreadableCount: conversion.unreadableCount,
      },
    );
  }

  async function read(signal: AbortSignal): Promise<Outcome> {
    const peer = accountPeer(computer, "epic.resolveCloudChatHead");
    const payloads = call(
      peer,
      "epic.listCloudChatPayloads",
      identity,
      signal,
    ).then(
      ({ outcome }) => outcome,
      () => undefined,
    );
    const copy = await readCloudChat({
      identity,
      port: createHostCloudChatReadPort(
        { request: (method, params) => call(peer, method, params, signal) },
        () => !signal.aborted,
        signal,
      ),
      cache,
      sha256Hex: webCryptoSha256Hex,
    });
    if (copy.outcome.kind === "unpublished" && handle === null) {
      const held = await replica(signal).catch(() => null);
      if (held !== null) return held;
    }
    if (copy.outcome.kind !== "ok") return refusal(copy);
    const state = composeCloudChatTranscriptState({
      read: copy,
      readError: null,
      payloadsOutcome: await payloads,
      payloadsSettled: true,
    });
    if (state.kind !== "ready" || copy.chat === null) return refusal(copy);
    if (signal.aborted) throw new Error("Cancelled.");
    const conversion = convertPublishedChat(state.presented);
    const { title, publishedAt, metadataUpdatedAt, createdAt } = copy.chat;
    return apply(
      {
        title: title ?? chat.title ?? "",
        updatedAt: publishedAt ?? metadataUpdatedAt,
        conversion,
      },
      createdAt,
      {
        source: "published",
        publishedAt,
        fidelityNotice: state.fidelityNotice,
        unreadableCount: conversion.unreadableCount,
      },
    );
  }

  function failure(error: unknown): Outcome {
    const { kind } = composeCloudChatTranscriptState({
      read: undefined,
      readError: toHostRpcError(error, "epic.resolveCloudChatHead"),
      payloadsOutcome: undefined,
      payloadsSettled: false,
    });
    return kind === "unsupported"
      ? {
          kind: "refused",
          title: "This computer’s Traycer is too old to show this",
          detail: "Update Traycer on the computer you’re using to read it.",
        }
      : {
          kind: "failed",
          title: "Couldn’t load this conversation",
          detail: null,
        };
  }

  function show(outcome: Outcome | null): void {
    if (shown === null) {
      plane.set(
        outcome === null || outcome.kind === "applied"
          ? LOADING
          : {
              kind: "missing",
              title: outcome.title,
              detail: outcome.detail,
              mayRetry: outcome.kind === "failed",
            },
      );
      return;
    }
    plane.set({ kind: "ready", ...shown, refresh: refreshOf(outcome) });
  }

  function start(): void {
    run?.abort();
    const current = new AbortController();
    run = current;
    show(null);
    void read(current.signal)
      .catch(failure)
      .then((outcome) => {
        if (run !== current || current.signal.aborted) return;
        run = null;
        show(outcome);
      });
  }

  const plane = createPlane<CopyState>(LOADING, () => {
    watched = true;
    start();
    return () => {
      watched = false;
      run?.abort();
      run = null;
    };
  });
  return {
    get: plane.get,
    subscribe: plane.subscribe,
    follow(next) {
      if (next === null || next === head) return;
      head = next;
      if (watched) start();
    },
    retry: start,
  };
}

function refreshOf(outcome: Outcome | null): PublishedCopyRefresh {
  if (outcome === null) return { kind: "loading" };
  switch (outcome.kind) {
    case "applied":
      return IDLE;
    case "failed":
      return { kind: "failed" };
    case "refused":
      return { kind: "refused", title: outcome.title };
  }
}
