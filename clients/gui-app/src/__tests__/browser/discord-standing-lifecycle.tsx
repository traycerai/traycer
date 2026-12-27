import { useAuthStore } from "@/stores/auth/auth-store";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorStandingRow } from "@traycer/protocol/environment/connector-bot-settings";
import { BotDiscordWorld } from "@/__tests__/browser/bot-discord-world";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { ChatTileSessionContext } from "@/components/chat/chat-tile-session-context";
import {
  ChatOwnerContext,
  ChatTranscriptProvider,
} from "@/components/chat/chat-transcript-context";
import { ChannelRequest } from "@/components/chat/segments/channel-request";
import { ProposalEditContext } from "@/components/chat/segments/trigger-proposal-context";
import { ProposalRequestShell } from "@/components/chat/segments/request-shell";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { ComposerSlotFileEditApprovalQueue } from "@/components/chat/segments/composer-slot-file-edit-approval-queue";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import type { BotConnectorSettingsClient } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { createPageQueryClient } from "./page-query-client";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  warmEpic,
  chatProjection,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { chatFileEditApprovalStateSchema } from "@traycer/protocol/host/agent/gui/subscribe";
import "@/lib/theme-applier";
import "@/index.css";

declare global {
  interface Window {
    __discordStandingLifecycle?: {
      resolveInitial(): void;
      isSettled(): boolean;
      removeGrant(): Promise<void>;
    };
  }
}

const root = document.getElementById("root");
if (root === null) throw new Error("fixture root missing");
const params = new URLSearchParams(location.search);
const width = Number(params.get("width") ?? innerWidth);
const queryClient = createPageQueryClient();

const cardType = params.get("card") ?? "discord";
function shell(card: React.ReactNode) {
  // At 800px the desktop side panels leave 158px for the chat.
  return (
    <main
      data-testid="request-column"
      style={{
        width: width === 800 ? 158 : Math.min(width, 640),
        margin: "0 auto",
      }}
    >
      {card}
    </main>
  );
}

if (cardType === "file-edits") {
  const approvals = [
    chatFileEditApprovalStateSchema.parse({
      approvalId: "edit-a",
      toolName: "Edit",
      description: "Update the server configuration",
      paths: ["/project/server.ts"],
      operation: "edit",
      input: null,
      requestedAt: 1,
    }),
    chatFileEditApprovalStateSchema.parse({
      approvalId: "edit-b",
      toolName: "Edit",
      description: "Update the route handler",
      paths: ["/project/routes.ts"],
      operation: "edit",
      input: null,
      requestedAt: 2,
      cautious: true,
    }),
  ];
  createRoot(root).render(
    shell(
      <TooltipProvider>
        <ComposerSlotFileEditApprovalQueue
          approvals={approvals}
          canAct
          onDecision={() => undefined}
          highlightedApprovalId={null}
        />
      </TooltipProvider>,
    ),
  );
} else {
  const EPIC = "discord-standing-lifecycle";
  const BOT = "discord-standing-bot";
  const OWNER = "user-1";
  const botKey = { taskId: EPIC, botOwnerKey: OWNER, botChatId: BOT };
  warmEpic(EPIC, [
    chatProjection(BOT, { title: "Reviewer", chatKind: "bot", userId: OWNER }),
  ]);
  const epic = __getOpenEpicRegistryForTests().peek(EPIC);
  if (epic === null) throw new Error("fixture epic not warm");
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: OWNER,
      userName: "Reviewer",
      email: "reviewer@example.test",
    },
    contextMetadata: { userId: OWNER, username: "Reviewer" },
    subscriptionStatus: "FREE",
  });
  const identity = { identity: OWNER, session: 1, credential: 1 };
  const discord = new BotDiscordWorld("known", botKey, "Reviewer");
  const mayJoin: ConnectorStandingRow = {
    provider: "discord",
    action: "set_up",
    label: "Set up in Discord",
    allowedBy: OWNER,
  };
  let standing: readonly ConnectorStandingRow[] = [];
  let waiting = true;
  let resolveFirst: ((result: BotConnectorSettingsResult) => void) | null =
    null;
  const client: BotConnectorSettingsClient = {
    signIn: () => identity,
    subscribe: () => () => undefined,
    send: (request: BotConnectorSettingsRequest) => {
      if (request.op !== "standing.list")
        return Promise.resolve(
          discord.answer(request) ?? { kind: "not_found" },
        );
      if (waiting)
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      return Promise.resolve({
        kind: "ok",
        answer: { op: "standing.list", standing },
      });
    },
  };
  const standingKey = botConnectorQueryKeys.standing(
    { client, signIn: client.signIn() },
    botKey,
  );
  window.__discordStandingLifecycle = {
    resolveInitial: () => {
      if (resolveFirst === null)
        throw new Error("standing read has not started");
      standing = [mayJoin];
      waiting = false;
      resolveFirst({ kind: "ok", answer: { op: "standing.list", standing } });
      resolveFirst = null;
    },
    isSettled: () => {
      const state = queryClient.getQueryState(standingKey);
      return state?.status === "success" && state.fetchStatus === "idle";
    },
    removeGrant: async () => {
      standing = [];
      await queryClient.invalidateQueries({ queryKey: standingKey });
    },
  };
  recordNegotiatedHostMethods("host-a", ["chat.connectorProposal"]);
  const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
    new MockHostMessenger({
      registry,
      requestId: () => crypto.randomUUID(),
      handlers: {},
    });
  const runner = new MockRunnerHost({
    signInUrl: "https://auth.test/sign-in",
    authnBaseUrl: "https://auth.test",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: null,
  });
  const tileSession = { epicId: EPIC, address: BOT, hostId: "host-a" };
  const card = (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runner}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={null}
          fallback={null}
        >
          <BotConnectorSettingsClientContext value={client}>
            <EpicSessionContext value={epic}>
              <ChatTileSessionContext value={tileSession}>
                <ChatOwnerContext value={OWNER}>
                  <ChatTranscriptProvider
                    value={{ chatId: BOT, hostId: "host-a", payerHostId: null }}
                  >
                    <ProposalEditContext value>
                      <CourierSkinContext value={false}>
                        <TooltipProvider>
                          <ChatExpansionTestProviders tileInstanceId="discord-standing-lifecycle">
                            <ChannelRequest
                              blockId="discord-request"
                              catalogueId="discord"
                              channel={{
                                state: "asked",
                                name: null,
                                url: null,
                                server: { id: "1001", name: "Acme HQ" },
                              }}
                              dismissed={false}
                              keepsDismissed={false}
                              renderRequest={(request) => (
                                <ProposalRequestShell
                                  blockId="discord-request"
                                  request={request}
                                  askedAt={null}
                                />
                              )}
                            />
                          </ChatExpansionTestProviders>
                        </TooltipProvider>
                      </CourierSkinContext>
                    </ProposalEditContext>
                  </ChatTranscriptProvider>
                </ChatOwnerContext>
              </ChatTileSessionContext>
            </EpicSessionContext>
          </BotConnectorSettingsClientContext>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
  createRoot(root).render(shell(card));
}
