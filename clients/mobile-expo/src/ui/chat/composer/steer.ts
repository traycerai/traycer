import { useEffect } from "react";
import { Alert } from "react-native";
import type {
  ChatQueueSteerRestartReason,
  ChatRunSettings,
  OpenChatQueuedPromptItem,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { harnessLabel } from "@/components/settings/panels/fallback/fallback-harness-label";
import {
  type AgentSwitch,
  decideSteerSettings,
} from "@/lib/chats/decide-steer-settings";
import type { SteerRestartRefusal } from "@/stores/chats/chat-session-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type { ChatSession } from "../../../client";

export interface Restart {
  readonly reasons: readonly ChatQueueSteerRestartReason[];
  /** The settings that differ from the running turn, as words. */
  readonly changed: readonly string[];
  readonly agentSwitch: AgentSwitch | null;
}

function reasonSentence(
  reason: ChatQueueSteerRestartReason,
  changed: readonly string[],
  noun: string,
): string {
  switch (reason) {
    case "settings":
      return changed.length > 0
        ? `This message uses a different ${changed.join(", ")}.`
        : "This message uses different settings.";
    case "harness":
      return `This ${noun} can’t take a message while its turn is running.`;
    case "images":
      return `This ${noun} can’t take images while its turn is running.`;
    case "slash_command":
      return "A slash command can’t run inside a turn that is already running.";
    case "skills":
      return "A skill can’t be added to a turn that is already running.";
  }
}

function copyOf({ reasons, changed, agentSwitch }: Restart, noun: string) {
  const settingsOnly = reasons.every((reason) => reason === "settings");
  if (settingsOnly && agentSwitch !== null) {
    const from = harnessLabel(agentSwitch.from);
    const to = harnessLabel(agentSwitch.to);
    return {
      title: `End the current turn and switch to ${to}?`,
      text: `The current turn is running on ${from}, so this message waits for it to end. Ending the turn sends it on ${to}.`,
    };
  }
  if (settingsOnly)
    return {
      title: "End the current turn to send with new settings?",
      text:
        (changed.length === 1
          ? `The current turn uses a different ${changed[0]}`
          : "The current turn uses different settings") +
        ", so this message waits for it to end. Ending the turn sends it under the new settings.",
    };
  return {
    title: "End the current turn to send this?",
    text:
      reasons.map((reason) => reasonSentence(reason, changed, noun)).join(" ") +
      " It waits for the current turn to end. Ending the turn sends it.",
  };
}

/** Asks before the running turn ends for a message. */
export function askToEndTurn(
  restart: Restart,
  noun: string,
  onEnd: () => void,
  onWait: () => void,
) {
  const { title, text } = copyOf(restart, noun);
  Alert.alert(title, text, [
    { text: "Wait", style: "cancel", onPress: onWait },
    { text: "End turn and send", onPress: onEnd },
    {
      text: "End turn, don’t ask again",
      onPress: () => {
        useSettingsStore.getState().setAskBeforeEndingTurn(false);
        onEnd();
      },
    },
  ]);
}

/** Sends a queued message into the running turn, asking before ending it. */
export function steerNow(
  session: ChatSession,
  item: OpenChatQueuedPromptItem,
  settings: ChatRunSettings | null,
  initiatorId: string,
  noun: string,
): void {
  const state = session.store.getState();
  const origin = { initiatorId, editSettings: null };
  const { queueItemId } = item;
  const decision = state.queuedSteerRestartConfirmationSupported()
    ? null
    : decideSteerSettings(state.activeTurn, settings);
  if (decision === null || decision.kind !== "interrupt_restart") {
    // A computer that would have to end the turn refuses this and says why.
    state.queueSteerNow(queueItemId, settings, false, origin);
    return;
  }
  const { newSettings, changed, agentSwitch } = decision;
  const end = () =>
    void session.store
      .getState()
      .queueSteerNow(queueItemId, newSettings, true, origin);
  if (!useSettingsStore.getState().askBeforeEndingTurn) return end();
  askToEndTurn(
    { reasons: ["settings"], changed, agentSwitch },
    noun,
    end,
    () => undefined,
  );
}

function restartOf(
  session: ChatSession,
  refusal: SteerRestartRefusal,
): Restart {
  const { activeTurn, queue } = session.store.getState();
  const item = queue.items.find(
    (entry) => entry.queueItemId === refusal.queueItemId,
  );
  const decision = refusal.reasons.includes("settings")
    ? decideSteerSettings(
        activeTurn,
        refusal.newSettings ?? (item?.kind === "prompt" ? item.settings : null),
      )
    : null;
  return decision?.kind === "interrupt_restart"
    ? {
        reasons: refusal.reasons,
        changed: decision.changed,
        agentSwitch: decision.agentSwitch,
      }
    : { reasons: refusal.reasons, changed: [], agentSwitch: null };
}

/** Asks about each steer the computer refused because it would end the turn. */
export function useSteerQuestions(
  session: ChatSession | null,
  initiatorId: string,
  noun: string,
): void {
  useEffect(() => {
    if (session === null) return;
    const { store } = session;
    let asking: string | null = null;

    function answer(refusal: SteerRestartRefusal) {
      const state = store.getState();
      const actionId = state.queueSteerNow(
        refusal.queueItemId,
        refusal.newSettings,
        // Only the turn the person was asked about may be ended.
        refusal.turnId === null ||
          refusal.turnId === (state.activeTurn?.turnId ?? null),
        { initiatorId, editSettings: refusal.editSettings },
      );
      asking = null;
      if (actionId !== null)
        state.takeSteerRestartRefusal(refusal.clientActionId, {
          clientActionId: actionId,
          intent: "steer",
        });
      look();
    }
    function wait(refusal: SteerRestartRefusal) {
      const state = store.getState();
      // The settings of an edited message rode only on its steer.
      const saved =
        refusal.editSettings === null
          ? null
          : state.queueSettingsUpdate(
              refusal.queueItemId,
              refusal.editSettings,
            );
      asking = null;
      state.takeSteerRestartRefusal(
        refusal.clientActionId,
        saved === null ? null : { clientActionId: saved, intent: "save" },
      );
      look();
    }
    function look() {
      const state = store.getState();
      const refusals = state.steerRestartRefusals;
      const own = refusals.find((item) => item.initiatorId === initiatorId);
      if (own === undefined) {
        const orphan = refusals.find((item) => item.initiatorId === null);
        if (orphan !== undefined)
          state.claimSteerRestartRefusal(orphan.clientActionId, initiatorId);
        return;
      }
      if (asking === own.clientActionId) return;
      asking = own.clientActionId;
      if (useSettingsStore.getState().askBeforeEndingTurn && session !== null)
        askToEndTurn(
          restartOf(session, own),
          noun,
          () => answer(own),
          () => wait(own),
        );
      else answer(own);
    }
    let last = store.getState().steerRestartRefusals;
    const stop = store.subscribe((state) => {
      if (state.steerRestartRefusals === last) return;
      last = state.steerRestartRefusals;
      look();
    });
    look();
    return () => {
      stop();
      store.getState().releaseSteerRestartInitiator(initiatorId);
    };
  }, [session, initiatorId, noun]);
}
