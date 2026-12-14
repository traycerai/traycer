import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOST_OLDER_THAN_DATA_FATAL_CODE } from "@traycer/protocol/host/store-formats";
import type {
  OpenViewBinding,
  OpenViewRequest,
} from "@traycer/protocol/host/open-view";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import { useAuthStore } from "@/stores/auth/auth-store";
import { OpeningSlot } from "../opening-slot";
import { prepareSelectedPane } from "../opening-prepare";
import type { PaneInputs } from "../pane-attempt";

const EPIC_ID = "chat-opening-upgrade-epic";
const HOST_ID = "chat-opening-upgrade-host";
const USER_ID = "chat-opening-upgrade-user";
const CHAT_ID = "chat-opening-upgrade-chat";
const INSTANCE_ID = "chat-opening-upgrade-instance";
const SUBSCRIBER_ID = "chat-opening-upgrade-subscriber";
const BINDING: OpenViewBinding = {
  attemptId: "chat-opening-upgrade-attempt",
  viewId: "chat-opening-upgrade-view",
};

const action = vi.hoisted((): { hostIds: string[] } => ({ hostIds: [] }));

vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({ navigate: vi.fn() }),
}));
vi.mock("@/lib/history-navigation/use-history-nav-state", () => ({
  useHistoryNavState: () => ({ canGoBack: false }),
}));
vi.mock("@/hooks/agent/use-host-reachability", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/agent/use-host-reachability")
  >()),
  useHostReachability: () => ({
    status: "reachable",
    hostLabel: "Test computer",
    unavailability: null,
    basis: "directory",
    hostKind: "local",
  }),
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => null,
}));
vi.mock("@/hooks/host/use-host-lease", () => ({ useHostLease: () => null }));
vi.mock("@/lib/bots-in-tasks/use-chat-title-kind", () => ({
  useChatTitleKind: () => "agent",
}));
vi.mock("@/components/report-issue/report-issue-action", () => ({
  ReportIssueAction: () => null,
}));
vi.mock("@/components/settings/host-scope/host-update-required-action", () => ({
  HostUpdateAction: (props: { hostId: string; testId: string }) => {
    action.hostIds.push(props.hostId);
    return <button data-testid={props.testId}>Update now</button>;
  },
}));

function paneInput(client: FakeStreamClient): PaneInputs {
  const node = {
    ...makeOpenableNodeRef({
      id: CHAT_ID,
      instanceId: INSTANCE_ID,
      type: "chat",
      name: "Named conversation",
      hostId: HOST_ID,
    }),
    ownerUserId: USER_ID,
  };
  const request: OpenViewRequest = {
    epicId: EPIC_ID,
    environmentId: null,
    hostId: HOST_ID,
    home: { kind: "local", hostId: HOST_ID, generation: 1 },
    windowId: "chat-opening-upgrade-window",
    paneId: INSTANCE_ID,
    generation: 1,
    resource: {
      kind: "chat",
      chatId: CHAT_ID,
      ownerUserId: USER_ID,
      ownerHostId: HOST_ID,
      publicId: "public-chat-opening-upgrade",
      target: { kind: "tail" },
    },
    preview: 1,
  };
  return {
    request,
    client,
    node,
    epicId: EPIC_ID,
    tileId: "chat-opening-upgrade-tile",
    viewTabId: "chat-opening-upgrade-tab",
    isActive: true,
  };
}

function reserved(client: FakeStreamClient): void {
  expect(client.sessions).toHaveLength(1);
  const control = client.sessions[0];
  control.negotiatedSchemaVersion = { major: 1, minor: 0 };
  control.emit(
    {
      kind: "reserved",
      hasBinaryPayload: false,
      binding: BINDING,
      subscriberId: SUBSCRIBER_ID,
      readId: null,
      preview: 1,
    },
    null,
  );
}

function Slot(props: {
  readonly client: FakeStreamClient;
  readonly retry: () => void;
}) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <OpeningSlot
        startedAt={0}
        journey={1}
        input={paneInput(props.client)}
        hostId={HOST_ID}
        prepare={prepareSelectedPane}
        render={() => <div data-testid="chat-preview">Chat preview</div>}
        retry={props.retry}
      />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  action.hostIds.length = 0;
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: USER_ID, userName: "Reader", email: "" },
    contextMetadata: { userId: USER_ID, username: "reader" },
  });
});

afterEach(() => {
  cleanup();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("OpeningSlot chat host upgrade", () => {
  it.each([
    { method: "chat.subscribe", first: 1, last: 0 },
    { method: "epic.openView", first: 0, last: 1 },
  ])(
    "shows one host remedy when $method closes first before grant",
    ({ first, last }) => {
      const client = new FakeStreamClient(true);
      const retry = vi.fn();
      render(<Slot client={client} retry={retry} />);

      act(() => reserved(client));
      expect(client.subscribes.map(({ method }) => method)).toEqual([
        "epic.openView",
        "chat.subscribe",
      ]);
      expect(client.sessions).toHaveLength(2);
      const refuse = (index: number) =>
        client.sessions[index].emitClosed({
          kind: "fatalError",
          signInVerdict: null,
          details: {
            code: HOST_OLDER_THAN_DATA_FATAL_CODE,
            reason: "Chat store format is newer than this host",
            incompatibleMethods: null,
            upgradeGuidance: {
              hostShouldUpgrade: true,
              clientShouldUpgrade: false,
            },
          },
        });
      act(() => refuse(first));

      expect(screen.getByText("Host update needed")).toBeTruthy();
      expect(client.sessions.every((session) => session.closed)).toBe(true);
      act(() => refuse(last));
      expect(screen.getByTestId("chat-tile-host-update").textContent).toBe(
        "Update now",
      );
      expect(action.hostIds).toEqual([HOST_ID]);
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(retry).toHaveBeenCalledOnce();
      expect(screen.queryByTestId("chat-preview")).toBeNull();
      expect(client.sessions).toHaveLength(2);
      expect(client.sessions.every((session) => session.closed)).toBe(true);
    },
  );

  it("keeps an ordinary chat failure generic", () => {
    const client = new FakeStreamClient(true);
    render(<Slot client={client} retry={vi.fn()} />);
    act(() => reserved(client));
    expect(client.sessions).toHaveLength(2);
    const chat = client.sessions[1];

    act(() => chat.emitFatalWithCode("CHAT_INVALID", "chat is unavailable"));

    expect(screen.getByText("This view is unavailable.")).toBeTruthy();
    expect(screen.queryByText("Host update needed")).toBeNull();
    expect(screen.queryByTestId("chat-tile-host-update")).toBeNull();
    expect(screen.queryByTestId("chat-preview")).toBeNull();
    expect(client.sessions.every((session) => session.closed)).toBe(true);
  });

  it("ignores a typed fatal from a disposed session after replacing the host client", () => {
    const oldClient = new FakeStreamClient(true);
    const replacement = new FakeStreamClient(true);
    const retry = vi.fn();
    const view = render(<Slot client={oldClient} retry={retry} />);
    act(() => reserved(oldClient));
    expect(oldClient.sessions).toHaveLength(2);
    const oldChat = oldClient.sessions[1];

    view.rerender(<Slot client={replacement} retry={retry} />);
    act(() => reserved(replacement));
    expect(replacement.sessions).toHaveLength(2);
    const replacementChat = replacement.sessions[1];
    expect(oldClient.sessions.every((session) => session.closed)).toBe(true);

    act(() => {
      oldChat.emitFatalWithCode(
        HOST_OLDER_THAN_DATA_FATAL_CODE,
        "stale old host refusal",
      );
    });
    expect(screen.queryByText("Host update needed")).toBeNull();
    expect(action.hostIds).toEqual([]);

    act(() => {
      replacementChat.emitFatalWithCode(
        HOST_OLDER_THAN_DATA_FATAL_CODE,
        "replacement host refusal",
      );
    });
    expect(screen.getByText("Host update needed")).toBeTruthy();
    expect(action.hostIds).toEqual([HOST_ID]);
    expect(replacement.sessions.every((session) => session.closed)).toBe(true);
    expect(screen.queryByTestId("chat-preview")).toBeNull();
  });

  it("keeps an unreserved control-stream refusal generic", () => {
    const client = new FakeStreamClient(true);
    render(<Slot client={client} retry={vi.fn()} />);
    const control = client.sessions[0];
    control.negotiatedSchemaVersion = { major: 1, minor: 0 };

    act(() => {
      control.emitFatalWithCode(
        HOST_OLDER_THAN_DATA_FATAL_CODE,
        "host cannot read the chat store",
      );
    });

    expect(screen.getByText("This view is unavailable.")).toBeTruthy();
    expect(screen.queryByText("Host update needed")).toBeNull();
    expect(client.subscribes.map(({ method }) => method)).toEqual([
      "epic.openView",
    ]);
    expect(control.closed).toBe(true);
  });
});
