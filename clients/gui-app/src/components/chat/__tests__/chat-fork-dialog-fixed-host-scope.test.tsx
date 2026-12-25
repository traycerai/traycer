import { WithTestQueryClient } from "@/__tests__/with-test-query-client";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { HostWorkspaceControlsHostScope } from "@/components/home/host-workspace-selector/host-workspace-controls-scope";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  BOT_ID,
  MARK_HOST_ID,
  THREAD_ID,
  warmMarkTask,
  WORKER_ID,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import { MarkTask } from "@/components/task-bots/__tests__/mark-task";

// The dialog owns its fork destination. Each opening starts on the tab's host
// and must leave the window's composer pin alone. Its title and its title
// field name the kind of the chat it forks.

const dialogMocks = vi.hoisted(() => ({
  createMutate: vi.fn(),
  capturedHostScope: null as HostWorkspaceControlsHostScope | null,
}));

// The cloud's Traycer catalog, read only for a Traycer pick sent to a sandbox.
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
  }),
  // #1227 creates on the SELECTED host's client. Full UseMutationResult
  // surface: a partial stub fails every case at once on a member the test
  // never mentions (see chat-tile.test.tsx's identical note).
  useEpicCreateChatForHostClient: () => ({
    mutate: dialogMocks.createMutate,
    isPending: false,
    reset: () => undefined,
    error: null,
    variables: null,
    data: null,
    isError: false,
    isSuccess: false,
    isIdle: true,
    status: "idle",
    mutateAsync: () => Promise.reject(new Error("unused")),
    failureCount: 0,
    failureReason: null,
    isPaused: false,
    submittedAt: 0,
    context: null,
  }),
}));

const TAB_HOST_ID = "tab-host-id";

// The cloud-owner read walks the epic store; `null` = owner unknown, the
// neutral arm, which the scope-routing claims never touch.
vi.mock("@/hooks/chats/use-clone-source-owner", () => ({
  useCloneSourceOwnerUserId: () => null,
}));

// #1227's picker rows come from the directory list; one row - the tab host -
// is all the scope-routing claims need.
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({
    data: [
      {
        hostId: TAB_HOST_ID,
        label: "Tab host",
        kind: "local",
        websocketUrl: "ws://127.0.0.1:1/rpc",
        version: "0.0.0-test",
        transportDialability: "dialable",
      },
    ],
    isLoading: false,
    isError: false,
    refetch: () => Promise.resolve(),
  }),
}));

// #1227's dialog resolves the picked target's own requester, which a Fork
// press is sent on, and reads the cloud-owner row through the app-wide client.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === TAB_HOST_ID ? TAB_HOST_CLIENT : null,
}));
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostClient: () => APP_WIDE_HOST_CLIENT,
  };
});

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => TAB_HOST_CLIENT,
}));

vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => TAB_HOST_ID,
}));

// The attachment before a fork onto a team's host: passed straight through,
// so every fork here goes on to `epic.createChat` as it did before.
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
  useHostQuery: () => ({ data: undefined }),
  useHostQueryEntryHash: () => "host-query-entry",
  useHostQueryWithResponseMap: () => ({ data: undefined }),
}));

vi.mock("@/components/home/pickers/harness-model-picker", () => ({
  HarnessModelPicker: () => (
    <button type="button" aria-label="Harness picker">
      Claude Opus
    </button>
  ),
}));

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
        {
          harnessId: "claude",
          slug: "claude-opus-4-7",
          label: "Claude Opus",
          description: null,
          contextWindow: null,
          maxOutputTokens: null,
          defaultReasoningEffort: null,
          supportedReasoningEfforts: [],
          defaultServiceTier: null,
          supportedServiceTiers: [],
          metadata: {},
        },
      ],
    },
    isPending: false,
  }),
}));

// The regression's exact surface: capture the `hostScope` prop the dialog
// actually hands its host/workspace picker instead of stubbing it away, so
// the assertions below see what the dialog passed, not a decoy.
vi.mock(
  "@/components/home/host-workspace-selector/host-workspace-selector",
  () => ({
    ActiveHostWorkspaceControls: (props: {
      readonly hostScope: HostWorkspaceControlsHostScope;
    }) => {
      dialogMocks.capturedHostScope = props.hostScope;
      return null;
    },
  }),
);

vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({
    data: { providers: [] },
    isFetching: false,
    isError: false,
  }),
}));

// A fork that stages no sandbox never asks the staged sign-in check anything.
vi.mock("@/hooks/sandboxes/use-staged-send-sign-in-check", () => ({
  useStagedSendSignInCheck: () => ({
    check: () => null,
    beforeSend: () => Promise.resolve(null),
  }),
}));

import { ChatForkDialog, type ChatForkDialogTarget } from "../chat-fork-dialog";
import { CHAT_FORK_SECOND_CHAT_NOTICE } from "../chat-fork-target";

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
    invalidator: { invalidateHostScope: () => {} },
    findHostById: (id) => (id === entry.hostId ? entry : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `req-${hostId}`,
      handlers: {},
    }),
  });
  return spine.createRequester(entry);
}

// Distinct clients make the fork's initial destination observable.
const TAB_HOST_CLIENT = buildHostClient(TAB_HOST_ID);
const APP_WIDE_HOST_CLIENT = buildHostClient("app-wide-host-id");

function forkTarget(): ChatForkDialogTarget {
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
      profileId: null,
    },
    workspaceSeed: {
      workspace: { folders: [], folderInfoByPath: {}, primaryPath: null },
      intent: null,
    },
    seedIntentOverride: null,
    carriedInterviews: "settled",
    forkMode: "plain",
    initialHostId: null,
    onlyHostIds: null,
    stagedSandbox: null,
    carriesComposerDraft: false,
  };
}

describe("<ChatForkDialog /> host/workspace picker scope", () => {
  afterEach(() => {
    dialogMocks.createMutate.mockReset();
    dialogMocks.capturedHostScope = null;
    cleanup();
  });

  it("starts the dialog's own picker on the tab's host", () => {
    render(
      <ChatForkDialog
        open
        target={forkTarget()}
        epicId="epic-test"
        tabId="tab-test"
        onOpenChange={() => undefined}
      />,
      { wrapper: WithTestQueryClient },
    );

    expect(dialogMocks.capturedHostScope).toMatchObject({
      kind: "selected",
      hostId: TAB_HOST_ID,
    });
    expect(dialogMocks.capturedHostScope?.kind).not.toBe("active");
  });

  it("starts the picker on the tab's host again when the dialog reopens", () => {
    const view = render(
      <ChatForkDialog
        open
        target={forkTarget()}
        epicId="epic-test"
        tabId="tab-test"
        onOpenChange={() => undefined}
      />,
      { wrapper: WithTestQueryClient },
    );
    expect(dialogMocks.capturedHostScope?.kind).toBe("selected");

    view.rerender(
      <ChatForkDialog
        open={false}
        target={forkTarget()}
        epicId="epic-test"
        tabId="tab-test"
        onOpenChange={() => undefined}
      />,
    );
    view.rerender(
      <ChatForkDialog
        open
        target={forkTarget()}
        epicId="epic-test"
        tabId="tab-test"
        onOpenChange={() => undefined}
      />,
    );

    expect(dialogMocks.capturedHostScope).toMatchObject({
      kind: "selected",
      hostId: TAB_HOST_ID,
    });
  });
});

describe("<ChatForkDialog /> names the chat it forks", () => {
  afterEach(() => {
    cleanup();
    coolAllEpics();
  });

  function forkInTask(sourceChatId: string, sourceChatTitle: string): void {
    render(
      <MarkTask handle={warmMarkTask("epic-test", MARK_HOST_ID)}>
        <ChatForkDialog
          open
          target={{ ...forkTarget(), sourceChatId, sourceChatTitle }}
          epicId="epic-test"
          tabId="tab-test"
          onOpenChange={() => undefined}
        />
      </MarkTask>,
      { wrapper: WithTestQueryClient },
    );
  }

  it.each([
    [BOT_ID, "bot"],
    [THREAD_ID, "thread"],
    [WORKER_ID, "worker"],
    ["chat-the-task-does-not-hold", "agent"],
  ])("by its kind for %s: a %s", (sourceChatId, noun) => {
    forkInTask(sourceChatId, "Source chat");

    expect(screen.getByRole("dialog", { name: `Fork ${noun}` })).toBeDefined();
    expect(
      screen.getByRole("textbox", { name: `Fork ${noun} title` }),
    ).toBeDefined();
  });

  // The fork is a bot whatever it forks, so an untitled source's title field
  // promises a new bot, not the source's own untitled name.
  it("promises a new bot in the title field of an untitled worker's fork", () => {
    forkInTask(WORKER_ID, "");

    expect(
      screen
        .getByRole("textbox", { name: "Fork worker title" })
        .getAttribute("placeholder"),
    ).toBe("New bot");
  });
});

describe("<ChatForkDialog /> in the assistant task", () => {
  afterEach(() => {
    cleanup();
    coolAllEpics();
    resetNegotiatedManifests();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    dialogMocks.createMutate.mockReset();
    dialogMocks.capturedHostScope = null;
  });

  function forkBotIn(epicId: string): void {
    render(
      <MarkTask handle={warmMarkTask(epicId, TAB_HOST_ID)}>
        <ChatForkDialog
          open
          target={{ ...forkTarget(), sourceChatId: BOT_ID }}
          epicId={epicId}
          tabId="tab-test"
          onOpenChange={() => undefined}
        />
      </MarkTask>,
      { wrapper: WithTestQueryClient },
    );
  }

  it("offers the computer, the folder and a second bot in an ordinary task only, and forks a thread of the bot", () => {
    useAuthStore.setState({
      contextMetadata: { userId: "user-1", username: "User" },
    });
    recordNegotiatedHostManifest(TAB_HOST_ID, {
      "epic.createChat": { major: 1, minor: 8, supportedMajors: [1] },
    });

    forkBotIn("epic-test");
    expect(dialogMocks.capturedHostScope).not.toBeNull();
    expect(screen.getByText(CHAT_FORK_SECOND_CHAT_NOTICE)).toBeDefined();
    cleanup();
    dialogMocks.capturedHostScope = null;

    forkBotIn(assistantTaskIdFor("user-1"));
    expect(dialogMocks.capturedHostScope).toBeNull();
    expect(screen.queryByText(CHAT_FORK_SECOND_CHAT_NOTICE)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Fork" }));
    expect(dialogMocks.createMutate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        thread: {
          botChatId: BOT_ID,
          anchorMessageId: null,
          anchorAt: null,
        },
      }),
      expect.anything(),
    );
  });
});
