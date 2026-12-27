import { render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ChatRecordSummaryV17 } from "@traycer/protocol/host/epic/chat-records";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import { ChatTile } from "@/components/epic-canvas/renderers/chat-tile";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { ChatServingWitnessContext } from "@/lib/chats/chat-serving-witness";
import { PoolChatServingWitness } from "@/lib/chats/pool-chat-serving-witness";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { ListedChat } from "./chat-tile-evicted-send-listed";
import { PaneVisibleHost } from "./chat-tile-evicted-send-pane-visibility";
import { TestEpicSessionWrapper } from "./test-epic-session";
import { CHAT_ADDRESS, CHAT_ARTIFACT } from "./chat-tile-evicted-send-support";
import {
  HOST_ID,
  SAVED_CREATOR_USER_ID,
  TEAM_ENVIRONMENT_OWNER_ID,
} from "./chat-tile-evicted-send-mock-state";

export function mountedTiles(showFirst: boolean) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const witness = new PoolChatServingWitness();
  witness.setStreamClient(new FakeStreamClient(true), null);
  mountTestSelectionAuthority({
    hosts: [
      { hostId: HOST_ID, kind: "remote", teamOwned: false, route: "relay" },
    ],
    localHostId: null,
    readyComputers: [HOST_ID],
  });
  const record = {
    chatId: CHAT_ARTIFACT.id,
    ownerUserId: TEAM_ENVIRONMENT_OWNER_ID,
    originHostId: HOST_ID,
    title: CHAT_ARTIFACT.name,
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 0,
    updatedAt: 0,
    archived: false,
    archivedAt: null,
    runSettingsSummary: null,
    revision: 1,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    pendingMove: false,
    head: null,
    starterUserId: SAVED_CREATOR_USER_ID,
  } satisfies ChatRecordSummaryV17;
  const tree = (includeFirst: boolean) => (
    <TestRouterProvider>
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider
          runnerHost={
            new MockRunnerHost({
              signInUrl: "https://example.com",
              authnBaseUrl: "https://auth.example.com",
              localHost: null,
              hosts: [],
              workspaceFolderPickerPaths: undefined,
              hasLocalHost: undefined,
              traycerCli: undefined,
            })
          }
        >
          <ChatServingWitnessContext.Provider value={witness}>
            <TestEpicSessionWrapper epicId={CHAT_ADDRESS.epicId}>
              <ListedChat
                chatId={CHAT_ARTIFACT.id}
                evicted={false}
                record={record}
              >
                {includeFirst ? (
                  <div data-testid="first-tile">
                    <TabHostProvider hostId={HOST_ID}>
                      <PaneVisibleHost>
                        <ChatTile
                          node={{
                            ...CHAT_ARTIFACT,
                            instanceId: "duplicate-chat-first",
                            hostId: HOST_ID,
                          }}
                          viewTabId="duplicate-tab-first"
                          tileId="duplicate-pane-first"
                          isActive
                        />
                      </PaneVisibleHost>
                    </TabHostProvider>
                  </div>
                ) : null}
                <div data-testid="second-tile">
                  <TabHostProvider hostId={HOST_ID}>
                    <PaneVisibleHost>
                      <ChatTile
                        node={{
                          ...CHAT_ARTIFACT,
                          instanceId: "duplicate-chat-second",
                          hostId: HOST_ID,
                        }}
                        viewTabId="duplicate-tab-second"
                        tileId="duplicate-pane-second"
                        isActive
                      />
                    </PaneVisibleHost>
                  </TabHostProvider>
                </div>
              </ListedChat>
            </TestEpicSessionWrapper>
          </ChatServingWitnessContext.Provider>
        </RunnerHostProvider>
      </QueryClientProvider>
    </TestRouterProvider>
  );
  const view = render(tree(showFirst));
  return {
    render: (includeFirst: boolean) => view.rerender(tree(includeFirst)),
  };
}
