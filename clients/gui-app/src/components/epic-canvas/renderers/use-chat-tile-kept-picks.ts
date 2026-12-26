import { useCallback, useMemo } from "react";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { toSelectablePermissionMode } from "@traycer/protocol/persistence/epic/foundation";
import { useTileBodyVisibleWhile } from "@/components/epic-canvas/hooks/use-tile-body-visible";
import type { HarnessOption } from "@/components/home/data/landing-options";
import {
  messageOnItsWay,
  providerKnowsAuto,
} from "@/lib/chats/settle-kept-picks";
import {
  agentOf,
  messageParked,
  readKeptPicks,
  sameAgent,
  useKeptPicks,
  useKeptPicksStore,
  withPick,
  type KeptAgent,
  type KeptPick,
  type KeptPicks,
  type KeptPicksChat,
} from "@/stores/composer/kept-picks-store";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";

const NO_HARNESSES: ReadonlyArray<HarnessOption> = [];

interface ChatTileKeptPicks {
  readonly chat: KeptPicksChat;
  readonly kept: KeptPicks | null;
  /** Over the copy, or in a live chat whose writes may not arrive any more. */
  readonly keeps: boolean;
  /** What lies over the chat's own values in its box. */
  readonly inBox: KeptPick | null;
  /** What a send of the tile's own carries: a model is known by then. */
  readonly forSend: ChatRunSettings;
  /** The same without what waits for the person's next message. */
  readonly withoutPress: ChatRunSettings;
  /** The agent to pick again in the live box, or `null`. */
  readonly repick: KeptAgent | null;
  /** The kept agent's model is not yet resolved by the catalog. */
  readonly agentModelUnresolved: boolean;
  /** The catalog a kept pick is judged by: empty while the chat is hidden. */
  readonly harnesses: ReadonlyArray<HarnessOption>;
}

/** What a person picked over the cloud's copy, laid over the chat's values. */
export function useChatTileKeptPicks(input: {
  readonly chat: Omit<KeptPicksChat, "userId">;
  readonly own: ChatRunSettings;
  readonly keeps: boolean;
  readonly autoLate: boolean;
  readonly harnesses: ReadonlyArray<HarnessOption>;
}): ChatTileKeptPicks {
  const { own, keeps, autoLate } = input;
  const { chat, kept } = useKeptPicks(input.chat);
  // The catalog's row for a kept agent is what writes the pick to the chat, and
  // a chat nobody sees must not write.
  const harnesses = useTileBodyVisibleWhile(kept !== null)
    ? input.harnesses
    : NO_HARNESSES;
  const waitsForParked = useKeptPicksStore(
    () => kept !== null && messageParked(chat),
  );
  const waitsForSent = usePendingSandboxSendStore(
    ({ sends }) => kept !== null && messageOnItsWay(sends, chat, kept),
  );
  const picks = useMemo(() => {
    if (kept === null) {
      return {
        inBox: null,
        forSend: own,
        withoutPress: own,
        agent: null,
        agentModelUnresolved: false,
      };
    }
    const inBox: KeptPick = {
      agent: kept.agent,
      permissionMode:
        autoLate && kept.permissionMode === "auto" ? null : kept.permissionMode,
    };
    const agentModelUnresolved = kept.agent !== null && kept.agent.model === "";
    const agent = agentModelUnresolved ? null : kept.agent;
    const needsPress =
      kept.agent !== null &&
      own.permissionMode !== "full_access" &&
      providerKnowsAuto(harnesses, kept.agent.harnessId) !== true;
    return {
      inBox,
      forSend: withPick(own, { ...inBox, agent }),
      withoutPress: withPick(own, {
        agent: needsPress ? null : agent,
        permissionMode:
          inBox.permissionMode === "full_access" ? null : inBox.permissionMode,
      }),
      agent: needsPress ? null : kept.agent,
      agentModelUnresolved,
    };
  }, [kept, own, autoLate, harnesses]);
  return {
    chat,
    kept,
    keeps,
    inBox: picks.inBox,
    forSend: picks.forSend,
    withoutPress: picks.withoutPress,
    repick: keeps || waitsForParked || waitsForSent ? null : picks.agent,
    agentModelUnresolved: picks.agentModelUnresolved,
    harnesses,
  };
}

/** The box shows a removed mode as the one it runs as. */
function isModePick(
  mode: ChatRunSettings["permissionMode"],
  shown: ChatRunSettings,
): boolean {
  return (
    mode !== shown.permissionMode &&
    mode !== toSelectablePermissionMode(shown.permissionMode)
  );
}

/** A model picked in the live chat takes the kept one's place, or ends it. */
function settleKeptAgent(input: {
  readonly chat: KeptPicksChat;
  readonly kept: KeptPicks;
  readonly keeps: boolean;
  readonly settings: ChatRunSettings;
}): void {
  const { keep, end } = useKeptPicksStore.getState();
  if (input.keeps && input.kept.agent !== null)
    keep(
      input.chat,
      { agent: agentOf(input.settings), permissionMode: null },
      null,
      null,
    );
  else end(input.chat, "agent");
}

/**
 * Where a settings change of the box goes. Over the cloud's copy it is kept
 * and nothing is sent. In the live chat it is written, and ends the kept field
 * it picks: another pick goes with the chat's own mode while Full access waits
 * for the next message.
 */
export function useKeptPicksSettingsChange(input: {
  readonly picks: ChatTileKeptPicks;
  readonly own: ChatRunSettings;
  readonly overCopy: boolean;
  /** The app's own memory of the last used settings. */
  readonly remember: (settings: ChatRunSettings) => void;
  readonly writeLive: (
    settings: ChatRunSettings,
    settingsForHistory: ChatRunSettings,
  ) => void;
}): (settings: ChatRunSettings, settingsForHistory: ChatRunSettings) => void {
  const { own, overCopy, remember, writeLive } = input;
  const { chat, kept, keeps, inBox, harnesses } = input.picks;
  return useCallback(
    (settings, settingsForHistory) => {
      const { keep, end } = useKeptPicksStore.getState();
      if (overCopy) {
        remember(settingsForHistory);
        // A model that was not known at the pick is now.
        if (kept !== null && kept.agent !== null)
          keep(
            chat,
            { agent: agentOf(settings), permissionMode: null },
            null,
            null,
          );
        return;
      }
      if (kept === null) {
        writeLive(settings, settingsForHistory);
        return;
      }
      const shown = withPick(own, inBox);
      const mode = settings.permissionMode;
      const modePicked = isModePick(mode, shown);
      if (modePicked && kept.agent !== null && sameAgent(settings, shown)) {
        // The kept agent waits: the mode goes with the one the chat has. Auto
        // is put in force with the kept one instead, in case only that knows it.
        if (mode === "auto") {
          remember(settingsForHistory);
          keep(chat, { agent: null, permissionMode: mode }, own, null);
          return;
        }
        end(chat, "permissionMode");
        writeLive({ ...own, permissionMode: mode }, settingsForHistory);
        return;
      }
      const waitsForPress =
        kept.permissionMode === "full_access" &&
        !modePicked &&
        providerKnowsAuto(harnesses, settings.harnessId) !== false;
      settleKeptAgent({ chat, kept, keeps, settings });
      // A kept Auto stays until it is in force everywhere, or is picked away.
      if (
        !waitsForPress &&
        (kept.permissionMode === "full_access" ||
          (modePicked && mode === "full_access"))
      )
        end(chat, "permissionMode");
      writeLive(
        waitsForPress
          ? { ...settings, permissionMode: own.permissionMode }
          : settings,
        settingsForHistory,
      );
    },
    [chat, kept, keeps, inBox, own, overCopy, harnesses, remember, writeLive],
  );
}

/** Keeps what the person picks in the box; see `useKeptPicksSettingsChange`. */
export function useKeepExplicitPick(input: {
  readonly chat: KeptPicksChat;
  readonly keeps: boolean;
  readonly own: ChatRunSettings;
  /** The live chat's record, `null` over the cloud's copy. */
  readonly record: ChatSessionState["chat"];
}): (
  pick: Partial<ChatRunSettings>,
  settings: ChatRunSettings,
  waitsForModels: boolean,
) => void {
  const { chat, keeps, own, record } = input;
  return useCallback(
    (pick, settings, waitsForModels) => {
      // A live pick that waits for its provider's models is not written yet: it
      // takes the place of the one that is kept, or the box would go back.
      if (!keeps && !(waitsForModels && readKeptPicks(chat) !== null)) return;
      const { permissionMode, ...agent } = pick;
      useKeptPicksStore.getState().keep(
        chat,
        {
          agent: Object.keys(agent).length > 0 ? agentOf(settings) : null,
          permissionMode: permissionMode ?? null,
        },
        own,
        keeps ? record : null,
      );
    },
    [chat, keeps, own, record],
  );
}
