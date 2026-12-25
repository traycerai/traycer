import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { toSelectablePermissionMode } from "@traycer/protocol/persistence/epic/foundation";
import {
  type KeptAutoState,
  providerKnowsAuto,
  settleKeptPicks,
} from "@/lib/chats/settle-kept-picks";
import { queryClient } from "@/lib/query-client";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import {
  agentOf,
  type KeptPick,
  readKeptPicks,
  sameAgent,
  useKeptPicks,
  useKeptPicksStore,
  withPick,
} from "@/stores/composer/kept-picks-store";
import type { ChatSession, ComputerClient } from "../../../client";
import { harnessesQuery } from "../pickers/catalog";
import { useChatState } from "../segments/cards/session";
import { applySettings, persistSettings } from "./chat-settings";

/** How long Send waits for a kept Auto the computer has not taken. */
const AUTO_WAIT_MS = 10_000;

export interface KeptRun {
  /** The chat's settings with what the person picked while it slept. */
  readonly settings: ChatRunSettings | null;
  readonly pick: (settings: ChatRunSettings, editedItem: string | null) => void;
  /**
   * Where an Auto picked while the chat slept stands: `waits` until it is in
   * force, `late` when the chat may still run with Full access.
   */
  readonly auto: "waits" | "late" | null;
}

const ownSettings = (state: ChatSessionState) =>
  state.currentComposerSettings ?? state.chat?.settings ?? null;

/** The chat's own computer has answered on this connection. */
const answered = (state: ChatSessionState) =>
  state.snapshotLoaded &&
  state.connectionStatus === "open" &&
  state.transcriptBaselineEpoch === state.connectionEpoch;

/** The field shows a removed mode as the one it runs as. */
const isModePick = (
  mode: ChatRunSettings["permissionMode"],
  shown: ChatRunSettings,
) =>
  mode !== shown.permissionMode &&
  mode !== toSelectablePermissionMode(shown.permissionMode);

/**
 * The chat's run settings, and where a pick goes. While its sandbox sleeps a
 * pick is kept on the phone, because only the chat's computer can take it. Once
 * that is up, the pick is made there.
 */
export function useKeptRun({
  session,
  remote,
  epicId,
  chatId,
  hostId,
  asleep,
}: {
  readonly session: ChatSession | null;
  readonly remote: ComputerClient["remote"];
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  /** The chat's sandbox is asleep or on its way. */
  readonly asleep: boolean;
}): KeptRun {
  const { chat, kept } = useKeptPicks({ epicId, chatId, hostId });
  const own = useChatState(session, ownSettings, null);
  const ready = useChatState(session, answered, false);
  const live = asleep ? null : session;
  const settling = kept === null ? null : live;

  const { data } = useQuery(
    { ...harnessesQuery(remote), enabled: settling !== null },
    queryClient,
  );
  const harnesses = settling === null ? undefined : data?.harnesses;
  const known = useRef(harnesses);
  const step = useRef<(() => void) | null>(null);
  useEffect(() => {
    known.current = harnesses;
    step.current?.();
  }, [harnesses]);
  const [reached, setReached] = useState<{
    readonly session: ChatSession;
    readonly state: KeptAutoState;
  } | null>(null);
  useEffect(() => {
    if (settling === null) return;
    const settlement = settleKeptPicks({
      session: settling.store,
      chat,
      knowsAuto: () => {
        const rows = known.current;
        return rows === undefined
          ? null
          : (harnessId) => providerKnowsAuto(rows, harnessId);
      },
      writeSettings: (settings) => persistSettings(settling, remote, settings),
      sandboxAwake: () => true,
      onState: (state) =>
        setReached((before) =>
          before?.session === settling && before.state === state
            ? before
            : { session: settling, state },
        ),
    });
    step.current = settlement.step;
    settlement.step();
    return () => {
      step.current = null;
      settlement.dispose();
    };
  }, [settling, remote, chat]);

  // Runs after the settling above, which ends a pick the chat already has.
  useEffect(() => {
    const now = readKeptPicks(chat);
    if (settling === null || !ready || own === null || !now?.agent) return;
    const { agent, permissionMode } = now;
    // A model the phone never learned the name of goes with the next message,
    // and so does an agent that would run with Full access.
    if (agent.model === "" || sameAgent(agent, own)) return;
    if (
      own.permissionMode !== "full_access" &&
      providerKnowsAuto(harnesses ?? [], agent.harnessId) !== true
    )
      return;
    applySettings(
      settling,
      remote,
      withPick(own, {
        agent,
        permissionMode:
          permissionMode === "full_access" ? null : permissionMode,
      }),
      null,
    );
    useKeptPicksStore.getState().end(chat, "agent");
  }, [settling, remote, chat, kept, own, ready, harnesses]);

  const autoState =
    settling === null || kept?.permissionMode !== "auto" || !ready
      ? "settled"
      : reached?.session === settling
        ? reached.state
        : "waits";
  const waits = autoState === "waits";
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!waits) return;
    const timer = setTimeout(() => setLate(true), AUTO_WAIT_MS);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [waits, settling]);
  const isLate = autoState === "lacks" || (waits && late);

  const shownPick = useMemo<KeptPick | null>(
    () =>
      kept === null
        ? null
        : {
            agent: kept.agent,
            permissionMode:
              isLate && kept.permissionMode === "auto"
                ? null
                : kept.permissionMode,
          },
    [kept, isLate],
  );
  const settings = useMemo(
    () => (own === null ? null : withPick(own, shownPick)),
    [own, shownPick],
  );

  const pick = useCallback(
    (picked: ChatRunSettings, editedItem: string | null) => {
      const { keep, end } = useKeptPicksStore.getState();
      const mode = picked.permissionMode;
      const modePicked = settings === null || isModePick(mode, settings);
      if (live === null) {
        if (session === null && !asleep) return;
        const agentPicked =
          settings === null || !sameAgent(agentOf(picked), agentOf(settings));
        return keep(
          chat,
          {
            agent: agentPicked ? agentOf(picked) : null,
            permissionMode: modePicked ? mode : null,
          },
          own,
          null,
        );
      }
      const now = readKeptPicks(chat);
      if (now === null || own === null || settings === null)
        return applySettings(live, remote, picked, editedItem);
      if (modePicked && now.agent !== null && sameAgent(picked, settings)) {
        // The kept agent still waits, so only the mode is picked.
        if (mode === "auto")
          return keep(chat, { agent: null, permissionMode: mode }, own, null);
        end(chat, "permissionMode");
        return applySettings(
          live,
          remote,
          { ...own, permissionMode: mode },
          editedItem,
        );
      }
      const waitsForPress =
        now.permissionMode === "full_access" &&
        !modePicked &&
        providerKnowsAuto(harnesses ?? [], picked.harnessId) !== false;
      end(chat, "agent");
      if (
        !waitsForPress &&
        (now.permissionMode === "full_access" ||
          (modePicked && mode === "full_access"))
      )
        end(chat, "permissionMode");
      applySettings(
        live,
        remote,
        waitsForPress
          ? { ...picked, permissionMode: own.permissionMode }
          : picked,
        editedItem,
      );
    },
    [live, session, asleep, chat, own, settings, remote, harnesses],
  );

  return {
    settings,
    pick,
    auto: isLate ? "late" : waits ? "waits" : null,
  };
}
