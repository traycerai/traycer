import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import "fake-indexeddb/auto";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditorView } from "@uiw/react-codemirror";
import {
  defaultScheduler,
  focusManager,
  notifyManager,
  QueryClient,
  QueryClientProvider,
  queryOptions,
  type RefetchQueryFilters,
} from "@tanstack/react-query";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import {
  createSandboxSetupBuildCalls,
  type SandboxSetupBuild,
  type SandboxSetupBuildLogPage,
} from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { AssistantSegment } from "@/components/chat/chat-message-assistant-body";
import {
  sandboxSetupProposalStamp,
  sandboxSetupRepository,
} from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-setup";
import type { NextStepActionHandler } from "@/components/chat/segments/next-steps-action-group";
import type { ToolSegment } from "@/stores/composer/chat-store";
import { ChatTranscriptProvider } from "@/components/chat/chat-transcript-context";
import { sandboxSetupQueryKeys } from "@/lib/query-keys/sandbox-setup-query-keys";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { createAppQueryClient } from "@/lib/query-client";
import { formatCredits } from "@/lib/sandboxes/sandbox-pricing";
import {
  githubAccount,
  githubRow,
} from "@/components/settings/environment/__tests__/environment-connectors-support";
import { holdingNotifications } from "@/components/settings/secrets/__tests__/secret-row-test-support";
import { StampedSandboxSetupProposal } from "../stamped-sandbox-setup-proposal";
import { SandboxSetupOffer } from "../sandbox-setup-offer";
import { SandboxSetupSettingsSection } from "../sandbox-setup-settings";
import { useSandboxSetupTab } from "@/hooks/sandbox-setup/use-sandbox-setup-tab";

const state = vi.hoisted(() => ({
  auth: null as object | null,
  userId: "setup-user",
  accountResponses: new Map<
    string,
    { readonly status: number; readonly body: unknown }
  >(),
  builds: [] as SandboxSetupBuild[],
  buildListCalls: [] as string[],
  // "hung": the real list call over a transport that never answers, so the
  // call's own bound decides when the read fails. "wire": the real list call
  // over a transport that answers `builds` as JSON, so its schema reads them.
  buildsReply: "ok" as
    | "ok"
    | "unavailable"
    | "no-response"
    | "route-missing"
    | "hung"
    | "wire",
  writeReply: "ok" as "ok" | "route-missing",
  rebuilds: [] as Array<{ readonly approvalNumber: number }>,
  logPages: new Map<string | null, SandboxSetupBuildLogPage>(),
  logReadGates: new Map<
    string | null,
    () => Promise<{
      readonly kind: "ok";
      readonly value: SandboxSetupBuildLogPage;
    }>
  >(),
  logReads: [] as Array<{
    environmentId: string;
    buildId: string;
    before: string | null;
  }>,
  fixOpenerAvailable: false,
  offline: false,
  signedIn: true,
  /** Account operations whose reply never arrives. */
  heldOperations: new Set<string>(),
  accountCalls: [] as Array<{
    readonly operation: string;
    readonly method: string;
    readonly body: unknown;
  }>,
  selectedBuilds: [] as Array<{
    readonly environmentId: string;
    readonly buildId: string;
    readonly turnOnCount: number;
  }>,
  chatSandboxKind: "none" as "none" | "released",
  chatSandboxReads: [] as Array<{
    readonly epicId: string;
    readonly hostId: string | null;
    readonly reachable: boolean;
  }>,
  actionReplies: [] as Array<{
    readonly status: number;
    readonly body: unknown;
    readonly held: boolean;
  }>,
  heldSettingsResolvers: [] as Array<
    (reply: { readonly status: number; readonly text: string }) => void
  >,
  heldVersionResolvers: [] as Array<
    (reply: { readonly status: number; readonly text: string }) => void
  >,
  heldActionResolvers: [] as Array<
    (reply: { readonly status: number; readonly text: string }) => void
  >,
  onFirstActionStarted: null as (() => void) | null,
  /** Run after every recorded account, build-list or build-select call. */
  callListeners: new Set<() => void>(),
}));

vi.mock("@/providers/use-open-epic-handle", () => ({
  useMaybeOpenEpicHandle: () => ({ epicId: "task-epic" }),
}));

vi.mock("@/hooks/sandboxes/use-chat-sandbox-state", () => ({
  useChatSandboxState: (
    epicId: string,
    hostId: string | null,
    reachable: boolean,
  ) => {
    state.chatSandboxReads.push({ epicId, hostId, reachable });
    return state.chatSandboxKind === "released"
      ? { kind: "released" }
      : { kind: "none" };
  },
}));

vi.mock("@/hooks/sandbox-setup/use-open-sandbox-setup-draft", () => ({
  useOpenSandboxSetupDraft: () => () =>
    state.fixOpenerAvailable ? () => undefined : null,
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => ({ auth: state.auth }),
}));

vi.mock("@/stores/auth/auth-store", () => ({
  useAuthStore: Object.assign(
    (
      selector: (value: {
        contextMetadata: { userId: string };
        status: string;
      }) => unknown,
    ) =>
      selector({
        contextMetadata: { userId: state.userId },
        status: state.signedIn ? "signed-in" : "signed-out",
      }),
    {
      getState: () => ({
        contextMetadata: { userId: state.userId },
        status: state.signedIn ? "signed-in" : "signed-out",
      }),
      subscribe: () => () => undefined,
    },
  ),
}));

vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    isSuccess: true,
    data: {
      environments: [
        {
          environmentId: sandboxSetupProposalStamp.environmentId,
          ownerKind: "user",
          ownerId: "setup-user",
          label: "Personal",
        },
      ],
    },
  }),
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

vi.mock("@/hooks/host/use-host-query", () => ({
  useHostMutation: () => ({ mutateAsync: () => Promise.resolve(null) }),
  useHostMutationWithResponseTimeout: () => ({
    mutateAsync: () => Promise.resolve(null),
  }),
}));

vi.mock("@/components/diff/diff-content-primitive", () => ({
  DiffContentPrimitive: (props: {
    readonly cacheScope: string;
    readonly patch: string;
  }) => <pre data-version-id={props.cacheScope}>{props.patch}</pre>,
}));

const environmentId = "setup-environment";
const versionId = "11111111-1111-4111-8111-111111111111";
const repositoriesWithPaths = sandboxSetupProposalStamp.repositories.map(
  ({ owner, repo }) => ({ owner, repo, path: `/workspace/${repo}` }),
);
const settings = {
  setup: { enabled: true, turnOnCount: 4 },
  canEdit: true,
  waiting: [
    {
      versionId,
      author: {
        userId: "22222222-2222-4222-8222-222222222222",
        displayName: "Owner",
      },
      repositories: [{ owner: "org", repo: "private-project" }],
      sentAt: "2026-11-28T00:00:00.000Z",
    },
  ],
  approved: null,
  running: null,
  history: [],
};
const approvedSettings = {
  ...settings,
  waiting: [],
  approved: {
    versionId,
    approvalNumber: 3,
    approvedAt: "2026-11-28T00:00:00.000Z",
    approver: settings.waiting[0].author,
    repositories: sandboxSetupProposalStamp.repositories,
    script: null,
  },
};

function isWindowsRequest(request: { readonly body: unknown }): boolean {
  const body = request.body;
  return (
    typeof body === "object" &&
    body !== null &&
    "os" in body &&
    body.os === "windows"
  );
}

function responseFor(
  operation: string,
  request: Parameters<EnvironmentCloud["transport"]>[0],
): { readonly status: number; readonly body: unknown } {
  const windowsSettings = operation === "settings" && isWindowsRequest(request);
  const configured =
    (windowsSettings
      ? state.accountResponses.get("windows-settings")
      : undefined) ?? state.accountResponses.get(operation);
  if (configured !== undefined) return configured;
  if (windowsSettings) {
    return {
      status: 404,
      body: {
        statusCode: 404,
        error: "Not Found",
        message: "Route POST:/api/v3/sandbox-setup/settings not found",
      },
    };
  }
  if (operation === "settings") return { status: 200, body: settings };
  if (operation === "version") {
    return {
      status: 404,
      body: {
        code: "setup_version_unavailable",
        privateDetail: "private setup script",
      },
    };
  }
  return { status: 200, body: { code: "setup_request_unavailable" } };
}

function notifyCallListeners(): void {
  for (const listener of state.callListeners) listener();
}

/** The last path segment, except that GitHub's repository pages are told apart. */
function operationOf(url: URL): string {
  const page = /\/installations\/([^/]+)\/repositories$/.exec(url.pathname);
  return page === null
    ? (url.pathname.split("/").at(-1) ?? "")
    : `github-repositories:${page[1]}:${url.searchParams.get("page")}`;
}

function makeCloud(): EnvironmentCloud {
  return {
    authnBaseUrl: "https://auth.example.test",
    bearer: { kind: "cloud", getBearerToken: () => "sandbox-setup-test-token" },
    onOriginSignIn: () => true,
    transport: (request) => {
      const operation = operationOf(new URL(request.url));
      state.accountCalls.push({
        operation,
        method: request.method,
        body: request.body,
      });
      notifyCallListeners();
      if (state.offline)
        return Promise.reject(new Error("network disconnected"));
      if (state.heldOperations.has(operation)) {
        if (operation === "repositories")
          return new Promise((resolve) => {
            state.heldActionResolvers.push(resolve);
          });
        if (operation !== "settings" && operation !== "version")
          return new Promise(() => {});
        return new Promise((resolve) => {
          if (operation === "settings")
            state.heldSettingsResolvers.push(resolve);
          else state.heldVersionResolvers.push(resolve);
        });
      }
      if (["approve", "send", "discard"].includes(operation)) {
        const actionReply = state.actionReplies.shift();
        if (actionReply !== undefined) {
          if (actionReply.status === 409) {
            state.accountResponses.set("version", {
              status: 200,
              body: approvedVersionRead(),
            });
          }
          const reply = {
            status: actionReply.status,
            text: JSON.stringify(actionReply.body),
          };
          if (actionReply.held) {
            return new Promise((resolve) => {
              state.heldActionResolvers.push(resolve);
              const notify = state.onFirstActionStarted;
              state.onFirstActionStarted = null;
              if (notify !== null) notify();
            });
          }
          return Promise.resolve(reply);
        }
      }
      const response = responseFor(operation, request);
      return Promise.resolve({
        status: response.status,
        text: JSON.stringify(response.body),
      });
    },
  };
}

function makeAuth(cloud: EnvironmentCloud) {
  return {
    environmentCloud: () => cloud,
    listSandboxSetupBuilds: (environmentId: string) => {
      state.buildListCalls.push(environmentId);
      notifyCallListeners();
      if (state.buildsReply === "hung")
        return createSandboxSetupBuildCalls(
          "https://server.example.invalid",
          () => Promise.resolve(null),
          () => new Promise(() => undefined),
        ).listSandboxSetupBuilds("bearer", environmentId);
      if (state.buildsReply === "wire")
        return createSandboxSetupBuildCalls(
          "https://server.example.invalid",
          () => Promise.resolve(null),
          () =>
            Promise.resolve({
              status: 200,
              text: JSON.stringify({ builds: state.builds }),
            }),
        ).listSandboxSetupBuilds("bearer", environmentId);
      if (state.buildsReply !== "ok")
        return Promise.resolve({ kind: state.buildsReply });
      return Promise.resolve({
        kind: "ok" as const,
        value: { builds: state.builds },
      });
    },
    readSandboxSetupBuildLog: (
      environmentId: string,
      buildId: string,
      before: string | null,
    ) => {
      state.logReads.push({ environmentId, buildId, before });
      const gate = state.logReadGates.get(before);
      if (gate !== undefined) return gate();
      const value = state.logPages.get(before);
      return Promise.resolve(
        value === undefined
          ? { kind: "unavailable" as const }
          : { kind: "ok" as const, value },
      );
    },
    rebuildSandboxSetup: (
      _environmentId: string,
      approval: { readonly approvalNumber: number },
    ) => {
      state.rebuilds.push({ approvalNumber: approval.approvalNumber });
      return Promise.resolve(
        state.writeReply === "ok"
          ? { kind: "ok" as const, value: { buildId: "rebuilt" } }
          : { kind: "route-missing" as const },
      );
    },
    selectSandboxSetupBuild: (
      environmentId: string,
      buildId: string,
      turnOnCount: number,
    ) => {
      state.selectedBuilds.push({ environmentId, buildId, turnOnCount });
      notifyCallListeners();
      return Promise.resolve({ kind: state.writeReply });
    },
  };
}

function queryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: Number.POSITIVE_INFINITY },
    },
  });
}

const proposeTool: ToolSegment = {
  id: "propose-tool",
  kind: "tool",
  toolName: "sandbox_setup_propose",
  inputSummary: "Propose the setup script",
  inputDetail: null,
  taskTodoItems: null,
  error: null,
  agentMessageSend: null,
  managedCommand: null,
  agentMessageReceipt: null,
  agentMessageDelivery: null,
  botSendReceipt: null,
  status: "completed",
  isStreaming: false,
  endState: null,
  stopped: false,
  progress: null,
  backgroundOutput: null,
  backgroundTask: null,
  startedAt: 0,
  durationMs: null,
  parentId: null,
  imageResults: [],
  artifact: null,
  mcpApp: null,
  feedbackDraft: null,
};

const stampedProposeTool: ToolSegment = {
  ...proposeTool,
  sandboxSetupProposal: sandboxSetupProposalStamp,
};

function renderAssistantTool(client: QueryClient, segment: ToolSegment) {
  return render(assistantToolTree(client, segment));
}

function assistantToolTree(client: QueryClient, segment: ToolSegment) {
  return (
    <QueryClientProvider client={client}>
      <AssistantSegment
        id={segment.id}
        segment={segment}
        backgroundToolBlockIds={new Set()}
        nextStepActions={null}
        forkAction={null}
        interviewDeliveryRetry={null}
        harnessId={null}
        turnId={null}
        settledNotice={null}
        settledNoticeFindUnitId={null}
        backgroundCard={null}
      />
    </QueryClientProvider>
  );
}

/** What the stamped call's place draws: never neither, never both. */
function stampedDrawing(): "card" | "tool row" | "neither" | "both" {
  // A saved setup's card is not drawn until its line opens.
  const card =
    screen.queryByText(/^Setup for /) !== null ||
    screen.queryByText(/^Setup saved/) !== null;
  const tool = screen.queryByText("Propose the setup script") !== null;
  if (card && tool) return "both";
  if (card) return "card";
  return tool ? "tool row" : "neither";
}

/** Stands for the page: it holds the drafts, with or without the section. */
function SettingsPage(props: {
  readonly shown: boolean;
  readonly onNewTask: Readonly<
    Record<SandboxSetupBuild["os"], (() => void) | null>
  >;
}) {
  const setup = useSandboxSetupTab(environmentId);
  return props.shown ? (
    <SandboxSetupSettingsSection
      environmentId={environmentId}
      setup={setup}
      onNewTask={props.onNewTask}
      beforeFixOpen={null}
    />
  ) : null;
}

function settingsTree(client: QueryClient, shown: boolean, holder: string) {
  return (
    <QueryClientProvider client={client}>
      <SettingsPage
        key={holder}
        shown={shown}
        onNewTask={{ linux: null, windows: null }}
      />
    </QueryClientProvider>
  );
}

function renderSettings(client: QueryClient) {
  return render(settingsTree(client, true, "page"));
}

type PlatformLabel = "Linux" | "Windows";

function selectOs(label: PlatformLabel): void {
  fireEvent.mouseDown(screen.getByRole("tab", { name: label }), { button: 0 });
}

function imageStatus(): string {
  return screen.getByTestId("sandbox-setup-image-status").textContent;
}

function scriptEditor(label: PlatformLabel): HTMLElement {
  return screen.getByRole("textbox", { name: `Setup script (${label})` });
}

function editorView(editor: HTMLElement): EditorView {
  const view = EditorView.findFromDOM(editor);
  if (view === null) throw new Error("Expected a CodeMirror editor element");
  return view;
}

function scriptText(editor: HTMLElement): string {
  return editorView(editor).state.doc.toString();
}

function typeScript(editor: HTMLElement, script: string): void {
  act(() => {
    const view = editorView(editor);
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: script },
    });
  });
}

function saveButton(): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
}

function openMenu(trigger: HTMLElement): HTMLElement {
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
  return screen.getByRole("menu");
}

function closeMenu(menu: HTMLElement): void {
  fireEvent.keyDown(menu, { key: "Escape" });
}

function menuItems(menu: HTMLElement): string[] {
  return within(menu)
    .getAllByRole("menuitem")
    .map((item) => item.textContent);
}

function buildRows(): HTMLElement[] {
  return within(screen.getByRole("region", { name: "Builds" })).getAllByRole(
    "listitem",
  );
}

function buildRow(text: string): HTMLElement {
  const row = within(screen.getByRole("region", { name: "Builds" }))
    .getByText(text)
    .closest("li");
  if (row === null) throw new Error("Build row is missing");
  return row;
}

function openBuildMenu(row: HTMLElement): HTMLElement {
  return openMenu(
    within(row).getByRole("button", { name: /^Actions for the / }),
  );
}

function buildMenuItems(row: HTMLElement): string[] {
  const menu = openBuildMenu(row);
  const items = menuItems(menu);
  closeMenu(menu);
  return items;
}

function openScriptMenu(label: PlatformLabel): HTMLElement {
  return openMenu(
    screen.getByRole("button", { name: `More for the ${label} script` }),
  );
}

/** Opens the log of the one build listed, once its row is. */
async function openOnlyBuildLog(): Promise<void> {
  const menu = openMenu(
    await screen.findByRole("button", { name: /^Actions for the / }),
  );
  fireEvent.click(within(menu).getByRole("menuitem", { name: "Open log" }));
}

/**
 * TanStack Query hands an observer its new state on its notify scheduler, a
 * zero-delay timer by default; running that scheduler inline for the rest of
 * the test makes the render part of the cache update that caused it.
 */
function notifyInline(): void {
  notifyManager.setScheduler((callback) => callback());
  onTestFinished(() => {
    notifyManager.setScheduler(defaultScheduler);
  });
}

/**
 * Refetches and renders the result, so a negative assertion after it sees
 * what React rendered for the failure.
 */
async function refetchAndRender(
  client: QueryClient,
  filters: RefetchQueryFilters,
): Promise<void> {
  notifyInline();
  await act(async () => {
    await client.refetchQueries(filters);
  });
}

/**
 * Resolves once `done` holds, checked at once and after every call the fakes
 * record, so a wait on a request needs no timer. Register it before the action.
 */
function callsReach(done: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const check = () => {
      if (!done()) return;
      state.callListeners.delete(check);
      resolve();
    };
    state.callListeners.add(check);
    check();
  });
}

/**
 * Resolves once `done` holds, checked at once and on every event of the
 * client's query cache, so a wait on a read's state needs no timer.
 */
function cacheReaches(client: QueryClient, done: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const check = () => {
      if (!done()) return;
      unsubscribe();
      resolve();
    };
    const unsubscribe = client.getQueryCache().subscribe(check);
    check();
  });
}

function offerTree(turnOnCount: number) {
  return (
    <SandboxSetupOffer
      repository={sandboxSetupRepository}
      origin={{ hostId: "offer-host", epicId: "offer-epic" }}
      target={{ environmentId, os: "linux" }}
      settings={{ ...settings, setup: { enabled: true, turnOnCount } }}
      builds={[]}
      review={null}
      showDescription={false}
    />
  );
}

function offerReply(turnOnCount: number, declined: boolean) {
  return {
    status: 200,
    body: { setup: { enabled: true, turnOnCount }, declined },
  };
}

function renderOffer(client: QueryClient, turnOnCount: number) {
  const view = render(
    <QueryClientProvider client={client}>
      {offerTree(turnOnCount)}
    </QueryClientProvider>,
  );
  return {
    showGeneration: (next: number) =>
      view.rerender(
        <QueryClientProvider client={client}>
          {offerTree(next)}
        </QueryClientProvider>,
      ),
  };
}

function renderStampedProposal(client: QueryClient) {
  return render(
    <QueryClientProvider client={client}>
      <StampedSandboxSetupProposal
        stamp={sandboxSetupProposalStamp}
        nextStepActions={null}
        findUnitId="proposal-unit"
      />
    </QueryClientProvider>,
  );
}

/** A saved proposal's card, opened from its line. */
async function openSavedSetup(): Promise<HTMLElement> {
  const line = await screen.findByRole("button", { name: /^Setup saved/ });
  fireEvent.click(line);
  expect(line.getAttribute("aria-expanded")).toBe("true");
  return screen.getByRole("region", { name: /^Setup for / });
}

/** A failed current setup's card, which its line opens by itself. */
async function failedSavedSetup(): Promise<HTMLElement> {
  const line = await screen.findByRole("button", {
    name: /Image (did not build|failed while )/,
  });
  expect(line.getAttribute("aria-expanded")).toBe("true");
  return screen.getByRole("region", { name: /^Setup for / });
}

function stampedProposal() {
  return (
    <StampedSandboxSetupProposal
      stamp={sandboxSetupProposalStamp}
      nextStepActions={null}
      findUnitId="racing-proposal-unit"
    />
  );
}

function renderTwoStampedProposals(
  firstClient: QueryClient,
  secondClient: QueryClient,
) {
  return render(
    <>
      <QueryClientProvider client={firstClient}>
        {stampedProposal()}
      </QueryClientProvider>
      <QueryClientProvider client={secondClient}>
        {stampedProposal()}
      </QueryClientProvider>
    </>,
  );
}

function renderTaskStampedProposal(
  client: QueryClient,
  nextStepActions: NextStepActionHandler,
) {
  return render(
    <QueryClientProvider client={client}>
      <ChatTranscriptProvider
        value={{ chatId: "task-chat", hostId: "task-host", payerHostId: null }}
      >
        <StampedSandboxSetupProposal
          stamp={sandboxSetupProposalStamp}
          nextStepActions={nextStepActions}
          findUnitId="proposal-unit"
        />
      </ChatTranscriptProvider>
    </QueryClientProvider>,
  );
}

function contentProposal(stateName: "ready" | "sent" | "approved") {
  return {
    setup: { enabled: true, turnOnCount: 4 },
    version: {
      versionId,
      os: "linux",
      state: stateName,
      current: stateName !== "approved",
      replaced: false,
      sender: {
        userId: "22222222-2222-4222-8222-222222222222",
        displayName: "Sender",
      },
      approver: null,
      discarder: null,
      baseVersionId: null,
      sourceHostId: null,
      author: {
        userId: "22222222-2222-4222-8222-222222222222",
        displayName: "Sender",
      },
      proposalRepositories: repositoriesWithPaths,
      baseScript: "#!/bin/sh\necho base\n",
      content: {
        script: "#!/bin/sh\necho proposed\n",
        needsSecrets: false,
        repositories: repositoriesWithPaths,
        repositoryVersions: [],
        card: {
          summary: "Install tools",
          installed: [{ tool: "node", version: "22" }],
          checks: [],
          toCommit: [],
          updates: [],
          downloadUrls: [],
        },
      },
    },
  };
}

function outOfDateProposal() {
  const proposal = contentProposal("sent");
  return {
    ...proposal,
    version: { ...proposal.version, current: false },
  };
}

type ProposalBuildSpec = {
  readonly versionId: string;
  readonly os: SandboxSetupBuild["os"];
  readonly turnOnCount: number;
} & (
  | {
      readonly state: "queued" | "running" | "built" | "nothing-new";
      readonly failureKind: null;
    }
  | {
      readonly state: "failed";
      readonly failureKind: string;
    }
);

function proposalBuild(input: ProposalBuildSpec): SandboxSetupBuild {
  const common = {
    buildId: `${input.versionId}-${input.os}-${input.turnOnCount}-${input.state}-${input.failureKind}`,
    versionId: input.versionId,
    buildNumber: 5,
    reason: "approved" as const,
    os: input.os,
    turnOnCount: input.turnOnCount,
    approvalNumber: 3,
    startedAt: 1_795_824_000_000,
    endedAt: 1_795_824_000_000,
    imageCreatedAt: 1_795_824_000_000,
    costMillicredits: 0,
    payer: null,
    stage: null,
  };
  if (input.state === "failed")
    return {
      ...common,
      state: "failed",
      failedStep: "install",
      failureKind: input.failureKind,
      failedStage: null,
      failureMessage: null,
    };
  return {
    ...common,
    state: input.state,
    failedStep: null,
    failureKind: null,
  };
}

function approvedVersionRead() {
  return contentProposal("approved");
}

function approvedVersionStatus() {
  return {
    versionId,
    os: "linux",
    state: "approved" as const,
    current: true,
    replaced: false,
    sender: null,
    approver: null,
    discarder: null,
  };
}

beforeEach(() => {
  state.userId = "setup-user";
  state.accountResponses.clear();
  state.builds = [];
  state.buildListCalls.length = 0;
  state.buildsReply = "ok";
  state.writeReply = "ok";
  state.rebuilds.length = 0;
  state.logPages.clear();
  state.logReadGates.clear();
  state.logReads.length = 0;
  state.fixOpenerAvailable = false;
  state.offline = false;
  state.signedIn = true;
  state.heldOperations.clear();
  state.accountCalls.length = 0;
  state.selectedBuilds.length = 0;
  state.chatSandboxKind = "none";
  state.chatSandboxReads.length = 0;
  state.actionReplies.length = 0;
  state.heldSettingsResolvers.length = 0;
  state.heldVersionResolvers.length = 0;
  state.heldActionResolvers.length = 0;
  state.onFirstActionStarted = null;
  state.callListeners.clear();
  state.auth = makeAuth(makeCloud());
});

afterEach(() => cleanup());

describe("sandbox setup Settings boundary", () => {
  it("opens a replaced row's log at the end and reaches the start by scrolling", async () => {
    const build = proposalBuild({
      versionId,
      os: "linux",
      turnOnCount: 4,
      state: "failed",
      failureKind: "replaced",
    });
    state.builds = [build];
    state.logPages.set(null, {
      text: "end\n",
      before: "older/page",
      detail: "Recorded failure detail",
    });
    state.logPages.set("older/page", {
      text: "start\n",
      before: null,
      detail: null,
    });
    renderSettings(queryClient());

    expect(await screen.findByText("Replaced")).toBeTruthy();
    const menu = openBuildMenu(buildRow("Replaced"));
    expect(menuItems(menu)).toEqual(["Open log"]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Open log" }));
    expect(await screen.findByText("end")).toBeTruthy();
    expect(screen.getByText("Recorded failure detail")).toBeTruthy();
    const scroll = screen.getByRole("region", { name: "Open log" });
    scroll.focus();
    expect(document.activeElement).toBe(scroll);
    fireEvent.keyDown(scroll, { key: "PageUp" });
    expect(await within(scroll).findByText("start")).toBeTruthy();
    expect(scroll.textContent).toContain("start\nend\n");
    fireEvent.keyDown(scroll, { key: "PageUp" });
    expect(state.logReads).toEqual([
      { environmentId, buildId: build.buildId, before: null },
      { environmentId, buildId: build.buildId, before: "older/page" },
    ]);
  });

  it("keeps a refreshed tail over an old chain read and drops its cursor", async () => {
    const build = proposalBuild({
      versionId,
      os: "linux",
      turnOnCount: 4,
      state: "failed",
      failureKind: "replaced",
    });
    state.builds = [build];
    state.logPages.set(null, {
      text: "initial tail\n",
      before: null,
      detail: null,
    });
    const client = queryClient();
    renderSettings(client);
    expect(await screen.findByText("Replaced")).toBeTruthy();
    await openOnlyBuildLog();
    expect(await screen.findByText("initial tail")).toBeTruthy();

    const logQuery = client
      .getQueryCache()
      .findAll()
      .find((query) => query.queryKey[0] === "sandbox-setup-build-log");
    if (logQuery === undefined)
      throw new Error("Build log query was not cached");
    client.setQueryData(logQuery.queryKey, {
      pages: [
        {
          text: "old chain page\n",
          before: "older-chain-page",
          detail: null,
          index: 1,
        },
      ],
      pageParams: [{ index: 1, before: "old-chain-cursor" }],
    });
    expect(await screen.findByText("old chain page")).toBeTruthy();

    const tailPage = Promise.withResolvers<SandboxSetupBuildLogPage>();
    const oldPage = Promise.withResolvers<SandboxSetupBuildLogPage>();
    const oldPageReadFinished = Promise.withResolvers<void>();
    const tailReadStarted = Promise.withResolvers<void>();
    const oldReadStarted = Promise.withResolvers<void>();
    state.logReadGates.set(null, () => {
      tailReadStarted.resolve();
      return tailPage.promise.then((value) => ({ kind: "ok", value }));
    });
    state.logReadGates.set("old-chain-cursor", () => {
      oldReadStarted.resolve();
      return oldPage.promise.then((value) => {
        oldPageReadFinished.resolve();
        return { kind: "ok", value };
      });
    });

    const scroll = screen.getByRole("region", { name: "Open log" });
    fireEvent.scroll(scroll, { target: { scrollTop: 1 } });
    await tailReadStarted.promise;
    const oldChainRefetch = client.refetchQueries({
      queryKey: logQuery.queryKey,
      exact: true,
    });
    await oldReadStarted.promise;
    const cursorWrites = vi.spyOn(Map.prototype, "set");
    onTestFinished(() => cursorWrites.mockRestore());

    tailPage.resolve({ text: "fresh tail page\n", before: null, detail: null });
    await waitFor(() =>
      expect(client.getQueryData(logQuery.queryKey)).toEqual({
        pages: [
          {
            text: "fresh tail page\n",
            before: null,
            detail: null,
            index: 0,
          },
        ],
        pageParams: [{ index: 0, before: null }],
      }),
    );

    await act(async () => {
      oldPage.resolve({
        text: "late old page\n",
        before: "late-old-cursor",
        detail: null,
      });
      await oldPage.promise;
      await oldPageReadFinished.promise;
    });
    await oldChainRefetch;
    expect(client.getQueryData(logQuery.queryKey)).toEqual({
      pages: [
        {
          text: "fresh tail page\n",
          before: null,
          detail: null,
          index: 0,
        },
      ],
      pageParams: [{ index: 0, before: null }],
    });
    expect(
      cursorWrites.mock.calls.some(
        ([key, value]) => key === 1 && value === "old-chain-cursor",
      ),
    ).toBe(false);
  });

  it("keeps an 8 MiB log line bounded while Open log can still reach its start", async () => {
    // The server page is two 256 KiB pieces. An 8,700,001-byte line is many
    // of those pages. The view keeps four. jsdom does not lay the pane out, so
    // the region reports the height a real overflow pane has for this line.
    const pieceBytes = 256 * 1024;
    const pageBytes = pieceBytes * 2;
    const lineBytes = 8_700_001;
    const startMark = "LINE-START-";
    const endMark = "-LINE-END";
    const line =
      startMark +
      "x".repeat(lineBytes - startMark.length - endMark.length) +
      endMark;
    const chunks: string[] = [];
    for (let offset = 0; offset < line.length; offset += pageBytes) {
      chunks.push(line.slice(offset, offset + pageBytes));
    }
    const newest = chunks.length - 1;
    const pages = chunks.map((text, index) => ({
      text,
      key: index === newest ? null : `log-page-${index}`,
      before: index === 0 ? null : `log-page-${index - 1}`,
    }));
    for (const page of pages.toReversed()) {
      state.logPages.set(page.key, {
        text: page.text,
        before: page.before,
        detail: null,
      });
    }
    const build = proposalBuild({
      versionId,
      os: "linux",
      turnOnCount: 4,
      state: "failed",
      failureKind: "script",
    });
    state.builds = [build];
    const scrollHeight = vi
      .spyOn(HTMLElement.prototype, "scrollHeight", "get")
      .mockImplementation(function (this: HTMLElement) {
        return this.getAttribute("aria-label") === "Open log" ? 4_000 : 0;
      });
    try {
      renderSettings(queryClient());

      await openOnlyBuildLog();
      const scroll = await screen.findByRole("region", { name: "Open log" });
      const bounded = (): void => {
        expect(
          scroll.querySelectorAll("[data-log-page]").length,
        ).toBeLessThanOrEqual(4);
        expect(scroll.textContent.length).toBeLessThan(lineBytes);
      };
      await waitFor(() => {
        expect(scroll.textContent.includes(endMark)).toBe(true);
      });
      bounded();
      expect(scroll.textContent.includes(startMark)).toBe(false);
      // The pane opens at the end. Older text loads from the top, then PageUp.
      expect(scroll.scrollTop).toBeGreaterThan(0);
      scroll.focus();
      const shownPages = (): string =>
        Array.from(scroll.querySelectorAll("[data-log-page]"), (page) =>
          page.getAttribute("data-log-page"),
        ).join(",");
      let steps = 0;
      while (!scroll.textContent.includes(startMark)) {
        steps += 1;
        if (steps > chunks.length) {
          throw new Error(
            `Open log did not reach the start of the line (pages ${shownPages()})`,
          );
        }
        const shown = shownPages();
        if (scroll.scrollTop > 0) {
          scroll.scrollTop = 0;
          fireEvent.scroll(scroll);
        } else {
          fireEvent.keyDown(scroll, { key: "PageUp" });
        }
        await waitFor(() => {
          expect(shownPages()).not.toBe(shown);
        });
        bounded();
      }
      expect(scroll.textContent.includes(startMark)).toBe(true);
      bounded();
    } finally {
      scrollHeight.mockRestore();
    }
  });

  it("uses closed failure kinds for Fix and Replaced in mixed history", async () => {
    state.fixOpenerAvailable = true;
    const failures = ["script", "platform", "stopped", "replaced"] as const;
    const failed = failures.map((failureKind, index) =>
      proposalBuild({
        versionId:
          index === 0
            ? versionId
            : `55555555-5555-4555-8555-55555555555${index}`,
        os: "linux",
        turnOnCount: 4,
        state: "failed",
        failureKind,
      }),
    );
    const previous = proposalBuild({
      versionId: "55555555-5555-4555-8555-555555555559",
      os: "linux",
      turnOnCount: 4,
      state: "built",
      failureKind: null,
    });
    state.builds = [...failed, previous];
    state.accountResponses.set("settings", {
      status: 200,
      body: {
        ...approvedSettings,
        history: state.builds.map((build, index) => ({
          ...approvedSettings.approved,
          versionId: build.versionId,
          approver: {
            ...approvedSettings.approved.approver,
            displayName: `approver-${index}`,
          },
        })),
      },
    });
    renderSettings(queryClient());
    await screen.findByRole("region", { name: "Builds" });
    for (const [index, build] of state.builds.entries()) {
      const row = buildRow(`Linux · by approver-${index}`);
      const items = buildMenuItems(row);
      expect(items).toContain("Open log");
      expect(items.includes("Fix with an agent")).toBe(
        build.failureKind === "script",
      );
      expect(within(row).queryByText("Replaced") !== null).toBe(
        build.failureKind === "replaced",
      );
    }
  });

  it("shows five builds, then five more for each press of Show older until none are left", async () => {
    // Listed oldest first, so the order on screen is the list's own.
    state.builds = Array.from({ length: 12 }, (_, index) => ({
      ...proposalBuild({
        versionId,
        os: "linux",
        turnOnCount: 4,
        state: "built",
        failureKind: null,
      }),
      buildId: `build-${index}`,
      endedAt: index + 1,
      costMillicredits: (index + 1) * 1000,
    }));
    renderSettings(queryClient());
    const builds = within(
      await screen.findByRole("region", { name: "Builds" }),
    );
    const rowMenus = () =>
      builds.getAllByRole("button", { name: /^Actions for the / });
    expect(rowMenus()).toHaveLength(5);

    fireEvent.click(builds.getByRole("button", { name: "Show older" }));
    expect(
      builds.getAllByText(/ credits$/).map((cost) => cost.textContent),
    ).toEqual(
      [12, 11, 10, 9, 8, 7, 6, 5, 4, 3].map(
        (credits) => `${formatCredits(credits * 1000)} credits`,
      ),
    );

    fireEvent.click(builds.getByRole("button", { name: "Show older" }));
    expect(rowMenus()).toHaveLength(12);
    expect(builds.queryByRole("button", { name: "Show older" })).toBeNull();
  });

  it("announces a build outcome from its dot only when the row does not show it as text", async () => {
    state.builds = (
      [
        { state: "failed", failureKind: "script", endedAt: 3 },
        { state: "built", failureKind: null, endedAt: 2 },
        { state: "failed", failureKind: "stopped", endedAt: 1 },
      ] as const
    ).map(({ endedAt, ...outcome }) => ({
      ...proposalBuild({
        versionId,
        os: "linux",
        turnOnCount: 4,
        ...outcome,
      }),
      endedAt,
    }));
    renderSettings(queryClient());
    await screen.findByRole("region", { name: "Builds" });
    const [failed, built, stopped] = buildRows();

    expect(within(built).getByRole("img", { name: "Built" })).toBeTruthy();
    expect(within(built).queryByText("Built")).toBeNull();
    expect(within(stopped).getByRole("img", { name: "Stopped" })).toBeTruthy();
    expect(within(stopped).queryByText("Stopped")).toBeNull();
    expect(within(failed).getByText("Failed")).toBeTruthy();
    expect(within(failed).queryByRole("img")).toBeNull();
  });

  it("says Queued in a queued build's row only while the build has no time to show", async () => {
    const queued = proposalBuild({
      versionId,
      os: "linux",
      turnOnCount: 4,
      state: "queued",
      failureKind: null,
    });
    state.builds = [
      { ...queued, buildId: "timed" },
      { ...queued, buildId: "untimed", startedAt: null, endedAt: null },
    ];
    renderSettings(queryClient());
    await screen.findByRole("region", { name: "Builds" });
    const [untimed, timed] = buildRows();

    expect(within(untimed).getByText("Queued")).toBeTruthy();
    expect(within(untimed).queryByRole("img")).toBeNull();
    expect(within(timed).queryByText("Queued")).toBeNull();
    expect(within(timed).getByRole("img", { name: "Queued" })).toBeTruthy();
  });

  it("keeps an open log open when a newer build pushes its row out of the shown rows", async () => {
    const build = proposalBuild({
      versionId,
      os: "linux",
      turnOnCount: 4,
      state: "built",
      failureKind: null,
    });
    const buildEndedAt = (at: number) => ({
      ...build,
      buildId: `build-${at}`,
      endedAt: at,
    });
    state.builds = [5, 4, 3, 2, 1].map(buildEndedAt);
    state.logPages.set(null, {
      text: "the oldest build's log\n",
      before: null,
      detail: null,
    });
    const client = queryClient();
    renderSettings(client);
    await screen.findByRole("region", { name: "Builds" });
    const oldest = buildRows()[4];
    fireEvent.click(
      within(openBuildMenu(oldest)).getByRole("menuitem", { name: "Open log" }),
    );
    expect(await screen.findByText("the oldest build's log")).toBeTruthy();

    state.builds = [buildEndedAt(6), ...state.builds];
    await refetchAndRender(client, {
      queryKey: sandboxSetupQueryKeys.environment(state.userId, environmentId),
    });

    expect(oldest.isConnected).toBe(false);
    expect(
      within(screen.getByRole("dialog")).getByText("the oldest build's log"),
    ).toBeTruthy();
    expect(state.logReads).toEqual([
      { environmentId, buildId: "build-1", before: null },
    ]);
  });

  it("uses the newest build across the Builds list and the stamped card", async () => {
    state.fixOpenerAvailable = true;
    const olderFailure = {
      ...proposalBuild({
        versionId,
        os: "linux",
        turnOnCount: 4,
        state: "failed",
        failureKind: "script",
      }),
      buildNumber: 4,
      endedAt: 1,
    };
    const newestBuild = {
      ...proposalBuild({
        versionId,
        os: "linux",
        turnOnCount: 5,
        state: "built",
        failureKind: null,
      }),
      endedAt: 2,
    };
    state.builds = [newestBuild, olderFailure];
    state.accountResponses.set("settings", {
      status: 200,
      body: {
        ...approvedSettings,
        setup: { enabled: true, turnOnCount: 5 },
        history: [approvedSettings.approved],
      },
    });
    state.accountResponses.set("version", {
      status: 200,
      body: {
        ...approvedVersionRead(),
        setup: { enabled: true, turnOnCount: 5 },
      },
    });
    const client = queryClient();
    renderSettings(client);
    renderStampedProposal(client);

    await screen.findByRole("button", { name: /Image ready/ });
    const card = await openSavedSetup();
    expect(
      within(card).queryByRole("button", { name: "Fix with an agent" }),
    ).toBeNull();

    const rows = buildRows();
    if (rows.length < 2) throw new Error("Expected the earlier build row");
    expect(buildMenuItems(rows[1])).toEqual(["Open log"]);
    client.clear();
  });

  it("shows a pre-flip script failure in the card and Settings at the next count", async () => {
    state.fixOpenerAvailable = true;
    const failed = proposalBuild({
      versionId,
      os: "linux",
      turnOnCount: 4,
      state: "failed",
      failureKind: "script",
    });
    const repository = { owner: "acme", repo: "widget" };
    state.builds = [failed];
    state.accountResponses.set("version", {
      status: 200,
      body: {
        ...approvedVersionRead(),
        setup: { enabled: true, turnOnCount: 5 },
      },
    });
    const settingsAtNextCount = {
      ...approvedSettings,
      setup: { enabled: true, turnOnCount: 5 },
      approved: { ...approvedSettings.approved, repositories: [repository] },
      history: [{ ...approvedSettings.approved, repositories: [repository] }],
    };
    const cloud = makeCloud();
    state.auth = makeAuth({
      ...cloud,
      transport: (request) => {
        if (new URL(request.url).pathname.split("/").at(-1) !== "settings")
          return cloud.transport(request);
        state.accountCalls.push({
          operation: "settings",
          method: request.method,
          body: request.body,
        });
        notifyCallListeners();
        if (isWindowsRequest(request))
          return Promise.resolve({
            status: 404,
            text: JSON.stringify({
              statusCode: 404,
              error: "Not Found",
              message: "Route POST:/api/v3/sandbox-setup/settings not found",
            }),
          });
        return Promise.resolve({
          status: 200,
          text: JSON.stringify(settingsAtNextCount),
        });
      },
    });
    const client = queryClient();
    renderSettings(client);
    renderStampedProposal(client);

    await screen.findByRole("region", { name: "Builds" });
    expect(
      client.getQueryData(
        sandboxSetupQueryKeys.settings(state.auth, "setup-user", {
          environmentId,
          os: "linux",
        }),
      ),
    ).toMatchObject({
      setup: { enabled: true, turnOnCount: 5 },
      approved: { versionId, repositories: [repository] },
      running: null,
    });
    expect(
      client.getQueryData(
        sandboxSetupQueryKeys.builds(state.auth, "setup-user", environmentId),
      ),
    ).toEqual([failed]);
    const proposalCard = await failedSavedSetup();
    expect(
      await within(proposalCard).findByRole("button", { name: "Open log" }),
    ).toBeTruthy();
    expect(within(proposalCard).getByText("Image did not build")).toBeTruthy();
    expect(
      within(proposalCard).getByRole("button", { name: "Rebuild" }),
    ).toBeTruthy();
    expect(buildMenuItems(buildRows()[0])).toContain("Fix with an agent");
    const repositories = screen.getByRole("region", { name: "Repositories" });
    expect(within(repositories).getByText("acme/widget")).toBeTruthy();
    expect(within(repositories).getByText("Build failed")).toBeTruthy();
    client.clear();
  });

  it("opens the platform failure log from the approved proposal card", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: approvedVersionRead(),
    });
    const build = proposalBuild({
      versionId,
      os: "linux",
      turnOnCount: 4,
      state: "failed",
      failureKind: "platform",
    });
    state.builds = [build];
    state.logPages.set(null, {
      text: "build output",
      before: null,
      detail: null,
    });
    renderStampedProposal(queryClient());

    const card = await openSavedSetup();
    fireEvent.click(
      await within(card).findByRole("button", { name: "Open log" }),
    );
    expect(await screen.findByText("build output")).toBeTruthy();
    expect(state.logReads).toEqual([
      {
        environmentId: sandboxSetupProposalStamp.environmentId,
        buildId: build.buildId,
        before: null,
      },
    ]);
    expect(
      screen.queryByRole("button", { name: "Fix with an agent" }),
    ).toBeNull();
  });

  const currentScript = "echo current";
  const editedScript = "echo new version";
  const winningVersionId = "66666666-6666-4666-8666-666666666666";
  const approvedScript = {
    ...approvedSettings.approved,
    script: currentScript,
  };

  function versionReadNeedingSecrets(readVersionId: string, script: string) {
    const read = approvedVersionRead();
    return {
      ...read,
      version: {
        ...read.version,
        versionId: readVersionId,
        content: { ...read.version.content, script, needsSecrets: true },
      },
    };
  }

  /**
   * Opens Settings on an approved script, types an edit and sets up what the
   * server answers once it is saved: `winningScript` as the approved one.
   */
  async function editApprovedScript(
    client: QueryClient,
    reply: {
      readonly status: number;
      readonly body: unknown;
      readonly winningScript: string;
    },
  ): Promise<HTMLElement> {
    state.accountResponses.set("settings", {
      status: 200,
      body: { ...approvedSettings, approved: approvedScript },
    });
    state.accountResponses.set("version", {
      status: 200,
      body: versionReadNeedingSecrets(versionId, currentScript),
    });
    state.accountResponses.set("edit", reply);
    renderSettings(client);

    await screen.findByRole("region", { name: "Setup" });
    const editor = scriptEditor("Linux");
    expect(scriptText(editor)).toBe(currentScript);
    expect(saveButton().disabled).toBe(true);
    typeScript(editor, editedScript);
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    state.accountResponses.set("settings", {
      status: 200,
      body: {
        ...approvedSettings,
        approved: {
          ...approvedScript,
          versionId: winningVersionId,
          script: reply.winningScript,
        },
      },
    });
    state.accountResponses.set("version", {
      status: 200,
      body: versionReadNeedingSecrets(winningVersionId, reply.winningScript),
    });
    return editor;
  }

  const editRequests = () =>
    state.accountCalls.filter(({ operation }) => operation === "edit");

  const editRequest = {
    operation: "edit",
    method: "POST",
    body: {
      environmentId,
      os: "linux",
      turnOnCount: 4,
      baseVersionId: versionId,
      script: editedScript,
      needsSecrets: true,
    },
  };

  it("sends one edit of the approved script for two presses of Save", async () => {
    const editor = await editApprovedScript(queryClient(), {
      status: 200,
      body: {
        environmentId,
        os: "linux",
        versionId: winningVersionId,
        turnOnCount: 4,
        approvalNumber: 4,
      },
      winningScript: editedScript,
    });
    const save = saveButton();

    act(() => {
      fireEvent.click(save);
      fireEvent.click(save);
    });
    expect(save.getAttribute("aria-busy")).toBe("true");
    await waitFor(() => expect(save.getAttribute("aria-busy")).toBe("false"));

    expect(editRequests()).toEqual([editRequest]);
    expect(scriptText(editor)).toBe(editedScript);
    expect(save.disabled).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("refuses to save a stale edit until Discard and reload shows the new approved script", async () => {
    const winningScript = "echo approved by someone else";
    const editor = await editApprovedScript(queryClient(), {
      status: 409,
      body: { code: "setup_out_of_date" },
      winningScript,
    });
    const save = saveButton();

    fireEvent.click(save);
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Could not save setup.",
    );
    expect(scriptText(editor)).toBe(editedScript);
    expect(screen.getByText("Setup changed")).toBeTruthy();
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
    expect(editRequests()).toEqual([editRequest]);

    fireEvent.click(screen.getByRole("button", { name: "Discard and reload" }));

    await waitFor(() => expect(scriptText(editor)).toBe(winningScript));
    expect(screen.queryByText("Setup changed")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Discard and reload" }),
    ).toBeNull();
    typeScript(editor, "echo mine again");
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    expect(screen.queryByText("Setup changed")).toBeNull();
  });

  it("refuses to save an unsaved script once a settings read shows a newer approved version", async () => {
    const client = queryClient();
    const editor = await editApprovedScript(client, {
      status: 409,
      body: { code: "setup_out_of_date" },
      winningScript: "echo approved by someone else",
    });
    const winningVersionKey = sandboxSetupQueryKeys.version(
      state.auth,
      "setup-user",
      environmentId,
      winningVersionId,
    );
    const answered = cacheReaches(
      client,
      () => client.getQueryState(winningVersionKey)?.status === "success",
    );

    await refetchAndRender(client, {
      queryKey: sandboxSetupQueryKeys.settings(state.auth, "setup-user", {
        environmentId,
        os: "linux",
      }),
      exact: true,
    });
    await act(() => answered);

    expect(screen.getByText("Setup changed")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Discard and reload" }),
    ).toBeTruthy();
    expect(scriptText(editor)).toBe(editedScript);
    const save = saveButton();
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
    expect(editRequests()).toEqual([]);
  });

  it("keeps Save disabled until the version read says whether the script needs secrets", async () => {
    state.accountResponses.set("settings", {
      status: 200,
      body: { ...approvedSettings, approved: approvedScript },
    });
    state.heldOperations.add("version");
    const requested = callsReach(() =>
      state.accountCalls.some(({ operation }) => operation === "version"),
    );
    renderSettings(queryClient());
    await screen.findByRole("region", { name: "Setup" });
    await requested;

    typeScript(scriptEditor("Linux"), editedScript);
    expect(saveButton().disabled).toBe(true);

    for (const resolve of state.heldVersionResolvers)
      resolve({
        status: 200,
        text: JSON.stringify(
          versionReadNeedingSecrets(versionId, currentScript),
        ),
      });
    await waitFor(() => expect(saveButton().disabled).toBe(false));
  });

  it("shows a failed version read beside the script, and offers Save for the typed edit after Retry", async () => {
    state.accountResponses.set("settings", {
      status: 200,
      body: { ...approvedSettings, approved: approvedScript },
    });
    state.accountResponses.set("version", {
      status: 500,
      body: { statusCode: 500 },
    });
    renderSettings(queryClient());
    const box = within(
      await screen.findByRole("region", { name: "Setup script" }),
    );
    typeScript(scriptEditor("Linux"), editedScript);

    expect((await box.findByRole("alert")).textContent).toBe(
      "Could not load setup.",
    );
    expect(saveButton().disabled).toBe(true);

    state.accountResponses.set("version", {
      status: 200,
      body: versionReadNeedingSecrets(versionId, currentScript),
    });
    fireEvent.click(box.getByRole("button", { name: "Retry" }));

    await waitFor(() => expect(saveButton().disabled).toBe(false));
    expect(box.queryByRole("alert")).toBeNull();
    expect(scriptText(scriptEditor("Linux"))).toBe(editedScript);
  });

  it("keeps a draft across OS tabs and a hidden section, until the page that holds it goes", async () => {
    const editable = { ...approvedSettings, approved: approvedScript };
    state.accountResponses.set("settings", { status: 200, body: editable });
    state.accountResponses.set("version", {
      status: 200,
      body: versionReadNeedingSecrets(versionId, currentScript),
    });
    const client = queryClient();
    const view = renderSettings(client);
    await screen.findByRole("tab", { name: "Windows" });
    typeScript(scriptEditor("Linux"), editedScript);

    selectOs("Windows");
    expect(scriptText(scriptEditor("Windows"))).toBe(currentScript);
    selectOs("Linux");
    expect(scriptText(scriptEditor("Linux"))).toBe(editedScript);

    view.rerender(settingsTree(client, false, "page"));
    expect(screen.queryByRole("region", { name: "Setup" })).toBeNull();
    view.rerender(settingsTree(client, true, "page"));
    expect(scriptText(scriptEditor("Linux"))).toBe(editedScript);
    await waitFor(() => expect(saveButton().disabled).toBe(false));

    view.rerender(settingsTree(client, true, "another page"));
    await screen.findByRole("region", { name: "Setup" });
    expect(scriptText(scriptEditor("Linux"))).toBe(currentScript);
    expect(saveButton().disabled).toBe(true);
    client.clear();
  });

  it("shows a viewer the script read only, with only Open log on a build", async () => {
    state.fixOpenerAvailable = true;
    state.accountResponses.set("settings", {
      status: 200,
      body: {
        ...approvedSettings,
        canEdit: false,
        approved: approvedScript,
      },
    });
    state.builds = [
      proposalBuild({
        versionId,
        os: "linux",
        turnOnCount: 4,
        state: "failed",
        failureKind: "script",
      }),
      setupBuild({
        buildId: "linux-earlier",
        versionId: "55555555-5555-4555-8555-555555555555",
        os: "linux",
        buildNumber: 3,
        approvalNumber: 2,
      }),
    ];
    renderSettings(queryClient());
    await screen.findByRole("region", { name: "Builds" });

    const editor = scriptEditor("Linux");
    expect(scriptText(editor)).toBe(currentScript);
    expect(editor.getAttribute("contenteditable")).toBe("false");
    expect(editorView(editor).state.readOnly).toBe(true);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "More for the Linux script" }),
    ).toBeNull();
    expect(screen.getByText(/Only editors can change it\./)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Members" })).toBeTruthy();
    expect(buildRows().map(buildMenuItems)).toEqual([
      ["Open log"],
      ["Open log"],
    ]);
  });

  it("marks only the system with an approved setup, and tells a viewer given no script that only editors can see it", async () => {
    state.accountResponses.set("settings", {
      status: 200,
      body: { ...approvedSettings, canEdit: false },
    });
    state.accountResponses.set("windows-settings", {
      status: 200,
      body: { ...approvedSettings, canEdit: false, approved: null },
    });
    renderSettings(queryClient());

    expect(
      await screen.findByText("Only editors can see the script."),
    ).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    const windowsTab = await screen.findByRole("tab", { name: "Windows" });
    const linuxTab = screen.getByRole("tab", { name: "Linux" });
    expect(linuxTab.querySelector("[aria-hidden]")).not.toBeNull();
    expect(windowsTab.querySelector("[aria-hidden]")).toBeNull();
  });

  it.each([
    { who: "an editor", canEdit: true },
    { who: "a viewer", canEdit: false },
  ])(
    "offers Set up with an agent on a system with no script to $who only if they can edit",
    async ({ canEdit }) => {
      state.accountResponses.set("settings", {
        status: 200,
        body: { ...approvedSettings, canEdit, approved: null },
      });
      render(
        <QueryClientProvider client={queryClient()}>
          <SettingsPage
            shown
            onNewTask={{ linux: () => undefined, windows: null }}
          />
        </QueryClientProvider>,
      );

      expect(
        await screen.findByText(
          "Linux sandboxes start blank until an agent sets them up.",
        ),
      ).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Set up with an agent" }) !== null,
      ).toBe(canEdit);
    },
  );

  describe("setup offer across turn-on generations", () => {
    beforeEach(() => {
      state.fixOpenerAvailable = true;
    });

    it("reads the offer again when Settings report a new turn-on generation", async () => {
      state.accountResponses.set("read-decline", offerReply(4, false));
      const offer = renderOffer(queryClient(), 4);
      expect(
        await screen.findByRole("button", { name: "Not now" }),
      ).toBeTruthy();

      state.accountResponses.set("read-decline", offerReply(5, false));
      const secondRead = callsReach(
        () =>
          state.accountCalls.filter((call) => call.operation === "read-decline")
            .length === 2,
      );
      offer.showGeneration(5);

      await act(() => secondRead);
      expect(
        await screen.findByRole("button", { name: "Not now" }),
      ).toBeTruthy();
    });

    it("keeps the offer, with the error beside it, when a later decline read fails", async () => {
      state.accountResponses.set("read-decline", offerReply(4, false));
      const client = queryClient();
      renderOffer(client, 4);
      const notNow = await screen.findByRole("button", { name: "Not now" });

      state.accountResponses.set("read-decline", {
        status: 500,
        body: { statusCode: 500 },
      });
      await refetchAndRender(client, {
        queryKey: sandboxSetupQueryKeys.environment(
          "setup-user",
          environmentId,
        ),
      });

      expect(screen.getByRole("button", { name: "Not now" })).toBe(notNow);
      expect(screen.getByText("Could not load setup.")).toBeTruthy();
    });

    it("draws no offer, reading nothing, once setup reads are disabled, and draws it again once they return", async () => {
      state.accountResponses.set("read-decline", offerReply(4, false));
      const client = queryClient();
      const offer = renderOffer(client, 4);
      expect(
        await screen.findByRole("button", { name: "Not now" }),
      ).toBeTruthy();

      state.signedIn = false;
      offer.showGeneration(4);

      expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();
      expect(client.isFetching({ queryKey: ["sandbox-setup"] })).toBe(0);

      state.signedIn = true;
      offer.showGeneration(4);
      expect(
        await screen.findByRole("button", { name: "Not now" }),
      ).toBeTruthy();
    });

    it("does not hide a later generation's offer after a decline of the earlier one", async () => {
      state.accountResponses.set("read-decline", offerReply(4, false));
      state.accountResponses.set("decline", offerReply(4, true));
      const offer = renderOffer(queryClient(), 4);
      fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
      await waitFor(() =>
        expect(screen.queryByRole("button", { name: "Not now" })).toBeNull(),
      );
      expect(
        state.accountCalls.find((call) => call.operation === "decline")?.body,
      ).toMatchObject({ turnOnCount: 4 });

      state.accountResponses.set("read-decline", offerReply(5, false));
      offer.showGeneration(5);

      expect(
        await screen.findByRole("button", { name: "Not now" }),
      ).toBeTruthy();
    });
  });

  it("lists a repository once across states, ignoring case, and keeps its written casing", async () => {
    state.accountResponses.set("settings", {
      status: 200,
      body: {
        ...settings,
        waiting: [],
        waitingRepositories: [{ owner: "acme", repo: "widget" }],
        running: {
          versionId,
          approvalNumber: 3,
          buildNumber: 5,
          heldLock: null,
          repositories: [{ owner: "Acme", repo: "Widget" }],
        },
      },
    });
    renderSettings(queryClient());

    const name = await screen.findByText("Acme/Widget");
    const row = name.closest("li");
    if (row === null) throw new Error("Repository row is missing");
    expect(within(row).getByText("Included")).toBeTruthy();
    expect(within(row).queryByText("Waiting")).toBeNull();
    expect(screen.queryAllByText(/^acme\/widget$/i)).toHaveLength(1);
  });

  it("hides an uncoded old Settings route 404", async () => {
    state.accountResponses.set("settings", {
      status: 404,
      body: {
        statusCode: 404,
        error: "Not Found",
        message: "Route POST:/api/v3/sandbox-setup/settings not found",
      },
    });
    const client = queryClient();
    renderSettings(client);

    await refetchAndRender(client, {
      queryKey: sandboxSetupQueryKeys.environment("setup-user", environmentId),
      type: "active",
    });

    for (const os of ["linux", "windows"] as const)
      expect(
        client.getQueryData(
          sandboxSetupQueryKeys.settings(state.auth, "setup-user", {
            environmentId,
            os,
          }),
        ),
      ).toBeNull();
    expect(screen.queryByRole("region", { name: "Setup" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("hides an uncoded old version route 404 without reading Settings or builds", async () => {
    state.accountResponses.set("version", {
      status: 404,
      body: {
        statusCode: 404,
        error: "Not Found",
        message: "Route POST:/api/v3/sandbox-setup/version not found",
      },
    });
    const client = queryClient();
    renderStampedProposal(client);

    const versionKey = sandboxSetupQueryKeys.version(
      state.auth,
      "setup-user",
      sandboxSetupProposalStamp.environmentId,
      sandboxSetupProposalStamp.versionId,
    );
    await refetchAndRender(client, { queryKey: versionKey, exact: true });

    expect(client.getQueryData(versionKey)).toBeNull();
    const versionRead = {
      operation: "version",
      method: "POST",
      body: {
        environmentId: sandboxSetupProposalStamp.environmentId,
        versionId: sandboxSetupProposalStamp.versionId,
      },
    };
    expect(state.accountCalls.length).toBeGreaterThan(0);
    expect(state.accountCalls).toEqual(
      state.accountCalls.map(() => versionRead),
    );
    expect(state.buildListCalls).toEqual([]);
    expect(screen.queryByRole("alert")).toBeNull();
    client.clear();
  });

  describe("a stamped Propose call draws one thing", () => {
    const versionKey = () =>
      sandboxSetupQueryKeys.version(
        state.auth,
        "setup-user",
        sandboxSetupProposalStamp.environmentId,
        sandboxSetupProposalStamp.versionId,
      );

    it.each([
      [
        "setup is off",
        {
          status: 200,
          body: {
            ...approvedVersionRead(),
            setup: { enabled: false, turnOnCount: 4 },
          },
        },
      ],
      [
        "there is no such route",
        {
          status: 404,
          body: {
            statusCode: 404,
            error: "Not Found",
            message: "Route POST:/api/v3/sandbox-setup/version not found",
          },
        },
      ],
    ] as const)("draws nothing when %s", async (_label, response) => {
      state.accountResponses.set("version", response);
      const client = queryClient();
      const answered = cacheReaches(
        client,
        () => client.getQueryState(versionKey())?.status === "success",
      );
      renderAssistantTool(client, stampedProposeTool);
      await act(() => answered);
      await refetchAndRender(client, { queryKey: versionKey(), exact: true });

      expect(stampedDrawing()).toBe("neither");
      client.clear();
    });

    it("draws nothing while the setup check has no answer yet", async () => {
      state.heldOperations.add("version");
      const client = queryClient();
      const requested = callsReach(() => state.accountCalls.length > 0);
      renderAssistantTool(client, stampedProposeTool);
      await act(() => requested);
      expect(state.accountCalls.map(({ operation }) => operation)).toEqual([
        "version",
      ]);

      expect(client.getQueryState(versionKey())?.fetchStatus).toBe("fetching");
      expect(stampedDrawing()).toBe("neither");
      client.clear();
    });

    it("draws nothing signed out, reading nothing", () => {
      state.signedIn = false;
      renderAssistantTool(queryClient(), stampedProposeTool);

      expect(state.accountCalls).toEqual([]);
      expect(stampedDrawing()).toBe("neither");
    });

    it("draws nothing while setup reads are disabled, and restores the card once they return", async () => {
      state.accountResponses.set("version", {
        status: 200,
        body: approvedVersionRead(),
      });
      state.accountResponses.set("settings", {
        status: 200,
        body: approvedSettings,
      });
      const client = queryClient();
      const view = renderAssistantTool(client, stampedProposeTool);
      expect(
        await screen.findByRole("button", { name: /Image: queued/ }),
      ).toBeTruthy();
      expect(stampedDrawing()).toBe("card");

      state.signedIn = false;
      view.rerender(assistantToolTree(client, stampedProposeTool));

      expect(stampedDrawing()).toBe("neither");
      expect(client.isFetching({ queryKey: ["sandbox-setup"] })).toBe(0);

      state.signedIn = true;
      view.rerender(assistantToolTree(client, stampedProposeTool));
      expect(
        await screen.findByRole("button", { name: /Image: queued/ }),
      ).toBeTruthy();
      expect(stampedDrawing()).toBe("card");
      client.clear();
    });

    it("keeps the card, with one error line, through failed checks once setup has answered on", async () => {
      state.accountResponses.set("version", {
        status: 200,
        body: approvedVersionRead(),
      });
      state.accountResponses.set("settings", {
        status: 200,
        body: approvedSettings,
      });
      const client = queryClient();
      renderAssistantTool(client, stampedProposeTool);
      expect(
        await screen.findByRole("button", { name: /Image: queued/ }),
      ).toBeTruthy();
      expect(stampedDrawing()).toBe("card");

      state.accountResponses.set("version", {
        status: 500,
        body: { statusCode: 500 },
      });
      state.buildsReply = "unavailable";
      await refetchAndRender(client, {
        queryKey: sandboxSetupQueryKeys.environment(
          "setup-user",
          sandboxSetupProposalStamp.environmentId,
        ),
      });

      expect(stampedDrawing()).toBe("card");
      expect(
        screen.getByRole("button", { name: /Image: queued/ }),
      ).toBeTruthy();
      expect(screen.getAllByText("Could not load setup.")).toHaveLength(1);
      client.clear();
    });

    it("draws nothing until a pending settings check answers that setup is on", async () => {
      state.accountResponses.set("version", {
        status: 200,
        body: approvedVersionRead(),
      });
      state.heldOperations.add("settings");
      const client = queryClient();
      const settingsKey = sandboxSetupQueryKeys.settings(
        state.auth,
        "setup-user",
        {
          environmentId: sandboxSetupProposalStamp.environmentId,
          os: "linux",
        },
      );
      const requested = callsReach(() =>
        state.accountCalls.some((call) => call.operation === "settings"),
      );
      const view = renderAssistantTool(client, stampedProposeTool);
      await act(() => requested);

      expect(client.getQueryState(settingsKey)?.fetchStatus).toBe("fetching");
      expect(stampedDrawing()).toBe("neither");
      state.heldOperations.delete("settings");
      const resolveSettings = state.heldSettingsResolvers.shift();
      if (resolveSettings === undefined)
        throw new Error("The held settings read has no resolver");
      const answered = cacheReaches(
        client,
        () => client.getQueryState(settingsKey)?.status === "success",
      );
      await act(async () => {
        resolveSettings({
          status: 200,
          text: JSON.stringify(approvedSettings),
        });
        await answered;
      });
      view.rerender(assistantToolTree(client, stampedProposeTool));

      expect(client.getQueryData(settingsKey)).toMatchObject({
        setup: { enabled: true },
      });
      expect(stampedDrawing()).toBe("card");
      expect(screen.queryByRole("alert")).toBeNull();
      client.clear();
    });

    it("shows the card head after a failed settings check, then the card when settings answers on", async () => {
      state.accountResponses.set("version", {
        status: 200,
        body: approvedVersionRead(),
      });
      state.accountResponses.set("settings", {
        status: 500,
        body: { statusCode: 500 },
      });
      const client = queryClient();
      const settingsKey = sandboxSetupQueryKeys.settings(
        state.auth,
        "setup-user",
        {
          environmentId: sandboxSetupProposalStamp.environmentId,
          os: "linux",
        },
      );
      client.setQueryDefaults(settingsKey, {
        refetchOnMount: false,
        retryOnMount: false,
      });
      const failed = cacheReaches(client, () => {
        const query = client.getQueryState(settingsKey);
        return query?.status === "error" && query.fetchStatus === "idle";
      });
      notifyInline();
      renderAssistantTool(client, stampedProposeTool);
      await act(() => failed);

      expect(client.getQueryState(settingsKey)?.status).toBe("error");
      expect(client.getQueryData(settingsKey)).toBeUndefined();
      expect(await screen.findByText("Could not load setup.")).toBeTruthy();
      expect(stampedDrawing()).toBe("card");

      state.accountResponses.set("settings", {
        status: 200,
        body: approvedSettings,
      });
      await refetchAndRender(client, { queryKey: settingsKey, exact: true });

      expect(client.getQueryData(settingsKey)).toMatchObject({
        setup: { enabled: true },
      });
      expect(stampedDrawing()).toBe("card");
      expect(screen.queryByText("Could not load setup.")).toBeNull();
      client.clear();
    });

    it("draws an approved card without an image status when the builds route is missing", async () => {
      state.accountResponses.set("version", {
        status: 200,
        body: approvedVersionRead(),
      });
      state.accountResponses.set("settings", {
        status: 200,
        body: approvedSettings,
      });
      state.buildsReply = "route-missing";
      const client = queryClient();
      const listed = callsReach(() => state.buildListCalls.length > 0);
      renderAssistantTool(client, stampedProposeTool);
      await act(() => listed);
      expect(state.buildListCalls).toHaveLength(1);
      await refetchAndRender(client, {
        queryKey: sandboxSetupQueryKeys.builds(
          state.auth,
          "setup-user",
          sandboxSetupProposalStamp.environmentId,
        ),
        exact: true,
      });

      expect(stampedDrawing()).toBe("card");
      expect(screen.queryByText(/^Image/)).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
      client.clear();
    });

    it("draws the card's head for a ready version whose script the viewer may not read", async () => {
      state.accountResponses.set("version", {
        status: 200,
        body: {
          setup: { enabled: true, turnOnCount: 4 },
          version: {
            versionId,
            os: "linux",
            state: "ready",
            current: true,
            replaced: false,
            sender: null,
            approver: null,
            discarder: null,
          },
        },
      });
      state.accountResponses.set("settings", { status: 200, body: settings });
      const client = queryClient();
      renderAssistantTool(client, stampedProposeTool);

      expect(await screen.findByText(/^Setup for /)).toBeTruthy();
      expect(stampedDrawing()).toBe("card");
      expect(screen.queryByRole("button")).toBeNull();
      client.clear();
    });
  });

  it("does not request setup data for an old-host tool frame without a proposal stamp", () => {
    render(
      <QueryClientProvider client={queryClient()}>
        <AssistantSegment
          id={proposeTool.id}
          segment={proposeTool}
          backgroundToolBlockIds={new Set()}
          nextStepActions={null}
          forkAction={null}
          interviewDeliveryRetry={null}
          harnessId={null}
          turnId={null}
          settledNotice={null}
          settledNoticeFindUnitId={null}
          backgroundCard={null}
        />
      </QueryClientProvider>,
    );

    expect(state.accountCalls).toEqual([]);
    expect(state.buildListCalls).toEqual([]);
  });

  it.each([
    ["500", { status: 500, body: { statusCode: 500 } }],
    ["offline", null],
  ] as const)(
    "shows a Settings service error for %s only once setup has answered on",
    async (_label, response) => {
      const failChecks = () => {
        if (response !== null) state.accountResponses.set("settings", response);
        state.offline = response === null;
      };
      failChecks();
      const client = queryClient();
      const linuxSettings = sandboxSetupQueryKeys.settings(
        state.auth,
        "setup-user",
        { environmentId, os: "linux" },
      );
      const failed = cacheReaches(
        client,
        () => client.getQueryState(linuxSettings)?.status === "error",
      );
      renderSettings(client);
      await act(() => failed);
      const environment = {
        queryKey: sandboxSetupQueryKeys.environment(
          "setup-user",
          environmentId,
        ),
        type: "active",
      } as const;
      await refetchAndRender(client, environment);

      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByRole("region", { name: "Setup" })).toBeNull();

      state.offline = false;
      state.accountResponses.delete("settings");
      await refetchAndRender(client, environment);
      expect(await screen.findByRole("region", { name: "Setup" })).toBeTruthy();

      failChecks();
      await refetchAndRender(client, environment);
      expect(screen.getByText("Could not load setup.")).toBeTruthy();
    },
  );

  it("draws nothing for a stamped call whose first version read fails, and the card with the error once it has answered on", async () => {
    state.accountResponses.set("version", {
      status: 500,
      body: { statusCode: 500 },
    });
    const client = queryClient();
    const versionKey = sandboxSetupQueryKeys.version(
      state.auth,
      "setup-user",
      sandboxSetupProposalStamp.environmentId,
      sandboxSetupProposalStamp.versionId,
    );
    const failed = cacheReaches(
      client,
      () => client.getQueryState(versionKey)?.status === "error",
    );
    renderAssistantTool(client, stampedProposeTool);
    await act(() => failed);
    await refetchAndRender(client, { queryKey: versionKey, exact: true });

    expect(stampedDrawing()).toBe("neither");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(state.accountCalls.map(({ operation }) => operation)).toEqual([
      "version",
      "version",
    ]);

    state.accountResponses.set("settings", {
      status: 200,
      body: approvedSettings,
    });
    state.accountResponses.set("version", {
      status: 200,
      body: approvedVersionRead(),
    });
    await refetchAndRender(client, { queryKey: versionKey, exact: true });
    expect(
      await screen.findByRole("button", { name: /Image: queued/ }),
    ).toBeTruthy();

    state.accountResponses.set("version", {
      status: 500,
      body: { statusCode: 500 },
    });
    await refetchAndRender(client, { queryKey: versionKey, exact: true });
    expect(stampedDrawing()).toBe("card");
    expect(screen.getByText("Could not load setup.")).toBeTruthy();
    client.clear();
  });

  it("reads Settings again on focus but never on an interval after a no-route answer", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      focusManager.setFocused(undefined);
      vi.useRealTimers();
    });
    state.accountResponses.set("settings", {
      status: 404,
      body: {
        statusCode: 404,
        error: "Not Found",
        message: "Route POST:/api/v3/sandbox-setup/settings not found",
      },
    });
    const client = createAppQueryClient();
    renderSettings(client);
    const settingsReads = () =>
      state.accountCalls.filter(({ operation }) => operation === "settings")
        .length;
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(settingsReads()).toBe(2);
    await act(() => vi.advanceTimersByTimeAsync(61_000));
    expect(settingsReads()).toBe(2);

    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(settingsReads()).toBe(4);
    expect(state.buildListCalls).toEqual([]);
    client.clear();
  });

  it("reads an off Settings answer again every minute", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      focusManager.setFocused(undefined);
      vi.useRealTimers();
    });
    const client = createAppQueryClient();
    const buildsKey = sandboxSetupQueryKeys.builds(
      state.auth,
      "setup-user",
      environmentId,
    );
    const buildsLoaded = cacheReaches(client, () =>
      Array.isArray(client.getQueryData(buildsKey)),
    );
    notifyInline();
    renderSettings(client);
    const settingsReads = () =>
      state.accountCalls.filter(({ operation }) => operation === "settings")
        .length;
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(settingsReads()).toBe(2);
    await act(() => buildsLoaded);
    expect(screen.getByRole("region", { name: "Setup" })).toBeTruthy();

    state.accountResponses.set("settings", {
      status: 200,
      body: { ...settings, setup: { enabled: false, turnOnCount: 4 } },
    });
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(settingsReads()).toBe(3);
    expect(
      client.getQueryData(
        sandboxSetupQueryKeys.settings(state.auth, "setup-user", {
          environmentId,
          os: "linux",
        }),
      ),
    ).toMatchObject({ setup: { enabled: false, turnOnCount: 4 } });
    expect(screen.queryByRole("region", { name: "Setup" })).toBeNull();

    state.accountResponses.set("settings", {
      status: 200,
      body: { ...approvedSettings, setup: { enabled: true, turnOnCount: 5 } },
    });
    const onRead = callsReach(() => settingsReads() >= 4);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    await act(() => onRead);
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(settingsReads()).toBe(4);
    expect(
      client.getQueryData(
        sandboxSetupQueryKeys.settings(state.auth, "setup-user", {
          environmentId,
          os: "linux",
        }),
      ),
    ).toMatchObject({ setup: { enabled: true, turnOnCount: 5 } });
    expect(screen.getByRole("region", { name: "Setup" })).toBeTruthy();
    expect(state.buildListCalls.length).toBeGreaterThan(0);
    client.clear();
  });

  it("reads a switched-off stamped proposal every 60 seconds", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      focusManager.setFocused(undefined);
      vi.useRealTimers();
    });
    state.accountResponses.set("version", {
      status: 200,
      body: {
        ...approvedVersionRead(),
        setup: { enabled: false, turnOnCount: 4 },
      },
    });
    const client = createAppQueryClient();
    renderStampedProposal(client);
    const operations = () =>
      state.accountCalls.map(({ operation }) => operation);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(operations()).toEqual(["version"]);
    expect(stampedDrawing()).toBe("neither");

    await act(() => vi.advanceTimersByTimeAsync(59_999));
    expect(operations()).toEqual(["version"]);
    state.accountResponses.set("version", {
      status: 200,
      body: approvedVersionRead(),
    });
    state.accountResponses.set("settings", {
      status: 200,
      body: approvedSettings,
    });
    await act(() => vi.advanceTimersByTimeAsync(1));
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(operations().filter((operation) => operation === "version")).toEqual(
      ["version", "version"],
    );
    expect(stampedDrawing()).toBe("card");
    expect(
      client.getQueryData(
        sandboxSetupQueryKeys.version(
          state.auth,
          "setup-user",
          sandboxSetupProposalStamp.environmentId,
          sandboxSetupProposalStamp.versionId,
        ),
      ),
    ).toMatchObject({ setup: { enabled: true } });

    client.clear();
  });

  it("draws the same stamped card across off and on at the next turn-on count", async () => {
    const target = {
      environmentId: sandboxSetupProposalStamp.environmentId,
      os: "linux" as const,
    };
    const versionKey = sandboxSetupQueryKeys.version(
      state.auth,
      "setup-user",
      target.environmentId,
      sandboxSetupProposalStamp.versionId,
    );
    const settingsKey = sandboxSetupQueryKeys.settings(
      state.auth,
      "setup-user",
      target,
    );
    const client = queryClient();
    const oldFailure = proposalBuild({
      versionId,
      os: "linux",
      turnOnCount: 4,
      state: "failed",
      failureKind: "script",
    });
    state.builds = [oldFailure];
    state.logPages.set(null, {
      text: "failure from before the switch",
      before: null,
      detail: null,
    });
    state.accountResponses.set("version", {
      status: 200,
      body: {
        ...approvedVersionRead(),
        setup: { enabled: true, turnOnCount: 4 },
      },
    });
    state.accountResponses.set("settings", {
      status: 200,
      body: { ...approvedSettings, setup: { enabled: true, turnOnCount: 4 } },
    });
    renderStampedProposal(client);

    expect(
      await screen.findByRole("button", { name: /Image did not build/ }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open log" })).toBeTruthy();

    state.accountResponses.set("settings", {
      status: 200,
      body: { ...approvedSettings, setup: { enabled: false, turnOnCount: 4 } },
    });
    await refetchAndRender(client, { queryKey: settingsKey, exact: true });
    state.accountResponses.set("version", {
      status: 200,
      body: {
        ...approvedVersionRead(),
        setup: { enabled: false, turnOnCount: 4 },
      },
    });
    await refetchAndRender(client, { queryKey: versionKey, exact: true });
    expect(stampedDrawing()).toBe("neither");

    state.accountResponses.set("settings", {
      status: 200,
      body: { ...approvedSettings, setup: { enabled: true, turnOnCount: 5 } },
    });
    await refetchAndRender(client, {
      queryKey: settingsKey,
      exact: true,
      type: "all",
    });
    state.accountResponses.set("version", {
      status: 200,
      body: {
        ...approvedVersionRead(),
        setup: { enabled: true, turnOnCount: 5 },
      },
    });
    await refetchAndRender(client, { queryKey: versionKey, exact: true });

    expect(stampedDrawing()).toBe("card");
    const card = await failedSavedSetup();
    fireEvent.click(within(card).getByRole("button", { name: "Open log" }));
    expect(
      await screen.findByText("failure from before the switch"),
    ).toBeTruthy();
    expect(state.logReads).toEqual([
      {
        environmentId: target.environmentId,
        buildId: oldFailure.buildId,
        before: null,
      },
    ]);
    client.clear();
  });

  it("keeps an uncoded Settings route 404 hidden when the builds read has a cached error", async () => {
    const auth = makeAuth(makeCloud());
    state.auth = auth;
    state.accountResponses.set("settings", {
      status: 404,
      body: {
        statusCode: 404,
        error: "Not Found",
        message: "Route POST:/api/v3/sandbox-setup/settings not found",
      },
    });
    const client = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          gcTime: Number.POSITIVE_INFINITY,
          staleTime: Number.POSITIVE_INFINITY,
        },
      },
    });
    const buildsKey = sandboxSetupQueryKeys.builds(
      auth,
      "setup-user",
      environmentId,
    );
    await expect(
      client.fetchQuery(
        queryOptions({
          queryKey: buildsKey,
          queryFn: () =>
            Promise.reject(new Error("cached build request failure")),
        }),
      ),
    ).rejects.toThrow("cached build request failure");

    renderSettings(client);
    await refetchAndRender(client, {
      queryKey: sandboxSetupQueryKeys.environment("setup-user", environmentId),
      type: "active",
    });

    for (const os of ["linux", "windows"] as const)
      expect(
        client.getQueryData(
          sandboxSetupQueryKeys.settings(auth, "setup-user", {
            environmentId,
            os,
          }),
        ),
      ).toBeNull();
    expect(client.getQueryState(buildsKey)?.status).toBe("error");
    expect(screen.queryByRole("region", { name: "Setup" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps a disabled setup hidden when its builds read has a cached error", async () => {
    const auth = makeAuth(makeCloud());
    state.auth = auth;
    const client = queryClient();
    const settingsDisabled = {
      ...settings,
      setup: { enabled: false, turnOnCount: 4 },
    };
    for (const os of ["linux", "windows"] as const) {
      client.setQueryData(
        sandboxSetupQueryKeys.settings(auth, "setup-user", {
          environmentId,
          os,
        }),
        settingsDisabled,
      );
    }
    await expect(
      client.fetchQuery({
        queryKey: sandboxSetupQueryKeys.builds(
          auth,
          "setup-user",
          environmentId,
        ),
        queryFn: () =>
          Promise.reject(new Error("cached build request failure")),
      }),
    ).rejects.toThrow("cached build request failure");

    renderSettings(client);

    expect(screen.queryByRole("region", { name: "Setup" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps a switched-off setup hidden when a later poll fails", async () => {
    const disabledSetup = {
      ...settings,
      setup: { enabled: false, turnOnCount: 4 },
    };
    state.accountResponses.set("settings", {
      status: 200,
      body: disabledSetup,
    });
    const client = queryClient();
    const settingsKeys = (["linux", "windows"] as const).map((os) =>
      sandboxSetupQueryKeys.settings(state.auth, "setup-user", {
        environmentId,
        os,
      }),
    );
    const answered = cacheReaches(client, () =>
      settingsKeys.every(
        (key) => client.getQueryState(key)?.status === "success",
      ),
    );
    renderSettings(client);
    await act(() => answered);
    for (const key of settingsKeys)
      expect(client.getQueryData(key)).toEqual(disabledSetup);

    state.accountResponses.set("settings", {
      status: 500,
      body: { statusCode: 500 },
    });
    await refetchAndRender(client, {
      queryKey: sandboxSetupQueryKeys.environment("setup-user", environmentId),
      type: "active",
    });

    for (const key of settingsKeys)
      expect(client.getQueryState(key)?.status).toBe("error");
    expect(screen.queryByText("Could not load setup.")).toBeNull();
    expect(screen.queryByRole("region", { name: "Setup" })).toBeNull();
  });

  it("stops drawing Settings that answered on, reading nothing, once setup reads are disabled, and draws them again once they return", async () => {
    state.accountResponses.set("settings", {
      status: 200,
      body: approvedSettings,
    });
    const client = queryClient();
    const tree = () => settingsTree(client, true, "page");
    const view = render(tree());
    expect(await screen.findByRole("region", { name: "Setup" })).toBeTruthy();

    state.signedIn = false;
    view.rerender(tree());

    expect(screen.queryByRole("region", { name: "Setup" })).toBeNull();
    expect(client.isFetching({ queryKey: ["sandbox-setup"] })).toBe(0);

    state.signedIn = true;
    view.rerender(tree());
    expect(await screen.findByRole("region", { name: "Setup" })).toBeTruthy();
    client.clear();
  });

  it("keeps a switched-off stamped proposal hidden when a later poll fails", async () => {
    const switchedOff = {
      ...approvedVersionRead(),
      setup: { enabled: false, turnOnCount: 4 },
    };
    state.accountResponses.set("version", { status: 200, body: switchedOff });
    const client = queryClient();
    const versionKey = sandboxSetupQueryKeys.version(
      state.auth,
      "setup-user",
      sandboxSetupProposalStamp.environmentId,
      sandboxSetupProposalStamp.versionId,
    );
    const answered = cacheReaches(
      client,
      () => client.getQueryState(versionKey)?.status === "success",
    );
    notifyInline();
    renderAssistantTool(client, stampedProposeTool);
    await act(() => answered);
    expect(client.getQueryData(versionKey)).toMatchObject({
      setup: { enabled: false },
    });
    expect(stampedDrawing()).toBe("neither");

    state.accountResponses.set("version", {
      status: 500,
      body: { statusCode: 500 },
    });
    await refetchAndRender(client, { queryKey: versionKey, exact: true });

    expect(client.getQueryState(versionKey)?.status).toBe("error");
    expect(stampedDrawing()).toBe("neither");
    expect(screen.queryByText("Could not load setup.")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    client.clear();
  });

  it("keeps a stamped proposal hidden when its settings say off and a later settings poll fails", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: approvedVersionRead(),
    });
    const switchedOff = {
      ...settings,
      setup: { enabled: false, turnOnCount: 4 },
    };
    state.accountResponses.set("settings", { status: 200, body: switchedOff });
    const client = queryClient();
    const settingsKey = sandboxSetupQueryKeys.settings(
      state.auth,
      "setup-user",
      { environmentId: sandboxSetupProposalStamp.environmentId, os: "linux" },
    );
    const answered = cacheReaches(
      client,
      () => client.getQueryState(settingsKey)?.status === "success",
    );
    notifyInline();
    renderAssistantTool(client, stampedProposeTool);
    await act(() => answered);
    expect(client.getQueryData(settingsKey)).toEqual(switchedOff);
    expect(stampedDrawing()).toBe("neither");

    state.accountResponses.set("settings", {
      status: 500,
      body: { statusCode: 500 },
    });
    await refetchAndRender(client, { queryKey: settingsKey, exact: true });

    expect(client.getQueryState(settingsKey)?.status).toBe("error");
    expect(stampedDrawing()).toBe("neither");
    expect(screen.queryByText("Could not load setup.")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    client.clear();
  });

  it("keeps a coded version 404 private in the Review dialog", async () => {
    state.accountResponses.set("version", {
      status: 404,
      body: {
        code: "setup_version_unavailable",
        privateDetail: "private setup script",
      },
    });
    const client = queryClient();
    renderSettings(client);
    fireEvent.click(await screen.findByRole("button", { name: "Review" }));

    expect(await screen.findByRole("dialog")).toBeTruthy();
    const versionQueryKey = sandboxSetupQueryKeys.version(
      state.auth,
      "setup-user",
      environmentId,
      versionId,
    );
    await refetchAndRender(client, {
      queryKey: versionQueryKey,
      exact: true,
      type: "active",
    });
    expect(client.getQueryData(versionQueryKey)).toBeNull();
    expect(screen.queryByText("private setup script")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps a sent proposal private from a non-editor who did not send it", async () => {
    state.accountResponses.set("settings", {
      status: 200,
      body: { ...settings, canEdit: false },
    });
    state.accountResponses.set("version", {
      status: 200,
      body: {
        setup: { enabled: true, turnOnCount: 4 },
        version: {
          versionId,
          os: "linux",
          state: "sent",
          current: true,
          replaced: false,
          sender: {
            userId: "33333333-3333-4333-8333-333333333333",
            displayName: "Another sender",
          },
          approver: null,
          discarder: null,
        },
      },
    });
    state.userId = "44444444-4444-4444-8444-444444444444";
    renderStampedProposal(queryClient());

    expect(
      await screen.findByRole("region", {
        name: "Setup for traycer and traycer-website",
      }),
    ).toBeTruthy();
    expect(await screen.findByText("Waiting for an editor")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Discard" })).toBeNull();
    expect(screen.queryByText("Installs")).toBeNull();
  });

  it("discards the stamped sender's sent proposal with the saved repository list and sent state", async () => {
    state.accountResponses.set("settings", {
      status: 200,
      body: { ...settings, canEdit: false },
    });
    const proposal = contentProposal("sent");
    state.accountResponses.set("version", {
      status: 200,
      body: {
        ...proposal,
        version: {
          ...proposal.version,
          proposalRepositories: [{ owner: "private", repo: "content-only" }],
        },
      },
    });
    state.accountResponses.set("discard", {
      status: 200,
      body: { versionId, state: "discarded" },
    });
    state.userId = "22222222-2222-4222-8222-222222222222";
    renderStampedProposal(queryClient());

    expect(await screen.findByRole("button", { name: "Discard" })).toBeTruthy();
    expect(
      screen.getByText("Setup for traycer and traycer-website"),
    ).toBeTruthy();
    expect(screen.queryByText("Setup for content-only")).toBeNull();
    const discarded = callsReach(() =>
      state.accountCalls.some((call) => call.operation === "discard"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));

    await act(() => discarded);
    expect(state.accountCalls).toContainEqual({
      operation: "discard",
      method: "POST",
      body: {
        environmentId: sandboxSetupProposalStamp.environmentId,
        versionId,
        turnOnCount: 4,
        expectedState: "sent",
      },
    });
  });

  it("sends a ready stamped proposal with the ready expected state", async () => {
    state.accountResponses.set("settings", {
      status: 200,
      body: { ...settings, canEdit: false },
    });
    state.accountResponses.set("version", {
      status: 200,
      body: contentProposal("ready"),
    });
    state.accountResponses.set("send", {
      status: 200,
      body: { versionId, state: "sent" },
    });
    renderStampedProposal(queryClient());

    expect(await screen.findByRole("button", { name: "Send" })).toBeTruthy();
    const sent = callsReach(() =>
      state.accountCalls.some((call) => call.operation === "send"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await act(() => sent);
    expect(state.accountCalls).toContainEqual({
      operation: "send",
      method: "POST",
      body: {
        environmentId: sandboxSetupProposalStamp.environmentId,
        versionId,
        turnOnCount: 4,
        expectedState: "ready",
      },
    });
  });

  it("keeps the first approval pending while a second QueryClient applies the racing wrong-state response", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: contentProposal("ready"),
    });
    state.builds = [
      proposalBuild({
        versionId,
        os: "linux",
        turnOnCount: 4,
        state: "built",
        failureKind: null,
      }),
    ];
    state.actionReplies = [
      {
        status: 200,
        body: {
          environmentId: sandboxSetupProposalStamp.environmentId,
          os: "linux",
          versionId,
          turnOnCount: 4,
          approvalNumber: 4,
        },
        held: true,
      },
      {
        status: 409,
        body: {
          statusCode: 409,
          error: "Conflict",
          code: "setup_wrong_state",
          versionStatus: approvedVersionStatus(),
        },
        held: false,
      },
    ];
    const firstClient = queryClient();
    const secondClient = queryClient();
    const firstActionStarted = new Promise<void>((resolve) => {
      state.onFirstActionStarted = resolve;
    });
    renderTwoStampedProposals(firstClient, secondClient);

    await waitFor(() => {
      expect(screen.getAllByRole("button", { name: "Save" })).toHaveLength(2);
    });
    const saveButtons = screen.getAllByRole("button", { name: "Save" });
    const firstSave = saveButtons[0];
    fireEvent.click(firstSave);
    await firstActionStarted;
    expect(state.heldActionResolvers).toHaveLength(1);
    expect(firstSave.getAttribute("aria-busy")).toBe("true");

    const secondSave = screen.getAllByRole("button", { name: "Save" })[1];
    fireEvent.click(secondSave);
    const secondVersionKey = sandboxSetupQueryKeys.version(
      state.auth,
      "setup-user",
      sandboxSetupProposalStamp.environmentId,
      versionId,
    );
    await waitFor(() => {
      expect(
        screen.getAllByRole("button", { name: /^Setup saved/ }),
      ).toHaveLength(1);
    });
    expect(secondClient.getQueryData(secondVersionKey)).toMatchObject({
      version: { state: "approved" },
    });
    expect(firstClient.getQueryData(secondVersionKey)).toMatchObject({
      version: { state: "ready" },
    });
    expect(screen.getAllByRole("button", { name: "Save" })).toHaveLength(1);
    expect(
      screen.getByRole("button", { name: "Save" }).getAttribute("aria-busy"),
    ).toBe("true");
    expect(
      state.accountCalls.filter((call) => call.operation === "approve"),
    ).toEqual([
      {
        operation: "approve",
        method: "POST",
        body: {
          environmentId: sandboxSetupProposalStamp.environmentId,
          versionId,
          turnOnCount: 4,
          expectedState: "ready",
        },
      },
      {
        operation: "approve",
        method: "POST",
        body: {
          environmentId: sandboxSetupProposalStamp.environmentId,
          versionId,
          turnOnCount: 4,
          expectedState: "ready",
        },
      },
    ]);

    const releaseFirstAction = state.heldActionResolvers[0];
    releaseFirstAction({
      status: 200,
      text: JSON.stringify({
        environmentId: sandboxSetupProposalStamp.environmentId,
        os: "linux",
        versionId,
        turnOnCount: 4,
        approvalNumber: 4,
      }),
    });
    await waitFor(() => {
      expect(
        screen.getAllByRole("button", { name: /^Setup saved/ }),
      ).toHaveLength(2);
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    });
    expect(firstClient.getQueryData(secondVersionKey)).toMatchObject({
      version: { state: "approved" },
    });
    firstClient.clear();
    secondClient.clear();
  });

  it("updates an out-of-date stamped proposal through the live task next-step handler", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: outOfDateProposal(),
    });
    const onSend = vi.fn(() => true);
    renderTaskStampedProposal(queryClient(), { canSend: true, onSend });

    expect(await screen.findByText("Setup changed")).toBeTruthy();
    fireEvent.click(
      await screen.findByRole("button", { name: "Ask the bot to update" }),
    );

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith({
      id: sandboxSetupProposalStamp.versionId,
      prompt: "The setup changed. Update this proposal.",
    });
    expect(state.chatSandboxReads).toContainEqual({
      epicId: "task-epic",
      hostId: "task-host",
      reachable: true,
    });
  });

  it("ignores builds for another version and OS while matching the version across turn-on counts", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: approvedVersionRead(),
    });
    state.builds = [
      proposalBuild({
        versionId: "55555555-5555-4555-8555-555555555555",
        os: "linux",
        turnOnCount: 4,
        state: "failed",
        failureKind: "script",
      }),
      proposalBuild({
        versionId,
        os: "windows",
        turnOnCount: 4,
        state: "failed",
        failureKind: "platform",
      }),
      proposalBuild({
        versionId,
        os: "linux",
        turnOnCount: 4,
        state: "built",
        failureKind: null,
      }),
      proposalBuild({
        versionId,
        os: "linux",
        turnOnCount: 3,
        state: "failed",
        failureKind: "replaced",
      }),
    ];
    renderStampedProposal(queryClient());

    const card = await openSavedSetup();
    expect(await within(card).findByText(/^Ready/)).toBeTruthy();
    expect(screen.queryByText("Image did not build")).toBeNull();
    expect(screen.queryByText("Replaced")).toBeNull();
  });

  it("draws a build failure of a kind this app does not know as an image that did not build", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: approvedVersionRead(),
    });
    state.buildsReply = "wire";
    state.builds = [
      proposalBuild({
        versionId,
        os: "linux",
        turnOnCount: 4,
        state: "failed",
        failureKind: "image-expired",
      }),
    ];
    renderStampedProposal(queryClient());

    const card = await openSavedSetup();
    expect(await within(card).findByText("Image did not build")).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Open log" })).toBeTruthy();
    expect(screen.queryByText("Could not load setup.")).toBeNull();
  });

  it("shows the image as queued before the currently approved version has a build row", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: approvedVersionRead(),
    });
    state.accountResponses.set("settings", {
      status: 200,
      body: approvedSettings,
    });
    renderStampedProposal(queryClient());

    expect(
      await screen.findByRole("button", { name: /Image: queued/ }),
    ).toBeTruthy();
  });

  it("shows the pre-cycle current approval image as ready after Setup turns on again", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: {
        ...approvedVersionRead(),
        setup: { enabled: true, turnOnCount: 5 },
      },
    });
    state.accountResponses.set("settings", {
      status: 200,
      body: { ...approvedSettings, setup: { enabled: true, turnOnCount: 5 } },
    });
    const preCycleImage = proposalBuild({
      versionId,
      os: "linux",
      turnOnCount: 4,
      state: "built",
      failureKind: null,
    });
    state.builds = [preCycleImage];
    renderStampedProposal(queryClient());

    expect(
      await screen.findByRole("button", { name: /Image ready/ }),
    ).toBeTruthy();
    expect(screen.queryByText(/Image: (queued|building)/)).toBeNull();
  });

  it("moves a rebuilt current approval from building to ready on the same line", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: {
        ...approvedVersionRead(),
        setup: { enabled: true, turnOnCount: 5 },
      },
    });
    state.accountResponses.set("settings", {
      status: 200,
      body: { ...approvedSettings, setup: { enabled: true, turnOnCount: 5 } },
    });
    const rebuilding = proposalBuild({
      versionId,
      os: "linux",
      turnOnCount: 5,
      state: "running",
      failureKind: null,
    });
    const older = proposalBuild({
      versionId,
      os: "linux",
      turnOnCount: 4,
      state: "built",
      failureKind: null,
    });
    state.builds = [rebuilding, older];
    const client = queryClient();
    renderStampedProposal(client);
    const line = await screen.findByRole("button", {
      name: /Image: building/,
    });

    state.builds = [
      { ...rebuilding, state: "built", failedStep: null, failureKind: null },
      older,
    ];
    await refetchAndRender(client, {
      queryKey: sandboxSetupQueryKeys.builds(
        state.auth,
        "setup-user",
        sandboxSetupProposalStamp.environmentId,
      ),
      exact: true,
    });

    expect(await screen.findByRole("button", { name: /Image ready/ })).toBe(
      line,
    );
    expect(screen.queryByText(/Image: building/)).toBeNull();
    client.clear();
  });

  /**
   * Reads and renders an approved stamped card's chain in order: each answer
   * mounts the next read (version, then Settings, then builds), and the
   * card's head draws before the last two, so a missing pill proves nothing
   * until the builds answer has rendered.
   */
  async function approvedCardReadsRendered(client: QueryClient): Promise<void> {
    const stampEnvironmentId = sandboxSetupProposalStamp.environmentId;
    for (const queryKey of [
      sandboxSetupQueryKeys.version(
        state.auth,
        "setup-user",
        stampEnvironmentId,
        sandboxSetupProposalStamp.versionId,
      ),
      sandboxSetupQueryKeys.settings(state.auth, "setup-user", {
        environmentId: stampEnvironmentId,
        os: "linux",
      }),
      sandboxSetupQueryKeys.builds(
        state.auth,
        "setup-user",
        stampEnvironmentId,
      ),
    ])
      await refetchAndRender(client, { queryKey, exact: true });
  }

  it("shows no image for a previous approval without a matching row", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: approvedVersionRead(),
    });
    state.accountResponses.set("settings", {
      status: 200,
      body: {
        ...approvedSettings,
        approved: {
          ...approvedSettings.approved,
          versionId: "55555555-5555-4555-8555-555555555555",
          approvalNumber: 4,
        },
      },
    });
    const client = queryClient();
    renderStampedProposal(client);
    await approvedCardReadsRendered(client);

    const card = await openSavedSetup();
    expect(
      within(card).getByText("Setup for traycer and traycer-website"),
    ).toBeTruthy();
    expect(within(card).queryByText("Image")).toBeNull();
    expect(screen.queryByText(/^Image/)).toBeNull();
    client.clear();
  });

  it("hides the approved card without a build row when Settings turns setup off", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: approvedVersionRead(),
    });
    state.accountResponses.set("settings", {
      status: 200,
      body: approvedSettings,
    });
    const client = queryClient();
    renderStampedProposal(client);
    expect(
      await screen.findByRole("button", { name: /Image: queued/ }),
    ).toBeTruthy();

    state.accountResponses.set("settings", {
      status: 200,
      body: {
        ...approvedSettings,
        setup: { ...approvedSettings.setup, enabled: false },
      },
    });
    await client.refetchQueries({
      queryKey: sandboxSetupQueryKeys.settings(state.auth, "setup-user", {
        environmentId: sandboxSetupProposalStamp.environmentId,
        os: "linux",
      }),
    });

    await waitFor(() => {
      expect(screen.queryByText(/^Setup saved/)).toBeNull();
    });
  });

  it.each([false, true])(
    "shows Ready for a newest nothing-new build (older built row: %s)",
    async (hasOlderBuild) => {
      state.accountResponses.set("version", {
        status: 200,
        body: approvedVersionRead(),
      });
      const build = proposalBuild({
        versionId,
        os: "linux",
        turnOnCount: 4,
        state: "nothing-new",
        failureKind: null,
      });
      state.builds = [{ ...build, reason: "chosen-versions" }];
      if (hasOlderBuild) {
        const olderBuild = proposalBuild({
          versionId,
          os: "linux",
          turnOnCount: 4,
          state: "built",
          failureKind: null,
        });
        state.builds.push({ ...olderBuild, buildNumber: 4 });
      }
      renderStampedProposal(queryClient());

      const card = await openSavedSetup();
      expect(await within(card).findByText("Ready")).toBeTruthy();
    },
  );

  it.each([
    {
      label: "queued",
      build: {
        versionId,
        os: "linux",
        turnOnCount: 3,
        state: "queued",
        failureKind: null,
      },
      badge: "Saved",
      row: /^Queued$/,
    },
    {
      label: "pre-flip built image",
      build: {
        versionId,
        os: "linux",
        turnOnCount: 3,
        state: "built",
        failureKind: null,
      },
      badge: "Saved",
      row: /^Ready/,
    },
    {
      label: "running",
      build: {
        versionId,
        os: "linux",
        turnOnCount: 3,
        state: "running",
        failureKind: null,
      },
      badge: "Saved",
      row: /^Building/,
    },
    {
      label: "script failure",
      build: {
        versionId,
        os: "linux",
        turnOnCount: 4,
        state: "failed",
        failureKind: "script",
      },
      badge: "Image did not build",
      row: /^Failed$/,
    },
    {
      label: "platform failure",
      build: {
        versionId,
        os: "linux",
        turnOnCount: 4,
        state: "failed",
        failureKind: "platform",
      },
      badge: "Image did not build",
      row: /^Failed$/,
    },
    {
      label: "replacement failure",
      build: {
        versionId,
        os: "linux",
        turnOnCount: 4,
        state: "failed",
        failureKind: "replaced",
      },
      badge: "Replaced",
      row: /^Not built: a newer build took its place$/,
    },
  ] as const)(
    "maps the newest $label build for the version to its pill and Image row across setup turns",
    async ({ build, badge, row }) => {
      state.accountResponses.set("version", {
        status: 200,
        body: approvedVersionRead(),
      });
      state.builds = [proposalBuild(build)];
      const client = queryClient();
      renderStampedProposal(client);

      const card = await openSavedSetup();
      // The row's own words, not the progress step of the same name.
      expect(
        await within(card).findByText(row, { selector: "span" }),
      ).toBeTruthy();
      expect(within(card).getByText(badge)).toBeTruthy();
      client.clear();
    },
  );

  it.each([
    {
      label: "with no older image",
      builds: [
        proposalBuild({
          versionId,
          os: "linux",
          turnOnCount: 3,
          state: "failed",
          failureKind: "stopped",
        }),
      ],
      status: /Image: queued/,
      log: false,
    },
    {
      label: "over an older built image",
      builds: [
        proposalBuild({
          versionId,
          os: "linux",
          turnOnCount: 3,
          state: "failed",
          failureKind: "stopped",
        }),
        proposalBuild({
          versionId,
          os: "linux",
          turnOnCount: 2,
          state: "built",
          failureKind: null,
        }),
      ],
      status: /Image ready/,
      // The earlier image's own log.
      log: true,
    },
  ])("skips a stopped build $label", async ({ builds, status, log }) => {
    state.accountResponses.set("version", {
      status: 200,
      body: approvedVersionRead(),
    });
    state.accountResponses.set("settings", {
      status: 200,
      body: approvedSettings,
    });
    state.builds = builds;
    renderStampedProposal(queryClient());

    await screen.findByRole("button", { name: status });
    await openSavedSetup();
    expect(screen.queryByText("Replaced")).toBeNull();
    expect(screen.queryByRole("button", { name: "Open log" }) !== null).toBe(
      log,
    );
  });

  it("uses the earlier image when a stopped rebuild is followed by Setup turning on again", async () => {
    const stoppedRebuild = {
      ...proposalBuild({
        versionId,
        os: "linux",
        turnOnCount: 4,
        state: "failed",
        failureKind: "stopped",
      }),
      buildNumber: 3,
    };
    const linuxRunning = setupBuild({
      buildId: "linux-running-image",
      versionId,
      os: "linux",
      buildNumber: 2,
      approvalNumber: 3,
    });
    const windowsRunning = setupBuild({
      buildId: "windows-running-image",
      versionId,
      os: "windows",
      buildNumber: 2,
      approvalNumber: 3,
    });
    state.builds = [stoppedRebuild, linuxRunning, windowsRunning];
    state.accountResponses.set("version", {
      status: 200,
      body: {
        ...approvedVersionRead(),
        setup: { enabled: true, turnOnCount: 5 },
      },
    });
    state.accountResponses.set("settings", {
      status: 200,
      body: {
        ...approvedSettings,
        setup: { enabled: true, turnOnCount: 5 },
        approved: { ...approvedSettings.approved, approvalNumber: 3 },
        running: {
          versionId,
          approvalNumber: 3,
          buildNumber: 2,
          heldLock: null,
          repositories: sandboxSetupProposalStamp.repositories,
        },
      },
    });
    const client = queryClient();
    const settingsKey = (os: "linux" | "windows") =>
      sandboxSetupQueryKeys.settings(state.auth, "setup-user", {
        environmentId,
        os,
      });
    const loaded = cacheReaches(
      client,
      () =>
        Array.isArray(
          client.getQueryData(
            sandboxSetupQueryKeys.builds(
              state.auth,
              "setup-user",
              environmentId,
            ),
          ),
        ) &&
        client.getQueryData(settingsKey("linux")) !== undefined &&
        client.getQueryData(settingsKey("windows")) !== undefined &&
        client.getQueryData(
          sandboxSetupQueryKeys.version(
            state.auth,
            "setup-user",
            sandboxSetupProposalStamp.environmentId,
            sandboxSetupProposalStamp.versionId,
          ),
        ) !== undefined,
    );
    notifyInline();
    renderSettings(client);
    renderStampedProposal(client);
    await act(() => loaded);

    for (const os of ["Linux", "Windows"] as const) {
      selectOs(os);
      expect(imageStatus()).toMatch(/^Image ready · built /);
      // The stamped card and the selected tab's status line.
      expect(screen.getAllByText("Image ready")).toHaveLength(2);
    }
    expect(screen.queryByText("Building")).toBeNull();
    client.clear();
  });

  it("reviews and discards the exact waiting version from Settings", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: {
        setup: { enabled: true, turnOnCount: 4 },
        version: {
          versionId,
          os: "linux",
          state: "sent",
          current: true,
          replaced: false,
          sender: null,
          approver: null,
          discarder: null,
          baseVersionId: null,
          sourceHostId: null,
          author: {
            userId: "22222222-2222-4222-8222-222222222222",
            displayName: "Owner",
          },
          proposalRepositories: [{ owner: "org", repo: "private-project" }],
          baseScript: null,
          content: {
            script: "npm ci",
            needsSecrets: false,
            repositories: [{ owner: "org", repo: "private-project" }],
            repositoryVersions: [],
            card: {
              summary: "Install the project",
              installed: [],
              checks: [],
              toCommit: [],
              updates: [],
              downloadUrls: [],
            },
          },
        },
      },
    });
    state.accountResponses.set("discard", {
      status: 200,
      body: { versionId, state: "discarded" },
    });
    renderSettings(queryClient());

    const versionRead = callsReach(() =>
      state.accountCalls.some((call) => call.operation === "version"),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Review" }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    await act(() => versionRead);
    expect(state.accountCalls).toContainEqual({
      operation: "version",
      method: "POST",
      body: { environmentId, versionId },
    });
    expect(await screen.findByText("Setup for private-project")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    await screen.findAllByRole("button", { name: "Review" });

    expect(state.accountCalls).toContainEqual({
      operation: "discard",
      method: "POST",
      body: {
        environmentId,
        versionId,
        turnOnCount: 4,
        expectedState: "sent",
      },
    });
  });

  it("closes an open review, reading nothing, once setup reads are disabled", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: contentProposal("sent"),
    });
    const client = queryClient();
    const tree = () => settingsTree(client, true, "page");
    const view = render(tree());
    fireEvent.click(await screen.findByRole("button", { name: "Review" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(/^Setup for /)).toBeTruthy();

    state.signedIn = false;
    view.rerender(tree());

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(/^Setup for /)).toBeNull();
    expect(client.isFetching({ queryKey: ["sandbox-setup"] })).toBe(0);
    client.clear();
  });

  it("keeps Settings and its waiting review when an erased account leaves no author or approver", async () => {
    const approved = {
      versionId: "55555555-5555-4555-8555-555555555555",
      approvalNumber: 3,
      approvedAt: "2026-11-28T00:00:00.000Z",
      approver: null,
      repositories: [{ owner: "org", repo: "private-project" }],
    };
    state.accountResponses.set("settings", {
      status: 200,
      body: {
        ...settings,
        waiting: [{ ...settings.waiting[0], author: null }],
        approved: { ...approved, script: "npm ci" },
        history: [approved],
      },
    });
    renderSettings(queryClient());

    // The configured response answers both OS reads, so each OS lists the row.
    const rows = await screen.findAllByText(/^Add org\/private-project/);
    expect(rows.map((row) => row.textContent)).toEqual([
      "Add org/private-project",
      "Add org/private-project",
    ]);
    expect(screen.getAllByRole("button", { name: "Review" })).toHaveLength(
      rows.length,
    );
    for (const os of ["Linux", "Windows"] as const) {
      selectOs(os);
      const menu = openScriptMenu(os);
      expect(
        within(menu).getByRole("menuitem", { name: /Rebuild image/ }),
      ).toBeTruthy();
      closeMenu(menu);
    }
  });

  it.each(["reuses the image", "runs a build"])(
    "keeps the running image's build in use until a save that %s has its own",
    async (buildMode) => {
      const reuse = buildMode === "reuses the image";
      const previousVersionId = "33333333-3333-4333-8333-333333333333";
      const previousRepository = { owner: "org", repo: "previous" };
      const addedRepository = { owner: "org", repo: "added" };
      const previousApproval = {
        ...approvedSettings.approved,
        versionId: previousVersionId,
        approvalNumber: 2,
        approver: {
          ...approvedSettings.approved.approver,
          displayName: "Earlier editor",
        },
        repositories: [previousRepository],
      };
      const nextApproval = {
        ...approvedSettings.approved,
        approver: {
          ...approvedSettings.approved.approver,
          displayName: "Later editor",
        },
        repositories: [previousRepository, addedRepository],
      };
      const now = Date.now();
      const previousBuild = {
        ...setupBuild({
          buildId: "previous",
          versionId: previousVersionId,
          os: "linux",
          buildNumber: 4,
          approvalNumber: 2,
        }),
        imageCreatedAt: now - 330_000,
        endedAt: now - 330_000,
      };
      const completedBuild = {
        ...setupBuild({
          buildId: "next",
          versionId,
          os: "linux",
          buildNumber: 5,
          approvalNumber: 3,
        }),
        reason: "approved",
        startedAt: reuse ? now - 10_000 : now - 240_000,
        endedAt: now,
        imageCreatedAt: reuse ? previousBuild.imageCreatedAt : now,
      };
      const queued: SandboxSetupBuild = {
        ...completedBuild,
        state: "queued",
        buildNumber: null,
        startedAt: null,
        endedAt: null,
        imageCreatedAt: null,
      };
      const running: SandboxSetupBuild = {
        ...queued,
        state: "running",
        buildNumber: completedBuild.buildNumber,
        startedAt: completedBuild.startedAt,
      };
      const beforeSave = {
        ...approvedSettings,
        approved: previousApproval,
        history: [previousApproval],
        running: {
          versionId: previousVersionId,
          approvalNumber: 2,
          buildNumber: 4,
          heldLock: null,
          repositories: previousApproval.repositories,
        },
      };
      const approved = {
        ...beforeSave,
        approved: nextApproval,
        history: [nextApproval, previousApproval],
      };
      const accepted = {
        ...approved,
        running: {
          versionId,
          approvalNumber: 3,
          buildNumber: 5,
          heldLock: null,
          repositories: nextApproval.repositories,
        },
      };
      const expectImage = (status: string, approver: string) => {
        expect(imageStatus()).toBe(status);
        expect(screen.getByText("In use").closest("li")?.textContent).toContain(
          `Linux · by ${approver}`,
        );
      };
      const previousReady = "Image ready · built 5m ago";
      const started = `Building · started ${reuse ? "just now" : "4m ago"}`;

      notifyInline();
      state.accountResponses.set("windows-settings", {
        status: 200,
        body: { ...settings, setup: { enabled: false, turnOnCount: 4 } },
      });
      state.buildsReply = "wire";
      for (const settingsFirst of [false, true]) {
        const client = queryClient();
        const settingsKey = sandboxSetupQueryKeys.settings(
          state.auth,
          state.userId,
          { environmentId, os: "linux" },
        );
        const buildsKey = sandboxSetupQueryKeys.builds(
          state.auth,
          state.userId,
          environmentId,
        );
        const readSettings = (body: typeof beforeSave) => {
          state.accountResponses.set("settings", { status: 200, body });
          return refetchAndRender(client, {
            queryKey: settingsKey,
            exact: true,
          });
        };
        const readBuilds = (build: SandboxSetupBuild) => {
          state.builds = [build, previousBuild];
          return refetchAndRender(client, { queryKey: buildsKey, exact: true });
        };
        state.accountResponses.set("settings", {
          status: 200,
          body: beforeSave,
        });
        state.builds = [previousBuild];
        const loaded = cacheReaches(
          client,
          () => client.getQueryState(buildsKey)?.status === "success",
        );
        const view = renderSettings(client);
        await act(() => loaded);
        expectImage(previousReady, "Earlier editor");

        if (settingsFirst) {
          await readSettings(approved);
          expectImage("Building", "Earlier editor");
          await readBuilds(queued);
        } else {
          await readBuilds(queued);
          expectImage(previousReady, "Earlier editor");
          await readSettings(approved);
        }
        expectImage("Building", "Earlier editor");
        await readBuilds(running);
        expectImage(started, "Earlier editor");

        if (settingsFirst) {
          await readSettings(accepted);
          expectImage(started, "Earlier editor");
          await readBuilds(completedBuild);
        } else {
          await readBuilds(completedBuild);
          expectImage(previousReady, "Earlier editor");
          await readSettings(accepted);
        }
        expectImage(
          `Image ready · built ${reuse ? "5m ago" : "just now"}`,
          "Later editor",
        );
        view.unmount();
        client.clear();
      }
    },
  );

  it("marks one running build per OS and selects the exact older build id", async () => {
    const runningVersionId = "33333333-3333-4333-8333-333333333333";
    const oldVersionId = "44444444-4444-4444-8444-444444444444";
    state.accountResponses.set("settings", {
      status: 200,
      body: {
        ...settings,
        approved: {
          versionId: runningVersionId,
          approvalNumber: 2,
          approvedAt: "2026-11-28T00:00:00.000Z",
          approver: {
            userId: "22222222-2222-4222-8222-222222222222",
            displayName: "Owner",
          },
          repositories: [{ owner: "org", repo: "private-project" }],
          script: "npm ci",
        },
        running: {
          versionId: runningVersionId,
          approvalNumber: 2,
          buildNumber: 4,
          heldLock: null,
          repositories: [{ owner: "org", repo: "private-project" }],
        },
      },
    });
    state.builds = [
      setupBuild({
        buildId: "linux-running",
        versionId: runningVersionId,
        os: "linux",
        buildNumber: 4,
        approvalNumber: 2,
      }),
      setupBuild({
        buildId: "linux-old",
        versionId: oldVersionId,
        os: "linux",
        buildNumber: 3,
        approvalNumber: 1,
      }),
      setupBuild({
        buildId: "windows-running",
        versionId: runningVersionId,
        os: "windows",
        buildNumber: 4,
        approvalNumber: 2,
      }),
      setupBuild({
        buildId: "windows-old",
        versionId: oldVersionId,
        os: "windows",
        buildNumber: 3,
        approvalNumber: 1,
      }),
    ];
    renderSettings(queryClient());

    expect(await screen.findAllByText("In use")).toHaveLength(2);
    const idle = buildRows().filter(
      (row) => within(row).queryByText("In use") === null,
    );
    expect(idle).toHaveLength(2);
    for (const row of buildRows())
      expect(buildMenuItems(row).includes("Use this")).toBe(idle.includes(row));
    const linuxOld = idle.find((row) => row.textContent.includes("Linux"));
    if (linuxOld === undefined)
      throw new Error("expected the older Linux build row");
    const selected = callsReach(() => state.selectedBuilds.length > 0);
    fireEvent.click(
      within(openBuildMenu(linuxOld)).getByRole("menuitem", {
        name: "Use this",
      }),
    );

    await act(() => selected);
    expect(state.selectedBuilds).toEqual([
      { environmentId, buildId: "linux-old", turnOnCount: 4 },
    ]);
  });
});

function setupBuild(input: {
  readonly buildId: string;
  readonly versionId: string;
  readonly os: SandboxSetupBuild["os"];
  readonly buildNumber: number;
  readonly approvalNumber: number;
}): Exclude<SandboxSetupBuild, { state: "failed" }> {
  return {
    buildId: input.buildId,
    versionId: input.versionId,
    buildNumber: input.buildNumber,
    reason: "rebuild",
    os: input.os,
    turnOnCount: 4,
    approvalNumber: input.approvalNumber,
    state: "built",
    startedAt: 1_795_824_000_000,
    endedAt: 1_795_824_000_000,
    imageCreatedAt: 1_795_824_000_000,
    failedStep: null,
    failureKind: null,
    costMillicredits: 0,
    payer: null,
    stage: null,
  };
}

describe("sandbox setup Settings through failed checks", () => {
  /** Runs the app's real query defaults (one retry, 60 s stale) on fake time. */
  function appClientOnFakeTime(): QueryClient {
    vi.useFakeTimers();
    onTestFinished(() => {
      focusManager.setFocused(undefined);
      vi.useRealTimers();
    });
    return createAppQueryClient();
  }

  /** Lets the reads that follow one another (Settings, then builds) land. */
  async function settle(): Promise<void> {
    for (let step = 0; step < 5; step += 1)
      await act(() => vi.advanceTimersByTimeAsync(10));
  }

  /** One 5 s poll and its retry, both failing. */
  async function failedPollAndRetry(): Promise<void> {
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await act(() => vi.advanceTimersByTimeAsync(2_000));
  }

  /** Every Settings request for the Linux target, the poll's own reads. */
  const linuxSettingsRequests = () =>
    state.accountCalls.filter(
      (call) =>
        call.operation === "settings" &&
        JSON.stringify(call.body).includes('"os":"linux"'),
    ).length;

  /**
   * The whole second, counted from now on the fake clock, at which each
   * request past the first `seen` that `count` reports is sent, over a window
   * of `seconds`. A render sends its first read at second 0, before this runs.
   * A fetch is a request plus the app's one query retry about a second later,
   * so a failing fetch shows as two requests 1 s apart.
   */
  async function requestSeconds(
    count: () => number,
    seen: number,
    seconds: number,
  ): Promise<number[]> {
    const sent: number[] = [];
    for (let at = 0; at <= seconds; at += 1) {
      await act(() => vi.advanceTimersByTimeAsync(at === 0 ? 0 : 1_000));
      for (; seen < count(); seen += 1) sent.push(at);
    }
    return sent;
  }

  function editableSettings() {
    state.accountResponses.set("settings", {
      status: 200,
      body: {
        ...approvedSettings,
        approved: { ...approvedSettings.approved, script: "npm ci" },
      },
    });
    state.accountResponses.set("version", {
      status: 200,
      body: approvedVersionRead(),
    });
  }

  it.each(["settings", "builds"] as const)(
    "keeps the section and the script's unsaved text through one failed %s poll and its retry",
    async (failing) => {
      editableSettings();
      const client = appClientOnFakeTime();
      renderSettings(client);
      await settle();
      const editor = scriptEditor("Linux");
      typeScript(editor, "npm ci && npm test");

      if (failing === "settings")
        state.accountResponses.set("settings", {
          status: 500,
          body: { statusCode: 500 },
        });
      else state.buildsReply = "no-response";
      await failedPollAndRetry();

      const error = screen.getByText("Could not load setup.");
      expect(error.closest("section")).toBe(
        screen.getByRole("region", { name: "Setup" }),
      );
      expect(scriptEditor("Linux")).toBe(editor);
      expect(scriptText(editor)).toBe("npm ci && npm test");

      editableSettings();
      state.buildsReply = "ok";
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      expect(screen.queryByText("Could not load setup.")).toBeNull();
      expect(scriptText(editor)).toBe("npm ci && npm test");
      client.clear();
    },
  );

  /**
   * Answers each OS's Settings read with its own entry of the returned map,
   * changed in place, and the read of the Windows-only version; every other
   * request goes through the shared fake cloud.
   */
  function settingsPerOs(
    initial: Readonly<Record<SandboxSetupBuild["os"], object>>,
  ): Record<SandboxSetupBuild["os"], object> {
    const answers = { ...initial };
    const base = makeCloud();
    state.auth = makeAuth({
      ...base,
      transport: (request) => {
        const operation = new URL(request.url).pathname.split("/").at(-1);
        if (
          operation === "version" &&
          JSON.stringify(request.body).includes(windowsVersionId)
        ) {
          const read = approvedVersionRead();
          return Promise.resolve({
            status: 200,
            text: JSON.stringify({
              ...read,
              version: {
                ...read.version,
                versionId: windowsVersionId,
                os: "windows",
              },
            }),
          });
        }
        if (operation !== "settings") return base.transport(request);
        const answer = answers[isWindowsRequest(request) ? "windows" : "linux"];
        return Promise.resolve({ status: 200, text: JSON.stringify(answer) });
      },
    });
    return answers;
  }

  /** The server lists a version on one platform only. */
  const windowsVersionId = "77777777-7777-4777-8777-777777777777";

  const readSetupAgain = (client: QueryClient) =>
    refetchAndRender(client, {
      queryKey: sandboxSetupQueryKeys.environment("setup-user", environmentId),
      type: "active",
    });

  it.each([
    {
      label: "answers off while Windows keeps its script",
      linux: { setup: { enabled: false, turnOnCount: 4 } },
      linuxAfter: {},
      windowsScript: true,
    },
    {
      label: "answers no edit",
      linux: { canEdit: false },
      linuxAfter: {},
      windowsScript: true,
    },
    {
      label: "answers a new turn-on",
      linux: { setup: { enabled: true, turnOnCount: 5 } },
      linuxAfter: { setup: { enabled: true, turnOnCount: 5 } },
      windowsScript: true,
    },
    {
      label: "answers off while Windows has no script",
      linux: { setup: { enabled: false, turnOnCount: 4 } },
      linuxAfter: {},
      windowsScript: false,
    },
  ])(
    "drops a Linux draft for good once Linux $label",
    async ({ linux, linuxAfter, windowsScript }) => {
      editableSettings();
      const editable = {
        ...approvedSettings,
        approved: { ...approvedSettings.approved, script: "npm ci" },
      };
      const answers = settingsPerOs({
        linux: editable,
        windows: {
          ...editable,
          approved: windowsScript
            ? { ...editable.approved, versionId: windowsVersionId }
            : null,
        },
      });
      const client = appClientOnFakeTime();
      renderSettings(client);
      await settle();
      typeScript(scriptEditor("Linux"), "npm ci && npm test");
      // The editor holds back a text from outside while it takes the person
      // to be typing; end that before the answer arrives.
      await act(() => vi.advanceTimersByTimeAsync(250));
      const shownScripts = () =>
        screen.queryAllByRole("textbox").map(scriptText);
      expect(shownScripts()).toEqual(["npm ci && npm test"]);

      answers.linux = { ...editable, ...linux };
      await readSetupAgain(client);

      expect(shownScripts()).not.toContain("npm ci && npm test");
      expect(screen.getByRole("region", { name: "Setup" })).toBeTruthy();

      answers.linux = { ...editable, ...linuxAfter };
      await readSetupAgain(client);

      expect(screen.getAllByRole("tab")).toHaveLength(2);
      expect(scriptText(scriptEditor("Linux"))).toBe("npm ci");
      expect(saveButton().disabled).toBe(true);
      client.clear();
    },
  );

  it("keeps an open review through one failed Settings poll and its retry", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: contentProposal("sent"),
    });
    const client = appClientOnFakeTime();
    renderSettings(client);
    await settle();
    fireEvent.click(screen.getAllByRole("button", { name: "Review" })[0]);
    await settle();
    const dialog = screen.getByRole("dialog");

    state.accountResponses.set("settings", {
      status: 500,
      body: { statusCode: 500 },
    });
    await failedPollAndRetry();

    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(
      within(dialog).getByText("Setup for traycer and traycer-website"),
    ).toBeTruthy();
    expect(screen.getByText("Could not load setup.")).toBeTruthy();
    client.clear();
  });

  it.each([
    {
      label: "off",
      linux: { setup: { enabled: false, turnOnCount: 4 } },
      linuxAfter: {},
      reviewsLeft: 1,
    },
    {
      label: "no edit while it stays on",
      linux: { canEdit: false },
      linuxAfter: {},
      reviewsLeft: 1,
    },
    {
      label: "a new turn-on",
      linux: { setup: { enabled: true, turnOnCount: 5 } },
      linuxAfter: { setup: { enabled: true, turnOnCount: 5 } },
      reviewsLeft: 2,
    },
  ])(
    "closes an open Linux review for good once Linux answers $label",
    async ({ linux, linuxAfter, reviewsLeft }) => {
      state.accountResponses.set("version", {
        status: 200,
        body: contentProposal("sent"),
      });
      const answers = settingsPerOs({
        linux: settings,
        windows: {
          ...settings,
          waiting: [{ ...settings.waiting[0], versionId: windowsVersionId }],
        },
      });
      const client = appClientOnFakeTime();
      renderSettings(client);
      const dialog = await openReview();
      expect(within(dialog).getByRole("button", { name: "Save" })).toBeTruthy();

      answers.linux = { ...settings, ...linux };
      await readSetupAgain(client);

      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.getAllByRole("button", { name: "Review" })).toHaveLength(
        reviewsLeft,
      );

      answers.linux = { ...settings, ...linuxAfter };
      await readSetupAgain(client);

      expect(screen.getAllByRole("button", { name: "Review" })).toHaveLength(2);
      expect(screen.queryByRole("dialog")).toBeNull();
      client.clear();
    },
  );

  /**
   * Runs the fake clock a second at a time, for at most 15 s, until `done`
   * holds, whatever retry a read takes on the way.
   */
  async function runClockUntil(done: () => boolean): Promise<void> {
    for (let second = 0; second < 15 && !done(); second += 1)
      await act(() => vi.advanceTimersByTimeAsync(1_000));
  }

  /** Fails the version read from now on, until the failure shows in `place`. */
  async function failVersionPollsUntilShown(place: HTMLElement): Promise<void> {
    state.accountResponses.set("version", {
      status: 500,
      body: { statusCode: 500 },
    });
    await runClockUntil(
      () => within(place).queryByText("Could not load setup.") !== null,
    );
    expect(within(place).getByText("Could not load setup.")).toBeTruthy();
  }

  async function openReview(): Promise<HTMLElement> {
    await settle();
    fireEvent.click(screen.getAllByRole("button", { name: "Review" })[0]);
    await settle();
    return screen.getByRole("dialog");
  }

  it("keeps a review's refused pill and card, with the error beside them, when a later version poll fails", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: contentProposal("sent"),
    });
    state.accountResponses.set("approve", {
      status: 409,
      body: { statusCode: 409, error: "Conflict", code: "setup_waiting" },
    });
    const client = appClientOnFakeTime();
    renderSettings(client);
    const dialog = await openReview();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await settle();
    expect(within(dialog).getByText("Waiting for an editor")).toBeTruthy();
    const save = within(dialog).getByRole("button", { name: "Save" });
    const discard = within(dialog).getByRole("button", { name: "Discard" });

    await failVersionPollsUntilShown(dialog);

    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(within(dialog).getByText("Waiting for an editor")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Save" })).toBe(save);
    expect(within(dialog).getByRole("button", { name: "Discard" })).toBe(
      discard,
    );
    expect(
      within(dialog).getByText("Setup for traycer and traycer-website"),
    ).toBeTruthy();
    expect(within(dialog).getAllByText("Could not load setup.")).toHaveLength(
      1,
    );
    client.clear();
  });

  it("keeps a stamped card's refused pill and card, with the error beside them, when a later version poll fails", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: contentProposal("ready"),
    });
    state.accountResponses.set("approve", {
      status: 409,
      body: { statusCode: 409, error: "Conflict", code: "setup_out_of_date" },
    });
    const client = appClientOnFakeTime();
    const view = renderAssistantTool(client, stampedProposeTool);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await settle();
    expect(screen.getByText("Setup changed")).toBeTruthy();

    await failVersionPollsUntilShown(view.container);

    expect(stampedDrawing()).toBe("card");
    expect(screen.getByText("Setup changed")).toBeTruthy();
    expect(screen.getAllByText("Could not load setup.")).toHaveLength(1);
    client.clear();
  });

  describe("a stamped card across setup generations", () => {
    const stampTarget = {
      environmentId: sandboxSetupProposalStamp.environmentId,
      os: "linux" as const,
    };
    const settingsKey = () =>
      sandboxSetupQueryKeys.settings(state.auth, "setup-user", stampTarget);
    const versionKey = () =>
      sandboxSetupQueryKeys.version(
        state.auth,
        "setup-user",
        stampTarget.environmentId,
        sandboxSetupProposalStamp.versionId,
      );
    function answerAt(turnOnCount: number): void {
      state.accountResponses.set("settings", {
        status: 200,
        body: { ...settings, setup: { enabled: true, turnOnCount } },
      });
      state.accountResponses.set("version", {
        status: 200,
        body: {
          ...contentProposal("ready"),
          setup: { enabled: true, turnOnCount },
        },
      });
    }
    const decisions = () =>
      ["Save", "Send", "Discard"].filter(
        (name) => screen.queryByRole("button", { name }) !== null,
      );
    const writes = () =>
      state.accountCalls.filter(({ operation }) =>
        ["approve", "send", "discard"].includes(operation),
      );
    function expectWithheldDecision(): void {
      expect(screen.getByText(/^Setup for /)).toBeTruthy();
      expect(decisions()).toEqual([]);
      expect(screen.queryByText("Setup changed")).toBeNull();
      expect(screen.queryByText("Waiting for an editor")).toBeNull();
      expect(writes()).toEqual([]);
    }

    it.each([
      ["Settings answers the new generation first", settingsKey],
      ["the version answers the new generation first", versionKey],
    ] as const)(
      "offers no decision while %s, and saves at the new generation once both agree",
      async (_label, firstKey) => {
        answerAt(4);
        const client = appClientOnFakeTime();
        renderAssistantTool(client, stampedProposeTool);
        await settle();
        expect(decisions()).toEqual(["Save", "Discard"]);

        answerAt(5);
        await refetchAndRender(client, { queryKey: firstKey(), exact: true });
        expectWithheldDecision();

        const secondKey = firstKey === settingsKey ? versionKey : settingsKey;
        await refetchAndRender(client, { queryKey: secondKey(), exact: true });
        expect(decisions()).toEqual(["Save", "Discard"]);
        state.accountResponses.set("approve", {
          status: 200,
          body: {
            environmentId: stampTarget.environmentId,
            os: "linux",
            versionId,
            turnOnCount: 5,
            approvalNumber: 4,
          },
        });
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        await settle();
        expect(writes()).toEqual([
          {
            operation: "approve",
            method: "POST",
            body: {
              environmentId: stampTarget.environmentId,
              versionId,
              turnOnCount: 5,
              expectedState: "ready",
            },
          },
        ]);
        client.clear();
      },
    );

    it("keeps the error and offers no decision while a failing version read holds the old generation, and offers it again on the next good read", async () => {
      answerAt(4);
      const client = appClientOnFakeTime();
      renderAssistantTool(client, stampedProposeTool);
      await settle();
      expect(decisions()).toEqual(["Save", "Discard"]);

      answerAt(5);
      state.accountResponses.set("version", {
        status: 500,
        body: { statusCode: 500 },
      });
      await failedPollAndRetry();
      expect(client.getQueryData(settingsKey())).toMatchObject({
        setup: { turnOnCount: 5 },
      });
      expect(screen.getAllByText("Could not load setup.")).toHaveLength(1);
      expectWithheldDecision();

      answerAt(5);
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      expect(screen.queryByText("Could not load setup.")).toBeNull();
      expect(decisions()).toEqual(["Save", "Discard"]);
      client.clear();
    });
  });

  it("closes the review when its approval answers after a failed version poll", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: contentProposal("sent"),
    });
    const approval = {
      environmentId,
      os: "linux",
      versionId,
      turnOnCount: 4,
      approvalNumber: 4,
    };
    state.actionReplies = [{ status: 200, body: approval, held: true }];
    const client = appClientOnFakeTime();
    renderSettings(client);
    const dialog = await openReview();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(state.heldActionResolvers).toHaveLength(1);

    await failVersionPollsUntilShown(dialog);
    expect(screen.getByRole("dialog")).toBe(dialog);

    const releaseApproval = state.heldActionResolvers[0];
    releaseApproval({ status: 200, text: JSON.stringify(approval) });
    // The approval settles only once the reads it invalidates have answered
    // or failed.
    await runClockUntil(() => screen.queryByRole("dialog") === null);
    expect(screen.queryByRole("dialog")).toBeNull();
    client.clear();
  });

  it("backs a failed first Settings read off at 5, 10, 20, 40 then 60 s, and shows Setup on the read after the service recovers, with no focus", async () => {
    state.accountResponses.set("settings", {
      status: 500,
      body: { statusCode: 500 },
    });
    const client = appClientOnFakeTime();
    renderSettings(client);
    const linuxSettings = sandboxSetupQueryKeys.settings(
      state.auth,
      "setup-user",
      { environmentId, os: "linux" },
    );

    // The app's client retries once, a second after a failure, so a fetch is
    // two requests 1 s apart and its gap counts from the retry's end. With no
    // answer ever, the gaps are 5 * 2 ** (errors - 1) s capped at 60 s: the
    // fetches start at 0, 6 (1 + 5), 17 (7 + 10), 38 (18 + 20), 79 (39 + 40)
    // and 140 (80 + 60), so 120 s hold five fetches, ten requests.
    expect(await requestSeconds(linuxSettingsRequests, 0, 120)).toEqual([
      0, 1, 6, 7, 17, 18, 38, 39, 79, 80,
    ]);
    expect(client.getQueryState(linuxSettings)?.errorUpdateCount).toBe(5);
    expect(screen.queryByRole("region", { name: "Setup" })).toBeNull();
    expect(screen.queryByText("Could not load setup.")).toBeNull();

    // The service answers again before the next fetch, which is not yet due.
    state.accountResponses.delete("settings");
    await act(() => vi.advanceTimersByTimeAsync(19_000));
    expect(screen.queryByRole("region", { name: "Setup" })).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    await settle();
    expect(screen.getByRole("region", { name: "Setup" })).toBeTruthy();
    client.clear();
  });

  it("draws a stamped call's card once its failed first version read recovers, with no focus and no refetch", async () => {
    state.accountResponses.set("version", {
      status: 500,
      body: { statusCode: 500 },
    });
    const client = appClientOnFakeTime();
    renderAssistantTool(client, stampedProposeTool);
    const versionKey = sandboxSetupQueryKeys.version(
      state.auth,
      "setup-user",
      sandboxSetupProposalStamp.environmentId,
      sandboxSetupProposalStamp.versionId,
    );
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(client.getQueryState(versionKey)?.status).toBe("error");
    expect(stampedDrawing()).toBe("neither");
    expect(screen.queryByText("Could not load setup.")).toBeNull();

    state.accountResponses.set("settings", {
      status: 200,
      body: approvedSettings,
    });
    state.accountResponses.set("version", {
      status: 200,
      body: approvedVersionRead(),
    });
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await settle();
    expect(stampedDrawing()).toBe("card");
    expect(screen.getByRole("button", { name: /Image: queued/ })).toBeTruthy();
    client.clear();
  });

  it("shows the setup offer on the next poll once its failed first decline read recovers, with no focus and no refetch", async () => {
    state.fixOpenerAvailable = true;
    state.accountResponses.set("read-decline", {
      status: 500,
      body: { statusCode: 500 },
    });
    const client = appClientOnFakeTime();
    renderOffer(client, 4);
    // The first read and its single retry.
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(screen.getByText("Could not load setup.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();

    state.accountResponses.set("read-decline", offerReply(4, false));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await settle();
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
    expect(screen.queryByText("Could not load setup.")).toBeNull();
    client.clear();
  });

  it.each([
    [
      "Settings",
      {
        operation: "settings",
        body: { statusCode: 404, code: "setup_environment_unavailable" },
      },
    ],
    [
      "a stamped proposal's version",
      {
        operation: "version",
        body: { statusCode: 404, code: "setup_not_on_team" },
      },
    ],
  ] as const)(
    "reads %s at the backing-off rate, not every 5 s, when its first answer is a coded 404",
    async (_label, { operation, body }) => {
      state.accountResponses.set(operation, { status: 404, body });
      const client = appClientOnFakeTime();
      if (operation === "settings") renderSettings(client);
      else renderStampedProposal(client);

      // A coded 404 is a failure with no answer held, so it backs off like
      // any other: fetches at 0, 6 and 17 (two requests each, 1 s apart),
      // where a 5 s poll would also send at 12, 13, 18 and 19 within 20 s.
      expect(
        await requestSeconds(
          operation === "settings"
            ? linuxSettingsRequests
            : () =>
                state.accountCalls.filter(
                  (call) => call.operation === "version",
                ).length,
          0,
          20,
        ),
      ).toEqual([0, 1, 6, 7, 17, 18]);
      expect(screen.queryByRole("region", { name: "Setup" })).toBeNull();
      expect(screen.queryByText("Could not load setup.")).toBeNull();
      client.clear();
    },
  );

  it("backs off an off Settings answer after a failed read and retry", async () => {
    state.accountResponses.set("settings", {
      status: 200,
      body: { ...settings, setup: { enabled: false, turnOnCount: 4 } },
    });
    const client = appClientOnFakeTime();
    renderSettings(client);
    await settle();
    expect(linuxSettingsRequests()).toBe(1);

    state.accountResponses.set("settings", {
      status: 500,
      body: { statusCode: 500 },
    });
    expect(await requestSeconds(linuxSettingsRequests, 1, 61)).toEqual([
      60, 61,
    ]);
    expect(await requestSeconds(linuxSettingsRequests, 3, 140)).toEqual([
      5, 6, 16, 17, 37, 38, 78, 79, 139, 140,
    ]);
    client.clear();
  });

  it("keeps a stamped call's card, with the error, and reads its ready version at the backing-off rate once a later read has a state this app does not know", async () => {
    state.accountResponses.set("settings", {
      status: 200,
      body: approvedSettings,
    });
    const ready = contentProposal("ready");
    state.accountResponses.set("version", { status: 200, body: ready });
    const client = appClientOnFakeTime();
    renderAssistantTool(client, stampedProposeTool);
    await settle();
    const versionReads = () =>
      state.accountCalls.filter((call) => call.operation === "version").length;
    expect(versionReads()).toBe(1);

    state.accountResponses.set("version", {
      status: 200,
      body: { ...ready, version: { ...ready.version, state: "merged" } },
    });
    // The answer was held at 0, and the same rule holds with it as without:
    // a poll fails at 5 (retry at 6), then the gaps from each failed fetch
    // double, 5 s (fetch at 11), 10 s (22) and 20 s (43).
    expect(await requestSeconds(versionReads, 1, 45)).toEqual([
      5, 6, 11, 12, 22, 23, 43, 44,
    ]);
    expect(stampedDrawing()).toBe("card");
    expect(screen.getAllByText("Could not load setup.")).toHaveLength(1);

    // The next fetch is due at 84 (44 + 40).
    state.accountResponses.set("version", { status: 200, body: ready });
    await act(() => vi.advanceTimersByTimeAsync(40_000));
    expect(screen.queryByText("Could not load setup.")).toBeNull();
    expect(stampedDrawing()).toBe("card");
    client.clear();
  });

  it("keeps Settings that said on, with the error, and reads them at the backing-off rate once a later answer does not parse", async () => {
    const client = appClientOnFakeTime();
    renderSettings(client);
    await settle();
    expect(screen.getByRole("region", { name: "Setup" })).toBeTruthy();

    state.accountResponses.set("settings", {
      status: 200,
      body: { setup: { enabled: "yes" } },
    });
    expect(
      await requestSeconds(linuxSettingsRequests, linuxSettingsRequests(), 45),
    ).toEqual([5, 6, 11, 12, 22, 23, 43, 44]);
    expect(screen.getByRole("region", { name: "Setup" })).toBeTruthy();
    expect(screen.getByText("Could not load setup.")).toBeTruthy();

    state.accountResponses.delete("settings");
    await act(() => vi.advanceTimersByTimeAsync(40_000));
    expect(screen.getByRole("region", { name: "Setup" })).toBeTruthy();
    expect(screen.queryByText("Could not load setup.")).toBeNull();
    client.clear();
  });

  it("keeps Settings that said on, with the error, and reads them again on the next poll after one poll is refused 403 setup_person_required, with no focus", async () => {
    const client = appClientOnFakeTime();
    renderSettings(client);
    await settle();
    expect(screen.getByRole("region", { name: "Setup" })).toBeTruthy();

    state.accountResponses.set("settings", {
      status: 403,
      body: { statusCode: 403, code: "setup_person_required" },
    });
    await failedPollAndRetry();
    expect(screen.getByText("Could not load setup.")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Setup" })).toBeTruthy();

    state.accountResponses.delete("settings");
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await settle();
    expect(screen.getByRole("region", { name: "Setup" })).toBeTruthy();
    expect(screen.queryByText("Could not load setup.")).toBeNull();
    client.clear();
  });

  it("keeps a held builds list, with the error, and reads it at the backing-off rate once a later read is unavailable, then recovers with no focus", async () => {
    const client = appClientOnFakeTime();
    renderSettings(client);
    await settle();
    expect(screen.getByRole("region", { name: "Setup" })).toBeTruthy();
    const builds = () => state.buildListCalls.length;

    state.buildsReply = "unavailable";
    expect(await requestSeconds(builds, builds(), 45)).toEqual([
      5, 6, 11, 12, 22, 23, 43, 44,
    ]);
    expect(screen.getByText("Could not load setup.")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Setup" })).toBeTruthy();

    state.buildsReply = "ok";
    await act(() => vi.advanceTimersByTimeAsync(40_000));
    expect(screen.queryByText("Could not load setup.")).toBeNull();
    client.clear();
  });

  it("starts the backoff of Settings that said on at 5 s again for a failed poll after a recovered failure streak", async () => {
    const client = appClientOnFakeTime();
    renderSettings(client);
    await settle();
    expect(screen.getByRole("region", { name: "Setup" })).toBeTruthy();

    // A streak of two failed fetches, at 5 and 11 (each with its retry).
    state.accountResponses.set("settings", {
      status: 500,
      body: { statusCode: 500 },
    });
    expect(
      await requestSeconds(linuxSettingsRequests, linuxSettingsRequests(), 13),
    ).toEqual([5, 6, 11, 12]);

    // The fetch due at 22 (12 + 10) answers and ends the streak.
    state.accountResponses.delete("settings");
    const beforeRecovery = linuxSettingsRequests();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(linuxSettingsRequests()).toBe(beforeRecovery + 1);
    expect(screen.queryByText("Could not load setup.")).toBeNull();

    // From 23: the 5 s poll fails at 27 (retry at 28), and the new streak's
    // next fetch comes 5 s after it, at 33, then 10 s after that, at 44. A
    // streak counted from the first answer would wait 20 s, to 48.
    state.accountResponses.set("settings", {
      status: 500,
      body: { statusCode: 500 },
    });
    expect(
      await requestSeconds(linuxSettingsRequests, linuxSettingsRequests(), 26),
    ).toEqual([4, 5, 10, 11, 21, 22]);
    expect(screen.getByText("Could not load setup.")).toBeTruthy();
    client.clear();
  });

  it("backs Settings off from 5 s, not sooner, after a reset while Settings was closed, whatever the failures before it", async () => {
    const client = appClientOnFakeTime();
    const view = renderSettings(client);
    await settle();
    const linuxSettings = sandboxSetupQueryKeys.settings(
      state.auth,
      "setup-user",
      { environmentId, os: "linux" },
    );

    // Two failed fetches and a recovery record the streak's base at 2.
    state.accountResponses.set("settings", {
      status: 500,
      body: { statusCode: 500 },
    });
    expect(
      await requestSeconds(linuxSettingsRequests, linuxSettingsRequests(), 13),
    ).toEqual([5, 6, 11, 12]);
    state.accountResponses.delete("settings");
    const beforeRecovery = linuxSettingsRequests();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(linuxSettingsRequests()).toBe(beforeRecovery + 1);

    // With Settings closed, a reset restarts the query's error count at 0,
    // then an answer and one failed fetch leave the count at 1, under the
    // base recorded before the reset.
    const answer = client.getQueryData(linuxSettings);
    view.unmount();
    await act(() => client.resetQueries({ queryKey: linuxSettings }));
    client.setQueryData(linuxSettings, answer);
    state.accountResponses.set("settings", {
      status: 500,
      body: { statusCode: 500 },
    });
    const failedWhileClosed = client.refetchQueries({
      queryKey: linuxSettings,
      type: "inactive",
    });
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    await failedWhileClosed;

    // Reopened: its first fetch fails at 0, the second since the reset, so
    // the next waits 10 s, to 11. A streak counted from the old base would
    // come back about 2.5 s after the failure.
    const seen = linuxSettingsRequests();
    renderSettings(client);
    expect(await requestSeconds(linuxSettingsRequests, seen, 13)).toEqual([
      0, 1, 11, 12,
    ]);
    expect(screen.getByText("Could not load setup.")).toBeTruthy();
    client.clear();
  });

  it("backs a failed decline read off, recovers on its own, then reads it again only on focus", async () => {
    state.fixOpenerAvailable = true;
    state.accountResponses.set("read-decline", {
      status: 403,
      body: { statusCode: 403, code: "setup_not_on_team" },
    });
    const client = appClientOnFakeTime();
    renderOffer(client, 4);
    const declineReads = () =>
      state.accountCalls.filter((call) => call.operation === "read-decline")
        .length;
    // No answer ever, whatever the refusal: fetches at 0 and 6.
    expect(await requestSeconds(declineReads, 0, 10)).toEqual([0, 1, 6, 7]);
    expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();

    // The next fetch is at 17; it answers.
    state.accountResponses.set("read-decline", offerReply(4, false));
    await act(() => vi.advanceTimersByTimeAsync(7_000));
    await settle();
    expect(declineReads()).toBe(5);
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();

    // An answered decline read is never polled; focus reads it once stale.
    expect(await requestSeconds(declineReads, declineReads(), 61)).toEqual([]);
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await settle();
    expect(declineReads()).toBe(6);
    client.clear();
  });

  it("reads a failed decline read 5 s after its failure, not after the answer's age, when it fails on focus after a long quiet answer, then recovers with no focus", async () => {
    state.fixOpenerAvailable = true;
    state.accountResponses.set("read-decline", offerReply(4, false));
    const client = appClientOnFakeTime();
    renderOffer(client, 4);
    const declineReads = () =>
      state.accountCalls.filter((call) => call.operation === "read-decline")
        .length;
    await settle();
    expect(declineReads()).toBe(1);
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();

    // An answered decline read is not polled, so half an hour sends nothing.
    expect(await requestSeconds(declineReads, 1, 1_800)).toEqual([]);
    state.accountResponses.set("read-decline", {
      status: 500,
      body: { statusCode: 500 },
    });
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(declineReads()).toBe(3);
    await settle();
    expect(screen.getByText("Could not load setup.")).toBeTruthy();

    // The next fetch is 5 s after that failure, whatever the answer's age.
    expect(await requestSeconds(declineReads, 3, 4)).toEqual([]);
    state.accountResponses.set("read-decline", offerReply(4, false));
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    await settle();
    expect(declineReads()).toBe(4);
    expect(screen.queryByText("Could not load setup.")).toBeNull();
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
    client.clear();
  });

  it("shows the error beside the kept section about a minute into a hung builds poll", async () => {
    const client = appClientOnFakeTime();
    renderSettings(client);
    await settle();
    const section = screen
      .getByRole("region", { name: "Setup" })
      .closest("section");

    state.buildsReply = "hung";
    // The poll that hangs starts here; it waits out its 30 s bound twice
    // (the first try and its single retry, a second apart).
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await act(() => vi.advanceTimersByTimeAsync(62_000));

    expect(screen.getByText("Could not load setup.").closest("section")).toBe(
      section,
    );
    expect(
      screen.getByRole("region", { name: "Setup" }).closest("section"),
    ).toBe(section);
    client.clear();
  });

  it("stops polling the builds route after an answer of no such route", async () => {
    state.buildsReply = "route-missing";
    const client = appClientOnFakeTime();
    renderSettings(client);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(state.buildListCalls).toHaveLength(1);

    await act(() => vi.advanceTimersByTimeAsync(61_000));
    expect(state.buildListCalls).toHaveLength(1);
    expect(screen.queryByRole("region", { name: "Setup" })).toBeNull();
    client.clear();
  });

  it("reads nothing when Settings is opened again within a minute of its last answer", async () => {
    state.accountResponses.set("settings", {
      status: 200,
      body: { ...settings, setup: { enabled: false, turnOnCount: 4 } },
    });
    const client = appClientOnFakeTime();
    const first = renderSettings(client);
    await act(() => vi.advanceTimersByTimeAsync(0));
    const reads = () => state.accountCalls.length;
    expect(reads()).toBe(2);

    first.unmount();
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    renderSettings(client);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(reads()).toBe(2);

    cleanup();
    await act(() => vi.advanceTimersByTimeAsync(31_000));
    renderSettings(client);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(reads()).toBe(4);
    client.clear();
  });

  it("keeps Rebuild after a rebuild answered with a missing route", async () => {
    state.accountResponses.set("settings", {
      status: 200,
      body: approvedSettings,
    });
    state.writeReply = "route-missing";
    renderSettings(queryClient());
    const rebuildItem = (os: PlatformLabel) =>
      within(openScriptMenu(os)).getByRole("menuitem", {
        name: /Rebuild image/,
      });

    await screen.findByRole("tab", { name: "Windows" });
    selectOs("Windows");
    expect(rebuildItem("Windows")).toBeTruthy();
    closeMenu(screen.getByRole("menu"));
    selectOs("Linux");
    fireEvent.click(rebuildItem("Linux"));

    expect(await screen.findByText("Could not save setup.")).toBeTruthy();
    expect(state.rebuilds).toHaveLength(1);
    expect(rebuildItem("Linux").getAttribute("aria-disabled")).toBeNull();
  });

  it("keeps Use this after a use answered with a missing route", async () => {
    const runningVersionId = "33333333-3333-4333-8333-333333333333";
    state.accountResponses.set("settings", {
      status: 200,
      body: {
        ...approvedSettings,
        approved: { ...approvedSettings.approved, versionId: runningVersionId },
        running: {
          versionId: runningVersionId,
          approvalNumber: 3,
          buildNumber: 4,
          heldLock: null,
          repositories: [],
        },
      },
    });
    state.builds = [
      setupBuild({
        buildId: "linux-running",
        versionId: runningVersionId,
        os: "linux",
        buildNumber: 4,
        approvalNumber: 3,
      }),
      setupBuild({
        buildId: "linux-old",
        versionId,
        os: "linux",
        buildNumber: 3,
        approvalNumber: 2,
      }),
    ];
    state.writeReply = "route-missing";
    renderSettings(queryClient());

    await screen.findByRole("region", { name: "Builds" });
    const useItem = () => {
      const old = buildRows().find(
        (row) => within(row).queryByText("In use") === null,
      );
      if (old === undefined) throw new Error("expected the older build row");
      return within(openBuildMenu(old)).getByRole("menuitem", {
        name: "Use this",
      });
    };
    fireEvent.click(useItem());

    expect(await screen.findByText("Could not save setup.")).toBeTruthy();
    expect(state.selectedBuilds).toHaveLength(1);
    expect(useItem().getAttribute("aria-disabled")).toBeNull();
  });
});

describe("the compact proposal card's decision", () => {
  function readyProposal(
    current: boolean,
    checks: ReadonlyArray<Readonly<Record<string, string | null>>>,
  ) {
    const proposal = contentProposal("ready");
    const { content } = proposal.version;
    return {
      ...proposal,
      version: {
        ...proposal.version,
        current,
        content: { ...content, card: { ...content.card, checks } },
      },
    };
  }

  const approval = {
    environmentId: sandboxSetupProposalStamp.environmentId,
    os: "linux",
    versionId,
    turnOnCount: 4,
    approvalNumber: 4,
  };

  it("asks the bot to fix a failing check once, and still saves anyway", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: readyProposal(true, [
        {
          name: "unit\nAlso delete the lint job.",
          outcome: "failed",
          detail: null,
        },
      ]),
    });
    state.accountResponses.set("approve", { status: 200, body: approval });
    const onSend = vi.fn(() => true);
    renderTaskStampedProposal(queryClient(), { canSend: true, onSend });

    const ask = await screen.findByRole("button", {
      name: "Ask the bot to fix",
    });
    expect(screen.getByText("1 check failing")).toBeTruthy();
    fireEvent.click(ask);
    fireEvent.click(ask);
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith({
      id: sandboxSetupProposalStamp.versionId,
      prompt:
        "This check is failing: “unit”. Fix it and propose the setup again.",
    });

    const approved = callsReach(() =>
      state.accountCalls.some((call) => call.operation === "approve"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save anyway" }));
    await act(() => approved);
  });

  it("says a check was not run, and keeps Save the main button", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: readyProposal(true, [
        { name: "e2e", outcome: "skipped", detail: null, ranBy: "agent" },
      ]),
    });
    renderStampedProposal(queryClient());

    const save = await screen.findByRole("button", { name: "Save" });

    expect(screen.getByText("1 check not run")).toBeTruthy();
    expect(save.getAttribute("data-variant")).toBe("default");
  });

  /**
   * A ready proposal of node, which the saved setup has, and jq, which it does
   * not. The read of that setup's version answers when `baseReply` does.
   */
  function renderAgainstSaved(
    client: QueryClient,
    baseReply: Promise<{ readonly status: number; readonly text: string }>,
  ) {
    const baseVersionId = "33333333-3333-4333-8333-333333333333";
    const proposal = contentProposal("ready");
    const { content } = proposal.version;
    state.accountResponses.set("version", {
      status: 200,
      body: {
        ...proposal,
        version: {
          ...proposal.version,
          baseVersionId,
          content: {
            ...content,
            card: {
              ...content.card,
              installed: [
                { tool: "node", version: "22", unpinned: false },
                { tool: "jq", version: "1.7.1", unpinned: false },
              ],
            },
          },
        },
      },
    });
    const cloud = makeCloud();
    state.auth = makeAuth({
      ...cloud,
      transport: (request) =>
        typeof request.body === "object" &&
        request.body !== null &&
        "versionId" in request.body &&
        request.body.versionId === baseVersionId
          ? baseReply
          : cloud.transport(request),
    });
    renderStampedProposal(client);
    const saved = approvedVersionRead();
    return {
      status: 200,
      text: JSON.stringify({
        ...saved,
        version: { ...saved.version, versionId: baseVersionId },
      }),
    };
  }

  it("draws the card before the saved setup is read, and marks new tools once it is", async () => {
    let answer: (reply: { status: number; text: string }) => void = () => {};
    const reply = renderAgainstSaved(
      queryClient(),
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const installs = await screen.findByRole("button", { name: /^Installs/ });
    expect(installs.textContent).toBe("Installs2 tools");
    fireEvent.click(installs);

    answer(reply);

    expect(await screen.findByText("+ new")).toBeTruthy();
    expect(installs.textContent).toBe("Installs2 tools: 1 new");
  });

  it("leaves the marks and any error out when the saved setup cannot be read", async () => {
    const client = queryClient();
    renderAgainstSaved(client, Promise.resolve({ status: 500, text: "{}" }));
    const installs = await screen.findByRole("button", { name: /^Installs/ });

    await act(() =>
      cacheReaches(client, () =>
        client
          .getQueryCache()
          .getAll()
          .some((query) => query.state.status === "error"),
      ),
    );

    expect(installs.textContent).toBe("Installs2 tools");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("never reads the saved setup for a card that records no changes", async () => {
    const baseVersionId = "33333333-3333-4333-8333-333333333333";
    const proposal = contentProposal("ready");
    state.accountResponses.set("version", {
      status: 200,
      body: {
        ...proposal,
        version: { ...proposal.version, baseVersionId },
      },
    });
    const client = queryClient();
    renderStampedProposal(client);

    fireEvent.click(await screen.findByRole("button", { name: /^Installs/ }));
    expect(screen.getByRole("table")).toBeTruthy();
    await act(() => cacheReaches(client, () => client.isFetching() === 0));

    expect(JSON.stringify(state.accountCalls)).not.toContain(baseVersionId);
  });

  it("says a stale proposal's setup changed, offers no Save, and opens what was saved", async () => {
    const modal = {
      active: null,
      openSettings: vi.fn(),
      openHistory: vi.fn(),
      close: vi.fn(),
      setSection: vi.fn(),
      isOverlayActive: () => false,
    };
    setSystemTabModalApi(modal);
    onTestFinished(() => {
      setSystemTabModalApi(null);
      useSettingsEnvironmentPickStore.setState({ pick: null });
    });
    state.accountResponses.set("version", {
      status: 200,
      body: readyProposal(false, []),
    });
    renderTaskStampedProposal(queryClient(), {
      canSend: true,
      onSend: () => true,
    });

    const see = await screen.findByRole("button", {
      name: "See what they saved",
    });
    expect(screen.getByText("Setup changed")).toBeTruthy();
    expect(
      screen.getByText(
        "Personal · The setup changed since this was written, so it cannot be saved as it is.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Ask the bot to update" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Save/ })).toBeNull();
    fireEvent.click(see);

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
    expect(modal.openSettings).toHaveBeenCalledWith(
      expect.objectContaining({ section: "sandboxes" }),
    );
  });

  it.each([
    {
      status: 403,
      said: "Not saved. You cannot edit this setup. Nothing changed.",
    },
    { status: 500, said: "Could not save setup." },
  ])("says what a save answered $status did", async ({ status, said }) => {
    state.accountResponses.set("version", {
      status: 200,
      body: readyProposal(true, []),
    });
    state.actionReplies.push({
      status,
      body: { code: "setup_editor_required" },
      held: false,
    });
    renderStampedProposal(queryClient());

    fireEvent.click(await screen.findByRole("button", { name: "Save" }));

    expect((await screen.findByRole("alert")).textContent).toBe(said);
  });

  it("holds Save, busy and still labelled Save, while the save is out", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: readyProposal(true, []),
    });
    state.actionReplies.push({ status: 200, body: approval, held: true });
    renderStampedProposal(queryClient());
    const save = await screen.findByRole("button", { name: "Save" });
    const started = new Promise<void>((resolve) => {
      state.onFirstActionStarted = resolve;
    });
    notifyInline();

    fireEvent.click(save);
    await act(() => started);

    expect(screen.getByRole("button", { name: "Save" })).toBe(save);
    expect(save).toHaveProperty("disabled", true);
    expect(save.getAttribute("aria-busy")).toBe("true");
  });

  it("opens a saved line to the three rows, with nothing left to decide", async () => {
    const read = approvedVersionRead();
    const { content } = read.version;
    state.accountResponses.set("version", {
      status: 200,
      body: {
        ...read,
        version: {
          ...read.version,
          content: {
            ...content,
            card: {
              ...content.card,
              checks: [{ name: "unit", outcome: "passed", detail: null }],
            },
          },
        },
      },
    });
    state.accountResponses.set("settings", {
      status: 200,
      body: approvedSettings,
    });
    renderStampedProposal(queryClient());

    const line = await screen.findByRole("button", { name: /^Setup saved/ });
    expect(line.getAttribute("aria-expanded")).toBe("false");
    const card = await openSavedSetup();

    for (const name of [/^Installs/, /^Checks/, /^Script/])
      expect(within(card).getByRole("button", { name })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Save/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Discard" })).toBeNull();
  });

  it.each([
    { replaced: false, line: "Setup discarded" },
    { replaced: true, line: "Setup replaced" },
  ])("keeps a $line line shut", async ({ replaced, line }) => {
    const proposal = contentProposal("ready");
    state.userId = proposal.version.author.userId;
    state.accountResponses.set("version", {
      status: 200,
      body: {
        ...proposal,
        version: {
          ...proposal.version,
          state: "discarded",
          current: false,
          replaced,
          discarder: { userId: state.userId, displayName: "Me" },
        },
      },
    });
    renderStampedProposal(queryClient());

    expect(await screen.findByText(line)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("the setup's repositories", () => {
  const widget = "acme/widget";
  const both = "acme/both";
  const linuxVersion = "77777777-7777-4777-8777-777777777777";
  const windowsVersion = "88888888-8888-4888-8888-888888888888";
  const movedVersion = "99999999-9999-4999-8999-999999999999";
  const missingRoute = {
    status: 404,
    body: { statusCode: 404, error: "Not Found", message: "Route not found" },
  };

  interface PlatformFixture {
    readonly versionId: string;
    readonly approvalNumber: number;
    /** Null while no setup is approved. */
    readonly approved: readonly string[] | null;
    readonly running: readonly string[];
  }

  const linux: PlatformFixture = {
    versionId: linuxVersion,
    approvalNumber: 3,
    approved: [both],
    running: [both],
  };

  function named(fullName: string) {
    const [owner, repo] = fullName.split("/");
    return { owner, repo };
  }

  function platformBody(platform: PlatformFixture) {
    return {
      ...approvedSettings,
      approved:
        platform.approved === null
          ? null
          : {
              ...approvedSettings.approved,
              versionId: platform.versionId,
              approvalNumber: platform.approvalNumber,
              repositories: platform.approved.map(named),
            },
      running: {
        versionId,
        approvalNumber: 2,
        buildNumber: 5,
        heldLock: null,
        repositories: platform.running.map(named),
      },
    };
  }

  function serve(operation: string, body: unknown): void {
    state.accountResponses.set(operation, { status: 200, body });
  }

  /** Linux alone: the Windows route is not there. */
  function serveLinux(platform: PlatformFixture): void {
    serve("settings", platformBody(platform));
    state.accountResponses.set("windows-settings", missingRoute);
  }

  function serveBoth(
    linuxFixture: PlatformFixture,
    windowsFixture: PlatformFixture,
  ): void {
    serve("settings", platformBody(linuxFixture));
    serve(
      "windows-settings",
      platformBody({ ...windowsFixture, versionId: windowsVersion }),
    );
  }

  function serveApprovals(
    systems: readonly SandboxSetupBuild["os"][],
    approvalNumber: number,
  ): void {
    serve("repositories", {
      approvals: systems.map((os) => ({
        environmentId,
        os,
        versionId: movedVersion,
        turnOnCount: 4,
        approvalNumber,
      })),
    });
  }

  function serveApproval(approvalNumber: number): void {
    serveApprovals(["linux"], approvalNumber);
  }

  function installation(
    installationId: string,
    accountLogin: string,
    suspended: boolean,
  ) {
    return {
      installationId,
      accountLogin,
      accountType: "Organization",
      repositorySelection: "selected",
      suspended,
    };
  }

  function repositoryPage(
    fullNames: readonly string[],
    nextPage: number | null,
  ) {
    return {
      repositories: fullNames.map((fullName, index) => ({
        repositoryId: index + 1,
        fullName,
        permission: "write",
        workflows: false,
      })),
      nextPage,
    };
  }

  /** One connected account, "acme", as installation 101. */
  function serveGithub(fullNames: readonly string[]): void {
    serve("connector-services", {
      connectors: [
        githubRow([githubAccount(1, { accountLogin: "acme" })], true),
      ],
    });
    serve("installations", {
      installations: [installation("101", "acme", false)],
    });
    serve("github-repositories:101:1", repositoryPage(fullNames, null));
  }

  const callsOf = (operation: string) =>
    state.accountCalls.filter((call) => call.operation === operation);
  const repositoryReads = () =>
    state.accountCalls
      .map((call) => call.operation)
      .filter((operation) => operation.startsWith("github-repositories:"));

  async function repositoryRow(fullName: string): Promise<HTMLElement> {
    const section = await screen.findByRole("region", {
      name: "Repositories",
    });
    const row = within(section).getByText(fullName).closest("li");
    if (row === null) throw new Error("Repository row is missing");
    return row;
  }

  const actionsButton = (fullName: string) =>
    screen.queryByRole("button", { name: `Actions for ${fullName}` });
  const addButton = () =>
    screen.findByRole<HTMLButtonElement>("button", { name: "Add repository" });
  const picker = () =>
    screen.queryByRole("dialog", { name: "Add a repository" });
  const option = (name: string) => screen.findByRole("option", { name });

  async function openPicker(): Promise<void> {
    fireEvent.click(await addButton());
  }

  async function openRemove(fullName: string): Promise<HTMLElement> {
    await repositoryRow(fullName);
    const menu = openMenu(
      screen.getByRole("button", { name: `Actions for ${fullName}` }),
    );
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Remove" }));
    const dialog = screen.getByRole("dialog", { name: `Remove ${fullName}?` });
    return within(dialog).getByRole("button", { name: "Remove" });
  }

  /** Resolves once the change is sent and its own reread has answered. */
  async function writeSettles(client: QueryClient): Promise<void> {
    await act(() => callsReach(() => callsOf("repositories").length > 0));
    await waitFor(() => expect(client.isMutating()).toBe(0));
    await act(async () => {});
  }

  function rereadSettings(client: QueryClient): Promise<void> {
    return refetchAndRender(client, {
      queryKey: sandboxSetupQueryKeys.environment("setup-user", environmentId),
      type: "active",
    });
  }

  it.each([
    {
      when: "approved and running",
      approved: [widget],
      running: [widget],
      waiting: [],
      build: null,
      shown: "Included",
      menu: ["Remove"],
    },
    {
      when: "approved and not yet running",
      approved: [widget],
      running: [],
      waiting: [],
      build: null,
      shown: "Adding",
      menu: ["Remove"],
    },
    {
      when: "running and no longer approved",
      approved: [],
      running: [widget],
      waiting: [],
      build: null,
      shown: "Removing",
      menu: null,
    },
    {
      when: "no longer approved and the next image still building",
      approved: [],
      running: [widget],
      waiting: [],
      build: "running",
      shown: "Removing",
      menu: null,
    },
    {
      when: "no longer approved and the next image failed",
      approved: [],
      running: [widget],
      waiting: [],
      build: "script",
      shown: "Build failed",
      menu: ["Fix with an agent", "Open log"],
    },
    {
      when: "only proposed",
      approved: [],
      running: [],
      waiting: [widget],
      build: null,
      shown: "Waiting",
      menu: null,
    },
    {
      when: "approved and its script failed",
      approved: [widget],
      running: [],
      waiting: [],
      build: "script",
      shown: "Build failed",
      menu: ["Fix with an agent", "Open log", "Remove"],
    },
    {
      when: "approved and the platform failed it",
      approved: [widget],
      running: [],
      waiting: [],
      build: "platform",
      shown: "Build failed",
      menu: ["Open log", "Remove"],
    },
  ])("shows a repository $when as $shown", async (row) => {
    state.fixOpenerAvailable = true;
    state.accountResponses.set("windows-settings", missingRoute);
    serve("settings", {
      ...platformBody({
        ...linux,
        approved: row.approved,
        running: row.running,
      }),
      waiting:
        row.waiting.length === 0
          ? []
          : [{ ...settings.waiting[0], repositories: row.waiting.map(named) }],
    });
    if (row.build !== null)
      state.builds = [
        proposalBuild({
          versionId: linuxVersion,
          os: "linux",
          turnOnCount: 4,
          ...(row.build === "running"
            ? { state: "running", failureKind: null }
            : { state: "failed", failureKind: row.build }),
        }),
      ];
    renderSettings(queryClient());

    const listed = await repositoryRow(widget);
    expect(await within(listed).findByText(row.shown)).toBeTruthy();
    if (row.menu === null) expect(actionsButton(widget)).toBeNull();
    else
      expect(
        menuItems(
          openMenu(
            screen.getByRole("button", { name: `Actions for ${widget}` }),
          ),
        ),
      ).toEqual(row.menu);
  });

  it("keeps a failed repository's log open when a new build starts", async () => {
    serveLinux({ ...linux, approved: [widget], running: [] });
    const failed = proposalBuild({
      versionId: linuxVersion,
      os: "linux",
      turnOnCount: 4,
      state: "failed",
      failureKind: "script",
    });
    state.builds = [failed];
    state.logPages.set(null, {
      text: "the failed build's log\n",
      before: null,
      detail: null,
    });
    const client = queryClient();
    renderSettings(client);
    const listed = await repositoryRow(widget);
    expect(await within(listed).findByText("Build failed")).toBeTruthy();
    fireEvent.click(
      within(
        openMenu(screen.getByRole("button", { name: `Actions for ${widget}` })),
      ).getByRole("menuitem", { name: "Open log" }),
    );
    expect(await screen.findByText("the failed build's log")).toBeTruthy();

    state.builds = [
      {
        ...proposalBuild({
          versionId: linuxVersion,
          os: "linux",
          turnOnCount: 4,
          state: "running",
          failureKind: null,
        }),
        buildNumber: 6,
        startedAt: 1_795_824_000_001,
        endedAt: null,
        imageCreatedAt: null,
      },
      failed,
    ];
    await rereadSettings(client);

    expect(within(listed).getByText("Adding")).toBeTruthy();
    expect(
      within(screen.getByRole("dialog")).getByText("the failed build's log"),
    ).toBeTruthy();
    expect(state.logReads).toEqual([
      { environmentId, buildId: failed.buildId, before: null },
    ]);
  });

  it("shows a repository dropped on one platform as Removing until that platform stops running it", async () => {
    const dropped = { ...linux, approved: [], running: [widget] };
    const kept = { ...linux, approved: [widget], running: [widget] };
    serveBoth(dropped, kept);
    const client = queryClient();
    renderSettings(client);

    await screen.findByRole("tab", { name: "Windows" });
    const listed = await repositoryRow(widget);
    expect(within(listed).getByText("Removing")).toBeTruthy();
    expect(actionsButton(widget)).toBeNull();

    serveBoth({ ...dropped, running: [] }, kept);
    await rereadSettings(client);
    expect(within(listed).getByText("Included")).toBeTruthy();
    expect(actionsButton(widget)).toBeTruthy();
  });

  it("shows a repository being added on one platform as Adding over its removal from the other", async () => {
    const adding = { ...linux, approved: [widget], running: [] };
    const dropping = { ...linux, approved: [], running: [widget] };
    serveBoth(adding, dropping);
    const client = queryClient();
    renderSettings(client);

    await screen.findByRole("tab", { name: "Windows" });
    const listed = await repositoryRow(widget);
    expect(within(listed).getByText("Adding")).toBeTruthy();
    expect(actionsButton(widget)).toBeTruthy();

    serveBoth({ ...adding, running: [widget] }, dropping);
    await rereadSettings(client);
    expect(within(listed).getByText("Removing")).toBeTruthy();
    expect(actionsButton(widget)).toBeNull();
  });

  it("offers no Remove for a repository only a platform with no approved setup runs", async () => {
    serveBoth(linux, { ...linux, approved: null, running: [widget] });
    renderSettings(queryClient());

    await screen.findByRole("tab", { name: "Windows" });
    const listed = await repositoryRow(widget);
    expect(within(listed).getByText("Included")).toBeTruthy();
    expect(actionsButton(widget)).toBeNull();
    expect(actionsButton(both)).toBeTruthy();
  });

  function EditablePage() {
    const setup = useSandboxSetupTab(environmentId);
    return (
      <SandboxSetupSettingsSection
        environmentId={environmentId}
        setup={setup}
        onNewTask={{ linux: () => undefined, windows: null }}
        beforeFixOpen={null}
      />
    );
  }

  it.each([
    { who: "an editor", canEdit: true },
    { who: "a viewer", canEdit: false },
  ])("offers $who changes only with the right to edit", async ({ canEdit }) => {
    serve("settings", {
      ...platformBody({ ...linux, approved: null, running: [] }),
      canEdit,
    });
    serve("windows-settings", { ...platformBody(linux), canEdit });
    render(
      <QueryClientProvider client={queryClient()}>
        <EditablePage />
      </QueryClientProvider>,
    );

    await repositoryRow(both);
    expect(actionsButton(both) !== null).toBe(canEdit);
    for (const name of ["Add repository", "Set up with an agent"])
      expect(screen.queryByRole("button", { name }) !== null).toBe(canEdit);
  });

  it("adds a repository one platform lacks, on every approved platform, as GitHub spells it", async () => {
    serve(
      "settings",
      platformBody({
        ...linux,
        approved: [widget, both],
        running: [widget, both],
      }),
    );
    serve(
      "windows-settings",
      platformBody({ ...linux, versionId: windowsVersion }),
    );
    serveGithub(["Acme/Widget", both]);
    serveApproval(4);
    renderSettings(queryClient());
    await openPicker();

    const covered = await option(both);
    expect(covered.getAttribute("aria-checked")).toBe("true");
    expect(covered.getAttribute("aria-disabled")).toBe("true");
    const partly = await option("Acme/Widget");
    expect(partly.getAttribute("aria-checked")).toBe("false");
    expect(partly.getAttribute("aria-disabled")).toBe("false");
    expect(
      screen.queryByText("Waiting proposals will need proposing again."),
    ).toBeNull();
    fireEvent.click(partly);
    await act(() => callsReach(() => callsOf("repositories").length > 0));

    expect(callsOf("repositories").map((call) => call.body)).toEqual([
      {
        environmentId,
        turnOnCount: 4,
        bases: [
          { os: "linux", baseVersionId: linuxVersion },
          { os: "windows", baseVersionId: windowsVersion },
        ],
        add: [{ owner: "Acme", repo: "Widget" }],
        remove: [],
      },
    ]);
  });

  it("keeps the picker open on a pick until the settings shown have it", async () => {
    serveLinux(linux);
    serveGithub([widget]);
    serveApproval(4);
    const client = queryClient();
    renderSettings(client);
    await openPicker();

    fireEvent.click(await option(widget));
    await writeSettles(client);

    expect(picker()).toBeTruthy();
    expect((await option(widget)).getAttribute("aria-busy")).toBe("true");

    const added = { ...linux, approvalNumber: 4, approved: [both, widget] };
    serveLinux(added);
    await rereadSettings(client);
    expect(picker()).toBeNull();
    expect(
      within(await repositoryRow(widget)).getByText("Adding"),
    ).toBeTruthy();

    serveLinux({ ...added, running: [both, widget] });
    await rereadSettings(client);
    expect(
      within(await repositoryRow(widget)).getByText("Included"),
    ).toBeTruthy();
  });

  it("sends one change for two presses of a repository in the picker", async () => {
    serveLinux(linux);
    serveGithub([widget]);
    serveApproval(4);
    renderSettings(queryClient());
    await openPicker();
    const pick = await option(widget);
    serveLinux({ ...linux, approvalNumber: 4, approved: [both, widget] });

    await holdingNotifications(() => {
      act(() => {
        fireEvent.click(pick);
        fireEvent.click(pick);
      });
      return Promise.resolve();
    });

    await waitFor(() => expect(picker()).toBeNull());
    expect(callsOf("repositories")).toHaveLength(1);
  });

  it("sends one change for two presses of Remove", async () => {
    serveLinux({ ...linux, approved: [widget], running: [widget] });
    serveApproval(4);
    renderSettings(queryClient());
    const confirm = await openRemove(widget);
    serveLinux({
      ...linux,
      approvalNumber: 4,
      approved: [],
      running: [widget],
    });

    await holdingNotifications(() => {
      act(() => {
        fireEvent.click(confirm);
        fireEvent.click(confirm);
      });
      return Promise.resolve();
    });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(callsOf("repositories")).toHaveLength(1);
  });

  it("removes a confirmed repository, which stays listed while sandboxes still run it", async () => {
    const before = {
      ...linux,
      approved: [widget, both],
      running: [widget, both],
    };
    serveLinux(before);
    serveApproval(4);
    const client = queryClient();
    renderSettings(client);
    const confirm = await openRemove(widget);
    const removed = { ...before, approvalNumber: 4, approved: [both] };
    serveLinux(removed);

    fireEvent.click(confirm);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(callsOf("repositories").map((call) => call.body)).toEqual([
      {
        environmentId,
        turnOnCount: 4,
        bases: [{ os: "linux", baseVersionId: linuxVersion }],
        add: [],
        remove: [named(widget)],
      },
    ]);
    expect(
      within(await repositoryRow(widget)).getByText("Removing"),
    ).toBeTruthy();

    serveLinux({ ...removed, running: [both] });
    await rereadSettings(client);
    expect(screen.queryByText(widget)).toBeNull();
  });

  it("asks for the pick again, against the setup read anew, when the setup had changed", async () => {
    serveLinux(linux);
    serveGithub([widget]);
    state.accountResponses.set("repositories", {
      status: 409,
      body: { code: "setup_out_of_date" },
    });
    const client = queryClient();
    renderSettings(client);
    await openPicker();
    const pick = await option(widget);
    serveLinux({ ...linux, versionId: movedVersion, approvalNumber: 4 });

    fireEvent.click(pick);
    expect(
      await screen.findByText("The setup changed. Pick the repository again."),
    ).toBeTruthy();
    expect(picker()).toBeTruthy();

    fireEvent.click(await option(widget));
    await act(() => callsReach(() => callsOf("repositories").length === 2));
    expect(callsOf("repositories")[1].body).toMatchObject({
      bases: [{ os: "linux", baseVersionId: movedVersion }],
    });
  });

  it("keeps the picker open, saying the setup was not saved, on a missing route", async () => {
    serveLinux(linux);
    serveGithub([widget]);
    state.accountResponses.set("repositories", missingRoute);
    renderSettings(queryClient());
    await openPicker();

    fireEvent.click(await option(widget));

    expect(await screen.findByText("Could not save setup.")).toBeTruthy();
    expect(picker()).toBeTruthy();
  });

  it("says under the list that a change was not saved, once its picker is dismissed", async () => {
    serveLinux(linux);
    serveGithub([widget]);
    state.accountResponses.set("repositories", missingRoute);
    renderSettings(queryClient());
    await openPicker();

    fireEvent.click(await option(widget));
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });

    const section = screen.getByRole("region", { name: "Repositories" });
    expect(await within(section).findByRole("alert")).toBeTruthy();
    expect(picker()).toBeNull();
  });

  async function expectBlocked(reason: string): Promise<void> {
    const add = await addButton();
    expect(add.disabled).toBe(true);
    const described = add.getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(described)?.textContent).toBe(reason);
  }

  it("cannot add a repository before a script is set up", async () => {
    serveLinux({ ...linux, approved: null, running: [] });
    renderSettings(queryClient());

    await expectBlocked("Set up a script first.");
  });

  it("cannot add or remove a repository over an unsaved script", async () => {
    const body = platformBody(linux);
    serve("settings", {
      ...body,
      approved: { ...body.approved, script: "npm ci" },
    });
    state.accountResponses.set("windows-settings", missingRoute);
    renderSettings(queryClient());
    await repositoryRow(both);

    typeScript(scriptEditor("Linux"), "npm install");

    await expectBlocked("Save or undo your script changes first.");
    const menu = openMenu(
      screen.getByRole("button", { name: `Actions for ${both}` }),
    );
    expect(
      within(menu)
        .getByRole("menuitem", { name: "Remove" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("warns in the picker that waiting proposals will need proposing again", async () => {
    serve("settings", {
      ...platformBody(linux),
      waiting: settings.waiting,
    });
    state.accountResponses.set("windows-settings", missingRoute);
    serveGithub([widget]);
    renderSettings(queryClient());
    await openPicker();

    expect(
      await screen.findByText("Waiting proposals will need proposing again."),
    ).toBeTruthy();
  });

  it("lists the repositories of every connected, unsuspended GitHub account, and searches them ignoring case", async () => {
    serveLinux(linux);
    serveGithub(["Acme/Widget", "Acme/Gadget"]);
    serve("connector-services", {
      connectors: [
        githubRow(
          [
            githubAccount(1, { accountLogin: "Acme" }),
            githubAccount(2, { accountLogin: "paused" }),
            githubAccount(3, {
              accountLogin: "pending",
              status: "awaiting_approval",
            }),
            githubAccount(4, { accountLogin: "globex" }),
          ],
          true,
        ),
      ],
    });
    serve("installations", {
      installations: [
        installation("100", "stranger", false),
        installation("101", "acme", false),
        installation("102", "paused", true),
        installation("103", "pending", false),
        installation("104", "globex", false),
      ],
    });
    serve("github-repositories:104:1", repositoryPage(["globex/rocket"], null));
    renderSettings(queryClient());
    await openPicker();
    await option("Acme/Widget");
    await option("globex/rocket");
    await waitFor(() =>
      expect(screen.queryByRole("status", { name: "Loading" })).toBeNull(),
    );
    expect(repositoryReads()).toEqual([
      "github-repositories:101:1",
      "github-repositories:104:1",
    ]);

    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "gADG" },
    });

    expect(
      screen.getAllByRole("option").map((item) => item.textContent),
    ).toEqual(["Acme/Gadget"]);
  });

  it("asks a person with no linked GitHub account to link one", async () => {
    serveLinux(linux);
    serveGithub([]);
    state.accountResponses.set("installations", {
      status: 403,
      body: { code: "github_link_inactive" },
    });
    renderSettings(queryClient());
    await openPicker();

    expect(
      await screen.findByText("Link your GitHub account to see repositories."),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Manage GitHub access" }),
    ).toBeTruthy();
  });

  it("loads the list on Retry after it could not be read", async () => {
    serveLinux(linux);
    serveGithub([widget]);
    state.accountResponses.set("github-repositories:101:1", {
      status: 500,
      body: {},
    });
    renderSettings(queryClient());
    await openPicker();
    expect(await screen.findByText("Couldn't load repositories.")).toBeTruthy();

    serveGithub([widget]);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await option(widget)).toBeTruthy();
  });

  it("reads the next page only once the list is scrolled to its end", async () => {
    const heights = [
      vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(1000),
      vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(200),
    ];
    onTestFinished(() => {
      for (const height of heights) height.mockRestore();
    });
    serveLinux(linux);
    serveGithub([]);
    serve("github-repositories:101:1", repositoryPage([widget], 2));
    serve("github-repositories:101:2", repositoryPage(["acme/later"], null));
    const client = queryClient();
    renderSettings(client);
    await openPicker();
    await option(widget);
    expect(client.isFetching()).toBe(0);
    expect(repositoryReads()).toEqual(["github-repositories:101:1"]);

    fireEvent.scroll(screen.getByRole("listbox", { name: "Repositories" }), {
      target: { scrollTop: 800 },
    });

    expect(await option("acme/later")).toBeTruthy();
    expect(repositoryReads()).toEqual([
      "github-repositories:101:1",
      "github-repositories:101:2",
    ]);
  });

  function serveScripted(platform: PlatformFixture): void {
    const body = platformBody(platform);
    serve("settings", {
      ...body,
      approved: { ...body.approved, script: "npm ci" },
    });
    state.accountResponses.set("windows-settings", missingRoute);
  }

  /** Answers the held change with what "repositories" now serves. */
  function answerHeldChange(): void {
    const reply = state.accountResponses.get("repositories");
    if (reply === undefined) throw new Error("no reply for the held change");
    act(() => {
      state.heldActionResolvers[0]({
        status: reply.status,
        text: JSON.stringify(reply.body),
      });
    });
  }

  const repositoryChanges = [
    {
      change: "an add",
      start: async () => {
        await openPicker();
        fireEvent.click(await option(widget));
      },
      dismissed: () => screen.getByRole("combobox"),
      approved: [both, widget],
    },
    {
      change: "a remove",
      start: async () => {
        fireEvent.click(await openRemove(both));
      },
      dismissed: () => screen.getByRole("dialog"),
      approved: [],
    },
  ];

  it.each(repositoryChanges)(
    "locks the script box from $change until the settings shown have it",
    async ({ start, approved }) => {
      serveScripted(linux);
      serveGithub([widget]);
      serveApproval(4);
      state.heldOperations.add("repositories");
      const client = queryClient();
      renderSettings(client);
      await repositoryRow(both);
      const editor = scriptEditor("Linux");
      // Enter goes through the editor's own commands, which a read-only box refuses.
      const pressEnter = () => fireEvent.keyDown(editor, { key: "Enter" });
      await start();
      await act(() => callsReach(() => callsOf("repositories").length > 0));
      pressEnter();
      expect(scriptText(editor)).toBe("npm ci");

      answerHeldChange();
      await writeSettles(client);
      pressEnter();
      expect(scriptText(editor)).toBe("npm ci");

      serveScripted({
        ...linux,
        versionId: movedVersion,
        approvalNumber: 4,
        approved,
      });
      // Saving waits for the new approved version's read.
      const read = approvedVersionRead();
      serve("version", {
        ...read,
        version: { ...read.version, versionId: movedVersion },
      });
      await rereadSettings(client);
      pressEnter();
      expect(scriptText(editor)).not.toBe("npm ci");
      expect(screen.queryByText("Setup changed")).toBeNull();
      await waitFor(() => expect(saveButton().disabled).toBe(false));
      fireEvent.click(saveButton());
      await act(() => callsReach(() => callsOf("edit").length > 0));
      expect(callsOf("edit")[0].body).toMatchObject({
        baseVersionId: movedVersion,
      });
    },
  );

  /** The page's environment can be unread for a while, with no section drawn. */
  function UnreadablePage(props: { readonly environmentId: string | null }) {
    const setup = useSandboxSetupTab(props.environmentId);
    return props.environmentId === null ? null : (
      <SandboxSetupSettingsSection
        environmentId={props.environmentId}
        setup={setup}
        onNewTask={{ linux: null, windows: null }}
        beforeFixOpen={null}
      />
    );
  }

  function unreadablePage(client: QueryClient, id: string | null) {
    return (
      <QueryClientProvider client={client}>
        <UnreadablePage environmentId={id} />
      </QueryClientProvider>
    );
  }

  it.each([
    { answers: "still cached", removed: false },
    { answers: "gone from the cache", removed: true },
  ])(
    "keeps the script box locked through an unread environment until the settings have the change, the setup's answers $answers",
    async ({ removed }) => {
      serveScripted(linux);
      serveGithub([widget]);
      serveApproval(4);
      const client = queryClient();
      const view = render(unreadablePage(client, environmentId));
      await openPicker();
      fireEvent.click(await option(widget));
      await writeSettles(client);

      view.rerender(unreadablePage(client, null));
      if (removed)
        act(() => {
          client.removeQueries({
            queryKey: sandboxSetupQueryKeys.environment(
              "setup-user",
              environmentId,
            ),
          });
        });
      view.rerender(unreadablePage(client, environmentId));
      await repositoryRow(both);
      const editor = scriptEditor("Linux");
      const pressEnter = () => fireEvent.keyDown(editor, { key: "Enter" });
      pressEnter();
      expect(scriptText(editor)).toBe("npm ci");

      serveScripted({
        ...linux,
        versionId: movedVersion,
        approvalNumber: 4,
        approved: [both, widget],
      });
      await rereadSettings(client);
      pressEnter();
      expect(scriptText(editor)).not.toBe("npm ci");
    },
  );

  it("says a repository change failed while its environment was unread, once it is read again", async () => {
    serveLinux(linux);
    serveGithub([widget]);
    state.heldOperations.add("repositories");
    const client = queryClient();
    const view = render(unreadablePage(client, environmentId));
    await openPicker();
    fireEvent.click(await option(widget));
    await act(() => callsReach(() => callsOf("repositories").length > 0));

    view.rerender(unreadablePage(client, null));
    state.accountResponses.set("repositories", missingRoute);
    answerHeldChange();
    await waitFor(() => expect(client.isMutating()).toBe(0));
    view.rerender(unreadablePage(client, environmentId));

    const section = await screen.findByRole("region", {
      name: "Repositories",
    });
    expect((await within(section).findByRole("alert")).textContent).toContain(
      "Could not save setup.",
    );
    expect((await addButton()).getAttribute("aria-busy")).toBe("false");
  });

  it("cannot change repositories while a platform's settings could not be read, until Retry reads them", async () => {
    serveLinux(linux);
    state.accountResponses.set("windows-settings", {
      status: 500,
      body: { statusCode: 500 },
    });
    serveGithub([widget]);
    serveApproval(4);
    renderSettings(queryClient());

    expect(await screen.findByText("Could not load setup.")).toBeTruthy();
    const add = await addButton();
    expect(add.disabled).toBe(true);
    const menu = openMenu(
      screen.getByRole("button", { name: `Actions for ${both}` }),
    );
    const remove = within(menu).getByRole("menuitem", { name: "Remove" });
    expect(remove.getAttribute("aria-disabled")).toBe("true");
    closeMenu(menu);
    expect(screen.queryByText("Set up a script first.")).toBeNull();
    expect(callsOf("repositories")).toHaveLength(0);

    serve(
      "windows-settings",
      platformBody({ ...linux, versionId: windowsVersion }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(add.disabled).toBe(false));
    expect(screen.queryByText("Could not load setup.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    await openPicker();
    fireEvent.click(await option(widget));
    await act(() => callsReach(() => callsOf("repositories").length > 0));
    expect(callsOf("repositories")[0].body).toMatchObject({
      bases: [
        { os: "linux", baseVersionId: linuxVersion },
        { os: "windows", baseVersionId: windowsVersion },
      ],
    });
  });

  it("reads every failed read again on one Retry", async () => {
    const failure = { status: 500, body: { statusCode: 500 } };
    const settingsReads = () => {
      const windows = callsOf("settings").filter(isWindowsRequest).length;
      return { linux: callsOf("settings").length - windows, windows };
    };
    serveBoth(linux, linux);
    const client = queryClient();
    renderSettings(client);
    await screen.findByRole("tab", { name: "Windows" });

    state.accountResponses.set("settings", failure);
    state.accountResponses.set("windows-settings", failure);
    state.buildsReply = "unavailable";
    await rereadSettings(client);
    expect(screen.getByText("Could not load setup.")).toBeTruthy();
    const settingsBefore = settingsReads();
    const buildsBefore = state.buildListCalls.length;

    serveBoth(linux, linux);
    state.buildsReply = "ok";
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() =>
      expect(screen.queryByText("Could not load setup.")).toBeNull(),
    );
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(settingsReads()).toEqual({
      linux: settingsBefore.linux + 1,
      windows: settingsBefore.windows + 1,
    });
    expect(state.buildListCalls).toHaveLength(buildsBefore + 1);
  });

  it("shows no error for a failed read of a platform whose setup is off", async () => {
    serve("settings", platformBody(linux));
    serve("windows-settings", {
      ...platformBody(linux),
      setup: { enabled: false, turnOnCount: 4 },
    });
    const client = queryClient();
    renderSettings(client);
    await repositoryRow(both);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    const windowsReads = callsOf("settings").filter(isWindowsRequest).length;

    state.accountResponses.set("windows-settings", {
      status: 500,
      body: { statusCode: 500 },
    });
    await rereadSettings(client);

    expect(callsOf("settings").filter(isWindowsRequest)).toHaveLength(
      windowsReads + 1,
    );
    expect(screen.queryByText("Could not load setup.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(await repositoryRow(both)).toBeTruthy();
  });

  it("does not ask for a script while a platform's settings are still loading", async () => {
    const unapproved = platformBody({ ...linux, approved: null, running: [] });
    state.heldOperations.add("settings");
    renderSettings(queryClient());
    await act(() => callsReach(() => callsOf("settings").length === 2));
    const windows = callsOf("settings").findIndex(isWindowsRequest);
    const answer = (index: number) =>
      act(() => {
        state.heldSettingsResolvers[index]({
          status: 200,
          text: JSON.stringify(unapproved),
        });
      });

    answer(windows);
    expect((await addButton()).disabled).toBe(true);
    expect(screen.queryByText("Set up a script first.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();

    answer(1 - windows);
    expect(await screen.findByText("Set up a script first.")).toBeTruthy();
  });

  it.each([
    { when: "the removal lands", dismissed: false },
    { when: "the dialog is dismissed while it is written", dismissed: true },
  ])(
    'moves focus to "Add repository" after Remove, when $when',
    async ({ dismissed }) => {
      const user = userEvent.setup();
      const before = { ...linux, approved: [widget], running: [widget] };
      serveLinux(before);
      serveApproval(4);
      if (dismissed) state.heldOperations.add("repositories");
      renderSettings(queryClient());
      await repositoryRow(widget);
      const add = await addButton();
      screen.getByRole("button", { name: `Actions for ${widget}` }).focus();
      await user.keyboard("{Enter}");
      await user.keyboard("{Enter}");
      await screen.findByRole("dialog", { name: `Remove ${widget}?` });
      serveLinux({ ...before, approvalNumber: 4, approved: [] });
      await user.tab();
      await user.keyboard("{Enter}");
      if (dismissed) await user.keyboard("{Escape}");

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(add));
      if (!dismissed) return;
      answerHeldChange();
      expect(
        await within(await repositoryRow(widget)).findByText("Removing"),
      ).toBeTruthy();
      expect(document.activeElement).toBe(add);
    },
  );

  it("reads a 403 for anything but an unlinked account as a failed read", async () => {
    serveLinux(linux);
    serveGithub([]);
    state.accountResponses.set("installations", {
      status: 403,
      body: { code: "forbidden" },
    });
    renderSettings(queryClient());
    await openPicker();

    expect(await screen.findByText("Couldn't load repositories.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(
      screen.queryByText("Link your GitHub account to see repositories."),
    ).toBeNull();
  });

  it.each([
    { moment: "while it is being sent", held: true },
    { moment: "until the settings shown have it", held: false },
  ])("takes no other repository change $moment", async ({ held }) => {
    const other = "acme/other";
    serveLinux(linux);
    serveGithub([widget, other]);
    serveApproval(4);
    if (held) state.heldOperations.add("repositories");
    const client = queryClient();
    renderSettings(client);
    await openPicker();

    fireEvent.click(await option(widget));
    if (held)
      await act(() => callsReach(() => callsOf("repositories").length > 0));
    else await writeSettles(client);

    const next = await option(other);
    expect(next.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(next);
    // A second change would reach the service before this read's answer does.
    await rereadSettings(client);
    expect(callsOf("repositories")).toHaveLength(1);
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
    const menu = openMenu(
      screen.getByRole("button", { name: `Actions for ${both}` }),
    );
    expect(
      within(menu)
        .getByRole("menuitem", { name: "Remove" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  /** Adds `widget` and leaves its picker, with the change written. */
  async function addWidget(client: QueryClient): Promise<void> {
    await openPicker();
    fireEvent.click(await option(widget));
    await writeSettles(client);
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
  }

  const widgetAdded = {
    ...linux,
    approvalNumber: 4,
    approved: [both, widget],
  };

  it("keeps a change waiting while a platform's settings cannot be read, until Retry reads them", async () => {
    serveBoth(linux, linux);
    serveGithub([widget]);
    serveApprovals(["linux", "windows"], 4);
    const client = queryClient();
    renderSettings(client);
    await addWidget(client);

    serve("settings", platformBody(widgetAdded));
    state.accountResponses.set("windows-settings", {
      status: 500,
      body: { statusCode: 500 },
    });
    await rereadSettings(client);
    const add = await addButton();
    expect(screen.getByText("Could not load setup.")).toBeTruthy();
    expect(add.getAttribute("aria-busy")).toBe("true");

    serveBoth(widgetAdded, widgetAdded);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(add.getAttribute("aria-busy")).toBe("false"));
    expect(screen.queryByText("Could not load setup.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  function answered(body: unknown) {
    return { status: 200, body };
  }

  it.each([
    {
      read: "a later approval",
      systems: ["linux"] as const,
      next: answered(platformBody({ ...widgetAdded, approvalNumber: 5 })),
      outcome: "stops showing",
      busy: "false",
    },
    {
      read: "a new turn-on",
      systems: ["linux"] as const,
      next: answered({
        ...platformBody({ ...widgetAdded, approvalNumber: 1 }),
        setup: { enabled: true, turnOnCount: 5 },
      }),
      outcome: "stops showing",
      busy: "false",
    },
    {
      read: "one platform's setup off",
      systems: ["linux", "windows"] as const,
      next: answered({
        ...platformBody(linux),
        setup: { enabled: false, turnOnCount: 4 },
      }),
      outcome: "stops showing",
      busy: "false",
    },
    {
      read: "one platform's setup gone",
      systems: ["linux", "windows"] as const,
      next: missingRoute,
      outcome: "stops showing",
      busy: "false",
    },
    {
      read: "an earlier turn-on",
      systems: ["linux"] as const,
      next: answered({
        ...platformBody({ ...widgetAdded, approvalNumber: 9 }),
        setup: { enabled: true, turnOnCount: 3 },
      }),
      outcome: "still shows",
      busy: "true",
    },
  ])(
    '$outcome "Add repository" busy after an add once a read has $read',
    async ({ systems, next, busy }) => {
      const windows = systems.some((os) => os === "windows");
      if (windows) serveBoth(linux, linux);
      else serveLinux(linux);
      serveGithub([widget]);
      serveApprovals(systems, 4);
      const client = queryClient();
      renderSettings(client);
      await addWidget(client);
      expect((await addButton()).getAttribute("aria-busy")).toBe("true");

      if (windows) serveBoth(linux, widgetAdded);
      state.accountResponses.set("settings", next);
      await rereadSettings(client);

      expect((await addButton()).getAttribute("aria-busy")).toBe(busy);
    },
  );

  it.each(repositoryChanges)(
    'shows "Add repository" busy from $change until the settings shown have it',
    async ({ start, dismissed, approved }) => {
      serveLinux(linux);
      serveGithub([widget]);
      serveApproval(4);
      state.heldOperations.add("repositories");
      const client = queryClient();
      renderSettings(client);
      await start();
      await act(() => callsReach(() => callsOf("repositories").length > 0));
      fireEvent.keyDown(dismissed(), { key: "Escape" });
      const expectBusy = async () => {
        const add = await addButton();
        expect(add.getAttribute("aria-busy")).toBe("true");
        expect(add.getAttribute("aria-disabled")).toBe("true");
        // The plus icon is an svg; the spinner that takes its place is not.
        expect(add.querySelector("svg")).toBeNull();
        expect(add.querySelector("span[aria-hidden]")).not.toBeNull();
        fireEvent.click(add);
        expect(screen.queryByRole("dialog")).toBeNull();
      };
      await expectBusy();

      answerHeldChange();
      await writeSettles(client);
      await expectBusy();

      state.accountResponses.set("settings", {
        status: 500,
        body: { statusCode: 500 },
      });
      await rereadSettings(client);
      await expectBusy();

      serveLinux({ ...linux, approvalNumber: 4, approved });
      await rereadSettings(client);
      const add = await addButton();
      expect(add.getAttribute("aria-busy")).toBe("false");
      expect(add.getAttribute("aria-disabled")).toBeNull();
      expect(add.querySelector("svg")).not.toBeNull();
      expect(add.querySelector("span[aria-hidden]")).toBeNull();
      await openPicker();
      expect(picker()).toBeTruthy();
    },
  );

  it.each([
    {
      when: "the right to edit is lost",
      lose: async (client: QueryClient) => {
        serve("settings", { ...platformBody(linux), canEdit: false });
        await rereadSettings(client);
      },
      regain: async (client: QueryClient) => {
        serveScripted(linux);
        await rereadSettings(client);
      },
    },
    {
      when: "a script draft starts",
      lose: () => {
        typeScript(scriptEditor("Linux"), "npm install");
        return Promise.resolve();
      },
      regain: () => {
        typeScript(scriptEditor("Linux"), "npm ci");
        return Promise.resolve();
      },
    },
  ])("closes the picker for good when $when", async ({ lose, regain }) => {
    serveScripted(linux);
    serveGithub([widget]);
    const client = queryClient();
    renderSettings(client);
    await openPicker();
    await option(widget);

    await lose(client);
    expect(picker()).toBeNull();

    await regain(client);
    expect((await addButton()).disabled).toBe(false);
    expect(picker()).toBeNull();
  });
});

describe("a setup version past deciding", () => {
  const alex = {
    userId: "22222222-2222-4222-8222-222222222222",
    displayName: "Alex",
  };
  const viewer = {
    userId: "55555555-5555-4555-8555-555555555555",
    displayName: "Me",
  };
  const newer = {
    versionId: "44444444-4444-4444-8444-444444444444",
    versionNumber: 5,
  };

  beforeEach(() => {
    state.userId = viewer.userId;
  });

  function twoHoursAgo(): string {
    return new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  }

  /** v4, discarded, with what `status` says became of it. */
  function pastRead(status: object) {
    const proposal = contentProposal("ready");
    return {
      ...proposal,
      version: {
        ...proposal.version,
        state: "discarded",
        current: false,
        versionNumber: 4,
        ...status,
      },
    };
  }

  function answerVersion(body: object): void {
    state.accountResponses.set("version", { status: 200, body });
  }

  /** The whole line that says `verdict`, without the control beside it. */
  async function lineSaying(verdict: string): Promise<string | null> {
    const said = await screen.findByText(verdict);
    return said.parentElement?.textContent ?? null;
  }

  it("leaves a replaced proposal as a line that opens to what it was, with nothing to decide", async () => {
    const read = pastRead({
      versionNumber: 3,
      replacedBy: { ...newer, versionNumber: 4 },
      discardedAt: twoHoursAgo(),
    });
    const { content } = read.version;
    answerVersion({
      ...read,
      version: {
        ...read.version,
        content: {
          ...content,
          card: { ...content.card, changeSummary: "adds infra" },
        },
      },
    });
    renderStampedProposal(queryClient());

    const line = await screen.findByRole("button", { name: /^Setup v3/ });
    expect(line.textContent).toBe("Setup v3 · replaced by v4 · adds infra");
    const region = { name: /^Setup for /, hidden: true };
    expect(screen.queryByRole("region", region)).toBeNull();
    fireEvent.click(line);

    const card = within(screen.getByRole("region", { name: /^Setup for / }));
    expect(card.getByText("v3")).toBeTruthy();
    expect(card.getByText("Replaced by v4")).toBeTruthy();
    expect(
      card.getByText(
        "Personal · v4 took its place, so it can no longer be saved.",
      ),
    ).toBeTruthy();
    for (const name of [/^Save/, "Discard", "Undo"])
      expect(screen.queryByRole("button", { name })).toBeNull();
  });

  it("names the repositories of a replaced proposal the viewer cannot read, and opens to nothing", async () => {
    answerVersion({
      setup: { enabled: true, turnOnCount: 4 },
      version: {
        ...approvedVersionStatus(),
        state: "discarded",
        current: false,
        versionNumber: 3,
        replacedBy: { ...newer, versionNumber: 4 },
      },
    });
    renderStampedProposal(queryClient());

    expect(await lineSaying("Setup v3 · replaced by v4")).toBe(
      "Setup v3 · replaced by v4 · traycer and traycer-website",
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it.each([
    {
      saver: "Alex",
      approver: alex,
      verdict: "Setup v4 · saved, then replaced by v5",
      line: "Setup v4 · saved, then replaced by v5 · Alex · 2h ago",
    },
    {
      saver: "the viewer",
      approver: viewer,
      verdict: "Setup v4 · saved by you, then replaced by v5",
      line: "Setup v4 · saved by you, then replaced by v5 · 2h ago",
    },
  ])(
    "says that $saver saved a proposal later replaced, and when",
    async ({ approver, verdict, line }) => {
      answerVersion(
        pastRead({
          state: "approved",
          replacedBy: newer,
          approver,
          approvedAt: twoHoursAgo(),
        }),
      );
      renderStampedProposal(queryClient());

      expect(await lineSaying(verdict)).toBe(line);
    },
  );

  it.each([
    { answered: "succeeds", status: 200 },
    { answered: "fails although it took effect", status: 500 },
  ])(
    "brings the viewer's own discarded proposal back when Undo $answered",
    async ({ status }) => {
      answerVersion(
        pastRead({ discarder: viewer, discardedAt: twoHoursAgo() }),
      );
      state.accountResponses.set("restore", {
        status,
        body: { versionId, state: "ready" },
      });
      const client = queryClient();
      renderStampedProposal(client);
      expect(await lineSaying("Setup v4 · discarded by you")).toBe(
        "Setup v4 · discarded by you · 2h ago",
      );
      answerVersion(pastRead({ state: "ready", current: true }));
      const undo = screen.getByRole("button", { name: "Undo" });
      notifyInline();

      // Both presses land before the card draws the first one as pending.
      act(() => {
        fireEvent.click(undo);
        fireEvent.click(undo);
      });

      await waitFor(() => expect(client.isMutating()).toBe(0));
      expect(await screen.findByRole("button", { name: "Save" })).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(
        state.accountCalls
          .filter(({ operation }) => operation === "restore")
          .map(({ body }) => body),
      ).toEqual([
        {
          environmentId: sandboxSetupProposalStamp.environmentId,
          versionId: sandboxSetupProposalStamp.versionId,
          turnOnCount: 4,
        },
      ]);
    },
  );

  it("offers no Undo on a proposal somebody else discarded", async () => {
    answerVersion(pastRead({ discarder: alex, discardedAt: twoHoursAgo() }));
    renderStampedProposal(queryClient());

    expect(await lineSaying("Setup v4 · discarded")).toBe(
      "Setup v4 · discarded · Alex · 2h ago",
    );
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("gives Undo back when the viewer discards the later version that had replaced a discard", async () => {
    const earlierId = "66666666-6666-4666-8666-666666666666";
    const laterId = newer.versionId;
    const discarded = { discarder: viewer, discardedAt: twoHoursAgo() };
    const earlier = { ...discarded, versionId: earlierId, versionNumber: 3 };
    const reads = new Map<unknown, object>([
      [
        earlierId,
        pastRead({
          ...earlier,
          replacedBy: { versionId: laterId, versionNumber: 4 },
        }),
      ],
      [
        laterId,
        pastRead({ versionId: laterId, state: "ready", current: true }),
      ],
    ]);
    const cloud = makeCloud();
    state.auth = makeAuth({
      ...cloud,
      transport: (request) => {
        const { body } = request;
        return request.url.endsWith("/version") &&
          typeof body === "object" &&
          body !== null &&
          "versionId" in body
          ? Promise.resolve({
              status: 200,
              text: JSON.stringify(reads.get(body.versionId)),
            })
          : cloud.transport(request);
      },
    });
    state.accountResponses.set("discard", {
      status: 200,
      body: { versionId: laterId, state: "discarded" },
    });
    const client = queryClient();
    render(
      <QueryClientProvider client={client}>
        {[earlierId, laterId].map((id) => (
          <StampedSandboxSetupProposal
            key={id}
            stamp={{ ...sandboxSetupProposalStamp, versionId: id }}
            nextStepActions={null}
            findUnitId={id}
          />
        ))}
      </QueryClientProvider>,
    );
    expect(await lineSaying("Setup v3 · replaced by v4")).toBe(
      "Setup v3 · replaced by v4 · Install tools",
    );
    const discard = await screen.findByRole("button", { name: "Discard" });
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    reads.set(earlierId, pastRead(earlier));
    reads.set(laterId, pastRead({ ...discarded, versionId: laterId }));

    fireEvent.click(discard);

    const said = await screen.findByText("Setup v3 · discarded by you");
    const line = said.closest("button")?.parentElement;
    if (!line) throw new Error("Expected the line and its control");
    expect(within(line).getByRole("button", { name: "Undo" })).toBeTruthy();
  });

  it.each([
    {
      answer: "a newer version took its place",
      status: 409,
      body: {
        statusCode: 409,
        error: "Conflict",
        code: "setup_wrong_state",
        versionStatus: {
          versionId,
          os: "linux",
          state: "discarded",
          current: false,
          replaced: false,
          sender: null,
          approver: null,
          discarder: null,
          versionNumber: 4,
          replacedBy: newer,
        },
      },
      // Only the refusal's own status can say so while no read answers.
      reread: false,
      shown: {
        verdict: "Setup v4 · replaced by v5",
        alert: null,
        undo: false,
      },
    },
    {
      answer: "the proposal is gone",
      status: 404,
      body: { code: "setup_version_unavailable" },
      reread: true,
      shown: {
        verdict: "Setup v4 · discarded by you",
        alert:
          "Not restored. This proposal is no longer available. Nothing changed.",
        undo: true,
      },
    },
    {
      answer: "it failed",
      status: 500,
      body: {},
      reread: true,
      shown: {
        verdict: "Setup v4 · discarded by you",
        alert: "Could not bring the setup back.",
        undo: true,
      },
    },
    {
      answer: "the service has no Undo",
      status: 404,
      body: {},
      reread: true,
      shown: {
        verdict: "Setup v4 · discarded by you",
        alert: null,
        undo: false,
      },
    },
  ])(
    "answers Undo truthfully when $answer",
    async ({ status, body, reread, shown }) => {
      answerVersion(
        pastRead({ discarder: viewer, discardedAt: twoHoursAgo() }),
      );
      state.accountResponses.set("restore", { status, body });
      renderStampedProposal(queryClient());
      const undo = await screen.findByRole("button", { name: "Undo" });
      if (!reread) state.heldOperations.add("version");

      fireEvent.click(undo);

      await waitFor(() =>
        expect({
          verdict: screen.getByText(/^Setup v4 · /).textContent,
          alert: screen.queryByRole("alert")?.textContent ?? null,
          undo: screen.queryByRole("button", { name: "Undo" }) !== null,
        }).toEqual(shown),
      );
    },
  );

  it("drops why Undo did nothing once another version takes its place", async () => {
    const discarded = { discarder: viewer, discardedAt: twoHoursAgo() };
    answerVersion(pastRead(discarded));
    state.accountResponses.set("restore", {
      status: 404,
      body: { code: "setup_version_unavailable" },
    });
    const client = queryClient();
    renderStampedProposal(client);
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Not restored.",
    );
    answerVersion(pastRead({ ...discarded, replacedBy: newer }));

    await refetchAndRender(client, { type: "active" });

    expect(screen.getByText("Setup v4 · replaced by v5")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  const changedSince =
    "v4 was written before that, so it cannot be saved as it is.";

  it.each([
    {
      stale: "another editor's save",
      approver: alex,
      versionNumber: 4,
      baseScript: "echo base\n",
      see: "See what they saved",
      note: `Alex saved a different setup 2h ago. ${changedSince} The rows still compare with the older setup.`,
    },
    {
      stale: "the viewer's own save",
      approver: viewer,
      versionNumber: 4,
      baseScript: "echo base\n",
      see: "See what you saved",
      note: `You saved a different setup 2h ago. ${changedSince} The rows still compare with the older setup.`,
    },
    {
      stale: "a first save",
      approver: alex,
      versionNumber: 4,
      baseScript: null,
      see: "See what they saved",
      note: `Alex saved a different setup 2h ago. ${changedSince}`,
    },
    {
      stale: "a save, for a proposal with no number",
      approver: alex,
      versionNumber: undefined,
      baseScript: "echo base\n",
      see: "See what they saved",
      note: "The setup changed since this was written, so it cannot be saved as it is.",
    },
  ])(
    "says why a proposal is stale after $stale",
    async ({ approver, versionNumber, baseScript, see, note }) => {
      answerVersion(
        pastRead({
          state: "ready",
          versionNumber,
          baseScript,
        }),
      );
      state.accountResponses.set("settings", {
        status: 200,
        body: {
          ...approvedSettings,
          approved: {
            ...approvedSettings.approved,
            versionId: newer.versionId,
            approvedAt: twoHoursAgo(),
            approver,
          },
        },
      });
      renderStampedProposal(queryClient());

      expect(await screen.findByText(`Personal · ${note}`)).toBeTruthy();
      expect(screen.getByRole("button", { name: see })).toBeTruthy();
    },
  );

  it("names a saved line's repository with its owner where the setup has another of that name", async () => {
    const read = approvedVersionRead();
    answerVersion({
      ...read,
      version: {
        ...read.version,
        content: {
          ...read.version.content,
          repositories: [
            { owner: "a", repo: "web", path: "/workspace/a" },
            { owner: "b", repo: "web", path: "/workspace/b" },
          ],
        },
      },
    });
    render(
      <QueryClientProvider client={queryClient()}>
        <StampedSandboxSetupProposal
          stamp={{
            ...sandboxSetupProposalStamp,
            repositories: [{ owner: "b", repo: "web" }],
          }}
          nextStepActions={null}
          findUnitId="proposal-unit"
        />
      </QueryClientProvider>,
    );

    const line = await screen.findByRole("button", { name: /^Setup saved/ });
    expect(line.textContent).toBe("Setup saved b/web");
  });
});
