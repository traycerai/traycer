import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  RouterContextProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { credentialsIdentityFromAuthenticatedUser } from "@traycer-clients/shared/auth/auth-validation";
import { createFakeEnvironmentCloudTransport } from "../../../__tests__/create-fake-runner-host";
import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import type { AuthIdentityValidationResult } from "@traycer-clients/shared/auth/auth-validation-types";
import type {
  SandboxCostFetchResult,
  SandboxCostsFetchResult,
  SandboxFetchResult,
  SandboxListFetchResult,
  SandboxLifecycleVerbFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { LiveSandboxStatusRow } from "@/components/sandboxes/live-sandbox-status-row";
import {
  createUsageHostClient,
  hostBucket,
  response as usageSummaryResponse,
} from "@/components/usage-analytics/__tests__/usage-summary-fixtures";
import { sandboxUsageAnswer } from "@/components/usage-analytics/__tests__/sandbox-usage-answers";
import { EpicUsageDialog } from "@/components/epic-canvas/panels/epic-usage-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  sandboxCostFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { SharedTaskHostsContext } from "@/hooks/epic/task-shared-reads-context";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useSandboxPageRequestStore } from "@/stores/sandboxes/sandbox-page-request-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { systemTabModalApiFixture } from "@/stores/tabs/__tests__/system-tab-modal-api-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  clearSandboxUsage,
  useSandboxUsageNavigation,
} from "@/stores/sandboxes/sandbox-usage-navigation";
import nativeStylesheet from "../../../../mobile/src/web/index.native.css?raw";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import "@/index.css";
import "@/components/layout/shell/mobile-shell-touch-targets.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * `?native=1` loads the installed app's rules for a dialog's width, the ones
 * in `clients/mobile/src/web/index.native.css` that apply to
 * `[data-slot="dialog-content"]`. That file loads only in the app's bundle, so
 * they are read from it here and adopted as an unlayered sheet, as the app
 * loads them. The page also gets two buttons: one opens the task's Usage
 * dialog, one an ordinary centred dialog.
 */
const NATIVE =
  new URLSearchParams(window.location.search).get("native") === "1";
if (NATIVE) {
  // A constructed sheet drops what it cannot use (the import, the theme and
  // the variants); the dialog rules stay.
  const whole = new CSSStyleSheet();
  whole.replaceSync(nativeStylesheet);
  const dialogRules = new CSSStyleSheet();
  for (const rule of Array.from(whole.cssRules)) {
    if (rule.cssText.includes("dialog-content")) {
      dialogRules.insertRule(rule.cssText, dialogRules.cssRules.length);
    }
  }
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, dialogRules];
}

const EPIC = "epic-fixture";
const TOKEN = "fixture-token";
const USER = createAuthenticatedUserFixture(undefined);
const ROWS = [
  sandboxSummaryFixture({
    id: "alpha",
    hostId: "host-alpha",
    displayName: "Alpha",
    state: "suspended",
  }),
  sandboxSummaryFixture({
    id: "beta",
    hostId: "host-beta",
    displayName: "Beta",
    state: "suspended",
  }),
];
const COSTS = ROWS.map((row) =>
  sandboxCostFixture({ sandboxId: row.id, frozen: false }),
);

class FixtureRunner extends MockRunnerHost {
  override runSandboxVerb(): Promise<SandboxLifecycleVerbFetchResult> {
    document.body.dataset.verbCalls = String(
      Number(document.body.dataset.verbCalls ?? "0") + 1,
    );
    return Promise.resolve({
      kind: "network-error",
      detail: "fixture offline",
    });
  }
  override readonly environmentTransport = createFakeEnvironmentCloudTransport({
    environments: () => [],
  });
  override listEnvironments(
    _token: string,
  ): Promise<EnvironmentDirectoryResult> {
    return Promise.resolve({ kind: "ok", list: { environments: [] } });
  }
  override validateAuthTokenIdentity(
    _token: string,
  ): Promise<AuthIdentityValidationResult> {
    return Promise.resolve({ kind: "valid", user: USER });
  }
  override listSandboxes(_token: string): Promise<SandboxListFetchResult> {
    return Promise.resolve({ kind: "ok", response: { sandboxes: ROWS } });
  }
  override getSandbox(_token: string, id: string): Promise<SandboxFetchResult> {
    const sandbox = ROWS.find((row) => row.id === id);
    return Promise.resolve(
      sandbox === undefined
        ? { kind: "unauthorized" }
        : { kind: "ok", sandbox },
    );
  }
  override getSandboxCosts(_token: string): Promise<SandboxCostsFetchResult> {
    return Promise.resolve({
      kind: "ok",
      costs: {
        sandboxes: COSTS,
        awakeBurnMillicreditsPerHour: 0,
        todayYoursMillicredits: 0,
        todayByEnvironment: [],
      },
    });
  }
  override getSandboxCost(
    _token: string,
    id: string,
  ): Promise<SandboxCostFetchResult> {
    const cost = COSTS.find((row) => row.sandboxId === id);
    return Promise.resolve(
      cost === undefined ? { kind: "unauthorized" } : { kind: "ok", cost },
    );
  }
}
const runner = new FixtureRunner({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});
const session = runner.tokenStore.signIn(
  { token: TOKEN, refreshToken: "fixture-refresh" },
  credentialsIdentityFromAuthenticatedUser(USER),
);
useAuthStore.getState().setSignedIn(
  {
    userId: USER.user.id,
    userName: "Fixture",
    email: "fixture@example.invalid",
  },
  { userId: USER.user.id, username: "Fixture" },
  [],
);
const epic = openStoreForTest({
  epicId: EPIC,
  userId: USER.user.id,
  factories: silentLaneFactories(),
  writeCommand: null,
});
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => "fixture-request",
    handlers: {},
  });
const router = createRouter({
  routeTree: createRootRoute(),
  history: createMemoryHistory(),
});
/**
 * `?usage=1` gives the task's Usage dialog a host that answers its summary, so
 * its overview has figures and its footer the export buttons, and adds the
 * open buttons `?native=1` has. `?charged=1` gives it a host that also reports
 * a charge for each sandbox, so its overview lists them.
 */
const USAGE = new URLSearchParams(window.location.search).get("usage") === "1";

const CHARGED =
  new URLSearchParams(window.location.search).get("charged") === "1";

const queryClient = createPageQueryClient();
const usageClient =
  USAGE || CHARGED
    ? createUsageHostClient(
        () =>
          usageSummaryResponse({
            servedBy: "cloud",
            hostBuckets: [hostBucket("usage-host", 2.5)],
          }),
        null,
        CHARGED
          ? (request) =>
              sandboxUsageAnswer(request, {
                window: { fromAtMs: 0, toAtMs: 1 },
                coverage: "complete",
                sandboxes: ROWS.map((row) => ({
                  sandboxId: row.id,
                  settledAmountMc: 1250,
                  awakeMinutes: 35,
                  suspendedMinutes: 8,
                  label: null,
                  lifetimeAwakeMinutes: 900,
                  days: [],
                })),
              })
          : null,
      ).client
    : null;

const taskHosts = {
  epicId: EPIC,
  view: {
    kind: "hosts" as const,
    hosts: ROWS.map((row) => ({
      hostId: row.hostId,
      label: row.displayName,
      principal: { kind: "user" as const, id: USER.user.id },
      reach: "same_principal" as const,
      sandboxEnd: null,
    })),
  },
};

// A failure's Details is drawn only while Settings can open.
setSystemTabModalApi(systemTabModalApiFixture(() => undefined));

export function Surface(): ReactNode {
  const detailsId = useSandboxPageRequestStore(
    (state) => state.request?.sandboxId ?? null,
  );
  const request = useSandboxUsageNavigation((state) => state.request);
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [plainOpen, setPlainOpen] = useState(false);
  return (
    <main
      className="mx-auto max-w-3xl space-y-3 p-6"
      data-details-sandbox={detailsId ?? ""}
    >
      {ROWS.map((row) => (
        <div
          key={row.id}
          className="rounded-md border"
          data-testid={`card-${row.id}`}
        >
          <LiveSandboxStatusRow
            summary={row}
            readOnly={false}
            className="p-3"
            testId={undefined}
          />
        </div>
      ))}
      {NATIVE || USAGE ? (
        <div className="flex gap-2">
          <button
            type="button"
            data-testid="open-usage"
            onClick={() => {
              setOverviewOpen(true);
            }}
          >
            Open usage
          </button>
          <button
            type="button"
            data-testid="open-plain"
            onClick={() => {
              setPlainOpen(true);
            }}
          >
            Open ordinary dialog
          </button>
        </div>
      ) : null}
      <Dialog open={plainOpen} onOpenChange={setPlainOpen}>
        <DialogContent data-testid="plain-dialog">
          <DialogTitle>An ordinary dialog</DialogTitle>
          <DialogDescription>
            Centred, with the width every dialog has.
          </DialogDescription>
        </DialogContent>
      </Dialog>
      <EpicUsageDialog
        epicId={EPIC}
        client={usageClient}
        open={overviewOpen || request !== null}
        onOpenChange={(open) => {
          setOverviewOpen(open);
          if (!open) clearSandboxUsage();
        }}
        chatTitles={null}
        selectedSandboxId={request?.sandboxId ?? null}
        onSandboxOverview={() => {
          setOverviewOpen(true);
          clearSandboxUsage();
        }}
      />
    </main>
  );
}
export function Fixture(): ReactNode {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let active = true;
    void session.then(() => {
      if (active) setReady(true);
    });
    return () => {
      active = false;
    };
  }, []);
  if (!ready) return null;
  return (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runner}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
          fallback={null}
        >
          <EpicSessionContext value={epic}>
            <SharedTaskHostsContext value={taskHosts}>
              <RouterContextProvider router={router}>
                <TooltipProvider>
                  <Surface />
                </TooltipProvider>
              </RouterContextProvider>
            </SharedTaskHostsContext>
          </EpicSessionContext>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}
const root = document.getElementById("root");
if (root === null) throw new Error("fixture root missing");
createRoot(root).render(<Fixture />);
