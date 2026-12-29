import { model } from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import {
  useChatTimelineRowSharedStore,
  useChatTimelineRowShare,
} from "../chat-timeline-row-share";
import { WithTestQueryClient } from "@/__tests__/with-test-query-client";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import type { CreateChatRequestV18 } from "@traycer/protocol/host/epic/unary-schemas";
import type { ComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import type {
  ProviderCliState,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import {
  pinProfile,
  providerState,
} from "@/components/providers/__tests__/profile-pin-fixtures";
import type { RemovedProviderProfile } from "@/components/providers/provider-profile-model";

const dialogMocks = vi.hoisted(() => ({
  createRequests: [] as CreateChatRequestV18[],
  listVersion: 0,
  listeners: new Set<() => void>(),
  providersByClient: new Map<unknown, ProviderCliState[]>(),
  removedByClient: new Map<unknown, RemovedProviderProfile[]>(),
  clientsByHostId: new Map<string, unknown>(),
  profiles: [] as ProviderProfile[],
}));

vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const options = hostOptionsFixture({ hosts: [] });
  return { useHostOptions: () => options };
});
vi.mock("@/hooks/sandboxes/use-sandbox-traycer-models-query", () => ({
  useSandboxTraycerModels: () => ({ data: undefined }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) => {
    if (hostId === null) return null;
    return dialogMocks.clientsByHostId.get(hostId) ?? null;
  },
}));
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return { ...actual, useHostClient: () => TAB_HOST_CLIENT };
});
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({
    data: ["tab-host-id", "other-host-id"].map((hostId) => ({
      hostId,
      label: hostId,
      kind: "local",
      websocketUrl: `ws://127.0.0.1:0/${hostId}`,
      version: "0.0.0-mock",
      transportDialability: "dialable",
    })),
  }),
}));
vi.mock("@/hooks/chats/use-clone-source-owner", () => ({
  useCloneSourceOwnerUserId: () => null,
}));
vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => "tab-host-id",
}));
vi.mock("@/hooks/epic/use-epic-attach-environment-mutation", () => ({
  isAttachEnvironmentUnsupported: () => false,
  pressedSignInCurrent: () => true,
  toastAttachEnvironmentNeedsOwnHost: () => undefined,
  useEpicAttachEnvironment: () => ({
    isPending: false,
    mutate: (_input: unknown, options: { readonly onSuccess: () => void }) => {
      options.onSuccess();
    },
  }),
}));
// Reads the answer through `useSyncExternalStore`, so `deliverLists` re-renders
// every reader of the providers list, the way a query answer does.
vi.mock("@/hooks/host/use-host-query", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/host/use-host-query")>();
  const { useSyncExternalStore } = await import("react");
  return {
    ...actual,
    useHostQuery: (args: {
      readonly client: unknown;
      readonly options: { readonly enabled: boolean } | null | undefined;
    }) => {
      useSyncExternalStore(
        (listener) => {
          dialogMocks.listeners.add(listener);
          return () => dialogMocks.listeners.delete(listener);
        },
        () => dialogMocks.listVersion,
      );
      const enabled =
        args.options !== null &&
        args.options !== undefined &&
        args.options.enabled;
      if (!enabled) return { data: undefined };
      const providers = dialogMocks.providersByClient.get(args.client);
      if (providers === undefined) return { data: undefined };
      return {
        data: {
          providers,
          native: null,
          removedProfiles: dialogMocks.removedByClient.get(args.client) ?? [],
        },
      };
    },
  };
});
// The real picker's same-provider account row commits through
// `commitProfileSelection`; model rows through `commitSelection` with the
// committed account.
vi.mock("@/components/home/pickers/harness-model-picker", async () => {
  const { commitSelection, commitProfileSelection } =
    await import("@/stores/composer/commit-selection");
  const { ProfileDropdown } =
    await import("@/components/providers/profile-dropdown");
  const { resolveProfilePin } =
    await import("@/components/providers/provider-profile-model");
  const { useStore } = await import("zustand");
  return {
    HarnessModelPicker: (props: { readonly store: ComposerToolbarStore }) => {
      const committed = useStore(props.store, (s) => s.selection.profileId);
      return (
        <>
          <ProfileDropdown
            providerLabel="Claude"
            profiles={dialogMocks.profiles}
            pin={resolveProfilePin(dialogMocks.profiles, [], committed)}
            unresolvedTriggerProfile={null}
            onSelectProfile={(profileId) => {
              commitProfileSelection(props.store, profileId);
            }}
            onCreateProfile={null}
            createProfileDisabled={false}
            createProfileDisabledReason={undefined}
            shortcutHintForIndex={() => null}
            profileEnablementPending={null}
            contentContainer={null}
            onCloseAutoFocus={null}
            usagePresentation={null}
            eligibilityControls={null}
            admissionByProfileId={null}
            showTerminalBadge
            terminalComputerName={null}
            offersSignIns
          />
          <output aria-label="Committed account">{committed ?? "none"}</output>
          <button
            type="button"
            aria-label="Pick another model"
            onClick={() => {
              commitSelection(
                props.store,
                "claude",
                "claude-sonnet-4-5",
                props.store.getState().selection.profileId,
              );
            }}
          >
            Pick another model
          </button>
        </>
      );
    },
  };
});
vi.mock("@/components/home/pickers/agent-mode-toggle", () => ({
  AgentModeToggle: () => (
    <button type="button" aria-label="Agent mode">
      Regular
    </button>
  ),
}));
vi.mock(
  "@/components/home/host-workspace-selector/host-workspace-selector",
  () => ({
    ActiveHostWorkspaceControls: (props: {
      readonly hostScope: { readonly onSelect: (hostId: string) => void };
    }) => (
      <button
        type="button"
        aria-label="Select other host"
        onClick={() => props.hostScope.onSelect("other-host-id")}
      >
        Select other host
      </button>
    ),
  }),
);
vi.mock("@/hooks/harnesses/use-gui-harness-catalog", () => ({
  useGuiHarnessesQueryForClient: () => ({
    data: {
      harnesses: [
        {
          id: "claude",
          label: "Claude Code",
          available: true,
          error: null,
          modes: ["gui", "tui"],
          requiresApiKey: false,
          supportedPermissionModes: ["supervised"],
        },
      ],
    },
    isPending: false,
  }),
  useGuiHarnessModelsQueryForClient: () => ({
    data: {
      models: [
        ["claude-opus-4-7", "Claude Opus"],
        ["claude-sonnet-4-5", "Claude Sonnet"],
      ].map(([slug, label]) => ({
        harnessId: "claude",
        slug,
        label,
        description: null,
        contextWindow: null,
        maxOutputTokens: null,
        defaultReasoningEffort: null,
        supportedReasoningEfforts: [],
        defaultServiceTier: null,
        supportedServiceTiers: [],
        metadata: {},
      })),
    },
    isPending: false,
  }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({
    data: { providers: [] },
    isFetching: false,
    isError: false,
  }),
}));
vi.mock("@/hooks/sandboxes/use-staged-send-sign-in-check", () => ({
  useStagedSendSignInCheck: () => ({
    check: () => null,
    beforeSend: () => Promise.resolve(null),
  }),
}));

import { ChatForkDialog, type ChatForkDialogTarget } from "../chat-fork-dialog";

function buildHostClient(hostId: string): HostClient<HostRpcRegistry> {
  const entry = {
    hostId,
    label: hostId,
    kind: "local" as const,
    websocketUrl: `ws://127.0.0.1:0/${hostId}`,
    version: "0.0.0-mock",
    transportDialability: "dialable" as const,
  };
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (id) => (id === entry.hostId ? entry : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `req-${hostId}`,
      handlers: {
        "epic.createChat": (params) => {
          dialogMocks.createRequests.push(params);
          return { chatId: params.chatId };
        },
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "token-fork-test",
      user: createAuthenticatedUserFixture(undefined),
    }),
  );
  return spine.createRequester(entry);
}

const TAB_HOST_CLIENT = buildHostClient("tab-host-id");
const OTHER_HOST_CLIENT = buildHostClient("other-host-id");

function managed(input: {
  readonly profileId: string;
  readonly label: string;
  readonly aliases: readonly string[];
}): ProviderProfile {
  return pinProfile({
    profileId: input.profileId,
    label: input.label,
    kind: "managed",
    enabled: true,
    authStatus: "authenticated",
    aliases: input.aliases,
    personNotice: null,
    terminalOnThisComputer: false,
    otherNames: [],
  });
}

function forkTarget(
  profileId: string | null,
  initialHostId: string | null,
): ChatForkDialogTarget {
  return {
    sourceChatId: "source-chat",
    sourceChatTitle: "Source chat",
    assistantMessageId: "assistant-message-1",
    parentId: null,
    settingsSeed: {
      ultracode: false,
      harnessId: "claude",
      model: "claude-opus-4-7",
      permissionMode: "supervised",
      reasoningEffort: "high",
      serviceTier: null,
      agentMode: "regular",
      profileId,
    },
    workspaceSeed: {
      workspace: { folders: [], folderInfoByPath: {}, primaryPath: null },
      intent: null,
    },
    initialHostId,
    onlyHostIds: null,
    stagedSandbox: null,
    carriesComposerDraft: false,
  };
}

/** Delivers an answer for a host's providers list and re-renders its readers. */
async function deliverLists(input: {
  readonly profiles: readonly ProviderProfile[];
  readonly removed: readonly RemovedProviderProfile[];
  readonly client: unknown;
}): Promise<void> {
  await act(() => {
    if (input.client === TAB_HOST_CLIENT) {
      dialogMocks.profiles = [...input.profiles];
    }
    dialogMocks.providersByClient.set(input.client, [
      providerState({
        providerId: "claude-code",
        authStatus: "authenticated",
        profiles: input.profiles,
      }),
    ]);
    dialogMocks.removedByClient.set(input.client, [...input.removed]);
    dialogMocks.listVersion += 1;
    for (const listener of dialogMocks.listeners) listener();
    return Promise.resolve();
  });
}

async function deliverTabList(
  profiles: readonly ProviderProfile[],
): Promise<void> {
  await deliverLists({ profiles, removed: [], client: TAB_HOST_CLIENT });
}

function titleTheFork(): void {
  fireEvent.change(screen.getByRole("textbox", { name: "Fork agent title" }), {
    target: { value: "Sibling fork" },
  });
}

/** The `epic.createChat` request that reached the host's messenger. */
async function submitFork(): Promise<CreateChatRequestV18> {
  titleTheFork();
  const fork = screen.getByRole<HTMLButtonElement>("button", { name: "Fork" });
  await waitFor(() => {
    expect(fork.disabled).toBe(false);
  });
  fireEvent.click(fork);
  await waitFor(() => {
    expect(dialogMocks.createRequests).toHaveLength(1);
  });
  return dialogMocks.createRequests[0];
}

const rowA = managed({ profileId: "row-a", label: "Alpha", aliases: [] });
const rowB = managed({ profileId: "row-b", label: "Beta", aliases: [] });
const rowD = managed({ profileId: "row-d", label: "Delta", aliases: [] });
const rowBWithAlphaAlias = managed({
  profileId: "row-b",
  label: "Beta",
  aliases: ["row-a"],
});
const rowEWithBetaAlias = managed({
  profileId: "row-e",
  label: "Epsilon",
  aliases: ["row-b"],
});
const rowCWithAlphaAlias = managed({
  profileId: "row-c",
  label: "Gamma",
  aliases: ["row-a"],
});

function renderForkDialog(seedProfileId: string | null): void {
  render(
    <ChatForkDialog
      open
      target={forkTarget(seedProfileId, null)}
      epicId="epic-test"
      tabId="tab-test"
      onOpenChange={() => undefined}
    />,
    { wrapper: WithTestQueryClient },
  );
}

function committedAccount(): string {
  return screen.getByRole("status", { name: "Committed account" }).textContent;
}

describe("ChatForkDialog explicit account pick", () => {
  beforeEach(async () => {
    dialogMocks.providersByClient.clear();
    dialogMocks.removedByClient.clear();
    dialogMocks.clientsByHostId.clear();
    dialogMocks.clientsByHostId.set("tab-host-id", TAB_HOST_CLIENT);
    dialogMocks.clientsByHostId.set("other-host-id", OTHER_HOST_CLIENT);
    dialogMocks.createRequests.length = 0;
    await deliverTabList([rowA, rowB]);
  });

  afterEach(() => {
    cleanup();
  });

  async function chooseBetaAccount(): Promise<void> {
    fireEvent.pointerDown(
      screen.getByRole("button", { name: /^Claude profile:/ }),
      { button: 0, ctrlKey: false },
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Beta" }));
    await waitFor(() => {
      expect(committedAccount()).toBe("row-b");
    });
  }

  async function retargetTo(
    profiles: readonly ProviderProfile[],
  ): Promise<void> {
    await deliverLists({
      profiles,
      removed: [],
      client: OTHER_HOST_CLIENT,
    });
    fireEvent.click(screen.getByRole("button", { name: "Select other host" }));
  }

  it("confirms a fork once when its row freezes after opening the dialog", async () => {
    let frozen = false;
    const message = model("assistant:a");
    const { result } = renderHook(() => {
      const store = useChatTimelineRowSharedStore({
        taskTitle: "chat",
        backgroundToolBlockIds: new Set(),
        onRowMount: undefined,
        canActOnRow: () => !frozen,
        getMessageActions: () => ({
          type: "assistant",
          fork: {
            enabled: true,
            pending: false,
            onFork: () => renderForkDialog("row-a"),
          },
        }),
        nextStepActions: null,
      });
      return useChatTimelineRowShare(store, message);
    });
    const { actions } = result.current;
    if (actions?.type !== "assistant" || !actions.fork)
      throw new Error("No fork action");
    actions.fork.onFork();
    frozen = true;
    await submitFork();
    expect(dialogMocks.createRequests).toHaveLength(1);
  });

  it("F1: B takes the seed's alias, then the alias goes: the pick stays", async () => {
    renderForkDialog("row-a");
    await chooseBetaAccount();
    await deliverTabList([rowBWithAlphaAlias]);
    expect(committedAccount()).toBe("row-b");
    await deliverTabList([rowB]);
    expect(committedAccount()).toBe("row-b");
    const request = await submitFork();
    expect(request.settings?.profileId).toBe("row-b");
  });

  it("F2: another row takes the seed's alias, then it goes: the pick stays", async () => {
    renderForkDialog("row-a");
    await chooseBetaAccount();
    await deliverTabList([rowB, rowCWithAlphaAlias]);
    expect(committedAccount()).toBe("row-b");
    await deliverTabList([rowB]);
    expect(committedAccount()).toBe("row-b");
    const request = await submitFork();
    expect(request.settings?.profileId).toBe("row-b");
  });

  it("a list that drops the seed keeps the picked account", async () => {
    renderForkDialog("row-a");
    await chooseBetaAccount();
    await deliverTabList([rowB]);
    const request = await submitFork();
    expect(request.settings?.profileId).toBe("row-b");
  });

  it("F3: without a pick, the alias update moves the fork to the new row", async () => {
    renderForkDialog("row-a");
    await deliverTabList([rowB, rowCWithAlphaAlias]);
    await waitFor(() => {
      expect(committedAccount()).toBe("row-c");
    });
    const request = await submitFork();
    expect(request.settings?.profileId).toBe("row-c");
  });

  it("keeps a model edit while the late list resolves the seed account", async () => {
    renderForkDialog("row-a");
    fireEvent.click(screen.getByRole("button", { name: "Pick another model" }));
    await deliverTabList([rowB, rowCWithAlphaAlias]);
    await waitFor(() => {
      expect(committedAccount()).toBe("row-c");
    });
    const request = await submitFork();
    expect(request.settings).toMatchObject({
      model: "claude-sonnet-4-5",
      profileId: "row-c",
    });
  });

  it("F4: a retarget to a computer that lists neither account sends the Terminal login", async () => {
    renderForkDialog("row-a");
    await chooseBetaAccount();
    await retargetTo([rowD]);
    await waitFor(() => {
      expect(committedAccount()).toBe("none");
    });
    const request = await submitFork();
    expect(request.hostId).toBe("other-host-id");
    expect(request.settings?.profileId).toBeNull();
  });

  it("F4: a retarget to a computer that lists the seed's account sends it", async () => {
    renderForkDialog("row-a");
    await chooseBetaAccount();
    await retargetTo([rowA]);
    await waitFor(() => {
      expect(committedAccount()).toBe("row-a");
    });
    const request = await submitFork();
    expect(request.hostId).toBe("other-host-id");
    expect(request.settings?.profileId).toBe("row-a");
  });

  it("F4: a model edit made before the retarget is still sent after it", async () => {
    renderForkDialog("row-a");
    fireEvent.click(screen.getByRole("button", { name: "Pick another model" }));
    await retargetTo([rowA]);
    const request = await submitFork();
    expect(request.hostId).toBe("other-host-id");
    expect(request.settings).toMatchObject({
      model: "claude-sonnet-4-5",
      profileId: "row-a",
    });
  });

  it("F5: a Terminal seed and a pick on the tab host: a retarget sends the Terminal login", async () => {
    renderForkDialog(null);
    await chooseBetaAccount();
    await retargetTo([rowD]);
    await waitFor(() => {
      expect(committedAccount()).toBe("none");
    });
    const request = await submitFork();
    expect(request.hostId).toBe("other-host-id");
    expect(request.settings?.profileId).toBeNull();
  });

  it("R1: seed A, pick B, the other computer lists A and B: B is sent", async () => {
    renderForkDialog("row-a");
    await chooseBetaAccount();
    await retargetTo([rowA, rowB]);
    const request = await submitFork();
    expect(request.hostId).toBe("other-host-id");
    expect(request.settings?.profileId).toBe("row-b");
  });

  it("R2: Terminal seed, pick B, the other computer lists B: B is sent", async () => {
    renderForkDialog(null);
    await chooseBetaAccount();
    await retargetTo([rowB]);
    const request = await submitFork();
    expect(request.hostId).toBe("other-host-id");
    expect(request.settings?.profileId).toBe("row-b");
  });

  it("R3: the other computer lists the pick only through an alias: that row is sent", async () => {
    renderForkDialog("row-a");
    await chooseBetaAccount();
    await retargetTo([rowEWithBetaAlias]);
    await waitFor(() => {
      expect(committedAccount()).toBe("row-e");
    });
    const request = await submitFork();
    expect(request.hostId).toBe("other-host-id");
    expect(request.settings?.profileId).toBe("row-e");
  });

  it("R4: the pick is held until the other computer's list answers, then dropped when it is not listed", async () => {
    renderForkDialog("row-a");
    await chooseBetaAccount();
    fireEvent.click(screen.getByRole("button", { name: "Select other host" }));
    expect(committedAccount()).toBe("row-b");
    titleTheFork();
    const fork = screen.getByRole<HTMLButtonElement>("button", {
      name: "Fork",
    });
    expect(fork.disabled).toBe(true);
    fireEvent.click(fork);
    expect(dialogMocks.createRequests).toHaveLength(0);
    await deliverLists({
      profiles: [rowD],
      removed: [],
      client: OTHER_HOST_CLIENT,
    });
    await waitFor(() => {
      expect(committedAccount()).toBe("none");
    });
    const request = await submitFork();
    expect(request.hostId).toBe("other-host-id");
    expect(request.settings?.profileId).toBeNull();
  });

  it("R4: the pick is held until the other computer's list answers, then kept when it is listed", async () => {
    renderForkDialog("row-a");
    await chooseBetaAccount();
    fireEvent.click(screen.getByRole("button", { name: "Select other host" }));
    expect(committedAccount()).toBe("row-b");
    await deliverLists({
      profiles: [rowA, rowB],
      removed: [],
      client: OTHER_HOST_CLIENT,
    });
    expect(committedAccount()).toBe("row-b");
    const request = await submitFork();
    expect(request.hostId).toBe("other-host-id");
    expect(request.settings?.profileId).toBe("row-b");
  });
});
