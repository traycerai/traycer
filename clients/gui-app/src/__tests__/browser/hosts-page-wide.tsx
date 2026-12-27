import { useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { LazyMotion, domAnimation } from "motion/react";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  SIDE_STRIP_DEFAULT_WIDTH_PX,
  SIDE_STRIP_MAX_WIDTH_CLASS,
} from "@/components/layout/tabs/side-strip/side-strip-tokens";
import { HostsListPane } from "@/components/settings/hosts/hosts-list";
import { HostKeyAlert } from "@/components/settings/hosts/host-key-alerts";
import { HostsPageLayout } from "@/components/settings/hosts/hosts-page-layout";
import {
  buildHostsListPresentation,
  type HostListRowItem,
} from "@/components/settings/hosts/hosts-page-model";
import type { HostOverviewTab } from "@/components/settings/panels/host-overview.definitions";
import { HostOverviewTabs } from "@/components/settings/panels/host-overview-tabs";
import {
  NO_HOST_OVERVIEW_TAB_BADGES,
  type HostOverviewTabBodies,
} from "@/components/settings/panels/host-overview-tab-state";
import { SettingsPanelForSection } from "@/components/settings/settings-modal-content";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { SettingsDensityContext } from "@/providers/settings-density-context";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { FIXTURE_LOCAL_HOST } from "./listed-tasks-seed";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * The Settings tab's Hosts page as wide as a window makes it: the side strip
 * at its default width, the Settings rail, and the production Hosts layout
 * (`HostsPageLayout`, inside `SettingsPanelShell`) with the real list pane and
 * host tabs. The detail's header and tab bodies are stand-ins; the page's data
 * hooks are not mounted.
 *
 * `?page=general` draws the real General page in the same chrome instead.
 * `?density=compact` gives the panel the modal's density.
 */

const params = new URLSearchParams(window.location.search);
const PAGE = params.get("page") === "general" ? "general" : "hosts";
const DENSITY = params.get("density") === "compact" ? "compact" : "relaxed";

const duplicateNames = params.get("duplicates") === "1";

const queryClient = createPageQueryClient();

const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: FIXTURE_LOCAL_HOST,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

let requestCounter = 0;
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `hosts-page-wide-${String(++requestCounter)}`,
    handlers: {},
  });

function computer(input: {
  readonly hostId: string;
  readonly name: string;
  readonly isLocal: boolean;
  readonly isStillLocal: boolean;
  readonly online: boolean;
}): HostListRowItem {
  const computerLabel = duplicateNames ? "This computer" : "This Mac";
  const localLabel = input.isLocal ? computerLabel : null;
  const update = duplicateNames && input.isLocal;
  return {
    hostId: input.hostId,
    name: input.name,
    shortId: input.hostId.slice(0, 4),
    isDuplicateName: duplicateNames && !input.isStillLocal,
    displayLabel: input.name,
    kind: "computer",
    isStillLocal: input.isStillLocal,
    localLabel,
    platformLabel: duplicateNames ? "Linux" : "macOS",
    dotTone: input.online ? "online" : "offline",
    isOnline: input.online,
    statusWord: duplicateNames ? localLabel : null,
    sandboxState: null,
    sandboxBucket: null,
    isAutomationSandbox: false,
    sandboxSummary: null,
    currentVersion: "2.0.0",
    desiredVersion: null,
    latestAvailableVersion: update ? "2.1.0" : null,
    updatesExternallyManaged: false,
    policyRoute: { kind: "registry" },
    canUpdate: update,
    isQueuedForUpdate: false,
    versionFacts: null,
    hasDifferences: false,
  };
}

const ENV_HOSTS: readonly HostListRowItem[] = [
  computer({
    hostId: "mac-1111",
    name: duplicateNames ? "Dev" : "Studio-MacBook-Pro.local",
    isLocal: true,
    isStillLocal: false,
    online: true,
  }),
  computer({
    hostId: "box-2222",
    name: duplicateNames ? "Dev" : "build-box",
    isLocal: false,
    isStillLocal: false,
    online: true,
  }),
];

const STILL_LOCAL_HOSTS: readonly HostListRowItem[] = [
  computer({
    hostId: "old-3333",
    name: "old-laptop",
    isLocal: false,
    isStillLocal: true,
    online: false,
  }),
];

const PRESENTATION = buildHostsListPresentation({
  envName: "Personal",
  envHosts: ENV_HOSTS,
  stillLocalHosts: STILL_LOCAL_HOSTS,
  query: "",
  differs: false,
  hostFilter: null,
  hostFilterLabel: null,
  stickHostId: null,
  summaryByHostId: new Map(),
  listSegment: "computers",
  suspendedExpanded: false,
  offlineShown: 0,
  localOfflineShown: false,
});

function textBody(tab: HostOverviewTab, lines: readonly string[]): ReactNode {
  return (
    <div
      data-testid={`fixture-tab-body-${tab}`}
      className="flex flex-col gap-3 rounded-lg border border-border/60 p-4 text-ui-sm text-muted-foreground"
    >
      {lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
    </div>
  );
}

const BODIES: HostOverviewTabBodies = {
  overview: textBody("overview", [
    "Keeps running after you quit Traycer, so agents on this computer carry on.",
    "Version 2.0.0, installed from the Traycer release channel.",
  ]),
  running: textBody("running", ["Running"]),
  updates: textBody("updates", ["Updates"]),
  providers: textBody("providers", ["Providers"]),
  variables: textBody("variables", ["Variables & shell"]),
  ports: textBody("ports", ["Ports"]),
  simulators: textBody("simulators", ["Simulators"]),
  data: textBody("data", ["Data"]),
  diagnostics: textBody("diagnostics", ["Diagnostics"]),
};

export function DetailPane(): ReactNode {
  const isMobile = useIsMobileViewport();
  const [tab, setTab] = useState<HostOverviewTab>("ports");
  return (
    <div
      data-testid="fixture-host-detail"
      className="flex min-h-0 min-w-0 flex-col gap-4 rounded-xl border border-border/60 bg-card/40 p-6"
    >
      <div className="flex flex-col gap-1">
        <span className="text-title-sm font-semibold text-foreground">
          Studio-MacBook-Pro.local
        </span>
        <span className="text-ui-sm text-muted-foreground">
          Online · macOS · arm64 · v2.0.0 · 5 agents · keeps running after quit
        </span>
      </div>
      <HostOverviewTabs
        tab={tab}
        onSelectTab={setTab}
        isMobile={isMobile}
        badges={NO_HOST_OVERVIEW_TAB_BADGES}
        bodies={BODIES}
      />
    </div>
  );
}

export function HostsContent(): ReactNode {
  const isMobile = useIsMobileViewport();
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  return (
    <HostsPageLayout
      showListPane
      isLocalPick={false}
      isMobile={isMobile}
      mobileDetailOpen={mobileDetailOpen}
      unresolved={false}
      title="Hosts"
      notices={
        params.has("blocked") ? (
          <HostKeyAlert
            host={{
              hostId: "linux-vm",
              displayName: "Linux VM",
              canVerify: true,
              staging: true,
            }}
            verify={() => Promise.resolve(false)}
          />
        ) : null
      }
      description="in Personal · Studio-MacBook-Pro.local, build-box and 1 offline"
      headerAction={undefined}
      mobileListNotice={null}
      listPane={
        <HostsListPane
          presentation={PRESENTATION}
          selectedHostId="mac-1111"
          query=""
          differs={false}
          listSegment="computers"
          reveal={null}
          onQueryChange={() => undefined}
          onToggleDiffers={() => undefined}
          onClearHostFilter={() => undefined}
          onSelectListSegment={() => undefined}
          onSelectHost={() => setMobileDetailOpen(true)}
          onExpandSuspended={() => undefined}
          onShowMoreOffline={() => undefined}
          onShowLocalOffline={() => undefined}
          onFoldGroup={() => undefined}
          onOpenRemoveOffline={() => undefined}
        />
      }
      detailPane={<DetailPane />}
      onCloseMobileDetail={() => setMobileDetailOpen(false)}
    />
  );
}

export function Fixture(): ReactNode {
  const isMobile = useIsMobileViewport();
  return (
    <div className="flex h-dvh w-full min-w-0 bg-background text-foreground">
      {isMobile ? null : (
        <div
          data-testid="fixture-side-strip"
          className={`relative flex h-full min-h-0 shrink-0 flex-col border-r border-border/60 bg-canvas ${SIDE_STRIP_MAX_WIDTH_CLASS}`}
          style={{ width: SIDE_STRIP_DEFAULT_WIDTH_PX }}
        />
      )}
      <div className="flex min-h-0 min-w-0 flex-1 bg-background text-foreground">
        {isMobile ? null : (
          <aside
            data-testid="fixture-settings-rail"
            className="flex w-[clamp(13rem,20vw,17rem)] shrink-0 flex-col border-r border-border/60"
          />
        )}
        <div
          data-settings-panel-pane
          className="min-h-0 min-w-0 flex-1 overflow-y-auto"
        >
          <SettingsDensityContext.Provider value={DENSITY}>
            {PAGE === "general" ? (
              <SettingsPanelForSection section="general" />
            ) : (
              <HostsContent />
            )}
          </SettingsDensityContext.Provider>
        </div>
      </div>
    </div>
  );
}

useSettingsStore.getState().setTheme("dark");

const container = document.querySelector("#root");
if (container === null) throw new Error("fixture root missing");
createRoot(container).render(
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
        <LazyMotion features={domAnimation}>
          <TooltipProvider>
            <Fixture />
          </TooltipProvider>
        </LazyMotion>
      </HostRuntimeProvider>
    </RunnerHostProvider>
  </QueryClientProvider>,
);
