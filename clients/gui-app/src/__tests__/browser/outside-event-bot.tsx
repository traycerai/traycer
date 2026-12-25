import { useState, type ReactNode } from "react";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type {
  ConnectorBindingDetails,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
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
import { SAVED_CONVERSATION_VIEWER_ID } from "./saved-conversation-messages";

const BOT: ConnectorBotKey = {
  taskId: "saved-conversation-epic",
  botOwnerKey: SAVED_CONVERSATION_VIEWER_ID,
  botChatId: "saved-conversation-chat",
};
const STAMP = "2026-12-25T08:30:00.000Z";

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

  constructor(bindingId: string, paused: boolean) {
    this.#binding = {
      ...BOT,
      id: bindingId,
      provider: "sentry",
      installKey: "sentry-install",
      scopeKey: "org",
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

  send(
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    if (request.op === "bindings.state") {
      const { paused } = request.write;
      this.#binding = { ...this.#binding, paused };
      return Promise.resolve({
        kind: "ok",
        answer: { op: request.op, binding: this.#binding },
      });
    }
    return Promise.resolve(
      request.op === "bindings.list"
        ? {
            kind: "ok",
            answer: {
              op: request.op,
              bindings: [this.#binding],
              supportsPause: true,
            },
          }
        : { kind: "unavailable" },
    );
  }
}

/** The bot's one trigger, which the viewer may pause and resume. */
export function OutsideEventBot(props: {
  readonly bindingId: string;
  readonly paused: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const [client] = useState(
    () => new PageConnectorClient(props.bindingId, props.paused),
  );
  const [session] = useState(() => ({
    bot: BOT,
    hostId: "saved-conversation-host",
    canEdit: true,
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
