/**
 * The stand-ins behind the sandbox setup boundary tests: the account service,
 * the build calls and the app around them.
 */
import { afterEach, beforeEach, expect, onTestFinished, vi } from "vitest";
import "fake-indexeddb/auto";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { EditorView } from "@uiw/react-codemirror";
import {
  defaultScheduler,
  focusManager,
  notifyManager,
  QueryClient,
  QueryClientProvider,
  type RefetchQueryFilters,
} from "@tanstack/react-query";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import {
  createSandboxSetupBuildCalls,
  type SandboxSetupBuild,
  type SandboxSetupBuildLogPage,
} from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { sandboxSetupProposalStamp } from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-setup";
import { createAppQueryClient } from "@/lib/query-client";
import { StampedSandboxSetupProposal } from "../stamped-sandbox-setup-proposal";
import { SettingsPage } from "./sandbox-setup-settings-page-test-support";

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
  /** The version an accepted "Use this version" saves. */
  savedVersionId: "",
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
  useOptionalHostClient: () => null,
}));

vi.mock("@/stores/auth/auth-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/stores/auth/auth-store")>()),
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

vi.mock("@/components/diff/diff-content-primitive", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/diff/diff-content-primitive")
  >()),
  DiffContentPrimitive: (props: {
    readonly cacheScope: string;
    readonly patch: string;
  }) => <pre data-version-id={props.cacheScope}>{props.patch}</pre>,
}));

export const versionId = "11111111-1111-4111-8111-111111111111";

const repositoriesWithPaths = sandboxSetupProposalStamp.repositories.map(
  ({ owner, repo }) => ({ owner, repo, path: `/workspace/${repo}` }),
);

export const settings = {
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

export const approvedSettings = {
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

export function isWindowsRequest(request: { readonly body: unknown }): boolean {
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
  if (operation === "macos-settings") {
    return (
      state.accountResponses.get("macos-settings") ?? {
        status: 404,
        body: { error: "Not Found" },
      }
    );
  }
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

export function notifyCallListeners(): void {
  for (const listener of state.callListeners) listener();
}

/** The last path segment, except that GitHub's repository pages are told apart. */
function operationOf(url: URL): string {
  const page = /\/installations\/([^/]+)\/repositories$/.exec(url.pathname);
  return page === null
    ? (url.pathname.split("/").at(-1) ?? "")
    : `github-repositories:${page[1]}:${url.searchParams.get("page")}`;
}

export function makeCloud(): EnvironmentCloud {
  return {
    authnBaseUrl: "https://auth.example.test",
    bearer: { kind: "cloud", getBearerToken: () => "sandbox-setup-test-token" },
    onOriginSignIn: () => true,
    transport: (request) => {
      const route = operationOf(new URL(request.url));
      // Hold and count the two image reads separately from the Mac read.
      const operation =
        route === "settings" &&
        typeof request.body === "object" &&
        request.body !== null &&
        "os" in request.body &&
        request.body.os === "macos"
          ? "macos-settings"
          : route;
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

export function makeAuth(cloud: EnvironmentCloud) {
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
      return Promise.resolve(
        state.writeReply === "ok"
          ? {
              kind: state.writeReply,
              value: {
                os: "linux" as const,
                turnOnCount,
                approvalNumber: 4,
                versionId: state.savedVersionId,
              },
            }
          : { kind: state.writeReply },
      );
    },
  };
}

export function queryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: Number.POSITIVE_INFINITY },
    },
  });
}

export function settingsTree(
  client: QueryClient,
  shown: boolean,
  holder: string,
) {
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

export function renderSettings(client: QueryClient) {
  return render(settingsTree(client, true, "page"));
}

export type PlatformLabel = "Linux" | "Windows";

/** Opens History and the builds of the version it shows first, the newest. */
export async function openHistoryBuilds(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole("button", { name: "History" }));
  fireEvent.mouseDown(screen.getByRole("tab", { name: /^Builds/ }), {
    button: 0,
  });
  return screen.getByRole("tabpanel", { name: /^Builds/ });
}

export function scriptEditor(label: PlatformLabel): HTMLElement {
  return screen.getByRole("textbox", { name: `Setup script (${label})` });
}

export function editorView(editor: HTMLElement): EditorView {
  const view = EditorView.findFromDOM(editor);
  if (view === null) throw new Error("Expected a CodeMirror editor element");
  return view;
}

export function scriptText(editor: HTMLElement): string {
  return editorView(editor).state.doc.toString();
}

export function typeScript(editor: HTMLElement, script: string): void {
  act(() => {
    const view = editorView(editor);
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: script },
    });
  });
}

export function saveButton(): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
}

export function openMenu(trigger: HTMLElement): HTMLElement {
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
  return screen.getByRole("menu");
}

export function closeMenu(menu: HTMLElement): void {
  fireEvent.keyDown(menu, { key: "Escape" });
}

export function menuItems(menu: HTMLElement): string[] {
  return within(menu)
    .getAllByRole("menuitem")
    .map((item) => item.textContent);
}

/**
 * TanStack Query hands an observer its new state on its notify scheduler, a
 * zero-delay timer by default; running that scheduler inline for the rest of
 * the test makes the render part of the cache update that caused it.
 */
export function notifyInline(): void {
  notifyManager.setScheduler((callback) => callback());
  onTestFinished(() => {
    notifyManager.setScheduler(defaultScheduler);
  });
}

/**
 * Refetches and renders the result, so a negative assertion after it sees
 * what React rendered for the failure.
 */
export async function refetchAndRender(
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
export function callsReach(done: () => boolean): Promise<void> {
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
export function cacheReaches(
  client: QueryClient,
  done: () => boolean,
): Promise<void> {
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

export function renderStampedProposal(client: QueryClient) {
  return renderStampedProposalFor(client, sandboxSetupProposalStamp);
}

export function renderStampedProposalFor(
  client: QueryClient,
  stamp: typeof sandboxSetupProposalStamp,
) {
  return render(
    <QueryClientProvider client={client}>
      <StampedSandboxSetupProposal
        stamp={stamp}
        nextStepActions={null}
        findUnitId="proposal-unit"
      />
    </QueryClientProvider>,
  );
}

/** A saved proposal's card, opened from its line. */
export async function openSavedSetup(): Promise<HTMLElement> {
  const line = await screen.findByRole("button", { name: /^Setup saved/ });
  fireEvent.click(line);
  expect(line.getAttribute("aria-expanded")).toBe("true");
  return screen.getByRole("region", { name: /^Setup for / });
}

/** A failed current setup's card, which its line opens by itself. */
export async function failedSavedSetup(): Promise<HTMLElement> {
  const line = await screen.findByRole("button", {
    name: /Image (did not build|failed while )/,
  });
  expect(line.getAttribute("aria-expanded")).toBe("true");
  return screen.getByRole("region", { name: /^Setup for / });
}

export function contentProposal(stateName: "ready" | "sent" | "approved") {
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

export function proposalBuild(input: ProposalBuildSpec): SandboxSetupBuild {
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

export function approvedVersionRead() {
  return contentProposal("approved");
}

/** Runs the app's real query defaults (one retry, 60 s stale) on fake time. */
export function appClientOnFakeTime(): QueryClient {
  vi.useFakeTimers();
  onTestFinished(() => {
    focusManager.setFocused(undefined);
    vi.useRealTimers();
  });
  return createAppQueryClient();
}

/** Lets the reads that follow one another (Settings, then builds) land. */
export async function settle(): Promise<void> {
  for (let step = 0; step < 5; step += 1)
    await act(() => vi.advanceTimersByTimeAsync(10));
}

/** One 5 s poll and its retry, both failing. */
export async function failedPollAndRetry(): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  await act(() => vi.advanceTimersByTimeAsync(2_000));
}

/**
 * The whole second, counted from now on the fake clock, at which each
 * request past the first `seen` that `count` reports is sent, over a window
 * of `seconds`. A render sends its first read at second 0, before this runs.
 * A fetch is a request plus the app's one query retry about a second later,
 * so a failing fetch shows as two requests 1 s apart.
 */
export async function requestSeconds(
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

/**
 * Runs the fake clock a second at a time, for at most 15 s, until `done`
 * holds, whatever retry a read takes on the way.
 */
export async function runClockUntil(done: () => boolean): Promise<void> {
  for (let second = 0; second < 15 && !done(); second += 1)
    await act(() => vi.advanceTimersByTimeAsync(1_000));
}

/** Fails the version read from now on, until the failure shows in `place`. */
export async function failVersionPollsUntilShown(
  place: HTMLElement,
): Promise<void> {
  state.accountResponses.set("version", {
    status: 500,
    body: { statusCode: 500 },
  });
  await runClockUntil(
    () => within(place).queryByText("Could not load setup.") !== null,
  );
  expect(within(place).getByText("Could not load setup.")).toBeTruthy();
}

export function installSandboxSetupHooks(): void {
  beforeEach(() => {
    state.userId = "setup-user";
    state.accountResponses.clear();
    state.builds = [];
    state.buildListCalls.length = 0;
    state.buildsReply = "ok";
    state.writeReply = "ok";
    state.savedVersionId = "55555555-1111-4111-8111-111111111111";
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
}

export { state };
