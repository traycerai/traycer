import { useContext, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitForElementToBeRemoved } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import {
  sandboxSetupChat,
  sandboxSetupRepository,
  sandboxSetupStartResults,
  sandboxSetupScriptChangePanels,
  sandboxSetupTaskCards,
  sandboxSetupTaskFrames,
  sandboxSetupVersionActions,
  sandboxSetupVersionId,
} from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-setup";
import type {
  SandboxSetupSubscribeServerFrame,
  SandboxSetupTaskCard,
} from "@traycer/protocol/host/sandbox-setup";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import type { SandboxSetupSettings, SandboxSetupTarget, SandboxSetupVersion } from "../sandbox-setup-account";
import type { SandboxSetupData } from "@/hooks/sandbox-setup/use-sandbox-setup-reads";

const ui = vi.hoisted(() => ({
  data: null as SandboxSetupData | null,
  dataByOs: new Map<string, SandboxSetupData>(),
  chatTarget: null as unknown,
  useChatTargetOverride: false,
  offer: null as unknown,
  sandboxes: null as unknown,
  taskFrame: null as unknown,
  setupFrame: null as unknown,
  versions: new Map<string, unknown>(),
  continuableLookups: [] as boolean[],
  accountCalls: [] as Array<{ readonly url: string; readonly method: string; readonly body: unknown }>,
  accountResponses: new Map<string, { readonly status: number; readonly text: string | null }>(),
  hostCalls: [] as Array<{ readonly method: string; readonly params: unknown }>,
  requestOrder: [] as string[],
  hostResponses: new Map<string, unknown>(),
  useBuildCalls: [] as Array<{ readonly environmentId: string; readonly buildId: string; readonly turnOnCount: number }>,
}));

vi.mock("@/hooks/sandbox-setup/use-sandbox-setup-reads", () => ({
  useSandboxSetupIdentity: () => ({
    auth: {
      selectSandboxSetupBuild: async (environmentId: string, buildId: string, turnOnCount: number) => {
        ui.useBuildCalls.push({ environmentId, buildId, turnOnCount });
        return { kind: "ok" as const };
      },
      environmentCloud: () => ({
        authnBaseUrl: "https://auth.example.test",
        bearer: { kind: "cloud", getBearerToken: () => "sandbox-setup-test-token" },
        onOriginSignIn: () => true,
        transport: async (request: { readonly url: string; readonly method: string; readonly body: unknown }) => {
          ui.accountCalls.push(request);
          const operation = new URL(request.url).pathname.split("/").at(-1) ?? "";
        ui.requestOrder.push(`account:${operation}`);
          return ui.accountResponses.get(operation) ?? { status: 404, text: "{}" };
        },
      }),
    },
    userId: "creator-user",
  }),
  useSandboxSetupData: (target: SandboxSetupTarget | null): SandboxSetupData => {
    if (target === null) return { kind: "idle" };
    const data = ui.dataByOs.get(target.os) ?? ui.data;
    if (data === null) return { kind: "idle" };
    return data.kind === "active" ? { ...data, target } : data;
  },
  useSandboxSetupOffer: (_target: unknown, _repository: unknown, findContinuable: boolean) => {
    ui.continuableLookups.push(findContinuable);
    return ui.offer;
  },
  useSandboxSetupVersion: (_environmentId: string, versionId: string | null) =>
    versionId === null
      ? { data: undefined, isError: false }
      : (ui.versions.get(versionId) ?? { data: undefined, isError: false }),
  useChatSandboxTarget: (_hostId: string, visible: boolean) =>
    visible
      ? ui.useChatTargetOverride
        ? ui.chatTarget
        : { environmentId: "env-1", os: "linux" }
      : null,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

vi.mock("@/hooks/host/use-host-query", () => ({
  useHostMutation: (args: { readonly method: string }) => ({
    mutateAsync: async (params: unknown) => {
      ui.hostCalls.push({ method: args.method, params });
      ui.requestOrder.push(`host:${args.method}`);
      return ui.hostResponses.get(args.method);
    },
  }),
}));

vi.mock("@/hooks/sandbox-setup/use-sandbox-setup-subscription", () => ({
  useSandboxSetupSubscription: (_hostId: string, _epicId: string, chatId: string | null) => ({
    lastEvent:
      chatId === null
        ? { kind: "task", hasBinaryPayload: false, state: ui.taskFrame }
        : { kind: "setup", hasBinaryPayload: false, state: ui.setupFrame },
    originatingVersion: null,
    sendRefresh: vi.fn(),
  }),
}));

vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxList: () => ui.sandboxes,
}));

vi.mock("@/hooks/sandbox-setup/use-sandbox-setup-model-picker", () => ({
  useSandboxSetupModelPicker: () => ({
    getState: () => ({
      selection: { harnessId: "codex", modelSlug: "test-model", profileId: null },
      selectedModel: null,
      permission: "supervised",
      reasoning: "medium",
      serviceTier: "",
      ultracode: false,
      supportedPermissionModes: null,
      harnessLabel: null,
      selectionCatalogConfirmed: false,
      selectionHealedForDisplay: false,
    }),
  }),
}));

vi.mock("../sandbox-setup-model-picker", () => ({
  SandboxSetupModelPicker: () => <span data-testid="setup-model-picker" />,
}));

vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({ resolvedTheme: "dark", themePreset: "neutral" }),
}));

vi.mock("@/components/diff/diff-content-primitive", () => ({
  DiffContentPrimitive: (props: { readonly cacheScope: string; readonly patch: string }) => (
    <pre data-testid="setup-script-patch" data-version-id={props.cacheScope}>
      {props.patch}
    </pre>
  ),
}));

import { SandboxSetupChat } from "../sandbox-setup-chat";
import { SandboxSetupOffer } from "../sandbox-setup-offer";
import { SandboxSetupSettingsSection } from "../sandbox-setup-settings";
import { SandboxSetupSwitchRows } from "../sandbox-setup-transcript";
import { SandboxSetupTranscriptContext } from "../sandbox-setup-transcript-context";

const target = { environmentId: "env-1", os: "linux" as const };
const waitingVersionId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const approvalSettings: SandboxSetupSettings = {
  setup: { enabled: true, turnOnCount: 4 },
  canEdit: true,
  waiting: [],
  approved: {
    versionId: sandboxSetupVersionId,
    approvalNumber: 2,
    approvedAt: "2026-11-28T00:00:00.000Z",
    approver: { userId: "creator-user", displayName: "Creator" },
    repositories: [sandboxSetupRepository],
    script: "npm ci",
  },
  running: null,
  history: [],
};

function build(state: SandboxSetupBuild["state"], versionId = sandboxSetupVersionId): SandboxSetupBuild {
  const shared = {
    buildId: "build-1",
    versionId,
    buildNumber: null,
    reason: "rebuild" as const,
    os: "linux" as const,
    turnOnCount: 4,
    approvalNumber: 2,
    startedAt: null,
    endedAt: null,
    imageCreatedAt: null,
    costMillicredits: 0,
    payer: null,
  };
  return state === "failed"
    ? { ...shared, state, failedStep: "install", failureKind: "script" }
    : { ...shared, state, failedStep: null, failureKind: null };
}

function builtHistory(
  buildId: string,
  versionId: string,
  os: SandboxSetupBuild["os"],
  buildNumber: number,
  approvalNumber: number,
): SandboxSetupBuild {
  return {
    ...build("built", versionId),
    buildId,
    os,
    buildNumber,
    approvalNumber,
  };
}

function version(
  versionId = sandboxSetupVersionId,
  state: SandboxSetupVersion["state"] = "ready",
  authorId = "creator-user",
  sourceHostId: string | null = null,
): SandboxSetupVersion {
  return {
    versionId,
    baseVersionId: null,
    sourceHostId,
    state,
    current: true,
    author: { userId: authorId, displayName: "Creator" },
    content: {
      script: "npm ci && npm test",
      needsSecrets: false,
      repositories: [sandboxSetupRepository],
      card: {
        summary: "Install and verify the project",
        installed: [{ tool: "node", version: "22" }],
        checks: [{ name: "npm test", outcome: "passed" }],
        toCommit: [],
        updates: [],
        downloadUrls: [],
      },
    },
  };
}

function versionResult(value: SandboxSetupVersion) {
  return {
    data: { setup: { enabled: true, turnOnCount: 4 }, version: value },
    isError: false,
  };
}

function setAccountResponse(
  operation: string,
  status: number,
  body: unknown,
): void {
  ui.accountResponses.set(operation, { status, text: JSON.stringify(body) });
}

function renderWithProviders(node: ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  activeQueryClient = queryClient;
  return render(
    <TestRouterProvider>
      <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>
    </TestRouterProvider>,
  );
}

let activeQueryClient: QueryClient | null = null;

function nextMutationSuccess(client: QueryClient): Promise<void> {
  return new Promise((resolve) => {
    const unsubscribe = client.getMutationCache().subscribe((event) => {
      if (event.type !== "updated" || event.action.type !== "success") return;
      unsubscribe();
      resolve();
    });
  });
}

function currentQueryClient(): QueryClient {
  if (activeQueryClient === null) throw new Error("expected the rendered query client");
  return activeQueryClient;
}

function renderOffer(input: {
  readonly builds?: readonly SandboxSetupBuild[];
  readonly settings?: SandboxSetupSettings;
  readonly hostId?: string;
  readonly setupChat?: { readonly epicId: string; readonly chatId: string } | null;
  readonly card?: Extract<SandboxSetupTaskCard, { kind: "offer" }>;
} = {}) {
  return renderWithProviders(
    <SandboxSetupOffer
      card={input.card ?? { kind: "offer", repository: sandboxSetupRepository }}
      hostId={input.hostId ?? "host-current"}
      epicId="epic-1"
      target={target}
      settings={input.settings ?? approvalSettings}
      builds={input.builds ?? []}
      setupChat={input.setupChat ?? null}
      review={null}
      showDescription
      refresh={vi.fn()}
    />,
  );
}

function TranscriptCards() {
  const transcript = useContext(SandboxSetupTranscriptContext);
  return (
    <>
      {transcript?.cards?.(new Set()) ?? null}
      {transcript === null ? null : (
        <SandboxSetupSwitchRows switches={transcript.toolSwitches} />
      )}
    </>
  );
}

function renderSetupChat(input: {
  readonly isOwner: boolean;
  readonly chatId: string;
}) {
  return renderWithProviders(
    <SandboxSetupChat
      hostId="host-current"
      epicId="epic-1"
      chatId={input.chatId}
      visible
      live
      isOwner={input.isOwner}
      worktreeBinding={null}
    >
      <TranscriptCards />
    </SandboxSetupChat>,
  );
}

function renderSettings() {
  return renderWithProviders(
    <SandboxSetupSettingsSection
      environmentId={target.environmentId}
      payerName="You"
      onNewTask={{ linux: null, windows: null }}
    />,
  );
}

function setupTaskFrame(
  cards: readonly SandboxSetupTaskCard[],
  setupChatRef: { readonly epicId: string; readonly chatId: string } | null = null,
): NonNullable<SandboxSetupSubscribeServerFrame["state"]> {
  return { setupChat: setupChatRef, cards, toolSwitches: [] };
}

beforeEach(() => {
  ui.data = {
    kind: "active",
    target,
    settings: approvalSettings,
    builds: [],
  };
  ui.dataByOs.clear();
  ui.offer = {
    isError: false,
    data: {
      decline: { setup: approvalSettings.setup, declined: false },
      continuation: null,
    },
  };
  ui.sandboxes = { isSuccess: true, isLoading: false, data: { sandboxes: [] } };
  ui.taskFrame = setupTaskFrame([]);
  ui.setupFrame = null;
  ui.versions.clear();
  ui.continuableLookups.length = 0;
  ui.accountCalls.length = 0;
  ui.accountResponses.clear();
  setAccountResponse("start", 200, { setupId: "33333333-3333-4333-8333-333333333333" });
  setAccountResponse("decline", 200, { setup: { enabled: true, turnOnCount: 4 }, declined: true });
  setAccountResponse("approve", 200, {
    environmentId: "env-1",
    os: "linux",
    versionId: sandboxSetupVersionId,
    turnOnCount: 4,
    approvalNumber: 3,
  });
  setAccountResponse("send", 200, { versionId: sandboxSetupVersionId, state: "sent" });
  setAccountResponse("discard", 200, { versionId: sandboxSetupVersionId, state: "discarded" });
  ui.hostCalls.length = 0;
  ui.requestOrder.length = 0;
  ui.useBuildCalls.length = 0;
  ui.hostResponses.clear();
  ui.hostResponses.set("sandboxSetup.start", sandboxSetupStartResults.alreadyRunning);
  ui.chatTarget = null;
  ui.useChatTargetOverride = false;
});

afterEach(() => {
  cleanup();
  activeQueryClient = null;
});

describe("sandbox setup task offers", () => {
  it("hides an offer while its approved version is building", () => {
    renderOffer({ builds: [build("queued")] });
    expect(screen.queryByRole("button", { name: "Set up" })).toBeNull();
  });

  it("keeps the offer during a rebuild of the version already running", async () => {
    renderOffer({
      builds: [build("running")],
      settings: {
        ...approvalSettings,
        running: {
          versionId: sandboxSetupVersionId,
          approvalNumber: 2,
          buildNumber: 3,
          heldLock: null,
          repositories: [sandboxSetupRepository],
        },
      },
    });
    await screen.findByRole("button", { name: "Set up" });
  });

  it("declines Not now through the account and hides the offer", async () => {
    renderOffer();
    await screen.findByRole("button", { name: "Not now" });
    const offerButton = screen.getByRole("button", { name: "Set up" });
    const removed = waitForElementToBeRemoved(offerButton);
    const settled = nextMutationSuccess(currentQueryClient());
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    await settled;
    await removed;
    expect(ui.accountCalls[0]).toMatchObject({
      url: "https://auth.example.test/api/v3/sandbox-setup/decline",
      method: "POST",
      body: { environmentId: "env-1", repository: sandboxSetupRepository, turnOnCount: 4 },
    });
    expect(screen.queryByRole("button", { name: "Set up" })).toBeNull();
  });

  it("shows the busy badge after the host says the setup is already running", async () => {
    renderOffer();
    const settled = nextMutationSuccess(currentQueryClient());
    fireEvent.click(await screen.findByRole("button", { name: "Set up" }));
    await settled;
    await screen.findByText("Setup running in this sandbox");
  });

  it("shows the waiting notice and never hands off when the account refuses a waiting setup", async () => {
    setAccountResponse("start", 409, { code: "setup_waiting" });
    renderOffer();
    const settled = nextMutationSuccess(currentQueryClient());
    fireEvent.click(await screen.findByRole("button", { name: "Set up" }));
    await settled;
    await screen.findByText("Waiting for an editor");
    expect(screen.queryByRole("button", { name: "Set up" })).toBeNull();
    expect(ui.hostCalls).toEqual([]);
  });

  it("lets the current setup chat win over a continuable source version", async () => {
    ui.offer = {
      isError: false,
      data: {
        decline: { setup: approvalSettings.setup, declined: false },
        continuation: null,
      },
    };
    renderOffer({ setupChat: sandboxSetupChat });
    await screen.findByRole("button", { name: "Set up" });
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
    expect(ui.continuableLookups).toEqual([false]);
  });

  it("does not offer Continue when the creator's source host is still listed", async () => {
    ui.offer = {
      isError: false,
      data: {
        decline: { setup: approvalSettings.setup, declined: false },
        continuation: {
          setup: approvalSettings.setup,
          version: version("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "ready", "creator-user", "host-source"),
        },
      },
    };
    ui.versions.set("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", versionResult(version("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "ready", "creator-user", "host-source")));
    ui.sandboxes = { isSuccess: true, isLoading: false, data: { sandboxes: [{ hostId: "host-source" }] } };
    renderOffer();
    await screen.findByRole("button", { name: "Set up" });
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
  });

  it.each([
    ["failed", { isSuccess: false, isLoading: false, isError: true }],
    ["loading", { isSuccess: false, isLoading: true, isError: false }],
  ] as const)("keeps the ordinary offer when sandbox listing is %s", async (_state, sandboxList) => {
    const continuable = version("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "ready", "creator-user", "host-source");
    ui.offer = {
      isError: false,
      data: {
        decline: { setup: approvalSettings.setup, declined: false },
        continuation: { setup: approvalSettings.setup, version: continuable },
      },
    };
    ui.sandboxes = sandboxList;
    renderOffer();
    await screen.findByRole("button", { name: "Set up" });
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
  });

  it("does not Continue a version sourced from the current host", async () => {
    const continuable = version("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "ready", "creator-user", "host-current");
    ui.offer = {
      isError: false,
      data: {
        decline: { setup: approvalSettings.setup, declined: false },
        continuation: { setup: approvalSettings.setup, version: continuable },
      },
    };
    ui.sandboxes = { isSuccess: true, isLoading: false, data: { sandboxes: [] } };
    renderOffer();
    await screen.findByRole("button", { name: "Set up" });
  });

  it("offers Continue only after a successful list proves the source host is absent", async () => {
    const continuable = version("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "ready", "creator-user", "host-source");
    ui.offer = {
      isError: false,
      data: {
        decline: { setup: approvalSettings.setup, declined: false },
        continuation: { setup: approvalSettings.setup, version: continuable },
      },
    };
    ui.sandboxes = { isSuccess: true, isLoading: false, data: { sandboxes: [] } };
    renderOffer();
    const settled = nextMutationSuccess(currentQueryClient());
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    await settled;
    expect(ui.hostCalls[0]?.params).toMatchObject({
      source: {
        kind: "continue",
        versionId: continuable.versionId,
        baseVersionId: null,
        script: continuable.content.script,
      },
    });
  });
});

describe("sandbox setup chat cards", () => {
  it("hands a linked task offer to Start with the account's setup id", async () => {
    const linkedOffer = {
      ...sandboxSetupTaskCards.offer,
      originChatId: "origin-chat",
    } satisfies Extract<SandboxSetupTaskCard, { kind: "offer" }>;
    ui.taskFrame = setupTaskFrame([linkedOffer]);
    renderSetupChat({ isOwner: true, chatId: "origin-chat" });
    const settled = nextMutationSuccess(currentQueryClient());
    fireEvent.click(await screen.findByRole("button", { name: "Set up" }));
    await settled;
    expect(ui.accountCalls[0]?.url).toContain("/sandbox-setup/start");
    expect(ui.hostCalls[0]?.method).toBe("sandboxSetup.start");
    expect(ui.hostCalls[0]?.params).toMatchObject({
      originChatId: "origin-chat",
      setupId: "33333333-3333-4333-8333-333333333333",
      source: { kind: "offer" },
    });
    expect(ui.requestOrder).toEqual([
      "account:start",
      "host:sandboxSetup.start",
    ]);
  });

  it("omits the picker and sends null run settings when Start reuses an existing setup chat", async () => {
    ui.taskFrame = setupTaskFrame([sandboxSetupTaskCards.offer], sandboxSetupChat);
    renderSetupChat({ isOwner: true, chatId: "creator-chat" });
    expect(screen.queryByTestId("setup-model-picker")).toBeNull();
    const settled = nextMutationSuccess(currentQueryClient());
    fireEvent.click(await screen.findByRole("button", { name: "Set up" }));
    await settled;
    expect(ui.hostCalls[0]?.params).toMatchObject({ agent: null });
    expect(ui.continuableLookups).toContain(false);
  });

  it.each([
    ["Save", true, "approve"],
    ["Send", false, "send"],
  ] as const)("dispatches the %s action for the exact displayed version", async (_label, canEdit, action) => {
    const readyCard = {
      ...sandboxSetupTaskCards.ready,
      versionId: waitingVersionId,
    } satisfies Extract<SandboxSetupTaskCard, { kind: "ready" }>;
    ui.data = {
      kind: "active",
      target,
      settings: { ...approvalSettings, canEdit },
      builds: [],
    };
    ui.taskFrame = setupTaskFrame([readyCard]);
    ui.versions.set(waitingVersionId, versionResult(version(waitingVersionId)));
    renderSetupChat({ isOwner: true, chatId: "creator-chat" });
    setAccountResponse(action, 200, action === "approve"
      ? { environmentId: "env-1", os: "linux", versionId: waitingVersionId, turnOnCount: 4, approvalNumber: 3 }
      : { versionId: waitingVersionId, state: "sent" });
    const settled = nextMutationSuccess(currentQueryClient());
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    await settled;
    const expectedAction = action === "approve" ? "approved" : "sent";
    const fixture = sandboxSetupVersionActions[expectedAction];
    expect(ui.accountCalls[0]?.body).toEqual({ environmentId: "env-1", versionId: waitingVersionId, turnOnCount: 4 });
    expect(ui.hostCalls).toEqual([{
      method: "sandboxSetup.versionAction",
      params: { ...fixture, versionId: waitingVersionId },
    }]);
  });

  it("opens Review for the exact waiting version and Discard sends that id", async () => {
    const waitingEntry = {
      versionId: waitingVersionId,
      author: { userId: "review-author", displayName: "Reviewer" },
      repositories: [sandboxSetupRepository],
      sentAt: "2026-11-28T00:00:00.000Z",
    };
    ui.data = {
      kind: "active",
      target,
      settings: { ...approvalSettings, waiting: [waitingEntry] },
      builds: [],
    };
    ui.dataByOs.set("linux", ui.data);
    ui.dataByOs.set("windows", { kind: "idle" });
    ui.versions.set(waitingVersionId, versionResult(version(waitingVersionId, "sent", "review-author")));
    renderSettings();
    fireEvent.click(await screen.findByRole("button", { name: "Review" }));
    expect(screen.getByRole("dialog").textContent).toContain("traycerai/traycer");
    const settled = nextMutationSuccess(currentQueryClient());
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    await settled;
    expect(ui.accountCalls.at(-1)?.body).toEqual({ environmentId: "env-1", versionId: waitingVersionId, turnOnCount: 4 });
    expect(ui.accountCalls.at(-1)?.url).toContain("/sandbox-setup/discard");
  });

  it("marks one running build per OS and Uses the exact older Settings build id", async () => {
    const linuxVersion = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const windowsVersion = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const linuxCurrent = builtHistory("linux-current", linuxVersion, "linux", 4, 2);
    const linuxOld = builtHistory("linux-old-build", sandboxSetupVersionId, "linux", 3, 1);
    const windowsCurrent = builtHistory("windows-current", windowsVersion, "windows", 8, 5);
    const windowsOld = builtHistory("windows-old-build", waitingVersionId, "windows", 7, 4);
    const builds = [linuxCurrent, linuxOld, windowsCurrent, windowsOld];
    const platformData = (
      os: "linux" | "windows",
      versionId: string,
      buildNumber: number,
      approvalNumber: number,
    ): SandboxSetupData => ({
      kind: "active",
      target: { environmentId: "env-1", os },
      settings: {
        ...approvalSettings,
        approved: {
          versionId,
          approvalNumber,
          approvedAt: "2026-11-28T00:00:00.000Z",
          approver: { userId: "creator-user", displayName: "Creator" },
          repositories: [sandboxSetupRepository],
          script: "npm ci",
        },
        running: {
          versionId,
          approvalNumber,
          buildNumber,
          heldLock: null,
          repositories: [sandboxSetupRepository],
        },
      },
      builds,
    });
    ui.dataByOs.set("linux", platformData("linux", linuxVersion, 4, 2));
    ui.dataByOs.set("windows", platformData("windows", windowsVersion, 8, 5));
    renderSettings();

    expect(await screen.findAllByText("In use")).toHaveLength(2);
    const useButtons = await screen.findAllByRole("button", { name: "Use this" });
    expect(useButtons).toHaveLength(2);
    const linuxOldButton = useButtons.find((button) =>
      button.closest("li")?.textContent?.includes("Linux"),
    );
    if (linuxOldButton === undefined) throw new Error("expected the older Linux build action");
    const settled = nextMutationSuccess(currentQueryClient());
    fireEvent.click(linuxOldButton);
    await settled;

    expect(ui.useBuildCalls).toEqual([
      { environmentId: "env-1", buildId: "linux-old-build", turnOnCount: 4 },
    ]);
  });

  it("renders the running install step and interview question in the task card", async () => {
    ui.taskFrame = sandboxSetupTaskFrames.runningWithQuestion.state;
    renderSetupChat({ isOwner: true, chatId: "creator-chat" });
    await screen.findByText("Installing node 22.0.0");
    await screen.findByText("Which package should be installed?");
  });

  it("renders Tools updated from the task frame", async () => {
    ui.taskFrame = sandboxSetupTaskFrames.runningWithQuestion.state;
    renderSetupChat({ isOwner: true, chatId: "creator-chat" });
    await screen.findByText("Tools updated");
    await screen.findByText("node 20.0.0 → 22.0.0");
  });

  it("shows Update for a changed version and stays waiting when Start is refused", async () => {
    const waitingCard = {
      ...sandboxSetupTaskCards.waiting,
      versionId: waitingVersionId,
    } satisfies Extract<SandboxSetupTaskCard, { kind: "waiting" }>;
    const changed = { ...version(waitingVersionId, "sent"), current: false };
    ui.taskFrame = setupTaskFrame([waitingCard]);
    ui.versions.set(waitingVersionId, versionResult(changed));
    setAccountResponse("start", 409, { code: "setup_waiting" });
    renderSetupChat({ isOwner: true, chatId: "creator-chat" });

    await screen.findByText("The setup changed");
    const update = await screen.findByRole("button", { name: "Update" });
    const settled = nextMutationSuccess(currentQueryClient());
    fireEvent.click(update);
    await settled;

    await screen.findByText("Waiting for an editor");
    expect(screen.queryByRole("button", { name: "Update" })).toBeNull();
    expect(ui.hostCalls).toEqual([]);
  });

  it("shows only the wire patch attached to the displayed setup version", async () => {
    const readyCard = {
      ...sandboxSetupTaskCards.ready,
      versionId: sandboxSetupVersionId,
    } satisfies Extract<SandboxSetupTaskCard, { kind: "ready" }>;
    ui.taskFrame = setupTaskFrame([readyCard]);
    ui.setupFrame = {
      kind: "setup",
      hasBinaryPayload: false,
      state: sandboxSetupScriptChangePanels.exactVersion,
    };
    ui.versions.set(sandboxSetupVersionId, versionResult(version()));
    renderSetupChat({ isOwner: true, chatId: "creator-chat" });

    await screen.findByRole("button", { name: "Save" });
    const patch = await screen.findByTestId("setup-script-patch");
    expect(patch.getAttribute("data-version-id")).toBe(sandboxSetupVersionId);
    expect(patch.textContent).toContain("+npm ci && npm test");
  });

  it("omits a script patch when the setup wire has none", async () => {
    ui.taskFrame = setupTaskFrame([sandboxSetupTaskCards.ready]);
    ui.setupFrame = {
      kind: "setup",
      hasBinaryPayload: false,
      state: sandboxSetupScriptChangePanels.withoutScriptChange,
    };
    ui.versions.set(sandboxSetupVersionId, versionResult(version()));
    renderSetupChat({ isOwner: true, chatId: "creator-chat" });

    await screen.findByRole("button", { name: "Save" });
    expect(screen.queryByTestId("setup-script-patch")).toBeNull();
  });
});
