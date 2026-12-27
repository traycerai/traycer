import { Toaster } from "@/components/ui/sonner";
import { FakeBrowserViewBridge } from "@/lib/browser-view/__tests__/fake-browser-view-bridge";
import "./task-notices";
import { useEffect, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Dialog as DialogPrimitive } from "radix-ui";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { LazyMotion, domAnimation } from "motion/react";
import { credentialsIdentityFromAuthenticatedUser } from "@traycer-clients/shared/auth/auth-validation";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  buildConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/capability-manifest";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import {
  providersListResponseSchema,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import { SystemTabModalSurface } from "@/components/layout/dialogs/system-tab-modal-host";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { hostQueryKeys } from "@/lib/query-keys";
import { nativeSkillsListParams } from "@/lib/query-keys/providers-native-query-keys";
import { providerState } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { SettingsSurface } from "@/components/settings/settings-surface";
import { useSystemModalPromotion } from "@/stores/tabs/use-system-tab-modal";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import {
  SETTINGS_SECTIONS,
  type SettingsSectionId,
} from "@/lib/settings-sections";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import type {
  SystemModalActive,
  SystemTabModalApi,
} from "@/stores/tabs/use-system-tab-modal";
import {
  computerWorktreeEntryAt16,
  computerWorktreePageAt17,
} from "@/lib/history-composition/test-support/history-wire-fixtures";
import { runFixture } from "@/components/settings/panels/__tests__/worktree-cleanup-run-fixture";
import { listingQueryKeyFor } from "@/components/settings/panels/worktrees-listing-query";
import { WORKTREE_AUTO_CLEANUP_RUNS_PAGE_LIMIT } from "@/hooks/worktree/use-worktree-auto-cleanup";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * Settings and History as the modal draws them, with the real
 * `SystemTabModalSurface` and the real body over a mock host, and the phone's
 * Settings page, the real `SettingsSurface` in a memory router.
 *
 * Query parameters: `kind=settings|history` (default settings),
 * `section=<SettingsSectionId>`, `theme=dark|light` (default dark), and
 * `phone=1&path=/settings` for the phone page. `window.__settingsModalOnly`
 * appears once the surface has mounted. On the Skills section there is a second
 * computer for Installed's picker, and this one has a provider with a few skills.
 * With `installed=failing` it has Codex too, whose skills can't be read, and with
 * `installed=nothing` it has Codex alone. A Retry waits there for an
 * `answer-codex` event, whose `detail` says whether it works.
 * Only then is somebody signed in, with a token this runner host accepts: the
 * computer is asked nothing before.
 */
declare global {
  interface Window {
    __settingsModalOnly?: { readonly ready: true };
  }
}

interface Variant {
  readonly phone: boolean;
  readonly path: string;
  readonly active: SystemModalActive;
  readonly theme: "dark" | "light";
  readonly finishMoving: boolean;
  readonly installed: "failing" | "nothing" | null;
}

function readSection(value: string | null): SettingsSectionId | null {
  return (
    SETTINGS_SECTIONS.find((candidate) => candidate.id === value)?.id ?? null
  );
}

function readInstalled(value: string | null): Variant["installed"] {
  return value === "failing" || value === "nothing" ? value : null;
}

function readVariant(): Variant {
  const params = new URLSearchParams(window.location.search);
  return {
    phone: params.get("phone") === "1",
    path: params.get("path") ?? "/settings",
    active: {
      kind: params.get("kind") === "history" ? "history" : "settings",
      section: readSection(params.get("section")),
    },
    theme: params.get("theme") === "light" ? "light" : "dark",
    finishMoving: params.get("finishMoving") === "1",
    installed: readInstalled(params.get("installed")),
  };
}

const VARIANT = readVariant();
useSettingsStore.setState({ theme: VARIANT.theme });

const FIXTURE_LOCAL_HOST: LocalHostSnapshot = {
  hostId: "fixture-host-studio",
  websocketUrl: "ws://127.0.0.1:9/studio",
  version: "2.0.0",
  pid: 1,
  systemHostName: "mac-studio.local",
  displayName: VARIANT.finishMoving ? "Studio" : "Mac Studio",
  availability: "available",
};

const SIGN_IN_TOKEN = "settings-modal-only-token";
const baseUser = createAuthenticatedUserFixture(undefined);
const fixtureUser = createAuthenticatedUserFixture({
  // As `openSkillsSettings` names who is signed in.
  user: { ...baseUser.user, id: "skills-viewer" },
});

class FixtureRunnerHost extends MockRunnerHost {
  override validateAuthTokenIdentity(bearer: string) {
    return bearer === SIGN_IN_TOKEN
      ? Promise.resolve({ kind: "valid" as const, user: fixtureUser })
      : super.validateAuthTokenIdentity(bearer);
  }
}

const runnerHost = new FixtureRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: FIXTURE_LOCAL_HOST,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

const queryClient = createPageQueryClient();
if (VARIANT.active.section === "browser") {
  Object.assign(runnerHost, {
    browserView: new FakeBrowserViewBridge(undefined),
  });
  recordNegotiatedHostManifest(
    FIXTURE_LOCAL_HOST.hostId,
    buildConnectionManifest(hostRpcRegistry, SERVES_EVERY_INSTALLED_MAJOR),
  );
  queryClient.setQueryData(
    hostQueryKeys.method(
      FIXTURE_LOCAL_HOST.hostId,
      "browser.savedLoginSites",
      {},
    ),
    {
      kind: "sites",
      sites: ["github.com", "linear.app", "notion.so"].map((domain) => ({
        domain,
        lastSeen: Date.now(),
        contributedByHostId: null,
      })),
    },
  );
}
if (VARIANT.installed !== null)
  await runnerHost.tokenStore.signIn(
    { token: SIGN_IN_TOKEN, refreshToken: "settings-modal-only-refresh" },
    credentialsIdentityFromAuthenticatedUser(fixtureUser),
  );

const FIXTURE_ENVIRONMENT_STATUS = VARIANT.finishMoving
  ? environmentStatusFixture({
      principal: null,
      planes: { records: "moved", broker: "local", room: "local" },
      pendingUploads: [
        {
          uploadId: "fixture-secret-upload",
          kind: "secret",
          key: "FIXTURE_KEY",
          os: "macos",
          queuedAt: 1,
          receipt: "pending",
          code: null,
        },
      ],
      setup: { stage: "moving_settings", state: "stalled" },
    })
  : environmentStatusFixture({});

queryClient.setQueryData(listingQueryKeyFor(FIXTURE_LOCAL_HOST.hostId), {
  pages: [
    computerWorktreePageAt17([computerWorktreeEntryAt16("studio", "feature")]),
  ],
  pageParams: [null],
});

queryClient.setQueryData(
  hostQueryKeys.method<HostRpcRegistry, "worktree.listAutoCleanupRuns">(
    FIXTURE_LOCAL_HOST.hostId,
    "worktree.listAutoCleanupRuns",
    { cursor: null, limit: WORKTREE_AUTO_CLEANUP_RUNS_PAGE_LIMIT },
  ),
  {
    pages: [
      {
        runs: Array.from(
          { length: WORKTREE_AUTO_CLEANUP_RUNS_PAGE_LIMIT },
          (_, index) => runFixture({ runId: `run-${String(index)}` }),
        ),
        nextCursor: null,
      },
    ],
    pageParams: [null],
  },
);

const cursor = providerState("cursor", ["global"]);
const claude = providerState("claude-code", null);
/** What a section reads; the other sections have no provider. */
const SECTION_PROVIDERS = {
  providers: [
    {
      ...cursor,
      apiKey: { supported: true, configured: true, source: "stored" },
      nativeCapabilities: {
        ...cursor.nativeCapabilities,
        supportedTabs: ["usage", "general", "env", "mcp", "plugins", "skills"],
      },
    },
  ],
  // Installed asks those that list the skills in folders.
  skills: [
    ...(VARIANT.installed === "nothing" ? [] : [listsSkills(claude)]),
    ...(VARIANT.installed === null
      ? []
      : [listsSkills(providerState("codex", null))]),
  ],
};

function listsSkills(state: typeof claude) {
  return {
    ...state,
    nativeCapabilities: {
      ...state.nativeCapabilities,
      skills: {
        actionScopes: {
          list: ["global"],
          add: [],
          create: [],
          import: [],
          remove: [],
        },
      },
    },
  };
}
const FIXTURE_PROVIDERS = providersListResponseSchema.parse({
  providers:
    VARIANT.active.section === "providers" ||
    VARIANT.active.section === "skills"
      ? SECTION_PROVIDERS[VARIANT.active.section]
      : [],
  native: null,
});

// The fixture has no live handshake. Supply the computer's catalog so the
// Providers panel, Installed and Environments can read the same answer before
// the host reports ready.
if (
  VARIANT.active.section === "providers" ||
  VARIANT.active.section === "skills" ||
  VARIANT.active.section === "environments"
) {
  recordNegotiatedHostManifest(
    FIXTURE_LOCAL_HOST.hostId,
    buildConnectionManifest(hostRpcRegistry, SERVES_EVERY_INSTALLED_MAJOR),
  );
}
if (VARIANT.active.section === "environments") {
  queryClient.setQueryData(
    hostQueryKeys.method(FIXTURE_LOCAL_HOST.hostId, "environment.status", {}),
    FIXTURE_ENVIRONMENT_STATUS,
  );
}
if (
  VARIANT.active.section === "providers" ||
  VARIANT.active.section === "skills"
) {
  queryClient.setQueryData(
    hostQueryKeys.method(FIXTURE_LOCAL_HOST.hostId, "providers.list", {
      native: null,
    }),
    FIXTURE_PROVIDERS,
  );
}

/** Skills in the folder `home` of Ada, as a provider lists them. */
function skillsIn(home: string, names: readonly string[]) {
  return names.map((name) => ({
    name,
    description: null,
    path: `/Users/ada/${home}/skills/${name}`,
    source: "provider" as const,
  }));
}
const CLAUDE_SKILLS = skillsIn(".claude", [
  "changelog",
  "deploy",
  "release-notes",
]);

// While nobody is signed in, the computer is asked nothing, so Installed is
// given what Claude Code would read in its folders.
if (VARIANT.active.section === "skills") {
  queryClient.setQueryData(
    [
      ...hostQueryKeys.method(
        FIXTURE_LOCAL_HOST.hostId,
        "providers.list",
        nativeSkillsListParams({
          providerId: "claude-code",
          scope: "global",
          workspaceRoot: null,
          account: null,
        }),
      ),
      "global-skills",
    ],
    { skills: CLAUDE_SKILLS },
  );
}

let codexAsked = 0;
let codexWorks = Promise.withResolvers<boolean>();
window.addEventListener("answer-codex", (event) => {
  codexWorks.resolve(event instanceof CustomEvent && event.detail === true);
});

/** Codex's skills: refused at first, then as the next `answer-codex` says. */
async function codexSkills() {
  codexAsked += 1;
  const works = codexAsked > 1 && (await codexWorks.promise);
  codexWorks = Promise.withResolvers<boolean>();
  if (!works) throw new Error("the folder can't be read");
  return skillsIn(".codex", ["lint"]);
}

async function readSkills(providerId: ProviderId) {
  const skills =
    providerId === "codex" ? await codexSkills() : [...CLAUDE_SKILLS];
  return {
    providers: [],
    native: { ok: true as const, kind: "skills" as const, skills },
  };
}

let requestCounter = 0;

const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `settings-modal-only-${String(++requestCounter)}`,
    handlers: {
      ...(VARIANT.active.section === "environments"
        ? { "environment.status": () => FIXTURE_ENVIRONMENT_STATUS }
        : {}),
      "host.status": () => ({
        ready: true,
        hostVersion: "2.0.0",
        protocolVersion: { major: 1, minor: 2 },
        busy: false,
        busySessionCount: 0,
        updateProgress: null,
        busyBreakdown: null,
        updateOperation: null,
        updateTransaction: null,
        storeFormats: null,
        install: null,
        processMemory: null,
        crossHostMessaging: null,
        sessions: null,
        updatesExternallyManaged: null,
        previousExit: null,
        recordsHub: false,
      }),
      "host.notifications.indicatorState": () => ({
        epics: {},
        chats: {},
        complete: true,
        copyDelta: null,
      }),
      "epic.getTaskContexts": () => ({ tasks: {} }),
      "providers.list": ({ native }) =>
        native?.kind === "skills"
          ? readSkills(native.providerId)
          : FIXTURE_PROVIDERS,
    },
  });

/**
 * The bridge the modal body reaches through for a section change; the fixture
 * shows one section for its life, so nothing moves.
 */
const MODAL_API: SystemTabModalApi = {
  active: VARIANT.active,
  openSettings: () => undefined,
  openHistory: () => undefined,
  close: () => undefined,
  setSection: () => undefined,
  isOverlayActive: (kind) => kind === VARIANT.active.kind,
};
setSystemTabModalApi(MODAL_API);

export function Providers(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={() =>
            Promise.resolve({
              kind: "hosts",
              entries:
                VARIANT.active.section === "skills"
                  ? [mockRemoteHostEntry]
                  : [],
            })
          }
          fallback={<div data-fixture-runtime-fallback />}
        >
          <LazyMotion features={domAnimation}>
            <TooltipProvider>{props.children}</TooltipProvider>
          </LazyMotion>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}

export function Ready(props: { readonly children: ReactNode }): ReactNode {
  useEffect(() => {
    window.__settingsModalOnly = { ready: true };
    return () => {
      window.__settingsModalOnly = undefined;
    };
  }, []);
  return props.children;
}

export function Fixture(): ReactNode {
  const promote = useSystemModalPromotion(VARIANT.active);
  if (VARIANT.phone) {
    return (
      <div className="flex h-safe-dvh bg-background text-foreground">
        <Ready>
          <SettingsSurface lastPath={null} />
        </Ready>
      </div>
    );
  }
  return (
    <DialogPrimitive.Root open>
      <Ready>
        <SystemTabModalSurface
          active={VARIANT.active}
          editingTheme={false}
          onPromote={promote}
          onClose={() => undefined}
        />
      </Ready>
    </DialogPrimitive.Root>
  );
}

function buildRouter() {
  const rootRoute = createRootRoute({
    component: () => (
      <Providers>
        <Fixture />
        <Toaster />
      </Providers>
    ),
  });
  const anyRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "$",
    component: () => null,
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([indexRoute, anyRoute]),
    history: createMemoryHistory({
      initialEntries: [VARIANT.phone ? VARIANT.path : "/"],
    }),
  });
}

const container = document.getElementById("root");
if (container === null) throw new Error("no root element");
createRoot(container).render(<RouterProvider router={buildRouter()} />);
