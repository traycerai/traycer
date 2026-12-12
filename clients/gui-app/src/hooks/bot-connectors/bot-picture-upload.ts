import { createContext } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type {
  ConnectorBotPicturePending,
  ConnectorBotPictureResponse,
} from "@traycer/protocol/environment/connector-bot-picture";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { encodeBase64 } from "@traycer-clients/shared/cloud-chat/bytes";
import { botPictureSourceOf } from "@traycer-clients/shared/host-client/bot-picture-source";
import {
  BotConnectorSettingsError,
  botConnectorReadsOf,
  refreshBotConnectorReads,
  sendBotConnectorCall,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  liveSignIn,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import type { MascotLook } from "@/lib/task-bots/mascot-mark";
import { mascotPng } from "@/lib/task-bots/mascot-png";

/**
 * Whether traycer-server serves the bot picture routes. False until they
 * are deployed to production: no picture is read or sent. The client change
 * that follows that deploy sets it true, and a later one removes it and the
 * context with it, so a picture is part of every look Save and Connect. It
 * is never a setting.
 */
const PICTURE_ROUTES_SERVED = false;

/** The picture routes switch; tests turn it on beneath a provider. */
export const BotPictureRoutesContext = createContext(PICTURE_ROUTES_SERVED);

/**
 * One action's picture, sent as part of that action and held by it alone:
 * `stage` uploads it, and `commit` names it in the bot's settings, once.
 * Nothing is sent again on its own: a write that lost to newer settings drops
 * the upload and reads them again, and the person acts again.
 */
interface BotPictureUpload {
  readonly stage: () => Promise<boolean>;
  readonly commit: () => Promise<boolean>;
}

function isStale(error: unknown): boolean {
  return (
    error instanceof BotConnectorSettingsError && error.failure.kind === "stale"
  );
}

/** An answer that may have been lost: the write may have landed all the same. */
function mayHaveLanded(error: unknown): boolean {
  return (
    !(error instanceof BotConnectorSettingsError) ||
    error.failure.kind === "unavailable"
  );
}

/**
 * The picture of `look`, drawn from the saved look `source` names, for an
 * action that read the bot's settings as `read`: it is uploaded against that
 * read's version, which the server binds to it, and named under the same
 * version, so a picture another writer named since is never replaced by this
 * one.
 */
function botPictureUpload(args: {
  readonly queryClient: QueryClient;
  readonly viewer: BotConnectorViewer;
  readonly bot: ConnectorBotKey;
  readonly look: MascotLook;
  readonly source: string;
  readonly read: ConnectorBotPictureResponse;
}): BotPictureUpload {
  const { queryClient, viewer, bot } = args;
  const { client } = viewer;
  const scope = { client, signIn: viewer.signIn };
  const refreshEveryRead = (): Promise<void> =>
    refreshBotConnectorReads(queryClient, botConnectorReadsOf(scope, bot));
  let origin: BotConnectorSignIn | null = null;
  let staged: ConnectorBotPicturePending | null = null;
  return {
    stage: async () => {
      origin = liveSignIn(client, viewer.signIn);
      if (origin === null) return false;
      try {
        const answer = await sendBotConnectorCall(
          client,
          {
            op: "picture.stage",
            upload: {
              ...bot,
              pngBase64: encodeBase64(mascotPng(args.look)),
              expectedUpdatedAt: args.read.updatedAt,
              source: args.source,
            },
          },
          origin,
        );
        staged = answer.pending;
        return true;
      } catch (error: unknown) {
        if (isStale(error)) await refreshEveryRead();
        return false;
      }
    },
    commit: async () => {
      const sending = staged;
      staged = null;
      if (origin === null || sending === null) return false;
      try {
        const answer = await sendBotConnectorCall(
          client,
          {
            op: "picture.update",
            write: {
              ...bot,
              pictureId: sending.pictureId,
              expectedUpdatedAt: sending.expectedUpdatedAt,
            },
          },
          origin,
        );
        queryClient.setQueryData(
          botConnectorQueryKeys.picture(scope, bot),
          answer.picture,
        );
        // The audience shares the settings version the write moved.
        await refreshEveryRead();
        return true;
      } catch (error: unknown) {
        const landed =
          mayHaveLanded(error) &&
          (await settingsName(client, origin, bot, sending.pictureId));
        await refreshEveryRead();
        return landed;
      }
    },
  };
}

/** Whether the bot's settings, read now, name `pictureId`. */
async function settingsName(
  client: BotConnectorSettingsClient,
  origin: BotConnectorSignIn,
  bot: ConnectorBotKey,
  pictureId: string,
): Promise<boolean> {
  try {
    const answer = await sendBotConnectorCall(
      client,
      { op: "picture.get", bot },
      origin,
    );
    return answer.picture.pictureId === pictureId;
  } catch {
    return false;
  }
}

/** A look as the host saved it, and as it is drawn. */
export interface SavedBotLook {
  readonly appearance: ChatAppearance | null;
  readonly look: MascotLook;
}

/**
 * Sends the picture of the saved look when the bot's stored picture, as
 * `read`, does not show it: there is none, or it was drawn from another
 * saved look (or from one it does not name). `wanted` is asked again once
 * the picture is uploaded, before it is named: false leaves the upload
 * unnamed with nothing owed, and null, for an unknown answer, fails the
 * action. Answers whether the action's picture step is done.
 */
export async function publishSavedLook(args: {
  readonly queryClient: QueryClient;
  readonly viewer: BotConnectorViewer;
  readonly bot: ConnectorBotKey;
  readonly saved: SavedBotLook;
  readonly read: ConnectorBotPictureResponse;
  readonly wanted: () => boolean | null;
}): Promise<boolean> {
  const source = await botPictureSourceOf(args.saved.appearance);
  if (args.read.pictureId !== null && args.read.source === source) return true;
  const upload = botPictureUpload({
    queryClient: args.queryClient,
    viewer: args.viewer,
    bot: args.bot,
    look: args.saved.look,
    source,
    read: args.read,
  });
  if (!(await upload.stage())) return false;
  const wanted = args.wanted();
  return wanted === true ? upload.commit() : wanted === false;
}

/**
 * A Connect's picture, run by the press before Slack is turned on: the bot's
 * settings are read afresh under the press's sign-in, and when the stored
 * picture does not show the saved look, its picture is sent against that
 * read. Answers false, for a Connect that enables nothing, when the read or
 * the picture does not land; nothing is read or sent again until the person
 * presses again.
 */
export async function connectPicture(args: {
  readonly queryClient: QueryClient;
  readonly viewer: BotConnectorViewer;
  readonly bot: ConnectorBotKey;
  readonly saved: SavedBotLook;
}): Promise<boolean> {
  const { queryClient, viewer, bot } = args;
  const origin = liveSignIn(viewer.client, viewer.signIn);
  if (origin === null) return false;
  let read: ConnectorBotPictureResponse;
  try {
    read = (
      await sendBotConnectorCall(
        viewer.client,
        { op: "picture.get", bot },
        origin,
      )
    ).picture;
  } catch {
    return false;
  }
  queryClient.setQueryData(
    botConnectorQueryKeys.picture(
      { client: viewer.client, signIn: viewer.signIn },
      bot,
    ),
    read,
  );
  // Slack is turned on only after the picture lands, so the press alone
  // decides that it is wanted.
  return publishSavedLook({ ...args, read, wanted: () => true });
}
