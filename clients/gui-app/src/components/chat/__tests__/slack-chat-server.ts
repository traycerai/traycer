import type { ChatService } from "@traycer/protocol/environment/connector-chat-services";
import type { SlackAppState } from "@traycer/protocol/environment/connector-slack-app";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import { SLACK_SERVICE } from "@/components/epic-canvas/__tests__/chat-service-fixture";
import {
  createServer,
  DISABLED_SLACK,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import type {
  BotConnectorSettingsClient,
  BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";

/** The fake connector server, which also answers what the chat services say. */
export class SlackChatServer implements BotConnectorSettingsClient {
  statusFailure: "whole" | "service" | null = null;
  service: ChatService = { ...SLACK_SERVICE, channels: 0 };
  onUpdate:
    | ((
        request: Extract<
          BotConnectorSettingsRequest,
          { readonly op: "chat-services.update" }
        >,
      ) => BotConnectorSettingsResult | Promise<BotConnectorSettingsResult>)
    | null = null;
  /** Every `chat-services` request, in the order sent. */
  readonly serviceRequests: BotConnectorSettingsRequest[] = [];
  readonly base: Server;

  constructor(slackApp: SlackAppState) {
    this.base = createServer({ channels: [DISABLED_SLACK], slackApp });
  }

  signIn(): BotConnectorSignIn | null {
    return this.base.client.signIn();
  }

  subscribe(listener: () => void): () => void {
    return this.base.client.subscribe(listener);
  }

  send(
    request: BotConnectorSettingsRequest,
    origin: BotConnectorSignIn,
  ): Promise<BotConnectorSettingsResult> {
    if (request.op === "chat-services.list") {
      this.serviceRequests.push(request);
      if (this.statusFailure === "whole")
        return Promise.resolve({ kind: "unavailable" });
      return Promise.resolve({
        kind: "ok",
        answer:
          this.statusFailure === "service"
            ? { op: request.op, services: [], failed: [this.service.provider] }
            : { op: request.op, services: [this.service] },
      });
    }
    if (request.op === "chat-services.update") {
      this.serviceRequests.push(request);
      if (this.onUpdate !== null)
        return Promise.resolve(this.onUpdate(request));
      if (request.write.action === "dismiss") {
        this.service = {
          ...this.service,
          removed: false,
          waiting: null,
          organisationWide: false,
        };
      }
      return Promise.resolve({
        kind: "ok",
        answer: { op: request.op, service: this.service, openUrl: null },
      });
    }
    return this.base.client.send(request, origin);
  }
}
