import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  isPersonReactionEmoji,
  personReactionContent,
  personReactionOfContent,
  type PersonReactionWrite,
} from "@traycer/protocol/host/courier/person-reaction";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { hostServesPersonReactions } from "@/components/courier/courier-reaction-gate";
import { decideSteerSettings } from "@/lib/chats/decide-steer-settings";
import {
  resolveSubmitDeliveryPolicy,
  type ChatComposerSubmitSource,
} from "@/lib/chats/resolve-steer-submit";
import { buildAttachmentsFromJSONContent } from "@/lib/composer/tiptap-json-content";
import {
  composerTurnStatus,
  resolvedTurnStatus,
} from "@/stores/chats/chat-run-activity";
import type {
  ChatSessionState,
  ChatSessionStoreHandle,
  SentChatMessageAction,
} from "@/stores/chats/chat-session-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { readStagedWorktreeIntent } from "@/stores/worktree/worktree-intent-staging-store";
import type { ActionRefusal, TypedMessage } from "../client";

const notSent = "Not sent. Wait for this chat to reconnect.";
const unconfirmed =
  "Delivery unconfirmed. Check the chat before sending again.";

/** What the next message runs with: this device's choice, else the chat's. */
export function runSettings(state: ChatSessionState): ChatRunSettings | null {
  return state.currentComposerSettings ?? state.chat?.settings ?? null;
}

/**
 * A bot or a thread takes a follow-up into its running turn, except from the
 * Detailed view, which shows the queue it waits in. Any other chat takes one
 * only from Command-Return, and only while the person's setting allows it. It
 * waits for the next turn when joining would restart the turn, with other
 * settings or in another worktree.
 */
function deliveryPolicy(
  handle: ChatSessionStoreHandle,
  settings: ChatRunSettings,
  source: ChatComposerSubmitSource,
  steerByDefault: boolean,
): "auto" | "after_safe_point" {
  const state = handle.store.getState();
  const policy = resolveSubmitDeliveryPolicy({
    source,
    activeTurnStatus: resolvedTurnStatus(
      state,
      composerTurnStatus(state.runStatus),
    ),
    steerEnabled: useSettingsStore.getState().steerOnModEnterEnabled,
    steerProtocolSupported: state.steerProtocolSupported,
    steerByDefault,
  });
  const restarts =
    (decideSteerSettings(state.activeTurn, settings).kind ===
      "interrupt_restart" &&
      !state.steerWithOtherSettingsEndsTurn()) ||
    readStagedWorktreeIntent({
      surface: "owner",
      hostId: handle.servingHostId ?? null,
      epicId: handle.epicId,
      ownerKind: "chat",
      ownerId: handle.chatId,
    }) !== null;
  return policy === "after_safe_point" && !restarts
    ? "after_safe_point"
    : "auto";
}

function outcomeOf(
  state: ChatSessionState,
  clientActionId: string,
): ActionRefusal | "accepted" | null {
  if (
    clientActionId in state.pendingActions ||
    clientActionId in state.hashOnlyRecoveries
  )
    return null;
  const accepted = state.acceptedActions[clientActionId];
  if (accepted !== undefined) return "accepted";
  const notice = state.errorNotices.findLast(
    (item) => item.clientActionId === clientActionId,
  );
  return {
    clientActionId,
    code: notice?.code ?? null,
    reason: notice?.message ?? unconfirmed,
  };
}

export interface ChatActions {
  settled(clientActionId: string): Promise<ActionRefusal | null>;
  submit(message: TypedMessage): SentChatMessageAction | null;
  send(content: JsonContent): Promise<ActionRefusal | null>;
}

export function createActions(
  handle: ChatSessionStoreHandle,
  steersByDefault: () => boolean,
): ChatActions {
  const { store, userId } = handle;

  // The session outlives the screen, so an answer that comes after it closes
  // is still told to whoever waits for it.
  function settled(clientActionId: string): Promise<ActionRefusal | null> {
    return new Promise((resolve) => {
      const look = (state: ChatSessionState) => {
        const outcome = outcomeOf(state, clientActionId);
        if (outcome === null) return;
        stop();
        resolve(outcome === "accepted" ? null : outcome);
      };
      const stop = store.subscribe(look);
      look(store.getState());
    });
  }

  function submit(message: TypedMessage): SentChatMessageAction | null {
    if (userId === null) return null;
    const { content, typed, settings, source, detailed } = message;
    return store.getState().sendMessage({
      content,
      sender: { type: "user", userId },
      settings,
      attachments: buildAttachmentsFromJSONContent(content),
      deliveryPolicy: deliveryPolicy(
        handle,
        settings,
        source,
        steersByDefault() && !detailed,
      ),
      restore: { content: typed, browserAnnotations: [] },
    });
  }

  function outcome(
    sent: SentChatMessageAction | null,
  ): Promise<ActionRefusal | null> {
    return sent === null
      ? Promise.resolve({ clientActionId: "", code: null, reason: notSent })
      : settled(sent.clientActionId);
  }

  /**
   * A reaction joins the running turn whatever the message field is set to,
   * and a refused one leaves nothing behind in it.
   */
  function react(reaction: PersonReactionWrite): Promise<ActionRefusal | null> {
    const state = store.getState();
    if (!hostServesPersonReactions(handle.servingHostId ?? null))
      return Promise.resolve({
        clientActionId: "",
        code: null,
        reason: "Reactions aren’t available for this chat.",
      });
    const settings = state.chat?.settings ?? null;
    return outcome(
      userId === null || settings === null
        ? null
        : state.sendMessage({
            content: personReactionContent(reaction),
            sender: { type: "user", userId },
            settings,
            attachments: [],
            deliveryPolicy:
              state.activeTurn === null ? "auto" : "after_safe_point",
            restore: null,
          }),
    );
  }

  return {
    settled,
    submit,
    send(content) {
      const reaction = personReactionOfContent(content);
      if (reaction !== null) {
        const { emoji } = reaction;
        if (emoji === null || isPersonReactionEmoji(emoji))
          return react({ ...reaction, emoji });
      }
      const settings = runSettings(store.getState());
      return outcome(
        settings === null
          ? null
          : submit({
              content,
              typed: content,
              settings,
              source: "enter",
              detailed: false,
            }),
      );
    },
  };
}
