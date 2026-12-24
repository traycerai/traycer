import {
  LiveChatMove,
  OfflineChatMove,
} from "@/components/epic-canvas/renderers/live-chat-move";
import type { ReactNode } from "react";
import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  fireEvent,
  renderHook,
  waitFor,
  type RenderHookResult,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  localEntry,
  remoteEntry,
  sandboxFacts,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { HostRpcError } from "@traycer/protocol/host-transport/remote/rpc-types";
import type { ChatContinueHereResponse } from "@traycer/protocol/host/chat-serving/index";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { ListCloudChatsResponseV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { EnvironmentListResponse } from "@traycer/protocol/host/environment/contracts";
import type { HostRpcRegistry } from "@/lib/host";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  getChatLiveMove,
  resetChatLiveMovesForTests,
} from "@/lib/chats/chat-live-move-state";
import { isChatContinuingOnItsHost } from "@/lib/chats/chat-continuing-on-host";
import { TASK_UPDATING_MESSAGE } from "@/lib/chats/task-updating-copy";
import {
  cacheChatSession,
  holdsCachedChatSession,
} from "@/lib/registries/__tests__/cached-chat-session-fixture";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";

/**
 * The continue press, end to end through the real mutation. The target is a
 * team sandbox found from the host directory and the environment list, never
 * the app-wide host (which is a personal host by design), and the server's
 * answer decides whether a tab opens, which lists refresh, and whether the
 * dead tile's Clone takes over. The host seams (effective host, directory,
 * environment list, client) are the only stubs.
 */

const PERSONAL_HOST_ID = "host-personal";
const SOURCE_HOST_ID = "host-source";
const TEAM_ID = "team-1";
const ENVIRONMENT_ID = "env-1";
const TARGET_HOST_ID = "sandbox-target";
const MOVED_TO_HOST_ID = "host-elsewhere";
const VIEWER_ID = "viewer-1";
const OPERATION_ID = "5f0b1d1e-5c3a-4a55-9b52-2f1e0c9a7d11";

const harness = vi.hoisted(() => ({
  client: vi.fn<() => HostClient<HostRpcRegistry> | null>(),
  clientHostIds: [] as Array<string | null>,
  directory: [] as HostDirectoryEntry[],
  environments: [] as EnvironmentListResponse["environments"],
  openTile: vi.fn<(intent: TileOpenIntent) => null>(),
  toast: vi.fn(),
  toastFromHostError: vi.fn(),
  fallback: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: harness.toast }));

vi.mock("@/lib/host-error-toast", () => ({
  toastFromHostError: harness.toastFromHostError,
}));

// The app-wide host is a personal host: the hook must not use it as a target.
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => PERSONAL_HOST_ID,
  useDerivedEffectiveHostId: () => PERSONAL_HOST_ID,
}));

vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: () => true,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) => {
    harness.clientHostIds.push(hostId);
    return harness.client();
  },
}));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: harness.openTile }),
}));

vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    data: { environments: harness.environments },
  }),
}));

vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: harness.directory }),
}));

// The chat's own host is gone from the directory (a destroyed sandbox's host
// is revoked) unless a test puts it there.
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string) =>
    harness.directory.find((entry) => entry.hostId === hostId) ?? null,
}));

import {
  useChatContinueHere,
  useLiveChatContinueHere,
} from "../use-chat-continue-here";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

type ContinueHere = {
  readonly eligible: boolean;
  readonly targetLabel: string | null;
  readonly continueHere: () => void;
  readonly continuing: boolean;
};

let queryClient = new QueryClient();

function teamSandbox(
  hostId: string,
  teamId: string,
  state: "awake" | "suspended",
): HostDirectoryEntry {
  return remoteEntry(hostId, { ...sandboxFacts(teamId), state });
}

function awakeTeamSandbox(hostId: string): HostDirectoryEntry {
  return teamSandbox(hostId, TEAM_ID, "awake");
}

function clientAnswering(
  answer: ChatContinueHereResponse,
): HostClient<HostRpcRegistry> {
  return Object.assign({} as HostClient<HostRpcRegistry>, {
    request: () => Promise.resolve(answer),
  });
}

function clientFailing(error: HostRpcError): HostClient<HostRpcRegistry> {
  return Object.assign({} as HostClient<HostRpcRegistry>, {
    request: () => Promise.reject(error),
  });
}

function wrapper({ children }: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

function renderContinue(): RenderHookResult<ContinueHere, undefined> {
  return renderHook(
    () =>
      useChatContinueHere({
        epicId: "epic-1",
        chatId: "chat-1",
        sourceHostId: SOURCE_HOST_ID,
        ownerUserId: ENVIRONMENT_ID,
        name: "Agent",
        fallback: harness.fallback,
      }),
    { wrapper },
  );
}

async function press(client: HostClient<HostRpcRegistry>): Promise<void> {
  harness.client.mockReturnValue(client);
  const { result } = renderContinue();
  act(() => {
    result.current.continueHere();
  });
  await waitFor(() => {
    expect(result.current.continuing).toBe(false);
  });
}

async function pressContinue(answer: ChatContinueHereResponse): Promise<void> {
  await press(clientAnswering(answer));
}

beforeEach(() => {
  harness.openTile.mockReset();
  harness.toast.mockReset();
  harness.toastFromHostError.mockReset();
  harness.fallback.mockReset();
  harness.client.mockReset();
  harness.clientHostIds.length = 0;
  harness.directory = [awakeTeamSandbox(TARGET_HOST_ID)];
  harness.environments = [
    {
      environmentId: "env-personal",
      ownerKind: "user",
      ownerId: VIEWER_ID,
      roomId: "room-personal",
      label: "Personal",
    },
    {
      environmentId: ENVIRONMENT_ID,
      ownerKind: "organization",
      ownerId: TEAM_ID,
      roomId: "room-team",
      label: "Alpha",
    },
  ];
  resetNegotiatedManifests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  useSelectionAuthorityStore.getState().reset();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  resetNegotiatedManifests();
  resetChatLiveMovesForTests();
  __getChatSessionRegistryForTests().disposeAll();
});

describe("continuing a live chat", () => {
  const args = {
    epicId: "epic-1",
    chatId: "chat-1",
    name: "Agent",
    targetHostId: PERSONAL_HOST_ID,
    onClose: vi.fn(),
    sourceHostId: SOURCE_HOST_ID,
  };
  const owner = { kind: "user", id: VIEWER_ID } as const;
  const source = { ...remoteEntry(SOURCE_HOST_ID, null), owner };
  const target = {
    ...localEntry,
    hostId: PERSONAL_HOST_ID,
    label: "This Mac",
    owner,
  };

  beforeEach(() => {
    harness.directory = [source, target];
    recordNegotiatedHostMethods(SOURCE_HOST_ID, ["chat.give"]);
    recordNegotiatedHostMethods(PERSONAL_HOST_ID, ["chat.continueHere"]);
  });

  it("updates the open host picker as destinations negotiate support for moving chats", () => {
    resetNegotiatedManifests();
    const ui = render(<OfflineChatMove {...args} />, { wrapper });
    const destination = () => ui.queryByRole("button", { name: "This Mac" });
    expect(destination()).not.toBeNull();
    act(() => recordNegotiatedHostMethods(PERSONAL_HOST_ID, ["host.status"]));
    expect(destination()).toBeNull();
    expect(
      ui.getByText("No other computers are available for this chat."),
    ).toBeTruthy();
    act(() =>
      recordNegotiatedHostMethods(PERSONAL_HOST_ID, ["chat.continueHere"]),
    );
    expect(destination()).not.toBeNull();
  });

  it("withholds destinations until a known incompatible source gains Give support", () => {
    recordNegotiatedHostMethods(SOURCE_HOST_ID, ["host.status"]);
    const ui = render(<OfflineChatMove {...args} />, { wrapper });
    expect(ui.queryByRole("button", { name: "This Mac" })).toBeNull();
    act(() => recordNegotiatedHostMethods(SOURCE_HOST_ID, ["chat.give"]));
    expect(ui.getByRole("button", { name: "This Mac" })).toBeTruthy();
  });

  it("moves an offline chat without a source handshake after selecting a compatible destination", async () => {
    resetNegotiatedManifests();
    harness.directory = [
      { ...source, transportDialability: "not-dialable" },
      target,
      {
        ...remoteEntry(TARGET_HOST_ID, null),
        owner: { kind: "user", id: "another" },
      },
    ];
    const client = clientAnswering({
      kind: "ready",
      operationId: OPERATION_ID,
      ownerHostId: PERSONAL_HOST_ID,
    });
    const request = vi.spyOn(client, "request");
    harness.client.mockReturnValue(client);
    const ui = render(<OfflineChatMove {...args} />, { wrapper });
    expect(ui.queryByText("label-" + TARGET_HOST_ID)).toBeNull();
    fireEvent.click(ui.getByRole("button", { name: "This Mac" }));
    expect(request).not.toHaveBeenCalled();
    fireEvent.click(ui.getByRole("button", { name: "Move" }));
    await waitFor(() => expect(harness.openTile).toHaveBeenCalledTimes(1));
    expect(request.mock.calls[0].slice(0, 2)).toEqual([
      "chat.continueHere",
      expect.objectContaining({ chatId: args.chatId, force: false }),
    ]);
    expect(harness.openTile.mock.calls[0][0].node).toMatchObject({
      id: args.chatId,
      hostId: PERSONAL_HOST_ID,
    });
  });

  it("requires confirmation and opens the destination even if the source closes", async () => {
    const reply = Promise.withResolvers<ChatContinueHereResponse>();
    const client = Object.assign({} as HostClient<HostRpcRegistry>, {
      request: () => reply.promise,
    });
    const request = vi.spyOn(client, "request");
    harness.client.mockReturnValue(client);
    const ui = render(<LiveChatMove {...args} enabled targetHostId={null} />, {
      wrapper,
    });
    expect(ui.queryByRole("button")).toBeNull();
    ui.rerender(<LiveChatMove {...args} enabled />);
    expect(request).not.toHaveBeenCalled();
    fireEvent.click(ui.getByRole("button", { name: "Move" }));
    const pending = await ui.findByRole("button", { name: "Move", busy: true });
    expect(pending.hasAttribute("disabled")).toBe(true);
    expect(pending.contains(ui.getByTestId("chat-move-spinner"))).toBe(true);
    ui.unmount();
    reply.resolve({
      kind: "accepted",
      operationId: OPERATION_ID,
      ownerHostId: PERSONAL_HOST_ID,
    });
    await waitFor(() => expect(harness.openTile).toHaveBeenCalledTimes(1));
  });

  it("offers an awake sandbox of the same team when the app is served by a personal computer", () => {
    const team = { kind: "team", id: TEAM_ID, name: "Alpha" } as const;
    harness.directory = [
      { ...awakeTeamSandbox(SOURCE_HOST_ID), owner: team },
      target,
      { ...awakeTeamSandbox(TARGET_HOST_ID), owner: team },
    ];
    recordNegotiatedHostMethods(TARGET_HOST_ID, ["chat.continueHere"]);
    const { result } = renderHook(
      () => useLiveChatContinueHere({ ...args, targetHostId: TARGET_HOST_ID }),
      {
        wrapper,
      },
    );
    expect(result.current.targetHostId).toBe(TARGET_HOST_ID);
  });

  it("asks the selected computer for a cooperative move and opens the same chat there", async () => {
    const client = clientAnswering({
      kind: "ready",
      operationId: OPERATION_ID,
      ownerHostId: PERSONAL_HOST_ID,
    });
    const request = vi.spyOn(client, "request");
    harness.client.mockReturnValue(client);
    const { result } = renderHook(() => useLiveChatContinueHere(args), {
      wrapper,
    });
    expect(result.current.targetHostId).toBe(PERSONAL_HOST_ID);
    act(() => result.current.continueHere());
    await waitFor(() => expect(harness.openTile).toHaveBeenCalledTimes(1));
    expect(request.mock.calls[0].slice(0, 2)).toEqual([
      "chat.continueHere",
      expect.objectContaining({ chatId: args.chatId, force: false }),
    ]);
    expect(harness.openTile.mock.calls[0][0].node).toMatchObject({
      id: args.chatId,
      hostId: PERSONAL_HOST_ID,
    });
  });

  it("sends a refused transfer only to the picked computer and leaves the original open", async () => {
    harness.directory = [
      source,
      target,
      { ...remoteEntry(TARGET_HOST_ID, null), owner },
    ];
    recordNegotiatedHostMethods(TARGET_HOST_ID, ["chat.continueHere"]);
    const client = clientAnswering({
      kind: "refused",
      reason: "other-environment",
      ownerHostId: null,
    });
    harness.client.mockReturnValue(client);
    const closed = Promise.withResolvers<void>();
    const { result } = renderHook(
      () =>
        useLiveChatContinueHere({
          ...args,
          targetHostId: TARGET_HOST_ID,
          onClose: () => closed.resolve(),
        }),
      { wrapper },
    );
    await act(async () => {
      result.current.continueHere();
      await closed.promise;
    });
    expect(harness.clientHostIds.at(-1)).toBe(TARGET_HOST_ID);
    expect(harness.toast).toHaveBeenCalledWith(
      "This chat can't move to that computer right now.",
    );
    expect(harness.openTile).not.toHaveBeenCalled();
    expect(getChatLiveMove(args.epicId, args.chatId)).toBeNull();
  });

  const destination = {
    hostId: PERSONAL_HOST_ID,
    epicId: args.epicId,
    chatId: args.chatId,
  };

  it("holds the destination from the press, and once accepted names it in the cached chat list", async () => {
    const reply = Promise.withResolvers<ChatContinueHereResponse>();
    harness.client.mockReturnValue(
      Object.assign({} as HostClient<HostRpcRegistry>, {
        request: () => reply.promise,
      }),
    );
    const listKey = cloudChatListQueryKey({
      hostId: SOURCE_HOST_ID,
      viewerUserId: VIEWER_ID,
      taskId: args.epicId,
    });
    queryClient.setQueryData(listKey, {
      chats: [
        {
          identity: {
            taskId: args.epicId,
            chatId: args.chatId,
            ownerUserId: VIEWER_ID,
          },
          ownerHostId: SOURCE_HOST_ID,
        },
      ],
    });
    const { result } = renderHook(() => useLiveChatContinueHere(args), {
      wrapper,
    });

    act(() => result.current.continueHere());

    expect(getChatLiveMove(args.epicId, args.chatId)).toMatchObject({
      phase: "moving",
      sourceHostId: SOURCE_HOST_ID,
      targetHostId: PERSONAL_HOST_ID,
      targetLabel: "This Mac",
    });
    expect(isChatContinuingOnItsHost(destination)).toBe(true);

    reply.resolve({
      kind: "accepted",
      operationId: OPERATION_ID,
      ownerHostId: PERSONAL_HOST_ID,
    });
    await waitFor(() => expect(harness.openTile).toHaveBeenCalledTimes(1));

    // Still moving: the destination tile ends it once its session is live.
    expect(getChatLiveMove(args.epicId, args.chatId)?.phase).toBe("moving");
    expect(queryClient.getQueryData(listKey)).toMatchObject({
      chats: [{ ownerHostId: PERSONAL_HOST_ID }],
    });
  });

  it("ends a stale refusal on the destination as pressed, and on the owner the answer names", async () => {
    const onDestination = {
      epicId: args.epicId,
      chatId: args.chatId,
      hostId: PERSONAL_HOST_ID,
    };
    const onNamedOwner = { ...onDestination, hostId: MOVED_TO_HOST_ID };
    cacheChatSession(onDestination, "CHAT_NOT_VISIBLE");
    cacheChatSession(onNamedOwner, "CHAT_NOT_VISIBLE");
    const reply = Promise.withResolvers<ChatContinueHereResponse>();
    harness.client.mockReturnValue(
      Object.assign({} as HostClient<HostRpcRegistry>, {
        request: () => reply.promise,
      }),
    );
    const { result } = renderHook(() => useLiveChatContinueHere(args), {
      wrapper,
    });

    act(() => result.current.continueHere());

    expect(holdsCachedChatSession(onDestination)).toBe(false);
    expect(holdsCachedChatSession(onNamedOwner)).toBe(true);
    reply.resolve({
      kind: "ready",
      operationId: OPERATION_ID,
      ownerHostId: MOVED_TO_HOST_ID,
    });
    await waitFor(() => {
      expect(holdsCachedChatSession(onNamedOwner)).toBe(false);
    });
  });

  // The banner adds its own headline, so a generic failure carries no detail.
  it.each([
    { code: "RPC_ERROR", shown: null },
    { code: "TASK_UPDATING", shown: TASK_UPDATING_MESSAGE },
    {
      code: "CHAT_STORE_FEATURE_UNAVAILABLE",
      shown: "This computer can't take this agent yet.",
    },
  ] as const)(
    "releases the destination on $code, keeping a failure whose retry presses again",
    async ({ code, shown }) => {
      const request = vi
        .fn<() => Promise<ChatContinueHereResponse>>()
        .mockRejectedValueOnce(
          new HostRpcError({
            code,
            message: "refused",
            requestId: "req-1",
            method: "chat.continueHere",
            fatalDetails: null,
          }),
        )
        .mockResolvedValue({
          kind: "accepted",
          operationId: OPERATION_ID,
          ownerHostId: PERSONAL_HOST_ID,
        });
      harness.client.mockReturnValue(
        Object.assign({} as HostClient<HostRpcRegistry>, { request }),
      );
      const { result } = renderHook(() => useLiveChatContinueHere(args), {
        wrapper,
      });

      act(() => result.current.continueHere());
      await waitFor(() => {
        expect(getChatLiveMove(args.epicId, args.chatId)?.phase).toBe("failed");
      });
      expect(getChatLiveMove(args.epicId, args.chatId)?.errorMessage).toBe(
        shown,
      );
      expect(isChatContinuingOnItsHost(destination)).toBe(false);

      act(() => getChatLiveMove(args.epicId, args.chatId)?.retry?.());

      await waitFor(() => expect(harness.openTile).toHaveBeenCalledTimes(1));
      expect(request).toHaveBeenCalledTimes(2);
      expect(getChatLiveMove(args.epicId, args.chatId)?.phase).toBe("moving");
      expect(isChatContinuingOnItsHost(destination)).toBe(true);
    },
  );

  it("waits for the registry to identify the local computer's owner", () => {
    harness.directory = [source, { ...target, owner: null }];
    const { result, rerender } = renderHook(
      () => useLiveChatContinueHere(args),
      { wrapper },
    );
    expect(result.current.targetHostId).toBeNull();
    harness.directory = [source, target];
    rerender();
    expect(result.current.targetHostId).toBe(PERSONAL_HOST_ID);
  });

  it("rejects unrelated and incompatible computers", () => {
    harness.directory = [
      source,
      { ...target, owner: { kind: "user", id: "another" } },
    ];
    const { result, rerender } = renderHook(
      () => useLiveChatContinueHere(args),
      { wrapper },
    );
    expect(result.current.targetHostId).toBeNull();
    recordNegotiatedHostMethods(PERSONAL_HOST_ID, ["host.status"]);
    harness.directory = [source, target];
    rerender();
    expect(result.current.targetHostId).toBeNull();
    act(() =>
      recordNegotiatedHostMethods(PERSONAL_HOST_ID, ["chat.continueHere"]),
    );
    expect(result.current.targetHostId).toBe(PERSONAL_HOST_ID);
  });
});

describe("useChatContinueHere target", () => {
  it("targets the person's awake sandbox of the chat's team, whatever the app-wide host is", () => {
    const { result } = renderContinue();

    expect(result.current.eligible).toBe(true);
    expect(result.current.targetLabel).toBe(`label-${TARGET_HOST_ID}`);
  });

  it("sends the continue on the target sandbox's client, not the app-wide host's", async () => {
    await pressContinue({
      kind: "refused",
      reason: "never-published",
      ownerHostId: null,
    });

    expect(harness.clientHostIds.at(-1)).toBe(TARGET_HOST_ID);
  });

  it("is not eligible when the only sandbox belongs to another team", () => {
    harness.directory = [teamSandbox(TARGET_HOST_ID, "team-other", "awake")];

    const { result } = renderContinue();

    expect(result.current.eligible).toBe(false);
    expect(result.current.targetLabel).toBeNull();
  });

  it("is not eligible when the team's sandbox is not awake", () => {
    harness.directory = [teamSandbox(TARGET_HOST_ID, TEAM_ID, "suspended")];

    const { result } = renderContinue();

    expect(result.current.eligible).toBe(false);
  });

  it("is not eligible when the sandbox's negotiated methods lack chat.continueHere", () => {
    recordNegotiatedHostMethods(TARGET_HOST_ID, ["host.status"]);

    const { result } = renderContinue();

    expect(result.current.eligible).toBe(false);
  });

  it("stays eligible when the sandbox's negotiated methods include chat.continueHere", () => {
    recordNegotiatedHostMethods(TARGET_HOST_ID, [
      "host.status",
      "chat.continueHere",
    ]);

    const { result } = renderContinue();

    expect(result.current.eligible).toBe(true);
  });

  it("targets the first awake team sandbox in directory order", () => {
    harness.directory = [
      awakeTeamSandbox("sandbox-first"),
      awakeTeamSandbox("sandbox-second"),
    ];

    const { result } = renderContinue();

    expect(result.current.eligible).toBe(true);
    expect(result.current.targetLabel).toBe("label-sandbox-first");
  });

  it("is not eligible when the chat's owner is not one of the person's team environments", () => {
    harness.environments = harness.environments.filter(
      (environment) => environment.environmentId !== ENVIRONMENT_ID,
    );

    const { result } = renderContinue();

    expect(result.current.eligible).toBe(false);
  });

  it("is not eligible while the chat's own host is still live", () => {
    harness.directory = [
      awakeTeamSandbox(TARGET_HOST_ID),
      teamSandbox(SOURCE_HOST_ID, TEAM_ID, "awake"),
    ];

    const { result } = renderContinue();

    expect(result.current.eligible).toBe(false);
  });
});

describe("useChatContinueHere answers", () => {
  it("continues the same chat from the pool to its ready team owner without transferring a draft", async () => {
    mountTestSelectionAuthority({
      hosts: [
        {
          hostId: SOURCE_HOST_ID,
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
        {
          hostId: TARGET_HOST_ID,
          kind: "remote",
          teamOwned: true,
          route: "relay" as const,
        },
      ],
      readyComputers: [TARGET_HOST_ID],
    });
    await pressContinue({
      kind: "accepted",
      operationId: OPERATION_ID,
      ownerHostId: TARGET_HOST_ID,
    });

    expect(harness.clientHostIds.at(-1)).toBe(TARGET_HOST_ID);
    expect(harness.openTile).toHaveBeenCalledTimes(1);
    const [intent] = harness.openTile.mock.calls[0];
    expect(intent.node).toMatchObject({
      id: "chat-1",
      type: "chat",
      hostId: TARGET_HOST_ID,
    });
    expect(intent).not.toHaveProperty("draft");
    expect(harness.fallback).not.toHaveBeenCalled();
    expect(harness.toast).not.toHaveBeenCalled();
  });

  it("toasts and opens no tab when the removed sandbox never published the chat", async () => {
    await pressContinue({
      kind: "refused",
      reason: "never-published",
      ownerHostId: null,
    });

    expect(harness.toast).toHaveBeenCalledWith(
      "This agent has nothing saved to continue from.",
    );
    expect(harness.openTile).not.toHaveBeenCalled();
    expect(harness.fallback).not.toHaveBeenCalled();
  });

  it("opens a tab on the owner host the answer names when another press already moved the chat", async () => {
    await pressContinue({
      kind: "refused",
      reason: "already-moved",
      ownerHostId: MOVED_TO_HOST_ID,
    });

    expect(harness.toast).not.toHaveBeenCalled();
    expect(harness.openTile).toHaveBeenCalledTimes(1);
    const [intent] = harness.openTile.mock.calls[0];
    expect(intent.node).toMatchObject({
      id: "chat-1",
      type: "chat",
      hostId: MOVED_TO_HOST_ID,
    });
  });

  it("falls back to the dead tile's Clone when the chat belongs to another environment", async () => {
    await pressContinue({
      kind: "refused",
      reason: "other-environment",
      ownerHostId: null,
    });

    expect(harness.fallback).toHaveBeenCalledTimes(1);
    expect(harness.openTile).not.toHaveBeenCalled();
  });

  it("toasts and opens no tab when the chat's sandbox still exists", async () => {
    await pressContinue({
      kind: "refused",
      reason: "source-live",
      ownerHostId: null,
    });

    expect(harness.toast).toHaveBeenCalledWith(
      "This agent's sandbox still exists. Resume it instead.",
    );
    expect(harness.openTile).not.toHaveBeenCalled();
  });
});

describe("useChatContinueHere list refresh", () => {
  const TASK_HOSTS_METHOD = "epic.listTaskHosts" as const;

  function cloudChatsKey(taskId: string): readonly unknown[] {
    return cloudChatListQueryKey({
      hostId: PERSONAL_HOST_ID,
      viewerUserId: VIEWER_ID,
      taskId,
    });
  }

  function taskHostsKey(taskId: string): readonly unknown[] {
    return [
      ...hostQueryKeys.method<HostRpcRegistry, typeof TASK_HOSTS_METHOD>(
        PERSONAL_HOST_ID,
        TASK_HOSTS_METHOD,
        { taskId },
      ),
      VIEWER_ID,
    ];
  }

  function seedLists(): void {
    for (const taskId of ["epic-1", "epic-2"]) {
      queryClient.setQueryData(cloudChatsKey(taskId), { chats: [] });
      queryClient.setQueryData(taskHostsKey(taskId), { hosts: [] });
    }
  }

  function invalidated(key: readonly unknown[]): boolean | undefined {
    return queryClient.getQueryState(key)?.isInvalidated;
  }

  it("refreshes this task's chat list and host list once the chat is accepted elsewhere, and no other task's", async () => {
    seedLists();
    expect(
      hostQueryKeys.matchesMethodOnAnyHost(
        cloudChatsKey("epic-1"),
        "epic.listCloudChats",
      ),
    ).toBe(true);

    await pressContinue({
      kind: "accepted",
      operationId: OPERATION_ID,
      ownerHostId: TARGET_HOST_ID,
    });

    expect(invalidated(cloudChatsKey("epic-1"))).toBe(true);
    expect(invalidated(taskHostsKey("epic-1"))).toBe(true);
    expect(invalidated(cloudChatsKey("epic-2"))).toBe(false);
    expect(invalidated(taskHostsKey("epic-2"))).toBe(false);
  });

  function cloudChatOwnedBy(ownerHostId: string): CloudChatSummary {
    return {
      identity: {
        taskId: "epic-1",
        chatId: "chat-1",
        ownerUserId: ENVIRONMENT_ID,
      },
      ownerHostId,
      createdAt: 1,
      visibility: "task",
      title: null,
      isTitleEditedByUser: false,
      parentChatId: null,
      isArchived: false,
      runSettingsSummary: null,
      metadataUpdatedAt: 1,
      headSha256: null,
      publishedAt: null,
      throughRecordSeq: null,
      isOwnedByViewer: true,
    };
  }

  it("ends with the target as the chat's owner when the first list read, still pending, answers with the source host after the move", async () => {
    let releaseFirstRead: (
      answer: ListCloudChatsResponseV13,
    ) => void = () => {};
    const firstRead = new Promise<ListCloudChatsResponseV13>((resolve) => {
      releaseFirstRead = resolve;
    });
    let reads = 0;
    const observer = new QueryObserver<ListCloudChatsResponseV13>(queryClient, {
      queryKey: cloudChatsKey("epic-1"),
      queryFn: () => {
        reads += 1;
        return reads === 1
          ? firstRead
          : Promise.resolve({ chats: [cloudChatOwnedBy(TARGET_HOST_ID)] });
      },
      staleTime: Infinity,
    });
    const unsubscribe = observer.subscribe(() => {});
    expect(reads).toBe(1);

    await pressContinue({
      kind: "accepted",
      operationId: OPERATION_ID,
      ownerHostId: TARGET_HOST_ID,
    });
    releaseFirstRead({ chats: [cloudChatOwnedBy(SOURCE_HOST_ID)] });

    await waitFor(() => {
      expect(
        observer.getCurrentResult().data?.chats.map((chat) => chat.ownerHostId),
      ).toEqual([TARGET_HOST_ID]);
    });
    expect(reads).toBe(2);
    unsubscribe();
  });

  it("refreshes the same lists when the chat is already moved", async () => {
    seedLists();

    await pressContinue({
      kind: "refused",
      reason: "already-moved",
      ownerHostId: MOVED_TO_HOST_ID,
    });

    expect(invalidated(cloudChatsKey("epic-1"))).toBe(true);
    expect(invalidated(taskHostsKey("epic-1"))).toBe(true);
    expect(invalidated(cloudChatsKey("epic-2"))).toBe(false);
  });

  it("leaves the lists alone when the continue is refused without moving the chat", async () => {
    seedLists();

    await pressContinue({
      kind: "refused",
      reason: "never-published",
      ownerHostId: null,
    });

    expect(invalidated(cloudChatsKey("epic-1"))).toBe(false);
    expect(invalidated(taskHostsKey("epic-1"))).toBe(false);
  });
});

describe("useChatContinueHere errors", () => {
  function rpcError(
    code:
      | "E_HOST_UNSUPPORTED"
      | "RPC_ERROR"
      | "CHAT_STORE_FEATURE_UNAVAILABLE"
      | "TASK_UPDATING",
  ): HostRpcError {
    return new HostRpcError({
      code,
      message: "refused",
      requestId: "req-1",
      method: "chat.continueHere",
      fatalDetails: null,
    });
  }

  it("falls back to Clone, with no error toast, when the target host does not serve the method", async () => {
    await press(clientFailing(rpcError("E_HOST_UNSUPPORTED")));

    expect(harness.fallback).toHaveBeenCalledTimes(1);
    expect(harness.toastFromHostError).not.toHaveBeenCalled();
    expect(harness.openTile).not.toHaveBeenCalled();
  });

  it("says in one sentence the agent can't continue here yet, and opens nothing, when the target's store cannot keep the chat", async () => {
    await press(clientFailing(rpcError("CHAT_STORE_FEATURE_UNAVAILABLE")));

    expect(harness.toast).toHaveBeenCalledWith(
      "This agent can't continue here yet.",
    );
    expect(harness.toastFromHostError).not.toHaveBeenCalled();
    expect(harness.fallback).not.toHaveBeenCalled();
    expect(harness.openTile).not.toHaveBeenCalled();
  });

  it("says the task's chats are still being updated, and opens nothing, when the target refuses with TASK_UPDATING", async () => {
    await press(clientFailing(rpcError("TASK_UPDATING")));

    expect(harness.toast).toHaveBeenCalledWith(
      "This task's chats are still being updated. Try again shortly.",
    );
    expect(harness.toastFromHostError).not.toHaveBeenCalled();
    expect(harness.fallback).not.toHaveBeenCalled();
    expect(harness.openTile).not.toHaveBeenCalled();
  });

  it("says in one sentence the agent can't continue here yet, hides the KIND_UNSTATED prefix, and opens nothing, when the chat states no kind", async () => {
    await press(
      clientFailing(
        new HostRpcError({
          code: "RPC_ERROR",
          message:
            "KIND_UNSTATED: this chat can't be moved to another computer. Nothing was changed.",
          requestId: "req-1",
          method: "chat.continueHere",
          fatalDetails: null,
        }),
      ),
    );

    expect(harness.toast).toHaveBeenCalledWith(
      "This agent can't continue here yet.",
    );
    expect(harness.toastFromHostError).not.toHaveBeenCalled();
    expect(harness.fallback).not.toHaveBeenCalled();
    expect(harness.openTile).not.toHaveBeenCalled();
  });

  it("toasts any other error and does not fall back", async () => {
    await press(clientFailing(rpcError("RPC_ERROR")));

    expect(harness.toastFromHostError).toHaveBeenCalledTimes(1);
    expect(harness.fallback).not.toHaveBeenCalled();
  });
});

describe("useChatContinueHere names the chat by its kind", () => {
  const handles: OpenedStoreForTest[] = [];

  afterEach(() => {
    for (const handle of handles.splice(0)) handle.dispose();
  });

  function row(id: string, overrides: Partial<ChatProjection>): ChatProjection {
    return {
      id,
      title: "",
      parentId: null,
      createdAt: 0,
      updatedAt: 0,
      userId: null,
      ownedByViewer: true,
      hostId: SOURCE_HOST_ID,
      isTitleEditedByUser: false,
      docResident: false,
      pendingMove: false,
      archivedAt: null,
      settings: null,
      ...overrides,
    };
  }

  /** A task whose chat-1 is read as `overrides` say, or a task with no chat-1. */
  function taskHolding(
    overrides: Partial<ChatProjection> | null,
  ): OpenedStoreForTest {
    const handle = openStoreForTest({
      epicId: "epic-1",
      userId: null,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    handles.push(handle);
    const rows =
      overrides === null ? [] : [row("chat-1", overrides), row("parent", {})];
    handle.store.setState({
      chats: {
        allIds: rows.map((chat) => chat.id),
        byId: Object.fromEntries(rows.map((chat) => [chat.id, chat])),
      },
    });
    return handle;
  }

  async function pressIn(
    task: OpenedStoreForTest,
    client: HostClient<HostRpcRegistry>,
  ): Promise<void> {
    harness.client.mockReturnValue(client);
    const { result } = renderHook(
      () =>
        useChatContinueHere({
          epicId: "epic-1",
          chatId: "chat-1",
          sourceHostId: SOURCE_HOST_ID,
          ownerUserId: ENVIRONMENT_ID,
          name: "Agent",
          fallback: harness.fallback,
        }),
      {
        wrapper: ({ children }: { readonly children: ReactNode }) => (
          <EpicSessionContext.Provider value={task}>
            {wrapper({ children })}
          </EpicSessionContext.Provider>
        ),
      },
    );
    act(() => {
      result.current.continueHere();
    });
    await waitFor(() => {
      expect(result.current.continuing).toBe(false);
    });
  }

  function storeRefusal(): HostClient<HostRpcRegistry> {
    return clientFailing(
      new HostRpcError({
        code: "CHAT_STORE_FEATURE_UNAVAILABLE",
        message: "refused",
        requestId: "req-1",
        method: "chat.continueHere",
        fatalDetails: null,
      }),
    );
  }

  function kindUnstatedRefusal(): HostClient<HostRpcRegistry> {
    return clientFailing(
      new HostRpcError({
        code: "RPC_ERROR",
        message:
          "KIND_UNSTATED: this chat can't be moved to another computer. Nothing was changed.",
        requestId: "req-1",
        method: "chat.continueHere",
        fatalDetails: null,
      }),
    );
  }

  function otherFailure(): HostClient<HostRpcRegistry> {
    return clientFailing(
      new HostRpcError({
        code: "RPC_ERROR",
        message: "refused",
        requestId: "req-1",
        method: "chat.continueHere",
        fatalDetails: null,
      }),
    );
  }

  const KINDS = [
    ["bot", {}, "bot"],
    ["thread", { chatKind: "thread" }, "thread"],
    ["agent", { parentId: "parent", parentKind: "chat" }, "worker"],
  ] as const;

  it.each(KINDS)(
    "says %s in every sentence about a %s",
    async (_kind, overrides, noun) => {
      const task = taskHolding(overrides);

      await pressIn(task, storeRefusal());
      expect(harness.toast).toHaveBeenLastCalledWith(
        `This ${noun} can't continue here yet.`,
      );

      await pressIn(task, kindUnstatedRefusal());
      expect(harness.toast).toHaveBeenLastCalledWith(
        `This ${noun} can't continue here yet.`,
      );

      await pressIn(task, otherFailure());
      expect(harness.toastFromHostError).toHaveBeenLastCalledWith(
        expect.anything(),
        `Couldn't continue this ${noun} here.`,
      );

      await pressIn(
        task,
        clientAnswering({
          kind: "refused",
          reason: "source-live",
          ownerHostId: null,
        }),
      );
      expect(harness.toast).toHaveBeenLastCalledWith(
        `This ${noun}'s sandbox still exists. Resume it instead.`,
      );

      await pressIn(
        task,
        clientAnswering({
          kind: "refused",
          reason: "never-published",
          ownerHostId: null,
        }),
      );
      expect(harness.toast).toHaveBeenLastCalledWith(
        `This ${noun} has nothing saved to continue from.`,
      );
    },
  );

  it("says agent for a chat the task holds no row for", async () => {
    await pressIn(taskHolding(null), storeRefusal());
    expect(harness.toast).toHaveBeenLastCalledWith(
      "This agent can't continue here yet.",
    );
    await pressIn(taskHolding(null), otherFailure());
    expect(harness.toastFromHostError).toHaveBeenLastCalledWith(
      expect.anything(),
      "Couldn't continue this agent here.",
    );
  });
});

describe("in-place tab replacement", () => {
  function openEpicWithChat(id: string, hostId: string, tabId: string): string {
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(tabId, {
      id,
      instanceId: `${id}-${hostId}`,
      type: "chat",
      name: id,
      hostId,
    });
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("expected canvas");
    const match = Object.values(canvas.tilesByInstanceId).find(
      (tile) =>
        tile?.type === "chat" && tile.id === id && tile.hostId === hostId,
    );
    if (match === undefined) throw new Error(`expected tile ${id}@${hostId}`);
    return match.instanceId;
  }

  it("replaces an active moved chat tab at its pane index with a fresh instance without recording a closed tile", async () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
    const beforeId = openEpicWithChat("chat-before", SOURCE_HOST_ID, tabId);
    const sourceId = openEpicWithChat("chat-1", SOURCE_HOST_ID, tabId);
    const afterId = openEpicWithChat("chat-after", SOURCE_HOST_ID, tabId);
    // Re-opening dedupes and makes chat-1 the active middle tab.
    useEpicCanvasStore.getState().openTileInTab(tabId, {
      id: "chat-1",
      instanceId: "focus-chat-1",
      type: "chat",
      name: "Agent",
      hostId: SOURCE_HOST_ID,
    });

    await pressContinue({
      kind: "accepted",
      operationId: OPERATION_ID,
      ownerHostId: TARGET_HOST_ID,
    });

    expect(harness.openTile).not.toHaveBeenCalled();
    const state = useEpicCanvasStore.getState();
    const canvas = state.canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("expected canvas");
    const [pane] = collectPanes(canvas.root);
    expect(pane.tabInstanceIds).toHaveLength(3);
    const [first, middle, last] = pane.tabInstanceIds;
    expect(first).toBe(beforeId);
    expect(last).toBe(afterId);
    expect(middle).not.toBe(sourceId);
    expect(pane.activeTabId).toBe(middle);
    expect(canvas.tilesByInstanceId[sourceId]).toBeUndefined();
    expect(canvas.tilesByInstanceId[middle]).toMatchObject({
      id: "chat-1",
      type: "chat",
      hostId: TARGET_HOST_ID,
      name: "Agent",
    });
    expect(state.closedTilePayloadsByTabId[tabId]).toBeUndefined();
  });

  it("replaces an inactive tab on live move without stealing focus from the active tab", async () => {
    const owner = { kind: "user", id: VIEWER_ID } as const;
    harness.directory = [
      { ...remoteEntry(SOURCE_HOST_ID, null), owner },
      { ...localEntry, hostId: PERSONAL_HOST_ID, label: "This Mac", owner },
    ];
    recordNegotiatedHostMethods(SOURCE_HOST_ID, ["chat.give"]);
    recordNegotiatedHostMethods(PERSONAL_HOST_ID, ["chat.continueHere"]);
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
    const sourceId = openEpicWithChat("chat-1", SOURCE_HOST_ID, tabId);
    const otherId = openEpicWithChat("chat-other", SOURCE_HOST_ID, tabId);

    harness.client.mockReturnValue(
      clientAnswering({
        kind: "ready",
        operationId: OPERATION_ID,
        ownerHostId: PERSONAL_HOST_ID,
      }),
    );
    const { result } = renderHook(
      () =>
        useLiveChatContinueHere({
          epicId: "epic-1",
          chatId: "chat-1",
          sourceHostId: SOURCE_HOST_ID,
          targetHostId: PERSONAL_HOST_ID,
          name: "Agent",
          onClose: vi.fn(),
        }),
      { wrapper },
    );
    act(() => result.current.continueHere());
    await waitFor(() => expect(result.current.continuing).toBe(false));

    expect(harness.openTile).not.toHaveBeenCalled();
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("expected canvas");
    const [pane] = collectPanes(canvas.root);
    expect(pane.tabInstanceIds).toHaveLength(2);
    expect(pane.tabInstanceIds[0]).not.toBe(sourceId);
    expect(pane.tabInstanceIds[1]).toBe(otherId);
    expect(pane.activeTabId).toBe(otherId);
    expect(canvas.tilesByInstanceId[pane.tabInstanceIds[0]]).toMatchObject({
      id: "chat-1",
      hostId: PERSONAL_HOST_ID,
    });
  });

  it("closes the old tab and keeps the existing destination tab when already open", async () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
    const sourceId = openEpicWithChat("chat-1", SOURCE_HOST_ID, tabId);
    const initialCanvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    const [initialPane] = collectPanes(initialCanvas?.root ?? null);
    useEpicCanvasStore
      .getState()
      .splitPaneWithNode(tabId, initialPane.id, "right", {
        id: "chat-1",
        instanceId: "dest-chat-1",
        type: "chat",
        name: "Agent",
        hostId: TARGET_HOST_ID,
      });
    const beforeCanvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (beforeCanvas === undefined) throw new Error("expected canvas");
    const destTile = Object.values(beforeCanvas.tilesByInstanceId).find(
      (tile) => tile?.hostId === TARGET_HOST_ID,
    );
    if (destTile === undefined) throw new Error("expected destination tile");

    await pressContinue({
      kind: "accepted",
      operationId: OPERATION_ID,
      ownerHostId: TARGET_HOST_ID,
    });

    expect(harness.openTile).not.toHaveBeenCalled();
    const afterCanvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (afterCanvas === undefined) throw new Error("expected canvas");
    const panes = collectPanes(afterCanvas.root);
    expect(panes).toHaveLength(1);
    expect(panes[0].tabInstanceIds).toEqual([destTile.instanceId]);
    expect(afterCanvas.tilesByInstanceId[sourceId]).toBeUndefined();
  });

  it("leaves a terminal tile with the same id untouched and falls back to openTile", async () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
    useEpicCanvasStore.getState().openTileInTab(tabId, {
      id: "chat-1",
      instanceId: "term-1",
      type: "terminal",
      name: "Agent",
      hostId: SOURCE_HOST_ID,
      titleSource: "manual",
      cwd: "/tmp",
    });

    await pressContinue({
      kind: "accepted",
      operationId: OPERATION_ID,
      ownerHostId: TARGET_HOST_ID,
    });

    expect(harness.openTile).toHaveBeenCalledTimes(1);
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("expected canvas");
    const [pane] = collectPanes(canvas.root);
    expect(canvas.tilesByInstanceId[pane.tabInstanceIds[0]]).toMatchObject({
      id: "chat-1",
      type: "terminal",
      hostId: SOURCE_HOST_ID,
    });
  });

  it("keeps the existing instance when the answer reports the chat is still on sourceHostId", async () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
    const sourceId = openEpicWithChat("chat-1", SOURCE_HOST_ID, tabId);

    await pressContinue({
      kind: "refused",
      reason: "already-moved",
      ownerHostId: SOURCE_HOST_ID,
    });

    expect(harness.openTile).toHaveBeenCalledTimes(1);
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("expected canvas");
    const [pane] = collectPanes(canvas.root);
    expect(pane.tabInstanceIds).toEqual([sourceId]);
  });
});
