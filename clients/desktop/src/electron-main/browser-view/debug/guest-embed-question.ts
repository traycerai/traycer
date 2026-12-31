import { randomUUID } from "node:crypto";
import type { WebFrameMain } from "electron";
import { z } from "zod";
import {
  GUEST_EMBED_ANSWER_CHANNEL,
  GUEST_EMBED_QUESTION_CHANNEL,
  type GuestEmbedAgain,
  type GuestEmbedAnswer,
  type GuestEmbedPlace,
  type GuestEmbedQuestion,
} from "../../../ipc-contracts/guest-embed-channel";
import type { BrowserViewWebContents } from "../browser-view-port";
import { isRecord, recordValue, stringValue } from "../guards";

const pointSchema = z.object({ x: z.number(), y: z.number() });

const placeSchema: z.ZodType<GuestEmbedPlace> = z
  .object({
    index: z.number().int().nonnegative(),
    count: z.number().int(),
    origin: pointSchema,
    perX: pointSchema,
    perY: pointSchema,
    pageScale: z.number().positive(),
  })
  .refine(({ index, count }) => index < count);

/** Whether a page embedded in `page`, at any depth, runs in another process. */
export function hasForeignFrame(page: WebFrameMain): boolean {
  return page.framesInSubtree.some(
    ({ processId }) => processId !== page.processId,
  );
}

/**
 * Whether a page embedded in `page` that runs in its process holds, at any
 * depth, one of another. The guest's preload can read the first, but cannot
 * always tell that a point in it is on the second.
 */
export function hasNestedForeignFrame(page: WebFrameMain): boolean {
  return page.frames.some(
    (frame) =>
      frame.processId === page.processId &&
      (frame.frames.some(({ processId }) => processId !== page.processId) ||
        hasNestedForeignFrame(frame)),
  );
}

/**
 * Asks the guest's preload which embedded page of another process is at
 * `point`, in CSS pixels of the visual viewport, or where the one that an
 * earlier question found is now. The answer never comes once the page is gone,
 * and counts for this question alone.
 */
export function askGuestForEmbed(
  webContents: Pick<BrowserViewWebContents, "on" | "off">,
  page: WebFrameMain,
  point: { readonly x: number; readonly y: number },
  again: GuestEmbedAgain | null,
): {
  readonly answer: Promise<GuestEmbedAnswer>;
  readonly stop: () => void;
} {
  const id = randomUUID();
  const { promise, resolve } = Promise.withResolvers<GuestEmbedAnswer>();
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
      resolve({
        id,
        isEmbed: payload.isEmbed !== false,
        place: placeSchema.safeParse(payload.place).data ?? null,
      });
  };
  webContents.on("ipc-message", onMessage);
  const question: GuestEmbedQuestion = {
    id,
    x: point.x,
    y: point.y,
    hasNestedEmbed: hasNestedForeignFrame(page),
    again,
  };
  page.send(GUEST_EMBED_QUESTION_CHANNEL, question);
  return {
    answer: promise,
    stop: () => {
      webContents.off("ipc-message", onMessage);
    },
  };
}

/** The pages embedded directly in `page`, in the order in which it made them. */
export function embeddedFrameIds(page: WebFrameMain): readonly number[] {
  return page.frames.map(({ frameTreeNodeId }) => frameTreeNodeId);
}

/**
 * The debugger's name for the embedded page at `place`, in a page that held
 * the frames `before` as the question left. The preload counts every page
 * embedded in it, the debugger lists those of another process, both in the
 * order in which the page made them. Null once anything speaks against that.
 */
export function embedTargetId(
  page: WebFrameMain,
  before: readonly number[],
  place: GuestEmbedPlace,
  pageId: string,
  targets: unknown,
): string | null {
  const { frames } = page;
  if (
    frames.length !== place.count ||
    frames.length !== before.length ||
    frames.some(({ frameTreeNodeId }, at) => frameTreeNodeId !== before[at])
  )
    return null;
  const embeds = frames.filter(({ processId }) => processId !== page.processId);
  const listed = Array.isArray(targets)
    ? targets
        .map(recordValue)
        .filter(
          (target) =>
            target?.type === "iframe" && target.parentFrameId === pageId,
        )
    : [];
  if (
    listed.length !== embeds.length ||
    listed.some((target, at) => target?.url !== embeds[at]?.url)
  )
    return null;
  const frame = frames[place.index];
  const at = frame === undefined ? -1 : embeds.indexOf(frame);
  return stringValue(listed[at]?.targetId);
}
