// The Personal pages read through the window's own host. Mocked at the scope
// boundary, as the other Personal suites do, because they render bare, without
// the host runtime the real scope composes.
const scopeOverrides = vi.hoisted((): { current: Record<string, unknown> } => ({
  current: {},
}));
vi.mock(
  "@/components/settings/host-scope/use-host-scope",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/settings/host-scope/use-host-scope")
      >();
    const { hostScopeFixture } =
      await import("@/components/settings/host-scope/host-scope-fixture");
    const useHostScope = () => hostScopeFixture(scopeOverrides.current);
    return {
      ...actual,
      useHostScope,
      usePersonalHostScope: useHostScope,
      useHostScopeFor: useHostScope,
    };
  },
);

// The page's reads of Personal's id, notices and review sheet are the app's own
// calls to authn through the real runtime's binding, with only its `auth`
// swapped for the fake sign-in. The client is a real `HostClient` over an
// in-memory messenger (`buildAccessHost`): only the host on the far side is faked.
const hostMock = vi.hoisted((): { auth: AuthService | null } => ({
  auth: null,
}));
const toastErrorMock = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: toastErrorMock,
    info: vi.fn(),
    message: vi.fn(),
  },
}));
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostBinding: () => {
      const real = actual.useHostBinding();
      return real === null || hostMock.auth === null
        ? real
        : { ...real, auth: hostMock.auth };
    },
  };
});

// Whose computer the window's host is: the registry's answer, as the app reads it.
const ownership = vi.hoisted(() => ({
  value: "not-team" as "team" | "not-team" | "unknown",
}));
vi.mock("@/hooks/environment/use-window-host-is-team-computer", () => ({
  useWindowHostOwnership: () => ownership.value,
}));

// The review session's apply mutation as the session built it, with the
// `canEdit` the session computed, so a test can press it directly.
const reviewApply = vi.hoisted(
  (): {
    current: {
      readonly mutation: {
        readonly mutateAsync: (variables: {
          readonly heldId: string;
          readonly choice: "approve" | "discard";
        }) => Promise<{ readonly outcome: string }>;
      };
      readonly canEdit: boolean;
    } | null;
  } => ({ current: null }),
);
vi.mock(
  "@/hooks/environment/use-team-environment-review",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/environment/use-team-environment-review")
      >();
    return {
      ...actual,
      useTeamEnvironmentReviewApply: (
        environmentId: string,
        viewerId: string,
        canEdit: boolean,
        entries: readonly TeamReviewEntry[],
      ) => {
        const mutation = actual.useTeamEnvironmentReviewApply(
          environmentId,
          viewerId,
          canEdit,
          entries,
        );
        reviewApply.current = { mutation, canEdit };
        return mutation;
      },
    };
  },
);

// Where the Review button asks Settings to go.
const navigateToSettingsSectionMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/settings-navigation", () => ({
  navigateToSettingsSection: navigateToSettingsSectionMock,
}));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useRetrospectiveSheetStore } from "@/stores/settings/retrospective-sheet-store";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  EnvironmentNotice,
  EnvironmentReviewEntry,
  EnvironmentReviewEntryV12,
  EnvironmentStatusResponse,
} from "@traycer/protocol/host/environment-schemas";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import type {
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { AuthService } from "@/lib/auth/auth-service";
import {
  createFakeEnvironmentCloudServices,
  createFakeEnvironmentCloudTransport,
  jsonEnvironmentAnswer,
} from "../../../../../__tests__/create-fake-runner-host";
import {
  ACCESS_HOST_ID,
  ACCESS_HOST_NAME,
  ACCESS_METHODS,
  buildAccessHost,
  noticeFixture,
  reviewEntryFixture,
  type AccessHost,
  type AccessHostState,
} from "@/components/settings/host-scope/__tests__/host-access-test-support";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { useHostScope } from "@/components/settings/host-scope/use-host-scope";
import { useScopedHostBinding } from "@/components/settings/host-scope/use-scoped-host-binding";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { EnvironmentSheetsHost } from "@/components/settings/move/environment-sheets-host";
import { PersonalPageFrame } from "@/components/settings/personal/personal-page-frame";
import { provider } from "@/components/settings/panels/permissions/__tests__/judge-test-support";
import { BrowserAgentAccessGroup } from "@/components/settings/panels/browser-agent-access-group";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import {
  HostRuntimeContext,
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@/lib/host";
import type { SettingsSectionId } from "@/lib/settings-sections";
import type { TeamReviewEntry } from "@/components/settings/move/team-review-values";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { RunnerHostProvider } from "@/providers/runner-host-provider";

afterEach(() => {
  useSettingsEnvironmentPickStore.setState({ pick: null });
  cleanup();
  useRetrospectiveSheetStore.setState({ target: null, open: false });
  resetNegotiatedManifests();
  scopeOverrides.current = {};
  hostMock.auth = null;
  navigateToSettingsSectionMock.mockReset();
  toastErrorMock.mockReset();
  ownership.value = "not-team";
  reviewApply.current = null;
  useAuthStore.setState({
    status: "signed-out",
    contextMetadata: null,
    shareableTeams: [],
  });
});

function FakePanel(): ReactNode {
  return (
    <SettingsPanelShell title="Shell" description="How terminals start.">
      <button type="button">Edit the page</button>
    </SettingsPanelShell>
  );
}

function PermissionsFakePanel(): ReactNode {
  return (
    <SettingsPanelShell title="Permissions" description="What agents may do.">
      <button type="button">Open Rules</button>
      <BrowserAgentAccessGroup />
    </SettingsPanelShell>
  );
}

interface FrameOptions {
  readonly section: SettingsSectionId;
  /** Which source the page is read from: a Local row's computer, Personal, or the team. */
  readonly pick: "local" | "personal" | "team";
  /** The page's own content: a plain shell, or Permissions' Browser tab and one other control. */
  readonly panel: "shell" | "permissions";
  readonly methods: readonly string[];
  /** The host id the window addresses; the notice's host id is compared to it. */
  readonly windowHostId: string;
  readonly runnerHost: IRunnerHost | null;
  readonly onAuthnRequest:
    | ((
        request: EnvironmentTransportRequest,
      ) => EnvironmentTransportAnswer | null)
    | null;
}

const SHELL_PAGE: FrameOptions = {
  section: "shell",
  pick: "local",
  panel: "shell",
  methods: ACCESS_METHODS,
  windowHostId: ACCESS_HOST_ID,
  runnerHost: null,
  onAuthnRequest: null,
};

interface AuthnLog {
  readonly queryClient: QueryClient;
  readonly requests: EnvironmentTransportRequest[];
  notices: number;
  review: number;
}

function authnLog(queryClient: QueryClient): AuthnLog {
  return { queryClient, requests: [], notices: 0, review: 0 };
}

// An Undo is recorded among the host's writes so "keep here, then undo everywhere" is ordered.
function hostBackedAuthnAnswer(
  host: AccessHost,
  log: AuthnLog,
  request: EnvironmentTransportRequest,
): EnvironmentTransportAnswer | null {
  const path = new URL(request.url).pathname;
  if (request.method === "GET" && path.endsWith("/notices")) {
    log.notices += 1;
    return jsonEnvironmentAnswer({
      notices: host.state.notices.map((notice, index) => ({
        kind: notice.kind,
        key: notice.key,
        os: notice.os === "any" ? null : notice.os,
        revision: index + 1,
        writtenAt: notice.writtenAt,
        source: notice.source,
        hostId: notice.from.kind === "host" ? notice.from.hostId : null,
        hostName: notice.from.kind === "host" ? notice.from.hostLabel : null,
        displaced: "previous",
      })),
    });
  }
  if (request.method === "GET" && path.endsWith("/review")) {
    log.review += 1;
    return jsonEnvironmentAnswer({
      review: {
        hosts: [],
        needsYou: host.state.review.map((entry, index) => ({
          type: "held",
          heldId: entry.entryId,
          revision: index + 1,
          kind: entry.kind,
          key: entry.key,
          os: entry.os === "any" ? null : entry.os,
          hostId: entry.hostId ?? ACCESS_HOST_ID,
          sharingGeneration: null,
          hostName: ACCESS_HOST_NAME,
          heldAt: entry.heldAt,
          live: null,
          op: "put",
          value: heldValueOf(entry),
        })),
      },
    });
  }
  if (request.method === "POST" && path.endsWith("/undo")) {
    host.requests.push({ method: "environment.undo", params: request.body });
    const answer = host.state.undoAnswer;
    if (answer.outcome === "needs_grant") {
      return {
        status: 403,
        text: JSON.stringify({ code: "executable_write_needs_grant" }),
      };
    }
    if (answer.outcome === "stale") {
      return {
        status: 409,
        text: JSON.stringify({ code: "superseded", current: null }),
      };
    }
    return jsonEnvironmentAnswer({
      item: {
        kind: "variable",
        key: "LOG_LEVEL",
        os: null,
        value: { value: "debug" },
        revision: 2,
        updatedAt: 2,
        writtenBy: { source: "dashboard", hostId: null, hostName: null },
      },
    });
  }
  return null;
}

function heldValueOf(
  entry: EnvironmentReviewEntry | EnvironmentReviewEntryV12,
): unknown {
  const command = "command" in entry ? entry.command : null;
  if (command === null) return {};
  const [path, ...args] = command.split(" ");
  return entry.kind === "shell" ? { path, args } : { text: command };
}

/**
 * The page under the host runtime Settings gives it: the real provider, and
 * the scope's client re-provided the way a host-scoped panel does, so the
 * page reads the same host the panel does.
 */
function ScopedHostRuntime(props: { readonly children: ReactNode }): ReactNode {
  return (
    <RunnerHostProvider
      runnerHost={
        new MockRunnerHost({
          signInUrl: "https://auth.traycer.invalid/sign-in",
          authnBaseUrl: "https://authn.traycer.invalid",
          localHost: null,
          hosts: [],
          workspaceFolderPickerPaths: undefined,
          hasLocalHost: undefined,
          traycerCli: undefined,
        })
      }
    >
      <HostRuntimeProvider
        registry={hostRpcRegistry}
        messengerFactory={(args) =>
          new MockHostMessenger<HostRpcRegistry>({
            registry: args.registry,
            requestId: () => "req-runtime",
            handlers: {},
          })
        }
        invalidator={null}
        requestId={null}
        remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
        fallback={null}
      >
        <ScopedBinding>{props.children}</ScopedBinding>
      </HostRuntimeProvider>
    </RunnerHostProvider>
  );
}

function ScopedBinding(props: { readonly children: ReactNode }): ReactNode {
  const binding = useScopedHostBinding(useHostScope());
  return (
    <HostRuntimeContext.Provider value={binding}>
      {props.children}
    </HostRuntimeContext.Provider>
  );
}

function renderPage(host: AccessHost, options: FrameOptions): AuthnLog {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const log = authnLog(queryClient);
  if (options.pick !== "local") {
    // Which source Personal reads waits on the window host's negotiated
    // `environment.status` version, which a bare method list does not carry.
    recordNegotiatedHostManifest(
      options.windowHostId,
      Object.fromEntries(
        options.methods.map((method) => [
          method,
          { major: 1, minor: method === "environment.status" ? 1 : 0 },
        ]),
      ),
    );
  } else {
    recordNegotiatedHostMethods(options.windowHostId, options.methods);
  }
  const { auth } = createFakeEnvironmentCloudServices({
    listEnvironments: () =>
      Promise.resolve({
        kind: "ok" as const,
        list: { environments: ACCOUNT_ENVIRONMENTS },
      }),
    transport: createFakeEnvironmentCloudTransport({
      environments: () => ACCOUNT_ENVIRONMENTS,
      onRequest: (request) => {
        log.requests.push(request);
        return (
          options.onAuthnRequest?.(request) ??
          hostBackedAuthnAnswer(host, log, request)
        );
      },
    }),
    runnerHostOverrides: { authnBaseUrl: "https://authn.example.test" },
  });
  hostMock.auth = auth;
  // The reads of Personal's id and its notices wait for a verified viewer.
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-me", username: "user-me" },
    shareableTeams: [{ teamId: "team-a", slug: "acme", avatarUrl: null }],
  });
  useSettingsEnvironmentPickStore.setState({
    pick: pickOf(options),
  });
  scopeOverrides.current = {
    host: hostScopeOptionFixture({
      hostId: options.windowHostId,
      name: ACCESS_HOST_NAME,
    }),
    hostId: options.windowHostId,
    status: "ready",
    client: host.client,
  };
  const page: ReactNode = (
    <>
      <PersonalPageFrame section={options.section}>
        {options.panel === "permissions" ? (
          <PermissionsFakePanel />
        ) : (
          <FakePanel />
        )}
      </PersonalPageFrame>
      <EnvironmentSheetsHost />
    </>
  );
  render(
    <QueryClientProvider client={queryClient}>
      <ScopedHostRuntime>
        {/* The page's own shell, or none, as each case says; the runtime's
            shell above is only what the provider starts on. */}
        <RunnerHostContext.Provider value={options.runnerHost}>
          {page}
        </RunnerHostContext.Provider>
      </ScopedHostRuntime>
    </QueryClientProvider>,
  );
  return log;
}

function pickOf(options: FrameOptions): EnvironmentPick {
  if (options.pick === "personal") return { kind: "personal" };
  if (options.pick === "team") return { kind: "team", environmentId: TEAM_ID };
  return {
    kind: "local",
    hostId: options.windowHostId,
    hostName: ACCESS_HOST_NAME,
  };
}

const TEAM_ID = "environment-team";
const ACCOUNT_ENVIRONMENTS: EnvironmentDescriptorV11[] = [
  {
    environmentId: "environment-personal",
    ownerKind: "user" as const,
    ownerId: "user-me",
    roomId: "room-personal",
    label: "Personal",
    effectiveRole: "owner" as const,
    kind: "personal" as const,
    hostCount: 1,
    providerHandle: null,
  },
  {
    environmentId: "environment-team",
    ownerKind: "organization" as const,
    ownerId: "team-a",
    roomId: "room-team",
    label: "Acme",
    effectiveRole: "admin" as const,
    kind: "team" as const,
    hostCount: 1,
    providerHandle: "acme",
  },
];

function renderUndoAuthnPage(code: string): EnvironmentTransportRequest[] {
  const host = hostWith({}, { notices: [noticeFixture({})] });
  return renderPage(host, {
    ...SHELL_PAGE,
    onAuthnRequest: (request) =>
      request.method === "POST" &&
      new URL(request.url).pathname.endsWith("/undo")
        ? { status: 403, text: JSON.stringify({ code }) }
        : null,
  }).requests;
}

/** A held entry as an `environment.review@1.2` host sends it. */
function heldCommandEntry(
  overrides: Partial<EnvironmentReviewEntryV12>,
): EnvironmentReviewEntryV12 {
  return {
    ...reviewEntryFixture({}),
    command: null,
    event: null,
    description: null,
    harness: null,
    value: null,
    ...overrides,
  };
}

function hostWith(
  status: Partial<EnvironmentStatusResponse>,
  rest: Partial<AccessHostState>,
): AccessHost {
  return buildAccessHost({
    status: environmentStatusFixture(status),
    ...rest,
  });
}

// So a negative assertion runs after the reads it depends on, not a guessed delay.
async function settled(log: AuthnLog): Promise<void> {
  await waitFor(() => {
    expect(log.queryClient.isFetching()).toBe(0);
  });
}

function methodsOf(host: AccessHost): string[] {
  return host.requests.map((request) => request.method);
}

const FROM_DEV_BOX = {
  kind: "host",
  hostId: ACCESS_HOST_ID,
  hostLabel: ACCESS_HOST_NAME,
} as const;

describe("a Personal page's convergence notices", () => {
  it("says which change now applies everywhere, and where it came from", async () => {
    const host = hostWith(
      {},
      {
        notices: [
          noticeFixture({ key: "LOG_LEVEL", from: FROM_DEV_BOX }),
          noticeFixture({
            noticeId: "notice-2",
            key: "DATABASE_URL",
            from: { kind: "dashboard" },
          }),
        ],
      },
    );
    renderPage(host, SHELL_PAGE);

    const rows = await screen.findAllByTestId("personal-notice");
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("LOG_LEVEL from dev-box now applies everywhere."),
      expect.stringContaining("DATABASE_URL now applies everywhere."),
    ]);
    // Under the page's heading, in the shell's header with the status line.
    const header = rows[0].closest("header");
    expect(header).not.toBeNull();
    expect(header?.closest("[data-settings-panel-shell]")).not.toBeNull();
  });

  it("names another host without a label as 'another host'", async () => {
    const host = hostWith(
      {},
      {
        notices: [
          noticeFixture({
            from: { kind: "host", hostId: "host-b", hostLabel: null },
          }),
        ],
      },
    );
    renderPage(host, SHELL_PAGE);

    expect(
      (await screen.findByTestId("personal-notice")).textContent,
    ).toContain("LOG_LEVEL from another host now applies everywhere.");
  });

  it("shows only the notices of this page's kinds", async () => {
    const host = hostWith(
      {},
      {
        notices: [
          noticeFixture({ kind: "variable", key: "LOG_LEVEL" }),
          noticeFixture({
            noticeId: "notice-2",
            kind: "mcp_server",
            key: "linear",
          }),
          noticeFixture({
            noticeId: "notice-3",
            kind: "skill",
            key: "review",
          }),
        ],
      },
    );
    renderPage(host, SHELL_PAGE);

    const rows = await screen.findAllByTestId("personal-notice");
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("LOG_LEVEL");
  });

  it("shows no notices list when this page has none", async () => {
    const host = hostWith(
      {},
      { notices: [noticeFixture({ kind: "mcp_server", key: "linear" })] },
    );
    const log = renderPage(host, SHELL_PAGE);

    await waitFor(() => {
      expect(log.notices).toBeGreaterThan(0);
    });
    await settled(log);
    expect(screen.queryByTestId("personal-page-notices")).toBeNull();
    expect(screen.queryByTestId("personal-notice")).toBeNull();
  });
});

describe("Undo on a notice", () => {
  it("shows the permission toast for authn's non-grant 403", async () => {
    const requests = renderUndoAuthnPage("forbidden");

    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));

    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalled();
    });
    expect(toastErrorMock.mock.calls[0]?.[0]).toBe(
      "This change needs permission.",
    );
    expect(requests).toContainEqual(
      expect.objectContaining({
        method: "POST",
        url: "https://authn.example.test/api/v3/environments/environment-personal/changes/1/undo",
        body: { kind: "variable", key: "LOG_LEVEL", os: null },
      }),
    );
  });

  it("keeps the row's confirmation line for authn's grant 403", async () => {
    const requests = renderUndoAuthnPage("executable_write_needs_grant");

    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));

    expect(
      (await screen.findByTestId("personal-notice-refusal")).textContent,
    ).toBe(
      "Couldn't undo: it needs your confirmation. Sign in again and retry.",
    );
    expect(toastErrorMock).not.toHaveBeenCalled();
    expect(requests).toContainEqual(
      expect.objectContaining({
        method: "POST",
        url: "https://authn.example.test/api/v3/environments/environment-personal/changes/1/undo",
        body: { kind: "variable", key: "LOG_LEVEL", os: null },
      }),
    );
  });

  it("sends the Undo to authn with the change's kind, key and os", async () => {
    const host = hostWith({}, { notices: [noticeFixture({})] });
    renderPage(host, SHELL_PAGE);

    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));

    await waitFor(() => {
      expect(host.paramsOf("environment.undo")).toEqual([
        { kind: "variable", key: "LOG_LEVEL", os: null },
      ]);
    });
    expect(screen.queryByTestId("personal-notice-refusal")).toBeNull();
  });

  it("says the value was changed again since when authn answers superseded", async () => {
    const host = hostWith(
      {},
      {
        notices: [noticeFixture({})],
        undoAnswer: {
          outcome: "stale",
          currentRevision: 5,
          changedBy: { kind: "dashboard" },
        },
      },
    );
    renderPage(host, SHELL_PAGE);

    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));

    expect(
      (await screen.findByTestId("personal-notice-refusal")).textContent,
    ).toBe("Couldn't undo: LOG_LEVEL was changed again since.");
  });

  it("asks the person to sign in again when authn asks for a confirmation", async () => {
    const host = hostWith(
      {},
      {
        notices: [noticeFixture({})],
        undoAnswer: { outcome: "needs_grant" },
      },
    );
    renderPage(host, SHELL_PAGE);

    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));

    expect(
      (await screen.findByTestId("personal-notice-refusal")).textContent,
    ).toBe(
      "Couldn't undo: it needs your confirmation. Sign in again and retry.",
    );
  });
});

describe("Keep this host's value", () => {
  const KEEP = "Keep dev-box's value on dev-box";
  const PROVIDER_KEY = "claude-code:ANTHROPIC_BASE_URL";

  function claudeProvider(value: string) {
    return {
      ...provider("claude-code", []),
      envOverrides: [{ key: "ANTHROPIC_BASE_URL", value }],
    };
  }

  function providerNotice(
    from: Partial<EnvironmentNotice>["from"],
  ): EnvironmentNotice {
    return noticeFixture({ kind: "env_override", key: PROVIDER_KEY, from });
  }

  const PROVIDERS_PAGE: FrameOptions = { ...SHELL_PAGE, section: "providers" };

  it("keeps the current value on this host FIRST and undoes the change everywhere SECOND", async () => {
    const host = hostWith(
      {},
      {
        notices: [providerNotice(FROM_DEV_BOX)],
        providers: [claudeProvider("http://proxy")],
      },
    );
    renderPage(host, PROVIDERS_PAGE);

    fireEvent.click(await screen.findByRole("button", { name: KEEP }));

    await waitFor(() => {
      expect(methodsOf(host)).toEqual([
        "config.env.localOverride.set",
        "environment.undo",
      ]);
    });
    expect(host.requests).toEqual([
      {
        method: "config.env.localOverride.set",
        params: {
          target: {
            kind: "env_override",
            providerId: "claude-code",
            key: "ANTHROPIC_BASE_URL",
          },
          value: "http://proxy",
          executableWriteGrant: null,
        },
      },
      {
        method: "environment.undo",
        params: { kind: "env_override", key: PROVIDER_KEY, os: null },
      },
    ]);
    expect(screen.queryByTestId("personal-notice-refusal")).toBeNull();
  });

  it("keeps the value on this host even when the undo is refused as stale, and says so", async () => {
    const host = hostWith(
      {},
      {
        notices: [providerNotice(FROM_DEV_BOX)],
        providers: [claudeProvider("http://proxy")],
        undoAnswer: {
          outcome: "stale",
          currentRevision: 5,
          changedBy: { kind: "dashboard" },
        },
      },
    );
    renderPage(host, PROVIDERS_PAGE);

    fireEvent.click(await screen.findByRole("button", { name: KEEP }));

    expect(
      (await screen.findByTestId("personal-notice-refusal")).textContent,
    ).toBe(
      "Kept on dev-box, but couldn't undo the change everywhere: ANTHROPIC_BASE_URL was changed again since.",
    );
    // The override stays: it was set, and nothing took it back.
    expect(methodsOf(host)).toEqual([
      "config.env.localOverride.set",
      "environment.undo",
    ]);
    expect(host.paramsOf("config.env.localOverride.clear")).toEqual([]);
  });

  it("does not undo anything when the host will not keep the value without a confirmation", async () => {
    const host = hostWith(
      {},
      {
        notices: [providerNotice(FROM_DEV_BOX)],
        providers: [claudeProvider("http://proxy")],
        localOverrideNeedsGrant: true,
      },
    );
    renderPage(host, PROVIDERS_PAGE);

    fireEvent.click(await screen.findByRole("button", { name: KEEP }));

    expect(
      (await screen.findByTestId("personal-notice-refusal")).textContent,
    ).toBe("Couldn't keep the value without your confirmation.");
    expect(methodsOf(host)).toEqual(["config.env.localOverride.set"]);
  });

  it("is offered only on the host the change came from", async () => {
    const host = hostWith(
      {},
      {
        notices: [
          providerNotice({
            kind: "host",
            hostId: "host-b",
            hostLabel: "laptop",
          }),
        ],
        providers: [claudeProvider("http://proxy")],
      },
    );
    const log = renderPage(host, PROVIDERS_PAGE);

    const row = await screen.findByTestId("personal-notice");
    expect(row.textContent).toContain("ANTHROPIC_BASE_URL from laptop");
    expect(within(row).getByRole("button", { name: "Undo" })).toBeTruthy();
    await settled(log);
    expect(within(row).queryByRole("button", { name: /^Keep / })).toBeNull();
  });

  it("is not offered for a change made in the dashboard", async () => {
    const host = hostWith(
      {},
      {
        notices: [providerNotice({ kind: "dashboard" })],
        providers: [claudeProvider("http://proxy")],
      },
    );
    const log = renderPage(host, PROVIDERS_PAGE);

    const row = await screen.findByTestId("personal-notice");
    await settled(log);
    expect(within(row).getByRole("button", { name: "Undo" })).toBeTruthy();
    expect(within(row).queryByRole("button", { name: /^Keep / })).toBeNull();
  });

  it("is not offered until the host's current value is read", async () => {
    const host = hostWith(
      {},
      {
        notices: [providerNotice(FROM_DEV_BOX)],
        providers: [{ ...provider("claude-code", []), envOverrides: [] }],
      },
    );
    const log = renderPage(host, PROVIDERS_PAGE);

    const row = await screen.findByTestId("personal-notice");
    await settled(log);
    expect(within(row).getByRole("button", { name: "Undo" })).toBeTruthy();
    expect(within(row).queryByRole("button", { name: /^Keep / })).toBeNull();
  });

  it("is never offered for a variable, which uses the environment's value on every host", async () => {
    const host = hostWith(
      {},
      {
        notices: [noticeFixture({ from: FROM_DEV_BOX })],
        envEntries: [{ key: "LOG_LEVEL", value: "debug" }],
      },
    );
    const log = renderPage(host, SHELL_PAGE);

    const row = await screen.findByTestId("personal-notice");
    await settled(log);
    expect(within(row).getByRole("button", { name: "Undo" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Keep / })).toBeNull();
    expect(methodsOf(host)).not.toContain("config.env.localOverride.set");
  });

  it("draws no row and no Keep for a change authn's list does not carry", async () => {
    const host = hostWith(
      {},
      { notices: [], envEntries: [{ key: "LOG_LEVEL", value: "debug" }] },
    );
    const log = renderPage(host, SHELL_PAGE);

    await waitFor(() => {
      expect(log.notices).toBeGreaterThan(0);
    });
    await settled(log);
    expect(screen.queryByTestId("personal-notice")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Keep / })).toBeNull();
  });

  it("keeps a provider's variable as that provider's override", async () => {
    const claude = {
      ...provider("claude-code", []),
      envOverrides: [{ key: "ANTHROPIC_BASE_URL", value: "http://proxy" }],
    };
    const host = hostWith(
      {},
      {
        notices: [
          noticeFixture({
            kind: "env_override",
            key: "claude-code:ANTHROPIC_BASE_URL",
            from: FROM_DEV_BOX,
          }),
        ],
        providers: [claude],
      },
    );
    // Nothing else on the page reads the provider list: the Keep row reads
    // the value itself.
    renderPage(host, { ...SHELL_PAGE, section: "providers" });

    expect(
      (await screen.findByTestId("personal-notice")).textContent,
    ).toContain("ANTHROPIC_BASE_URL from dev-box now applies everywhere.");
    fireEvent.click(await screen.findByRole("button", { name: KEEP }));

    await waitFor(() => {
      expect(methodsOf(host)).toEqual([
        "config.env.localOverride.set",
        "environment.undo",
      ]);
    });
    expect(host.paramsOf("config.env.localOverride.set")).toEqual([
      {
        target: {
          kind: "env_override",
          providerId: "claude-code",
          key: "ANTHROPIC_BASE_URL",
        },
        value: "http://proxy",
        executableWriteGrant: null,
      },
    ]);
  });
});

describe("a Personal page's 'needs you' rows", () => {
  it("says why a held command waits, and sends it to the host's retrospective sheet", async () => {
    const host = hostWith(
      {},
      {
        review: [
          heldCommandEntry({
            entryId: "entry-2",
            kind: "shell",
            key: "shell",
            reason: "executable_entry",
            command: "zsh -l",
          }),
        ],
      },
    );
    renderPage(host, SHELL_PAGE);

    const rows = await screen.findAllByTestId("personal-review-row");
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining(
        "shell (shell) is what terminals and agents start in: zsh -l and is on hold until you choose",
      ),
    ]);
    expect(
      within(rows[0]).getByRole("button", { name: "Review" }),
    ).toBeTruthy();

    // A held command's opens the host's retrospective sheet.
    fireEvent.click(within(rows[0]).getByRole("button", { name: "Review" }));
    expect(navigateToSettingsSectionMock).not.toHaveBeenCalled();
    expect(useRetrospectiveSheetStore.getState()).toMatchObject({
      open: true,
      target: { hostId: ACCESS_HOST_ID, hostName: ACCESS_HOST_NAME },
    });
  });

  it("words a held variable from a host that sends none by what it changes", async () => {
    const host = hostWith(
      {},
      {
        review: [
          heldCommandEntry({
            entryId: "entry-1",
            kind: "variable",
            key: "SHELL_INIT",
            reason: "executable_entry",
          }),
        ],
      },
    );
    renderPage(host, SHELL_PAGE);

    const rows = await screen.findAllByTestId("personal-review-row");
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining(
        "SHELL_INIT (variable) changes how programs start and is on hold until you choose",
      ),
    ]);
  });

  it("shows only the rows of this page's kinds", async () => {
    const host = hostWith(
      {},
      {
        review: [
          reviewEntryFixture({ kind: "variable", key: "DATABASE_URL" }),
          reviewEntryFixture({
            entryId: "entry-2",
            kind: "mcp_server",
            key: "linear",
          }),
        ],
      },
    );
    renderPage(host, SHELL_PAGE);

    const rows = await screen.findAllByTestId("personal-review-row");
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("DATABASE_URL");
  });
});

describe("a team's host on a Personal page", () => {
  it("shows the team line, puts the page in an inert region and reads no notices", async () => {
    const host = hostWith(
      { principal: { kind: "team", teamName: "Acme" } },
      {
        notices: [noticeFixture({})],
        review: [reviewEntryFixture({})],
      },
    );
    const log = renderPage(host, SHELL_PAGE);

    const line = await screen.findByTestId("team-owned-line");
    expect(
      within(line).getByText("These settings belong to Acme."),
    ).toBeTruthy();
    expect(line.closest("[inert]")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Edit the page" }).closest("[inert]"),
    ).not.toBeNull();

    await settled(log);
    expect(screen.queryByTestId("personal-notice")).toBeNull();
    expect(screen.queryByTestId("personal-review-row")).toBeNull();
    expect(log.notices).toBe(0);
    expect(log.review).toBe(0);
  });

  it("does not put the person's own page in an inert region", async () => {
    const host = hostWith({ principal: { kind: "personal" } }, {});
    const log = renderPage(host, SHELL_PAGE);

    const edit = await screen.findByRole("button", { name: "Edit the page" });
    await waitFor(() => {
      expect(host.reads.status).toBeGreaterThan(0);
    });
    await settled(log);
    expect(edit.closest("[inert]")).toBeNull();
    expect(screen.queryByTestId("team-owned-line")).toBeNull();
  });
});

const PERSONAL_ID = ACCOUNT_ENVIRONMENTS[0].environmentId;
const PERSONAL_CLOUD_PAGE: FrameOptions = { ...SHELL_PAGE, pick: "personal" };

/** A hold at authn that another computer (not this window's) proposed. */
function cloudHold(input: {
  readonly id: string;
  readonly kind: string;
  readonly key: string;
  readonly proposed: unknown;
}): Record<string, unknown> {
  return {
    type: "held",
    heldId: input.id,
    revision: 8,
    kind: input.kind,
    key: input.key,
    os: null,
    hostId: "host-b",
    sharingGeneration: null,
    hostName: "Old laptop",
    heldAt: 1,
    op: "put",
    value: input.proposed,
    live: null,
  };
}

/** authn's review of an environment holding `holds`; a choice on one removes it. */
function authnHolding(
  environmentId: string,
  holds: Record<string, unknown>[],
): (request: EnvironmentTransportRequest) => EnvironmentTransportAnswer | null {
  const reviewPath = `/api/v3/environments/${environmentId}/review`;
  const environmentPath = `/api/v3/environments/${environmentId}`;
  return (request) => {
    const { pathname } = new URL(request.url);
    // The facts a team's row in the environment list is built from.
    if (request.method === "GET" && pathname === `${environmentPath}/members`) {
      return jsonEnvironmentAnswer({ viewer: { effectiveRole: "admin" } });
    }
    if (request.method === "GET" && pathname === `${environmentPath}/hosts`) {
      return jsonEnvironmentAnswer({ hosts: [] });
    }
    if (request.method === "GET" && pathname === reviewPath) {
      return jsonEnvironmentAnswer({
        review: { hosts: [], needsYou: holds },
      });
    }
    const choice = new RegExp(`^${reviewPath}/held/([^/]+)/`).exec(pathname);
    if (request.method === "POST" && choice !== null) {
      const index = holds.findIndex((hold) => hold.heldId === choice[1]);
      if (index >= 0) holds.splice(index, 1);
      return jsonEnvironmentAnswer({});
    }
    return null;
  };
}

const WALK_OUTAGE = cloudHold({
  id: "hold-walk",
  kind: "variable",
  key: "WALK_OUTAGE",
  proposed: { value: "outage-1" },
});

describe("a Personal page read from the cloud, with a hold another computer proposed", () => {
  // The window's computer does not run Personal: its page reads authn.
  function notRunningPersonal(): AccessHost {
    return hostWith({ principal: null }, {});
  }

  it("shows the hold and opens Personal's cloud review, not the host's retrospective sheet", async () => {
    renderPage(notRunningPersonal(), {
      ...PERSONAL_CLOUD_PAGE,
      onAuthnRequest: authnHolding(PERSONAL_ID, [WALK_OUTAGE]),
    });

    const rows = await screen.findAllByTestId("personal-review-row");
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("WALK_OUTAGE");

    fireEvent.click(within(rows[0]).getByRole("button", { name: "Review" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Personal")).toBeTruthy();
    expect(
      within(dialog).getByTestId("retrospective-held-hold-walk"),
    ).toBeTruthy();
    expect(useRetrospectiveSheetStore.getState().target).toMatchObject({
      environmentId: PERSONAL_ID,
      environmentName: "Personal",
    });
  });

  it("sends a hold from the window's own computer to the host's retrospective sheet when it runs Personal", async () => {
    const host = hostWith(
      {},
      { review: [reviewEntryFixture({ key: "WALK_OUTAGE" })] },
    );
    renderPage(host, PERSONAL_CLOUD_PAGE);

    const [row] = await screen.findAllByTestId("personal-review-row");
    fireEvent.click(within(row).getByRole("button", { name: "Review" }));

    expect(useRetrospectiveSheetStore.getState()).toMatchObject({
      open: true,
      target: { hostId: ACCESS_HOST_ID, hostName: ACCESS_HOST_NAME },
    });
    expect(useRetrospectiveSheetStore.getState().target).not.toHaveProperty(
      "environmentId",
    );
  });
});

describe("a Personal page's holds of kinds beyond its edited ones", () => {
  const BROWSER_HOLD = cloudHold({
    id: "hold-browser",
    kind: "browser_agent_access",
    key: "browser",
    proposed: { enabled: true },
  });

  it("shows a held browser agent access, and no held variable, on Permissions read from the cloud", async () => {
    renderPage(hostWith({ principal: null }, {}), {
      ...PERSONAL_CLOUD_PAGE,
      section: "permissions",
      onAuthnRequest: authnHolding(PERSONAL_ID, [WALK_OUTAGE, BROWSER_HOLD]),
    });

    const rows = await screen.findAllByTestId("personal-review-row");
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("browser");
    expect(rows[0].textContent).not.toContain("WALK_OUTAGE");
  });

  it("shows a held browser agent access, and no held variable, on Permissions read through the window's computer", async () => {
    const host = hostWith(
      {},
      {
        review: [
          reviewEntryFixture({
            entryId: "entry-browser",
            kind: "browser_agent_access",
            key: "browser",
          }),
          reviewEntryFixture({ entryId: "entry-var", key: "WALK_OUTAGE" }),
        ],
      },
    );
    renderPage(host, { ...PERSONAL_CLOUD_PAGE, section: "permissions" });

    const rows = await screen.findAllByTestId("personal-review-row");
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("browser");
    expect(rows[0].textContent).not.toContain("WALK_OUTAGE");
  });
});

interface HeldKindCase {
  readonly section: SettingsSectionId;
  readonly kind: string;
  readonly key: string;
  readonly proposed: unknown;
}

const FALLBACK_DOCUMENT = {
  enabled: true,
  ladder: ["profile", "tier", "wait", "notify"],
  graceWindowSeconds: 15,
  maxWaitMinutes: 360,
  returnToPreferred: "prompt",
  tierGroups: [
    {
      id: "fast",
      candidates: [
        { harnessId: "claude", modelFamily: "sonnet*", reasoningEffort: null },
      ],
    },
  ],
  defaultTierGroupId: "fast",
};

/** Every kind a Personal page lists a hold for, on its page, with a value that kind reads. */
const HELD_KIND_CASES: readonly HeldKindCase[] = [
  {
    section: "providers",
    kind: "managed_profile",
    key: "claude:profile-1",
    proposed: {
      name: "Work",
      color: null,
      harnessId: "claude",
      accountIdentity: "work@example.test",
      needsLink: false,
      enabled: true,
    },
  },
  {
    section: "providers",
    kind: "env_override",
    key: "claude:API_URL",
    proposed: { value: "https://example.test" },
  },
  {
    section: "providers",
    kind: "pack_policy",
    key: "claude-pack",
    proposed: { pinnedVersion: "1.3.0", autoDownload: true },
  },
  {
    section: "fallback",
    kind: "fallback_policy",
    key: "fallback",
    proposed: { document: FALLBACK_DOCUMENT },
  },
  {
    section: "shell",
    kind: "variable",
    key: "NODE_ENV",
    proposed: { value: "production" },
  },
  {
    section: "shell",
    kind: "shell",
    key: "shell",
    proposed: { path: "zsh", args: ["-l"] },
  },
  {
    section: "agents",
    kind: "agent_definition",
    key: "reviewer",
    proposed: { text: "Reviews changes." },
  },
  {
    section: "mcp-servers",
    kind: "mcp_server",
    key: "linear",
    proposed: { mcpServerId: "server-new", toolToggles: {}, offFor: [] },
  },
  {
    section: "machine-setup",
    kind: "setup_script",
    key: "macos",
    proposed: { text: "echo ready" },
  },
  {
    section: "agent-memories",
    kind: "agent_memory",
    key: "memory",
    proposed: { enabled: true },
  },
  {
    section: "permissions",
    kind: "browser_agent_access",
    key: "browser",
    proposed: { enabled: true },
  },
  // Secrets lists the holds of every kind.
  {
    section: "secrets",
    kind: "variable",
    key: "NODE_ENV",
    proposed: { value: "production" },
  },
];

type HeldPath =
  | "personal from the sign-in service"
  | "personal through a computer"
  | "team";

/** Two holds of one kind on one page: the first is approved, the second discarded. */
function pairOf(held: HeldKindCase): Record<string, unknown>[] {
  return [
    cloudHold({
      id: "hold-1",
      kind: held.kind,
      key: held.key,
      proposed: held.proposed,
    }),
    cloudHold({
      id: "hold-2",
      kind: held.kind,
      key: `${held.key}-2`,
      proposed: held.proposed,
    }),
  ];
}

function mountHeldPath(held: HeldKindCase, path: HeldPath): AuthnLog {
  const holds = pairOf(held);
  if (path === "personal through a computer") {
    return renderPage(
      hostWith(
        {},
        {
          review: holds.map((hold) =>
            heldCommandEntry({
              entryId: String(hold.heldId),
              kind: held.kind,
              key: String(hold.key),
            }),
          ),
        },
      ),
      {
        ...PERSONAL_CLOUD_PAGE,
        section: held.section,
        onAuthnRequest: authnHolding(PERSONAL_ID, holds),
      },
    );
  }
  const team = path === "team";
  return renderPage(hostWith({ principal: null }, {}), {
    ...PERSONAL_CLOUD_PAGE,
    // Secrets' header reads the shell's runner host.
    runnerHost:
      held.section === "secrets"
        ? new MockRunnerHost({
            signInUrl: "https://auth.traycer.invalid/sign-in",
            authnBaseUrl: "https://authn.traycer.invalid",
            localHost: null,
            hosts: [],
            workspaceFolderPickerPaths: undefined,
            hasLocalHost: undefined,
            traycerCli: undefined,
          })
        : null,
    pick: team ? "team" : "personal",
    section: held.section,
    onAuthnRequest: authnHolding(team ? TEAM_ID : PERSONAL_ID, holds),
  });
}

const HELD_PATHS: readonly HeldPath[] = [
  "personal from the sign-in service",
  "personal through a computer",
  "team",
];

describe("every hold a page lists can be answered from its Review", () => {
  it.each(
    HELD_KIND_CASES.flatMap((held) =>
      HELD_PATHS.filter(
        // Secrets reads no computer's holds: its Review is the account's.
        (path) =>
          !(
            held.section === "secrets" && path === "personal through a computer"
          ),
      ).map((path) => ({ held, path })),
    ),
  )(
    "approves one and discards another of $held.kind on $held.section, $path",
    async ({ held, path }) => {
      const log = mountHeldPath(held, path);
      const environmentId = path === "team" ? TEAM_ID : PERSONAL_ID;
      const reviewPath = `/api/v3/environments/${environmentId}/review/held`;

      const rows = await screen.findAllByTestId("personal-review-row");
      expect(rows).toHaveLength(2);
      fireEvent.click(within(rows[0]).getByRole("button", { name: "Review" }));
      const dialog = await screen.findByRole("dialog");
      expect(
        await within(dialog).findByTestId("retrospective-held-hold-1"),
      ).toBeTruthy();
      expect(
        within(dialog).queryByText("Couldn't read these settings."),
      ).toBeNull();

      fireEvent.click(
        await within(dialog).findByTestId("retrospective-held-hold-1-approve"),
      );
      await waitFor(() => {
        expect(posted(log)).toEqual([`${reviewPath}/hold-1/apply`]);
      });
      const discard = await within(dialog).findByTestId(
        "retrospective-held-hold-2-discard",
      );
      await waitFor(() => {
        expect(discard instanceof HTMLButtonElement && discard.disabled).toBe(
          false,
        );
      });
      fireEvent.click(discard);

      await waitFor(() => {
        expect(posted(log)).toEqual([
          `${reviewPath}/hold-1/apply`,
          `${reviewPath}/hold-2/discard`,
        ]);
      });
    },
  );
});

/** The paths of the POSTs sent to authn, in order. */
function posted(log: AuthnLog): string[] {
  return log.requests
    .filter((request) => request.method === "POST")
    .map((request) => new URL(request.url).pathname);
}

describe("Personal read from the sign-in service on a team's computer", () => {
  const WALK_HOLD = (): Record<string, unknown>[] => [
    cloudHold({
      id: "hold-walk",
      kind: "variable",
      key: "WALK_OUTAGE",
      proposed: { value: "outage-1" },
    }),
  ];

  it.each(["team", "unknown"] as const)(
    "shows the hold with Review inert when the computer's ownership is %s",
    async (value) => {
      ownership.value = value;
      renderPage(hostWith({ principal: null }, {}), {
        ...PERSONAL_CLOUD_PAGE,
        onAuthnRequest: authnHolding(PERSONAL_ID, WALK_HOLD()),
      });

      const [row] = await screen.findAllByTestId("personal-review-row");
      expect(row.textContent).toContain("WALK_OUTAGE");
      const review = within(row).getByRole("button", { name: "Review" });
      expect(review.closest("[inert]")).not.toBeNull();
      fireEvent.click(review);

      expect(screen.queryByRole("dialog")).toBeNull();
      expect(useRetrospectiveSheetStore.getState().target).toBeNull();
    },
  );

  it("opens Personal's review with no Approve or Discard, and sends no choice", async () => {
    ownership.value = "team";
    const log = renderPage(hostWith({ principal: null }, {}), {
      ...PERSONAL_CLOUD_PAGE,
      onAuthnRequest: authnHolding(PERSONAL_ID, WALK_HOLD()),
    });
    await screen.findAllByTestId("personal-review-row");

    act(() =>
      useRetrospectiveSheetStore.getState().openEnvironmentReview({
        environmentId: PERSONAL_ID,
        environmentName: "Personal",
        viewerId: "user-me",
      }),
    );

    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByTestId("retrospective-held-hold-walk");
    await settled(log);
    expect(
      within(dialog).queryByTestId("retrospective-held-hold-walk-approve"),
    ).toBeNull();
    expect(
      within(dialog).queryByTestId("retrospective-held-hold-walk-discard"),
    ).toBeNull();
    expect(posted(log)).toEqual([]);
  });

  it("still answers a team's hold on that computer", async () => {
    ownership.value = "team";
    const log = renderPage(hostWith({ principal: null }, {}), {
      ...PERSONAL_CLOUD_PAGE,
      pick: "team",
      onAuthnRequest: authnHolding(TEAM_ID, WALK_HOLD()),
    });
    const [row] = await screen.findAllByTestId("personal-review-row");
    fireEvent.click(within(row).getByRole("button", { name: "Review" }));
    const dialog = await screen.findByRole("dialog");

    fireEvent.click(
      await within(dialog).findByTestId("retrospective-held-hold-walk-approve"),
    );

    await waitFor(() => {
      expect(posted(log)).toEqual([
        `/api/v3/environments/${TEAM_ID}/review/held/hold-walk/apply`,
      ]);
    });
  });
});

describe("Memories through a computer", () => {
  const MEMORIES_PAGE: FrameOptions = {
    ...SHELL_PAGE,
    section: "agent-memories",
  };

  it("puts the page in an inert region under the team line on a team's computer", async () => {
    renderPage(
      hostWith({ principal: { kind: "team", teamName: "Acme" } }, {}),
      MEMORIES_PAGE,
    );

    const line = await screen.findByTestId("team-owned-line");
    expect(line.closest("[inert]")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Edit the page" }).closest("[inert]"),
    ).not.toBeNull();
  });

  it("puts the page in an inert region under the update line on a computer that predates these settings", async () => {
    renderPage(hostWith({}, {}), {
      ...MEMORIES_PAGE,
      methods: ["host.status"],
    });

    const line = await screen.findByTestId("personal-page-read-only");
    expect(line.closest("[inert]")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Edit the page" }).closest("[inert]"),
    ).not.toBeNull();
  });

  it("lists an agent memory's convergence notice with Undo on a computer that runs Personal", async () => {
    const host = hostWith(
      {},
      { notices: [noticeFixture({ kind: "agent_memory", key: "memory" })] },
    );
    renderPage(host, MEMORIES_PAGE);

    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));

    await waitFor(() => {
      expect(host.paramsOf("environment.undo")).toEqual([
        { kind: "agent_memory", key: "memory", os: null },
      ]);
    });
  });
});

describe("Permissions through a computer", () => {
  const PERMISSIONS_PAGE: FrameOptions = {
    ...SHELL_PAGE,
    section: "permissions",
    panel: "permissions",
  };
  const BROWSER_SWITCH = "Let agents use the in-app browser";

  it("lists the Browser tab's hold and reads the computer's notices, but not its overrides", async () => {
    const host = hostWith(
      {},
      {
        review: [
          reviewEntryFixture({ kind: "browser_agent_access", key: "browser" }),
        ],
      },
    );
    const log = renderPage(host, {
      ...PERSONAL_CLOUD_PAGE,
      section: "permissions",
    });

    const rows = await screen.findAllByTestId("personal-review-row");
    expect(rows).toHaveLength(1);
    await settled(log);
    expect(host.reads.localOverrides).toBe(0);
    expect(log.notices).toBeGreaterThan(0);
  });

  it("puts the Browser group in an inert region under the team line on a team's computer, and leaves the rest of the page editable", async () => {
    renderPage(
      hostWith({ principal: { kind: "team", teamName: "Acme" } }, {}),
      PERMISSIONS_PAGE,
    );

    const line = await screen.findByTestId("team-owned-line");
    expect(line.closest("[inert]")).toBeNull();
    expect(
      screen.getByRole("switch", { name: BROWSER_SWITCH }).closest("[inert]"),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Open Rules" }).closest("[inert]"),
    ).toBeNull();
  });

  it("puts the Browser group in an inert region under the update line on a computer that predates these settings", async () => {
    renderPage(hostWith({}, {}), {
      ...PERMISSIONS_PAGE,
      methods: ["host.status"],
    });

    const line = await screen.findByTestId("personal-page-read-only");
    expect(line.closest("[inert]")).toBeNull();
    expect(
      screen.getByRole("switch", { name: BROWSER_SWITCH }).closest("[inert]"),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Open Rules" }).closest("[inert]"),
    ).toBeNull();
  });

  it("lists a browser agent access notice with Undo on a computer that runs Personal, and leaves the Browser group editable", async () => {
    const host = hostWith(
      {},
      {
        notices: [
          noticeFixture({ kind: "browser_agent_access", key: "browser" }),
        ],
      },
    );
    renderPage(host, PERMISSIONS_PAGE);

    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));

    await waitFor(() => {
      expect(host.paramsOf("environment.undo")).toEqual([
        { kind: "browser_agent_access", key: "browser", os: null },
      ]);
    });
    expect(
      screen.getByRole("switch", { name: BROWSER_SWITCH }).closest("[inert]"),
    ).toBeNull();
  });
});

describe("a choice on Personal's review while the window's computer is a team's", () => {
  it.each(["approve", "discard"] as const)(
    "is refused as forbidden, with no request sent, when the session pressed %s",
    async (choice) => {
      ownership.value = "team";
      const log = renderPage(hostWith({ principal: null }, {}), {
        ...PERSONAL_CLOUD_PAGE,
        onAuthnRequest: authnHolding(PERSONAL_ID, [WALK_OUTAGE]),
      });
      await screen.findAllByTestId("personal-review-row");
      act(() =>
        useRetrospectiveSheetStore.getState().openEnvironmentReview({
          environmentId: PERSONAL_ID,
          environmentName: "Personal",
          viewerId: "user-me",
        }),
      );
      const dialog = await screen.findByRole("dialog");
      await within(dialog).findByTestId("retrospective-held-hold-walk");
      await settled(log);
      const applying = reviewApply.current;
      if (applying === null)
        throw new Error("the session never built its apply");
      expect(applying.canEdit).toBe(false);

      const outcome = await applying.mutation.mutateAsync({
        heldId: "hold-walk",
        choice,
      });

      expect(outcome).toEqual({ outcome: "forbidden" });
      expect(posted(log)).toEqual([]);
    },
  );
});
