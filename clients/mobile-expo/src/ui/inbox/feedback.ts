import { useCallback, useState } from "react";
import type { ToolCallFeedbackDraftStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";
import type { ComputerClient } from "../../client";
import {
  call,
  messageOf,
  remoteOf,
  type Remote,
} from "../../live/directory/rpc";
import { toast } from "../parts";

/** Where sending one feedback draft from its notice stands. */
export interface FeedbackSend {
  readonly busy: boolean;
  /** What the computer last answered. */
  readonly stamp: ToolCallFeedbackDraftStamp | null;
}

const IDLE: FeedbackSend = { busy: false, stamp: null };
const refusals = {
  "not-allowed": "Nothing was sent: you can't act on this chat.",
  "session-unavailable":
    "Nothing was sent: this chat's computer isn't available.",
  "not-draft-block": "Nothing was sent: this feedback draft can't be decided.",
  "already-decided": "Nothing was sent: this feedback draft can't be decided.",
};

let sends = 0;

/** Asks one computer, connected to another only until it answers. */
async function askOn<Answer>(
  computer: ComputerClient,
  hostId: string,
  ask: (remote: Remote) => Promise<Answer>,
): Promise<Answer> {
  const own = remoteOf(computer);
  if (own.hostId === hostId) return ask(own);
  const borrowed = await computer.borrow?.(hostId);
  if (!borrowed) throw new Error("Reconnect to this computer.");
  try {
    return await ask(remoteOf(borrowed.computer));
  } finally {
    borrowed.release();
  }
}

async function sendDraft(
  computer: ComputerClient,
  row: MergedNotificationRow,
): Promise<ToolCallFeedbackDraftStamp | null> {
  const { payload, originHostId } = row;
  if (payload?.kind !== "feedbackDraft" || originHostId === null) return null;
  const { epicId, chatId, blockId } = payload;
  sends += 1;
  const clientActionId = `phone-notice-${Date.now().toString(36)}-${sends}`;
  const answer = await askOn(computer, originHostId, (remote) =>
    call(
      remote,
      "chat.feedbackDraft.decide",
      {
        epicId,
        chatId,
        blockId,
        decision: "send",
        // The notice shows neither the draft nor the logs, so none go with it.
        includeDiagnostics: false,
        clientActionId,
      },
      null,
    ),
  );
  if (answer.kind === "error" && answer.feedbackDraft === null)
    toast({ message: refusals[answer.code], tone: "error" });
  return answer.feedbackDraft;
}

/** Sends feedback drafts from their notices, and holds what came of each. */
export function useFeedbackSends(computer: ComputerClient) {
  const [sent, setSent] = useState<ReadonlyMap<string, FeedbackSend>>(
    () => new Map(),
  );
  const send = useCallback(
    (row: MergedNotificationRow) => {
      const set = (change: (held: FeedbackSend) => FeedbackSend) =>
        setSent((held) =>
          new Map(held).set(row.feedId, change(held.get(row.feedId) ?? IDLE)),
        );
      set((held) => ({ ...held, busy: true }));
      sendDraft(computer, row)
        .then((stamp) =>
          set((held) => ({ busy: false, stamp: stamp ?? held.stamp })),
        )
        .catch((error: unknown) => {
          set((held) => ({ ...held, busy: false }));
          toast({
            message: `Couldn't send the feedback. ${messageOf(error)}`,
            tone: "error",
          });
        });
    },
    [computer],
  );
  return { sent, send };
}
