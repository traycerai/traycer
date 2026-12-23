import { randomUUID } from "node:crypto";
import type { WebFrameMain } from "electron";
import {
  GUEST_EMBED_ANSWER_CHANNEL,
  GUEST_EMBED_QUESTION_CHANNEL,
  type GuestEmbedQuestion,
} from "../../../ipc-contracts/guest-embed-channel";
import type { BrowserViewWebContents } from "../browser-view-port";
import { isRecord } from "../guards";

/** Whether a page embedded in `page`, at any depth, runs in another process. */
export function hasForeignFrame(page: WebFrameMain): boolean {
  return page.framesInSubtree.some(
    ({ processId }) => processId !== page.processId,
  );
}

/**
 * Asks the guest's preload whether `point`, in CSS pixels of the visual
 * viewport, is on an embedded page of another process. The answer never comes
 * once the page is gone, and counts for this question alone.
 */
export function askGuestForEmbed(
  webContents: Pick<BrowserViewWebContents, "on" | "off">,
  page: WebFrameMain,
  point: { readonly x: number; readonly y: number },
): { readonly answer: Promise<boolean>; readonly stop: () => void } {
  const id = randomUUID();
  const { promise, resolve } = Promise.withResolvers<boolean>();
  const onMessage = (
    _event: unknown,
    channel: string,
    payload: unknown,
  ): void => {
    if (
      channel === GUEST_EMBED_ANSWER_CHANNEL &&
      isRecord(payload) &&
      payload.id === id
    )
      resolve(payload.isEmbed !== false);
  };
  webContents.on("ipc-message", onMessage);
  const question: GuestEmbedQuestion = { id, x: point.x, y: point.y };
  page.send(GUEST_EMBED_QUESTION_CHANNEL, question);
  return {
    answer: promise,
    stop: () => {
      webContents.off("ipc-message", onMessage);
    },
  };
}
