import { keylessDirectoryPq } from "@traycer-clients/shared/test-fixtures/remote-host-identity";
import { useEffect, useState, type ReactElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type {
  SandboxCatalogueReadinessRequest,
  SandboxCost,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import { credentialsIdentityFromAuthenticatedUser } from "@traycer-clients/shared/auth/auth-validation";
import type { AuthIdentityValidationResult } from "@traycer-clients/shared/auth/auth-validation-types";
import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type {
  SandboxAutomationFetchResult,
  SandboxCatalogueFetchResult,
  SandboxCostsFetchResult,
  SandboxLifecycleVerbFetchResult,
  SandboxListFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type { TeamEnvironmentFetchResult } from "@traycer-clients/shared/host-client/sandbox-secrets";
import { createFakeEnvironmentCloudTransport } from "../../../__tests__/create-fake-runner-host";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { SandboxCostsPanel } from "@/components/hosts/sandbox-card";
import { SandboxTileStateFrame } from "@/components/hosts/sandbox-tile-state-frame";
import type { HostScopeSandbox } from "@/components/settings/host-scope/host-scope-model";
import { TooltipProvider } from "@/components/ui/tooltip";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { useSandboxCosts } from "@/hooks/sandboxes/use-sandbox-costs-query";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { queryClient } from "@/lib/query-client";
import {
  teamSubscription,
  userSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { ThemeProvider } from "@/providers/theme-provider";
import { useSettingsStore } from "@/stores/settings/settings-store";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * A FROZEN SANDBOX'S KEPT FILES, WHERE THE APP SAYS WHAT THEY COST.
 *
 * The real surfaces, each in its own section, from the server's cost list
 * (`GET /api/sandboxes/cost`, a row's `keptFilesMillicredits`):
 * - the overlay a frozen sandbox host draws over its tiles, for the person's
 *   own sandbox and for a team's, the amount between the cause and the
 *   removal date;
 * - the Costs tab of the person's frozen sandbox, the amount after Storage.
 *
 * Both sandboxes froze on Dec 9, so each is removed on Jan 8. The person's
 * kept files cost $1.23 at the next top-up, the team's $2.05. The page is as
 * wide as the viewport, so a spec reads the narrow tile by its viewport.
 * `?theme=dark` draws it dark. `?burn` gives the person an awake burn against
 * their empty balance, so the Costs ledger ends with its runway warning.
 * `?asleep` suspends both without freezing them, the team's under a long name,
 * so the overlay offers Resume beside its price; `body` counts the verbs sent.
 */
const params = new URLSearchParams(window.location.search);
useSettingsStore
  .getState()
  .setTheme(params.get("theme") === "dark" ? "dark" : "light");
useSettingsStore.setState({ uiFontSize: 16 });
const ASLEEP = params.has("asleep");
const TILE_STATE = ASLEEP ? "Sleeping" : "Frozen";
const AWAKE_BURN_MC_PER_HOUR = params.has("burn") ? 140 : 0;

const FIXTURE_TOKEN = "sandbox-kept-files-fixture-token";
const AUTHN_BASE_URL = "http://127.0.0.1:9";
const TEAM_ID = "team-1";
const TEAM = teamSubscription(500);
const USER = userWith(
  userSubscription({
    totalPlanCredits: 0,
    consumedFromPlan: 0,
    bonusCredits: 0,
    consumedFromBonus: 0,
    bundleRemaining: 0,
  }),
  [TEAM],
);
const TEAM_NAME = ASLEEP
  ? "Acme International Platform Engineering and Developer Experience"
  : TEAM.team.slug;
const PERSONAL_ENVIRONMENT_ID = "env-personal";
const TEAM_ENVIRONMENT_ID = "env-acme";
const FROZEN_AT = Date.UTC(2026, 11, 9, 12);

function environment(
  input: Pick<
    EnvironmentDescriptorV11,
    | "environmentId"
    | "ownerKind"
    | "ownerId"
    | "label"
    | "effectiveRole"
    | "kind"
  >,
): EnvironmentDescriptorV11 {
  return {
    ...input,
    roomId: `${input.environmentId}-room`,
    hostCount: 1,
    providerHandle: null,
  };
}

const ENVIRONMENTS: readonly EnvironmentDescriptorV11[] = [
  environment({
    environmentId: PERSONAL_ENVIRONMENT_ID,
    ownerKind: "user",
    ownerId: USER.user.id,
    label: "Personal",
    effectiveRole: "owner",
    kind: "personal",
  }),
  environment({
    environmentId: TEAM_ENVIRONMENT_ID,
    ownerKind: "organization",
    ownerId: TEAM_ID,
    label: TEAM_NAME,
    effectiveRole: "editor",
    kind: "team",
  }),
];

function frozenSandbox(
  input: Pick<
    SandboxSummary,
    "id" | "hostId" | "displayName" | "environmentId"
  >,
): SandboxSummary {
  return sandboxSummaryFixture({
    ...input,
    state: "suspended",
    frozenAt: ASLEEP ? null : FROZEN_AT,
    priceMcPerHour: { awakeMc: 140, suspendedMc: 4, stoppedMc: 2 },
  });
}

const PERSONAL_SANDBOX = frozenSandbox({
  id: "sbx-api",
  hostId: "host-api",
  displayName: "api",
  environmentId: PERSONAL_ENVIRONMENT_ID,
});
const TEAM_SANDBOX = frozenSandbox({
  id: "sbx-acme",
  hostId: "host-acme",
  displayName: "acme-api",
  environmentId: TEAM_ENVIRONMENT_ID,
});

function frozenCost(sandboxId: string, keptFilesMc: number): SandboxCost {
  return {
    sandboxId,
    currentRateMillicreditsPerHour: 0,
    state: "suspended",
    frozen: true,
    charged: {
      computeMillicredits: 1_840,
      storageMillicredits: 260,
      sinceCreatedAt: Date.UTC(2026, 10, 3),
    },
    pendingMillicredits: 0,
    segments: [],
    todayMillicredits: 0,
    todayAwakeMs: 0,
    history: [],
    keptFilesMillicredits: keptFilesMc,
  };
}

function hostEntry(
  sandbox: SandboxSummary,
  team: { readonly id: string; readonly name: string } | null,
): RemoteHostDirectoryEntry {
  return {
    ...keylessDirectoryPq,
    hostId: sandbox.hostId,
    label: sandbox.displayName,
    kind: "remote",
    websocketUrl: "wss://relay.test/attach",
    version: "2.0.0",
    transportDialability: "dialable",
    publicKey: `pubkey-${sandbox.hostId}`,
    relayFuseGrace: false,
    sandbox: {
      state: "suspended",
      frozen: !ASLEEP,
      profile: null,
      ownerTeamName: team === null ? null : team.name,
      ownerTeamId: team === null ? null : team.id,
    },
    owner: { kind: "user", id: USER.user.id },
    remoteStatus: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "2.0.0",
      lastSeenAt: null,
    },
  };
}

const HOST_ENTRIES: readonly RemoteHostDirectoryEntry[] = [
  hostEntry(PERSONAL_SANDBOX, null),
  hostEntry(TEAM_SANDBOX, { id: TEAM_ID, name: TEAM_NAME }),
];

class KeptFilesRunnerHost extends MockRunnerHost {
  override readonly environmentTransport = createFakeEnvironmentCloudTransport({
    environments: () => ENVIRONMENTS,
  });

  override validateAuthTokenIdentity(
    token: string,
  ): Promise<AuthIdentityValidationResult> {
    return Promise.resolve(
      token === FIXTURE_TOKEN
        ? { kind: "valid", user: USER }
        : { kind: "rejected" },
    );
  }

  override listEnvironments(
    bearerToken: string,
  ): Promise<EnvironmentDirectoryResult> {
    return Promise.resolve(
      bearerToken === FIXTURE_TOKEN
        ? { kind: "ok", list: { environments: [...ENVIRONMENTS] } }
        : { kind: "unauthorized" },
    );
  }

  override getTeamEnvironment(
    bearerToken: string,
    teamId: string,
  ): Promise<TeamEnvironmentFetchResult> {
    return Promise.resolve(
      bearerToken === FIXTURE_TOKEN && teamId === TEAM_ID
        ? { kind: "ok", environmentId: TEAM_ENVIRONMENT_ID }
        : { kind: "not-a-member" },
    );
  }

  override listSandboxes(bearerToken: string): Promise<SandboxListFetchResult> {
    return Promise.resolve(
      bearerToken === FIXTURE_TOKEN
        ? {
            kind: "ok",
            response: { sandboxes: [PERSONAL_SANDBOX, TEAM_SANDBOX] },
          }
        : { kind: "unauthorized" },
    );
  }

  override runSandboxVerb(): Promise<SandboxLifecycleVerbFetchResult> {
    document.body.dataset.verbCalls = String(
      Number(document.body.dataset.verbCalls ?? "0") + 1,
    );
    return new Promise(() => undefined);
  }

  override getSandboxCatalogue(
    bearerToken: string,
    _context: SandboxCatalogueReadinessRequest | null,
  ): Promise<SandboxCatalogueFetchResult> {
    return Promise.resolve(
      bearerToken === FIXTURE_TOKEN
        ? { kind: "ok", catalogue: { providers: [] } }
        : { kind: "unauthorized" },
    );
  }

  override getSandboxAutomation(
    bearerToken: string,
    _environmentId: string | null,
  ): Promise<SandboxAutomationFetchResult> {
    return Promise.resolve(
      bearerToken === FIXTURE_TOKEN
        ? {
            kind: "ok",
            automation: { available: false, sandbox: null, pods: [] },
          }
        : { kind: "unauthorized" },
    );
  }

  override getSandboxCosts(
    bearerToken: string,
  ): Promise<SandboxCostsFetchResult> {
    return Promise.resolve(
      bearerToken === FIXTURE_TOKEN
        ? {
            kind: "ok",
            costs: {
              sandboxes: [
                frozenCost(PERSONAL_SANDBOX.id, 1_221),
                frozenCost(TEAM_SANDBOX.id, 2_050),
              ],
              awakeBurnMillicreditsPerHour: AWAKE_BURN_MC_PER_HOUR,
              todayYoursMillicredits: 0,
              todayByEnvironment: [],
            },
          }
        : { kind: "unauthorized" },
    );
  }
}

const runnerHost = new KeptFilesRunnerHost({
  signInUrl: `${AUTHN_BASE_URL}/sign-in`,
  authnBaseUrl: AUTHN_BASE_URL,
  localHost: null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});
const storedSession = runnerHost.tokenStore.signIn(
  { token: FIXTURE_TOKEN, refreshToken: "sandbox-kept-files-fixture-refresh" },
  credentialsIdentityFromAuthenticatedUser(USER),
);

let requestId = 0;
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `sandbox-kept-files-${String(++requestId)}`,
    handlers: {},
  });

const PERSONAL_COSTS: HostScopeSandbox = {
  state: "suspended",
  registryState: "suspended",
  frozen: true,
  summary: PERSONAL_SANDBOX,
  teamOwned: false,
  ownerKind: "user",
};

function Shot(props: {
  readonly name: string;
  readonly title: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <section
      className="flex w-full max-w-3xl min-w-0 flex-col gap-2"
      data-testid={`shot-${props.name}`}
    >
      <h2 className="m-0 text-ui-xs font-medium text-muted-foreground uppercase">
        {props.title}
      </h2>
      {props.children}
    </section>
  );
}

/** A tile of the frozen host: its body under the overlay the frame draws. */
function FrozenTile(props: { readonly hostId: string }): ReactNode {
  return (
    <div
      className="relative flex h-64 w-full min-w-0 overflow-hidden rounded-lg border border-border/60 bg-card"
      data-testid="fixture-tile"
    >
      <TabHostProvider hostId={props.hostId}>
        <SandboxTileStateFrame chat={null}>
          <pre className="m-0 p-3 font-mono text-code-xs text-muted-foreground">
            ~/api $ bun run dev
          </pre>
        </SandboxTileStateFrame>
      </TabHostProvider>
    </div>
  );
}

export function Sections(): ReactNode {
  return (
    <main className="flex w-full flex-col gap-6 bg-background p-4 text-foreground">
      <Shot
        name="tile-personal"
        title={`${TILE_STATE} tile · personal sandbox`}
      >
        <FrozenTile hostId={PERSONAL_SANDBOX.hostId} />
      </Shot>
      <Shot name="tile-team" title={`${TILE_STATE} tile · team sandbox`}>
        <FrozenTile hostId={TEAM_SANDBOX.hostId} />
      </Shot>
      <Shot name="costs-personal" title="Costs · frozen personal sandbox">
        <div className="rounded-lg border border-border/60 bg-card/40 px-4 py-3">
          <SandboxCostsPanel sandbox={PERSONAL_COSTS} />
        </div>
      </Shot>
    </main>
  );
}

/** Mounted once the cost list has answered, so every line is drawn at rest. */
function Prepared(): ReactNode {
  const costs = useSandboxCosts();
  return costs.data === undefined ? null : <Sections />;
}

const rootRoute = createRootRoute({
  component: () => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={() =>
            Promise.resolve({ kind: "hosts", entries: [...HOST_ENTRIES] })
          }
          fallback={null}
        >
          <ThemeProvider>
            <TooltipProvider>
              <Prepared />
            </TooltipProvider>
          </ThemeProvider>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  ),
});
const router = createRouter({
  routeTree: rootRoute,
  history: createMemoryHistory({ initialEntries: ["/"] }),
});
const container = document.getElementById("root");
if (container === null)
  throw new Error("Missing sandbox kept files fixture root");

function SandboxKeptFilesFixture(): ReactNode {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let disposed = false;
    void storedSession.then(() => {
      if (!disposed) setReady(true);
    });
    return () => {
      disposed = true;
    };
  }, []);
  return ready ? <RouterProvider router={router} /> : null;
}

createRoot(container).render(<SandboxKeptFilesFixture />);
