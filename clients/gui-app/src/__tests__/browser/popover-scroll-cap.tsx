import type { ReactNode } from "react";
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
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import type {
  ProviderCliState,
  ProviderPackVersion,
} from "@traycer/protocol/host/provider-schemas";
import type { OwnerResourceSnapshotWireV15 } from "@traycer/protocol/host/resources/subscribe";
import { PromotableModalFrame } from "@/components/layout/dialogs/promotable-modal-frame";
import { ResourceMonitorPopover } from "@/components/resources/resource-monitor-popover";
import { ProviderCliCandidatesSection } from "@/components/settings/panels/provider-cli-candidates-section";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createResourcesStore } from "@/stores/resources/resources-store";
import { resourcesRegistry } from "@/stores/resources/resources-registry";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

const SURFACE =
  new URLSearchParams(window.location.search).get("surface") === "version-menu"
    ? "version-menu"
    : "resources";
const NO_MEMORY_SHARE =
  new URLSearchParams(window.location.search).get("noMemoryShare") === "1";

const FIXTURE_HOST: LocalHostSnapshot = {
  hostId: "fixture-host-local",
  websocketUrl: "ws://127.0.0.1:9/local",
  version: "2.0.0",
  pid: 1,
  systemHostName: "workstation.local",
  displayName: "Workstation",
  availability: "available",
};

const RESOURCE_OWNER_COUNT = 16;
const VERSION_ROW_COUNT = 12;

recordNegotiatedHostManifest(FIXTURE_HOST.hostId, {
  "providers.installPackVersion": { major: 1, minor: 0 },
  "providers.removePackVersion": { major: 1, minor: 0 },
  "providers.usePackVersion": { major: 1, minor: 0 },
  "providers.setPackPolicy": { major: 1, minor: 0 },
  "providers.refreshPackDiscovery": { major: 1, minor: 0 },
});

function buildResourceOwners(): readonly OwnerResourceSnapshotWireV15[] {
  const sampledAt = Date.now();
  return Array.from({ length: RESOURCE_OWNER_COUNT }, (_unused, index) => {
    const number = index + 1;
    const pid = 1000 + number;
    const label = `worker-${String(number).padStart(2, "0")}`;
    return {
      owner: {
        kind: "terminal",
        hostId: FIXTURE_HOST.hostId,
        epicId: `epic-${String(number).padStart(2, "0")}`,
        ownerId: `term-${String(number).padStart(2, "0")}`,
      },
      sampledAt,
      rootPids: [pid],
      harnessId: null,
      managedCommand: null,
      activeProcessName: label,
      processCount: 1,
      cpuPercent: 1,
      rssBytes: (20 + number) * 1024 * 1024,
      pssBytes: null,
      privateBytes: null,
      processes: [
        {
          pid,
          parentPid: null,
          rootPid: pid,
          name: label,
          command: `node ${label}.js`,
          cpuPercent: 1,
          rssBytes: (20 + number) * 1024 * 1024,
          pssBytes: null,
          privateBytes: null,
          descriptor: null,
        },
      ],
    };
  });
}

if (SURFACE === "resources") {
  const sampledAt = Date.now();
  const owners = buildResourceOwners();
  resourcesRegistry.acquireGlobal("fixture", FIXTURE_HOST.hostId, () =>
    createResourcesStore({
      scope: { kind: "global" },
      streamClientFactory: (_scope, callbacks) => {
        queueMicrotask(() => {
          callbacks.onScopeSupport("supported");
          callbacks.onSnapshot({
            epicId: "__global__",
            sampledAt,
            app: {
              sampledAt,
              hostTotalMemoryBytes: NO_MEMORY_SHARE ? 0 : 32 * 1024 ** 3,
              hostCpuCount: 16,
              process: {
                pid: 10,
                parentPid: null,
                rootPid: 10,
                name: "traycer-host",
                command: "traycer-host",
                cpuPercent: 2,
                rssBytes: 400 * 1024 ** 2,
                pssBytes: null,
                privateBytes: null,
                descriptor: null,
              },
              processCount: 1,
              cpuPercent: 2,
              rssBytes: 400 * 1024 ** 2,
              pssBytes: null,
              privateBytes: null,
            },
            owners,
            epic: null,
            epics: [],
            hostTree: {
              sampledAt,
              processCount: RESOURCE_OWNER_COUNT + 1,
              cpuPercent: 18,
              rssBytes: 2 * 1024 ** 3,
              pssBytes: null,
              privateBytes: null,
            },
            other: null,
            restricted: null,
          });
        });
        return { close: () => undefined, setDemand: () => undefined };
      },
    }),
  );
}

function buildVersionRows(): readonly ProviderPackVersion[] {
  return Array.from({ length: VERSION_ROW_COUNT }, (_unused, index) => {
    const minor = VERSION_ROW_COUNT - index;
    const version = `2.${String(minor)}.0`;
    return {
      version,
      sizeBytes: 32 * 1024 * 1024,
      certification: "eligible",
      recommended: index === 0,
      current: index === 1,
      installState: index < 4 ? { status: "installed" } : { status: "absent" },
    };
  });
}

const VERSION_ROWS = buildVersionRows();

const OPENCODE_STATE: ProviderCliState = {
  providerId: "opencode",
  enabled: true,
  disabledBy: null,
  nativeCapabilities: {
    supportedTabs: ["general"],
    mcp: null,
    plugins: null,
    skills: null,
    modelProviders: null,
  },
  selected: { kind: "bundled" },
  candidates: [
    {
      kind: "bundled",
      path: "/home/user/.traycer/packs/opencode/2.11.0/opencode",
      version: "2.11.0",
      available: true,
      versionPending: false,
    },
  ],
  auth: {
    status: "authenticated",
    badgeText: null,
    label: null,
    detail: null,
  },
  authPending: false,
  checkedAt: null,
  apiKey: { supported: false, configured: false, source: null },
  terminalAgentArgs: "",
  envOverrides: [],
  loginCapability: null,
  availabilityPending: false,
  profiles: [],
  packId: "opencode",
  managedVersions: {
    autoDownload: true,
    pinnedVersion: "2.11.0",
    updateAvailable: { version: "2.12.0" },
    sharedWithProviders: ["traycer", "openrouter"],
    totalSizeBytes: 128 * 1024 * 1024,
    available: [...VERSION_ROWS],
  },
};

const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: FIXTURE_HOST,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

let requestCounter = 0;
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `popover-scroll-cap-${String(++requestCounter)}`,
    handlers: {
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
    },
  });

const queryClient = createPageQueryClient();

function ResourcesSurface(): ReactNode {
  return (
    <div className="flex min-h-safe-dvh flex-col bg-canvas text-canvas-foreground">
      <header className="flex h-10 shrink-0 items-center justify-end border-b border-border/60 px-3">
        <ResourceMonitorPopover
          trigger="header-button"
          form="glyph"
          claimsOpenAction={false}
        />
      </header>
    </div>
  );
}

function VersionMenuSurface(): ReactNode {
  return (
    <div className="min-h-safe-dvh bg-canvas text-canvas-foreground">
      <DialogPrimitive.Root open modal>
        <PromotableModalFrame
          icon={null}
          title="Settings"
          contentClassName="h-[80vh] w-[80vw] max-w-[min(95vw,80rem)]"
          dataAttributes={{}}
          headerActions={null}
          promote={null}
          closeTestId="fixture-settings-close"
          onClose={() => undefined}
          onEscapeKeyDown={() => undefined}
          focusOnOpen={false}
        >
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
            <div className="h-[34vh]" />
            <ProviderCliCandidatesSection
              state={OPENCODE_STATE}
              providers={[OPENCODE_STATE]}
              hostId={FIXTURE_HOST.hostId}
            />
          </div>
        </PromotableModalFrame>
      </DialogPrimitive.Root>
    </div>
  );
}

export function PopoverScrollCapFixture(): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
          fallback={<div data-fixture-runtime-fallback />}
        >
          <TooltipProvider delayDuration={0}>
            {SURFACE === "version-menu" ? (
              <VersionMenuSurface />
            ) : (
              <ResourcesSurface />
            )}
          </TooltipProvider>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}

function buildRouter() {
  const rootRoute = createRootRoute({ component: PopoverScrollCapFixture });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

const container = document.getElementById("root");
if (container === null) {
  throw new Error("popover-scroll-cap fixture root missing");
}
createRoot(container).render(<RouterProvider router={buildRouter()} />);
