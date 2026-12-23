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
import { chatMascot } from "@/lib/task-bots/mascot-mark";

const MISSING_PICTURE_LOCK = "traycer-missing-bot-picture";

/** The bots each client has asked about, by sign-in: each is asked once. */
const asked = new WeakMap<BotConnectorSettingsClient, Set<string>>();

/** Whether this is the bot's first ask under `signIn`; it no longer is after. */
function claimAsk(
  client: BotConnectorSettingsClient,
  signIn: BotConnectorSignIn,
  bot: ConnectorBotKey,
): boolean {
  const bots = asked.get(client) ?? new Set<string>();
  asked.set(client, bots);
  const key = JSON.stringify([
    signIn.session,
    bot.taskId,
    bot.botOwnerKey,
    bot.botChatId,
  ]);
  if (bots.has(key)) return false;
  bots.add(key);
  return true;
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
 * version they save against, so this waits for them to close.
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
    if (!claimAsk(viewer.client, viewer.signIn, bot)) return;
    const appearance = chat.appearance ?? null;
    void inTurn(() =>
      sendMissingPicture({
        queryClient,
        viewer,
        bot,
        saved: { appearance, look: chatMascot(chat.id, appearance) },
        wanted: () =>
          !showsSettings(
            useBotSettingsDialogStore.getState().target,
            epicId,
            chat.id,
          ),
      }),
    );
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
