import "./chat-tile-evicted-send-stubs";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ChatSubscribeClientFrame } from "@traycer/protocol/host/agent/gui/subscribe";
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
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  CHAT_ARTIFACT,
  FIRST_TEXT,
  SECOND_TEXT,
  openStream,
  resetEvictedSendFixture,
  sendFramesOf,
  settleEvictedSendHostTier,
  streams,
  teardownEvictedSendFixture,
  textInContent,
} from "./chat-tile-evicted-send-support";
import {
  HOST_ID,
  SAVED_CREATOR_USER_ID,
  TEAM_ENVIRONMENT_OWNER_ID,
} from "./chat-tile-evicted-send-mock-state";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { typeInto } from "@/components/chat/composer/__tests__/composer-editor-dom-support";

type SendFrame = Extract<ChatSubscribeClientFrame, { readonly kind: "send" }>;

function hasStatus(text: string): boolean {
  return screen
    .queryAllByRole("status")
    .some((status) => status.textContent === text);
}

function currentDraftText(): string {
  const draft =
    useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)];
  return draft?.content.content?.map(textInContent).join("\n") ?? "";
}

function mountedTiles(showFirst: boolean) {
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

beforeAll(settleEvictedSendHostTier);

beforeEach(resetEvictedSendFixture);

afterEach(teardownEvictedSendFixture);

describe("duplicate tiles for a reconnecting chat", () => {
  it("keeps the second tile's live draft until the first tile's send is acknowledged", async () => {
    mountedTiles(true);
    await waitFor(() => expect(streams).toHaveLength(1));
    const stream = streams[0];
    openStream(
      stream,
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await waitFor(() => {
      expect(screen.getAllByTestId("composer-editor")).toHaveLength(2);
    });

    act(() => {
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    const firstEditor = within(screen.getByTestId("first-tile")).getByTestId(
      "composer-editor",
    );
    typeInto(firstEditor, FIRST_TEXT);
    fireEvent.keyDown(firstEditor, { key: "Enter" });
    await waitFor(() => {
      expect(screen.queryAllByText("Sends when reconnected")).toHaveLength(1);
    });

    openStream(
      stream,
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(1));
    const first: SendFrame = sendFramesOf(stream)[0];
    expect(textInContent(first.content)).toBe(FIRST_TEXT);

    const second = within(screen.getByTestId("second-tile"));
    const secondEditor = second.getByTestId("composer-editor");
    typeInto(secondEditor, SECOND_TEXT);
    fireEvent.keyDown(secondEditor, { key: "Enter" });
    await waitFor(() => {
      expect(
        second.getAllByText(
          "Your messages in another tab are still waiting to send.",
        ),
      ).toHaveLength(1);
    });
    expect(sendFramesOf(stream)).toHaveLength(1);
    expect(secondEditor.textContent).toContain(SECOND_TEXT);

    act(() => {
      stream.callbacks.onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: CHAT_ADDRESS.epicId,
        chatId: CHAT_ADDRESS.chatId,
        clientActionId: first.clientActionId,
        action: "send",
        status: "accepted",
        reason: null,
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    });
    await waitFor(() => {
      expect(
        second.queryByText(
          "Your messages in another tab are still waiting to send.",
        ),
      ).toBeNull();
    });
    expect(sendFramesOf(stream)).toHaveLength(1);
    expect(secondEditor.textContent).toContain(SECOND_TEXT);
  });

  it("offers one checkable message outside the surviving editor when the snapshot omits it", async () => {
    const mounted = mountedTiles(true);
    await waitFor(() => expect(streams).toHaveLength(1));
    const stream = streams[0];
    openStream(
      stream,
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await waitFor(() => {
      expect(screen.getAllByTestId("composer-editor")).toHaveLength(2);
    });

    act(() => {
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    const firstEditor = within(screen.getByTestId("first-tile")).getByTestId(
      "composer-editor",
    );
    typeInto(firstEditor, FIRST_TEXT);
    fireEvent.keyDown(firstEditor, { key: "Enter" });
    await waitFor(() => {
      expect(screen.queryAllByText("Sends when reconnected")).toHaveLength(1);
    });
    openStream(
      stream,
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(1));

    const surviving = screen.getByTestId("second-tile");
    mounted.render(false);
    act(() => {
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    openStream(
      stream,
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await within(surviving).findByRole("button", { name: "Send again" });
    expect(hasStatus("This may already have been sent.")).toBe(false);
    expect(currentDraftText()).not.toContain(FIRST_TEXT);
    const editor = within(surviving).getByTestId("composer-editor");
    expect(editor.textContent).not.toContain(FIRST_TEXT);
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(sendFramesOf(stream)).toHaveLength(1);
  });
});
