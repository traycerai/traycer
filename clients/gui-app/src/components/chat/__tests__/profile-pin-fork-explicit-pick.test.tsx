import { WithTestQueryClient } from "@/__tests__/with-test-query-client";
import {
  cleanup,
  fireEvent,
  render,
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
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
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
  createMutate:
    vi.fn<(input: { readonly settings: ChatRunSettings | null }) => void>(),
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
vi.mock("@/hooks/epic/use-epic-chat-mutations", () => ({
  useEpicCreateChatForHost: () => ({
    mutate: dialogMocks.createMutate,
    isPending: false,
    error: null,
    variables: null,
    reset: () => undefined,
    data: null,
    isError: false,
    isSuccess: false,
    status: "idle",
  }),
  useEpicCreateChatForHostClient: () => ({
    mutate: dialogMocks.createMutate,
    isPending: false,
    error: null,
    variables: null,
    reset: () => undefined,
    data: null,
    isError: false,
    isSuccess: false,
    status: "idle",
  }),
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
    data: [
      {
        hostId: "tab-host-id",
        label: "Tab host",
        kind: "local",
        websocketUrl: "ws://127.0.0.1:0/tab-host-id",
        version: "0.0.0-mock",
        transportDialability: "dialable",
      },
    ],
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
vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: (args: {
    readonly client: unknown;
    readonly options: { readonly enabled: boolean } | null | undefined;
  }) => {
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
}));
vi.mock("@/components/home/pickers/harness-model-picker", async () => {
  const { commitSelection } =
    await import("@/stores/composer/commit-selection");
  const { ProfileDropdown } =
    await import("@/components/providers/profile-dropdown");
  const { resolveProfilePin } =
    await import("@/components/providers/provider-profile-model");
  return {
    HarnessModelPicker: (props: {
      readonly store: Parameters<typeof commitSelection>[0];
    }) => (
      <>
        <ProfileDropdown
          providerLabel="Claude"
          profiles={dialogMocks.profiles}
          pin={resolveProfilePin(dialogMocks.profiles, [], "row-a")}
          unresolvedTriggerProfile={null}
          onSelectProfile={(profileId) => {
            commitSelection(
              props.store,
              "claude",
              "claude-opus-4-7",
              profileId,
            );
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
        />
        <button
          type="button"
          aria-label="Pick row-b"
          onClick={() => {
            commitSelection(props.store, "claude", "claude-opus-4-7", "row-b");
          }}
        >
          Pick row-b
        </button>
        <button
          type="button"
          aria-label="Pick another model"
          onClick={() => {
            commitSelection(
              props.store,
              "claude",
              "claude-sonnet-4-5",
              "row-a",
            );
          }}
        >
          Pick another model
        </button>
      </>
    ),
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
      handlers: {},
    }),
  });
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
    interviewBlockId: null,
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
    seedIntentOverride: null,
    carriedInterviews: "settled",
    forkMode: "plain",
    initialHostId,
    onlyHostIds: null,
    stagedSandbox: null,
    carriesComposerDraft: false,
  };
}

function install(input: {
  readonly profiles: readonly ProviderProfile[];
  readonly removed: readonly RemovedProviderProfile[];
}): void {
  dialogMocks.profiles = [...input.profiles];
  dialogMocks.providersByClient.set(TAB_HOST_CLIENT, [
    providerState({
      providerId: "claude-code",
      authStatus: "authenticated",
      profiles: input.profiles,
    }),
  ]);
  dialogMocks.removedByClient.set(TAB_HOST_CLIENT, [...input.removed]);
}

function forkButton(): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>("button", { name: "Fork" });
}

function titleTheFork(): void {
  fireEvent.change(screen.getByRole("textbox", { name: "Fork agent title" }), {
    target: { value: "Sibling fork" },
  });
}

async function submitFork(): Promise<{
  readonly settings: ChatRunSettings | null;
}> {
  titleTheFork();
  await waitFor(() => {
    expect(forkButton().disabled).toBe(false);
  });
  fireEvent.click(forkButton());
  await waitFor(() => {
    expect(dialogMocks.createMutate).toHaveBeenCalled();
  });
  return dialogMocks.createMutate.mock.calls[0][0];
}

const rowA = managed({ profileId: "row-a", label: "Alpha", aliases: [] });
const rowB = managed({ profileId: "row-b", label: "Beta", aliases: [] });
const rowC = managed({
  profileId: "row-c",
  label: "Gamma",
  aliases: ["row-a"],
});

function renderForkDialog(): {
  readonly rerender: () => void;
} {
  const target = forkTarget("row-a", null);
  const ui = (
    <ChatForkDialog
      open
      target={target}
      epicId="epic-test"
      tabId="tab-test"
      onOpenChange={() => undefined}
    />
  );
  const view = render(ui, { wrapper: WithTestQueryClient });
  return { rerender: () => view.rerender(ui) };
}

describe("ChatForkDialog explicit account pick", () => {
  beforeEach(() => {
    dialogMocks.providersByClient.clear();
    dialogMocks.removedByClient.clear();
    dialogMocks.clientsByHostId.clear();
    dialogMocks.clientsByHostId.set("tab-host-id", TAB_HOST_CLIENT);
    dialogMocks.clientsByHostId.set("other-host-id", OTHER_HOST_CLIENT);
    dialogMocks.createMutate.mockReset();
    install({ profiles: [rowA, rowB], removed: [] });
  });

  async function chooseBetaAccount(): Promise<void> {
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Claude profile: Alpha" }),
      { button: 0, ctrlKey: false },
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Beta" }));
  }

  afterEach(() => {
    cleanup();
  });

  it("a list update that moves the seed to an alias keeps the picked account", async () => {
    const { rerender } = renderForkDialog();
    await chooseBetaAccount();
    install({ profiles: [rowB, rowC], removed: [] });
    rerender();
    // The corrected seed now equals the explicit pick. Losing the alias in a
    // subsequent answer must not make that corrected value look unchosen.
    install({ profiles: [rowB], removed: [] });
    rerender();
    const request = await submitFork();
    expect(request.settings?.profileId).toBe("row-b");
  });

  it("keeps an explicit pick after the seed alias is added and later disappears", async () => {
    const { rerender } = renderForkDialog();
    await chooseBetaAccount();
    const betaWithSeedAlias = managed({
      profileId: "row-b",
      label: "Beta",
      aliases: ["row-a"],
    });
    install({ profiles: [betaWithSeedAlias], removed: [] });
    rerender();
    install({ profiles: [rowB], removed: [] });
    rerender();
    const request = await submitFork();
    expect(request.settings?.profileId).toBe("row-b");
  });

  it("a list update that drops the seed keeps the picked account", async () => {
    const { rerender } = renderForkDialog();
    await chooseBetaAccount();
    install({ profiles: [rowB], removed: [] });
    rerender();
    const request = await submitFork();
    expect(request.settings?.profileId).toBe("row-b");
  });

  it("without a pick, the same alias update still moves the fork to the new row", async () => {
    const { rerender } = renderForkDialog();
    install({ profiles: [rowB, rowC], removed: [] });
    rerender();
    const request = await submitFork();
    expect(request.settings?.profileId).toBe("row-c");
  });

  it("keeps a model edit while the late list resolves the seed account", async () => {
    const { rerender } = renderForkDialog();
    fireEvent.click(screen.getByRole("button", { name: "Pick another model" }));
    install({ profiles: [rowB, rowC], removed: [] });
    rerender();
    const request = await submitFork();
    expect(request.settings).toMatchObject({
      model: "claude-sonnet-4-5",
      profileId: "row-c",
    });
  });

  it("does not carry an explicit host-local pick when the fork is retargeted", async () => {
    renderForkDialog();
    await chooseBetaAccount();
    dialogMocks.providersByClient.set(OTHER_HOST_CLIENT, [
      providerState({
        providerId: "claude-code",
        authStatus: "authenticated",
        profiles: [],
      }),
    ]);
    dialogMocks.removedByClient.set(OTHER_HOST_CLIENT, []);
    fireEvent.click(screen.getByRole("button", { name: "Select other host" }));
    const request = await submitFork();
    expect(request.settings?.profileId).not.toBe("row-b");
  });
});
