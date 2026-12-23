import type { QueryClient } from "@tanstack/react-query";
import type { ConnectorBotAudienceResponse } from "@traycer/protocol/environment/connector-bot-audience";
import type { ConnectorBotPictureResponse } from "@traycer/protocol/environment/connector-bot-picture";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { encodeBase64 } from "@traycer-clients/shared/cloud-chat/bytes";
import { botPictureSourceOf } from "@traycer-clients/shared/host-client/bot-picture-source";
import {
  BotConnectorSettingsError,
  sendBotConnectorCall,
  sendBotConnectorRead,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { liveSignIn } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import type { MascotLook } from "@/lib/task-bots/mascot-mark";
import { mascotPng } from "@/lib/task-bots/mascot-png";

/** How long a Save or a Connect waits for its picture before it goes on. */
const PICTURE_LIMIT_MS = 10_000;

/** A look as the host saved it, and as it is drawn. */
export interface SavedBotLook {
  readonly appearance: ChatAppearance | null;
  readonly look: MascotLook;
}

interface BotPictureSend {
  readonly queryClient: QueryClient;
  readonly viewer: BotConnectorViewer;
  readonly bot: ConnectorBotKey;
  readonly saved: SavedBotLook;
  /** Asked before each write; false leaves the bot's picture as it is. */
  readonly wanted: () => boolean;
}

/**
 * The bots with a naming sent that may still land: its answer has not come, or
 * was lost. A naming lands only on the settings version it was sent against,
 * so none can once that version is known to have moved.
 */
const mayStillLand = new Set<string>();

function isStale(error: unknown): boolean {
  return (
    error instanceof BotConnectorSettingsError && error.failure.kind === "stale"
  );
}

/**
 * The audience shares the settings version a naming moved, so the audience
 * shown at the version before it is saved against the new one.
 */
function moveShownAudience(
  args: BotPictureSend,
  before: ConnectorBotPictureResponse,
  after: ConnectorBotPictureResponse,
): void {
  const { queryClient } = args;
  const key = botConnectorQueryKeys.audience(args.viewer, args.bot);
  const shown = queryClient.getQueryData<ConnectorBotAudienceResponse>(key);
  if (shown === undefined || shown.updatedAt !== before.updatedAt) return;
  queryClient.setQueryData<ConnectorBotAudienceResponse>(key, {
    ...shown,
    updatedAt: after.updatedAt,
  });
}

/**
 * Uploads the saved look's picture against the settings version `read` names,
 * then names it under that same version, so a picture or an audience saved
 * since is never replaced. Throws when either is refused.
 */
async function nameSavedLook(
  args: BotPictureSend,
  source: string,
  read: ConnectorBotPictureResponse,
): Promise<void> {
  const { viewer, bot } = args;
  const origin = liveSignIn(viewer.client, viewer.signIn);
  if (origin === null || !args.wanted()) return;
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
  if (!args.wanted()) return;
  const naming = JSON.stringify(bot);
  mayStillLand.add(naming);
  try {
    const { picture } = await sendBotConnectorCall(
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
    moveShownAudience(args, read, picture);
  } catch (error: unknown) {
    if (isStale(error)) mayStillLand.delete(naming);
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
  if (shown && !mayStillLand.has(JSON.stringify(bot))) return;
  await nameSavedLook(args, source, picture);
}

/**
 * A Save's or a Connect's picture. It never fails either: a server without the
 * picture routes, a refusal, an outage or a picture slower than the limit
 * leaves the stored one, and the next Save sends it. One that lost to newer
 * settings is sent once more against them. Nothing more is sent once the limit
 * has passed.
 */
export async function sendBotPicture(args: BotPictureSend): Promise<void> {
  const limit = Promise.withResolvers<void>();
  let inTime = true;
  const timer = setTimeout(() => {
    inTime = false;
    limit.resolve();
  }, PICTURE_LIMIT_MS);
  const timed = { ...args, wanted: () => inTime && args.wanted() };
  const sent = showSavedLook(timed)
    .catch((error: unknown) =>
      isStale(error) && timed.wanted() ? showSavedLook(timed) : undefined,
    )
    .catch(() => undefined);
  await Promise.race([sent, limit.promise]);
  clearTimeout(timer);
}

/**
 * Sends the picture of the saved look for a bot that is on Slack and has none
 * stored. A stored picture is left as it is, whatever look it was drawn from.
 * Nobody pressed for it, so a failure is not reported and nothing is sent
 * again.
 */
export async function sendMissingPicture(args: BotPictureSend): Promise<void> {
  const { viewer, bot } = args;
  try {
    const { picture } = await sendBotConnectorRead(viewer, {
      op: "picture.get",
      bot,
    });
    if (picture.pictureId !== null) return;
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
    if (!onSlack) return;
    const source = await botPictureSourceOf(args.saved.appearance);
    await nameSavedLook(args, source, picture);
  } catch {
    // An older server, no access or an outage: Slack keeps the app's icon.
  }
}
