import { useState, type ReactNode } from "react";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import {
  CONNECTOR_SET_UP_ACTION,
  type ConnectorBindingDetails,
  type ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorTriggerDescriptors } from "@traycer/protocol/environment/connector-trigger-descriptors";
import {
  ProposalEditContext,
  TriggerProposalContext,
} from "@/components/chat/segments/trigger-proposal-context";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  connectorRightAnswer,
  isFailing,
  untilAnswered,
} from "./held-connector-reads";
import { SAVED_CONVERSATION_VIEWER_ID } from "./saved-conversation-messages";

const BOT: ConnectorBotKey = {
  taskId: "saved-conversation-epic",
  botOwnerKey: SAVED_CONVERSATION_VIEWER_ID,
  botChatId: "saved-conversation-chat",
};
const HOST_ID = "saved-conversation-host";
const STAMP = "2026-12-25T08:30:00.000Z";
const INSTALL_KEY = "sentry-install";
const SENTRY_DESCRIPTORS: ConnectorTriggerDescriptors = {
  providers: [
    {
      provider: "sentry",
      bindingSchema: {
        scopeKinds: ["all", "project"],
        triggers: [
          {
            kind: "issue.created",
            label: "Issue created",
            sender: "system",
            requiresExistingConversation: false,
            addressesBot: false,
            parameters: [
              { key: "levels", type: "string-list", required: false },
            ],
          },
        ],
      },
      installs: [{ installKey: INSTALL_KEY, accountDisplayName: "Acme" }],
    },
  ],
};

// The computer can keep a "Not now".
recordNegotiatedHostManifest(HOST_ID, {
  "chat.triggerProposal": { major: 1, minor: 0 },
});
useAuthStore.setState({
  status: "signed-in",
  contextMetadata: {
    userId: SAVED_CONVERSATION_VIEWER_ID,
    username: "Viewer",
  },
});

/** A class instance, as the app keys a query by the client's identity. */
class PageConnectorClient implements BotConnectorSettingsClient {
  #binding: ConnectorBindingDetails;
  /** Whether the bot has its trigger, or a card in the chat still offers it. */
  #added: boolean;

  constructor(bindingId: string, paused: boolean, added: boolean) {
    this.#added = added;
    this.#binding = {
      ...BOT,
      id: bindingId,
      provider: "sentry",
      installKey: INSTALL_KEY,
      scopeKey: "all",
      triggers: [{ kind: "issue.created", parameters: {} }],
      createdByUserId: SAVED_CONVERSATION_VIEWER_ID,
      createdAt: STAMP,
      updatedAt: STAMP,
      paused,
      origin: "manual",
    };
  }

  signIn(): BotConnectorSignIn {
    return {
      identity: SAVED_CONVERSATION_VIEWER_ID,
      session: 1,
      credential: 1,
    };
  }

  subscribe(): () => void {
    return () => undefined;
  }

  async send(
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    await untilAnswered(request.op);
    if (isFailing(request.op)) return { kind: "unavailable" };
    return this.#answer(request);
  }

  #answer(request: BotConnectorSettingsRequest): BotConnectorSettingsResult {
    switch (request.op) {
      case "bindings.list":
        return {
          kind: "ok",
          answer: {
            op: request.op,
            bindings: this.#added ? [this.#binding] : [],
            supportsPause: true,
            proposalDecision: this.#added
              ? {
                  state: "bound",
                  bindingId: this.#binding.id,
                  createdAt: STAMP,
                }
              : { state: "unseen" },
          },
        };
      case "bindings.state":
        this.#binding = { ...this.#binding, paused: request.write.paused };
        return {
          kind: "ok",
          answer: { op: request.op, binding: this.#binding },
        };
      case "bindings.allow":
        this.#added = true;
        this.#binding = {
          ...this.#binding,
          origin: "chat",
          originRef: request.write.proposalRef,
        };
        return {
          kind: "ok",
          answer: {
            op: request.op,
            binding: this.#binding,
            alreadyAdded: false,
          },
        };
      case "descriptors.list":
        return {
          kind: "ok",
          answer: { op: request.op, descriptors: SENTRY_DESCRIPTORS },
        };
      case "mentions.list":
        return connectorRightAnswer();
      case "standing.list":
        return { kind: "ok", answer: { op: request.op, standing: [] } };
      case "standing.allow":
        return {
          kind: "ok",
          answer: {
            op: request.op,
            row: {
              provider: "sentry",
              action: CONNECTOR_SET_UP_ACTION,
              label: "Set up triggers",
              allowedBy: SAVED_CONVERSATION_VIEWER_ID,
            },
          },
        };
      default:
        return { kind: "unavailable" };
    }
  }
}

/**
 * The bot's one trigger, which the viewer may pause and resume, or which a card
 * in the chat still offers when it isn't `added`.
 */
export function OutsideEventBot(props: {
  readonly bindingId: string;
  readonly paused: boolean;
  readonly added: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const [client] = useState(
    () => new PageConnectorClient(props.bindingId, props.paused, props.added),
  );
  const [session] = useState(() => ({
    bot: BOT,
    hostId: HOST_ID,
    canEdit: true,
    publishedCopy: false,
    connecting: false,
    connect: () => undefined,
    confirmation: () => null,
  }));
  return (
    <BotConnectorSettingsClientContext value={client}>
      <TriggerProposalContext value={session}>
        <ProposalEditContext value>{props.children}</ProposalEditContext>
      </TriggerProposalContext>
    </BotConnectorSettingsClientContext>
  );
}
