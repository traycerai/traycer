import type { ConnectorBotPictureResponse } from "@traycer/protocol/environment/connector-bot-picture";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { encodeBase64 } from "@traycer-clients/shared/cloud-chat/bytes";
import { botPictureSourceOf } from "@traycer-clients/shared/host-client/bot-picture-source";
import {
  isBotConnectorStale,
  sendBotConnectorCall,
  sendBotConnectorRead,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { liveSignIn } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import {
  chatMascot,
  drawsSameMascot,
  type MascotLook,
} from "@/lib/task-bots/mascot-mark";
import { mascotPng } from "@/lib/task-bots/mascot-png";

/** How long a Save or a Connect waits for its picture before it goes on. */
const PICTURE_LIMIT_MS = 10_000;

/** A look as the host saved it, and as it is drawn. */
export interface SavedBotLook {
  readonly appearance: ChatAppearance | null;
  readonly look: MascotLook;
}

interface BotPictureSend {
  readonly viewer: BotConnectorViewer;
  readonly bot: ConnectorBotKey;
  readonly saved: SavedBotLook;
  /** Asked before each write; false leaves the bot's picture as it is. */
  readonly wanted: () => boolean;
}

/**
 * The settings versions, by bot, with a naming sent against them that may still
 * land: its answer has not come, or was lost. A naming lands only on the
 * version it was sent against, so none can once that version has moved.
 */
const mayStillLand = new Set<string>();

function versionKey(
  bot: ConnectorBotKey,
  { updatedAt }: ConnectorBotPictureResponse,
): string {
  return JSON.stringify([
    bot.taskId,
    bot.botOwnerKey,
    bot.botChatId,
    updatedAt,
  ]);
}

/** The look the bot's record shows; undefined while its task is not open. */
function recordedLook(bot: ConnectorBotKey): ChatAppearance | null | undefined {
  const chats = getOpenEpicRegistry().peek(bot.taskId)?.store.getState().chats;
  const chat = chats?.byId[bot.botChatId];
  return chat === undefined ? undefined : (chat.appearance ?? null);
}

/**
 * Tells whether `saved` is still the bot's latest saved look. The record can
 * show the look before it for a while; any other look was saved since.
 */
function latestLookCheck(
  bot: ConnectorBotKey,
  saved: ChatAppearance | null,
): () => boolean {
  const before = recordedLook(bot);
  return () => {
    const now = recordedLook(bot);
    return (
      now === undefined ||
      drawsSameMascot(bot.botChatId, now, saved) ||
      (before !== undefined && drawsSameMascot(bot.botChatId, now, before))
    );
  };
}

/**
 * Uploads the saved look's picture against the settings version `read` names,
 * then names it under that same version, so a picture saved since is never
 * replaced. Answers false when it is no longer wanted, and
 * throws when either is refused.
 */
async function nameSavedLook(
  args: BotPictureSend,
  source: string,
  read: ConnectorBotPictureResponse,
): Promise<boolean> {
  const { viewer, bot } = args;
  const origin = liveSignIn(viewer.client, viewer.signIn);
  if (origin === null || !args.wanted()) return false;
  const { pending } = await sendBotConnectorCall(
    viewer.client,
    {
      op: "picture.stage",
      upload: {
        ...bot,
        pngBase64: encodeBase64(mascotPng(args.saved.look)),
        expectedUpdatedAt: read.updatedAt,
        source,
      },
    },
    origin,
  );
  if (!args.wanted()) return false;
  const naming = versionKey(bot, read);
  mayStillLand.add(naming);
  try {
    await sendBotConnectorCall(
      viewer.client,
      {
        op: "picture.update",
        write: {
          ...bot,
          pictureId: pending.pictureId,
          expectedUpdatedAt: pending.expectedUpdatedAt,
        },
      },
      origin,
    );
    mayStillLand.delete(naming);
    return true;
  } catch (error: unknown) {
    if (isBotConnectorStale(error)) mayStillLand.delete(naming);
    throw error;
  }
}

/**
 * Reads the bot's picture afresh and sends the saved look's when the stored
 * one does not show it. An earlier naming that may still land would replace a
 * picture that shows it, so one is sent then too, which moves the version.
 */
async function showSavedLook(args: BotPictureSend): Promise<void> {
  const { bot } = args;
  const source = await botPictureSourceOf(args.saved.appearance);
  const { picture } = await sendBotConnectorRead(args.viewer, {
    op: "picture.get",
    bot,
  });
  const shown = picture.pictureId !== null && picture.source === source;
  if (shown && !mayStillLand.has(versionKey(bot, picture))) return;
  await nameSavedLook(args, source, picture);
}

/**
 * A Save's or a Connect's picture. It never fails either: a server without the
 * picture routes, a refusal, an outage or a picture slower than the limit
 * leaves the stored one, and the next Save sends it. One that lost to newer
 * settings is sent once more against them. Nothing more is sent once the limit
 * has passed or another look was saved.
 */
export function sendBotPicture(args: BotPictureSend): Promise<void> {
  return sendBotPictureAfter(() => Promise.resolve(), args);
}

/**
 * {@link sendBotPicture} for a picture that is known to be wanted only once
 * `read` has answered, which counts against the same limit.
 */
export async function sendBotPictureAfter(
  read: () => Promise<unknown>,
  args: BotPictureSend,
): Promise<void> {
  const limit = Promise.withResolvers<void>();
  let inTime = true;
  const timer = setTimeout(() => {
    inTime = false;
    limit.resolve();
  }, PICTURE_LIMIT_MS);
  const isLatest = latestLookCheck(args.bot, args.saved.appearance);
  const timed = {
    ...args,
    wanted: () => inTime && isLatest() && args.wanted(),
  };
  const sent = read()
    .then(() => (timed.wanted() ? showSavedLook(timed) : undefined))
    .catch((error: unknown) =>
      isBotConnectorStale(error) && timed.wanted()
        ? showSavedLook(timed)
        : undefined,
    )
    .catch(() => undefined);
  await Promise.race([sent, limit.promise]);
  clearTimeout(timer);
}

function savedLookOf(
  bot: ConnectorBotKey,
  appearance: ChatAppearance | null,
): SavedBotLook {
  return { appearance, look: chatMascot(bot.botChatId, appearance) };
}

/**
 * A Connect's picture, of the look the bot's record shows, like
 * {@link sendBotPicture}. Sends none where its look is not known: the bot's
 * task is not open and no list carried it.
 */
export async function sendRecordedPicture(
  args: Omit<BotPictureSend, "saved"> & {
    readonly listedLook: ChatAppearance | null | undefined;
  },
): Promise<void> {
  const recorded = recordedLook(args.bot);
  const appearance = recorded === undefined ? args.listedLook : recorded;
  if (appearance === undefined) return;
  await sendBotPicture({ ...args, saved: savedLookOf(args.bot, appearance) });
}

/**
 * Sends the picture of the look its record shows for a bot that is on Slack
 * but not on Telegram and has none stored. A stored picture is left as it is,
 * whatever look it was drawn from. Nobody pressed for it, so a failure is not
 * reported and nothing is sent again. Answers false when the picture was no
 * longer wanted, so the bot may be asked about again. A bot on Telegram gets
 * its picture with its next Save.
 */
export async function sendMissingPicture(
  args: Omit<BotPictureSend, "saved">,
): Promise<boolean> {
  const { viewer, bot } = args;
  const appearance = recordedLook(bot);
  if (appearance === undefined) return false;
  const isLatest = latestLookCheck(bot, appearance);
  try {
    const { picture } = await sendBotConnectorRead(viewer, {
      op: "picture.get",
      bot,
    });
    if (picture.pictureId !== null) return true;
    const { channels } = await sendBotConnectorRead(viewer, {
      op: "channels.list",
      bot,
    });
    const onSlack = channels.some(
      (channel) =>
        channel.provider === "slack" &&
        channel.state === "connected" &&
        channel.enabled,
    );
    // A bot in Telegram gets its picture only with a save of its own.
    const inTelegram = channels.some(
      (channel) =>
        channel.provider === "telegram" && channel.state === "connected",
    );
    if (!onSlack || inTelegram) return true;
    const source = await botPictureSourceOf(appearance);
    return await nameSavedLook(
      {
        ...args,
        saved: savedLookOf(bot, appearance),
        wanted: () => isLatest() && args.wanted(),
      },
      source,
      picture,
    );
  } catch {
    // An older server, no access or an outage: Slack keeps the app's icon.
    return true;
  }
}
