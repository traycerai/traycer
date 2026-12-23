import { useEffect, useEffectEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  useBotSettingsDialogStore,
  type BotSettingsTarget,
} from "@/components/task-bots/bot-settings-dialog-store";
import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import type {
  BotConnectorSettingsClient,
  BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { sendMissingPicture } from "@/hooks/bot-connectors/bot-picture-upload";
import { connectorBotKeyOf } from "@/hooks/bot-connectors/connector-bot-key";

const MISSING_PICTURE_LOCK = "traycer-missing-bot-picture";

/** The bots each client has asked about, by sign-in: each is asked once. */
const asked = new WeakMap<BotConnectorSettingsClient, Set<string>>();

/**
 * Claims the bot's one ask under `signIn` and answers how to give it back, or
 * null when it is taken.
 */
function claimAsk(
  client: BotConnectorSettingsClient,
  signIn: BotConnectorSignIn,
  bot: ConnectorBotKey,
): (() => void) | null {
  const bots = asked.get(client) ?? new Set<string>();
  asked.set(client, bots);
  const key = JSON.stringify([
    signIn.session,
    bot.taskId,
    bot.botOwnerKey,
    bot.botChatId,
  ]);
  if (bots.has(key)) return null;
  bots.add(key);
  return () => {
    bots.delete(key);
  };
}

/**
 * Runs `send` in turn with every other bot's and window's, so a second window
 * reads the picture the first one stored. A shell without Web Locks runs it at
 * once; the server refuses the later of two writers.
 */
async function inTurn(send: () => Promise<void>): Promise<void> {
  const navigatorWithLocks: { readonly locks?: LockManager } = navigator;
  const locks = navigatorWithLocks.locks;
  if (locks === undefined) return send();
  await locks.request(MISSING_PICTURE_LOCK, send).catch(() => undefined);
}

function showsSettings(
  target: BotSettingsTarget | null,
  epicId: string,
  chatId: string,
): boolean {
  return (
    target !== null &&
    target.view === "settings" &&
    target.taskId === epicId &&
    target.botChatId === chatId
  );
}

/**
 * Gives a bot that was put on Slack before pictures were sent its picture,
 * once per sign-in, when its row first shows. While the bot's settings are
 * open their Save sends it, and a picture named under them would move the
 * version they save against, so this waits for them to close, and asks again
 * then when they opened while it was being sent.
 */
export function useMissingBotPicture(
  epicId: string,
  chat: TaskChatRow,
  mayEdit: boolean,
): void {
  const queryClient = useQueryClient();
  const viewer = useBotConnectorViewer();
  const settingsOpen = useBotSettingsDialogStore((state) =>
    showsSettings(state.target, epicId, chat.id),
  );
  const send = useEffectEvent((): void => {
    const bot = connectorBotKeyOf(epicId, chat);
    if (bot === null || viewer.signIn === null) return;
    const giveBack = claimAsk(viewer.client, viewer.signIn, bot);
    if (giveBack === null) return;
    void inTurn(async () => {
      const spent = await sendMissingPicture({
        queryClient,
        viewer,
        bot,
        wanted: () =>
          !showsSettings(
            useBotSettingsDialogStore.getState().target,
            epicId,
            chat.id,
          ),
      });
      if (!spent) giveBack();
    });
  });
  const { client } = viewer;
  const session = viewer.signIn?.session ?? null;
  const due =
    mayEdit &&
    !settingsOpen &&
    viewer.ready &&
    chat.userId !== null &&
    !chat.pendingMove;
  useEffect(() => {
    if (due) send();
  }, [due, client, session, epicId, chat.id]);
}
