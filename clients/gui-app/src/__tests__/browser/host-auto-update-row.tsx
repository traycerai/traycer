import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LazyMotion, domAnimation } from "motion/react";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  SIDE_STRIP_DEFAULT_WIDTH_PX,
  SIDE_STRIP_MAX_WIDTH_CLASS,
} from "@/components/layout/tabs/side-strip/side-strip-tokens";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { HostIdentityCard } from "@/components/settings/host-scope/host-identity-card";
import { useHostRegistryUpdateMutation } from "@/components/settings/host-scope/use-host-registry-update-mutation";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import { HostsPageLayout } from "@/components/settings/hosts/hosts-page-layout";
import type { HostRowVersionFacts } from "@/components/settings/hosts/hosts-page-model";
import { HostOverviewMainTab } from "@/components/settings/hosts/tabs/host-overview-main-tab";
import { HostOverviewTabs } from "@/components/settings/panels/host-overview-tabs";
import {
  NO_HOST_OVERVIEW_TAB_BADGES,
  type HostOverviewTabBodies,
} from "@/components/settings/panels/host-overview-tab-state";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { cn } from "@/lib/utils";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { FIXTURE_LOCAL_HOST } from "./listed-tasks-seed";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * The Overview's "Update automatically" row at the width the Hosts page gives
 * it: the production page layout, host card, tabs and Overview body, with the
 * side strip, the Settings rail and the Hosts list as empty columns.
 *
 * `?state=` picks the badge: `current` (the version alone), `pending` (with
 * the "Update pending" tag), `line` (with a version line), and `registry`
 * (no page facts, so only the tag). `?list=none` is the page of an environment
 * with one host, which has no Hosts list beside the card.
 */

const HOST_ID = "fixture-host";
const HOST_NAME = "dev-machine";
const VERSION = "2.0.0-staging.565.g6cc2fb0";

const params = new URLSearchParams(window.location.search);
const STATE = params.get("state");
const HAS_LIST = params.get("list") !== "none";

function pageFacts(): HostRowVersionFacts | null {
  if (STATE === "registry") return null;
  return {
    currentVersion: VERSION,
    line: STATE === "line" ? "Up to date" : null,
    autoUpdate: true,
    updateAsked: STATE === "pending",
  };
}

const ITEM: HostListItem = {
  hostId: HOST_ID,
  displayName: HOST_NAME,
  platform: "linux-x64",
  kind: "personal",
  publicKey: "pk",
  createdAt: "2026-03-03T12:00:00Z",
  updatePolicy: "auto",
  status: {
    connectivity: "connectable",
    viewerReachability: "ok",
    clientCloud: "ok",
    updateState: "pending",
    appVersion: VERSION,
    lastSeenAt: "2026-11-08T00:00:00Z",
  },
};

const HOST = hostScopeOptionFixture({
  hostId: HOST_ID,
  name: HOST_NAME,
  isLocalMachine: false,
  platform: "linux-x64",
});

const SCOPE: HostScope = {
  hosts: [HOST],
  readHostAtDispatch: () => HOST,
  host: HOST,
  hostId: HOST_ID,
  hostLabel: HOST_NAME,
  vanishedHostId: null,
  vanishedSelection: null,
  returnToActive: () => undefined,
  readOnly: false,
  activeHostId: null,
  activeHost: null,
  isViewingActive: false,
  status: "ready",
  client: null,
  setHostId: () => undefined,
  isLoading: false,
  listsFailed: false,
  retryLists: () => undefined,
  accountHasRegisteredHost: true,
  retryEntryStatus: null,
  nowMs: Date.parse("2026-11-08T00:00:00Z"),
};

export function OverviewBody(): ReactNode {
  const mutation = useHostRegistryUpdateMutation(HOST_ID);
  return (
    <HostOverviewMainTab
      duplicateNameCount={1}
      scope={SCOPE}
      hostId={HOST_ID}
      hostName={HOST_NAME}
      hostHealthState="online"
      usable={false}
      connecting={false}
      shownFromRow
      hasPageContext={false}
      canEdit
      environmentId="env-personal"
      environmentName="Personal"
      isTeamEnvironment={false}
      isLocalSettingsHost={false}
      retryInventory={null}
      answerCard={null}
      updateRow={null}
      autoUpdate={{
        item: ITEM,
        mutation,
        writable: true,
        facts: pageFacts(),
      }}
      versions={null}
      inFlight={false}
      versionFallback={null}
      sandbox={null}
      inventoryBinding={null}
      about={null}
      installInfoDegrade={null}
      record={null}
      recordLoading={false}
      recordReadFailed={false}
      service={null}
      showPackageManagerHint={false}
    />
  );
}

function bodies(): HostOverviewTabBodies {
  return {
    overview: <OverviewBody />,
    providers: <div />,
    variables: <div />,
    worktrees: <div />,
    ports: <div />,
    simulators: <div />,
    data: <div />,
    diagnostics: <div />,
  };
}

export function Fixture(): ReactNode {
  const isMobile = useIsMobileViewport();
  return (
    <div className="flex h-safe-dvh w-full min-w-0 bg-background text-foreground">
      {isMobile ? null : (
        <>
          <div
            className={cn(
              "shrink-0 border-r border-border/60",
              SIDE_STRIP_MAX_WIDTH_CLASS,
            )}
            style={{ width: SIDE_STRIP_DEFAULT_WIDTH_PX }}
          />
          <aside className="w-[clamp(13rem,20vw,17rem)] shrink-0 border-r border-border/60" />
        </>
      )}
      <div
        data-settings-panel-pane
        className="min-h-0 min-w-0 flex-1 overflow-y-auto"
      >
        <HostsPageLayout
          showListPane={HAS_LIST}
          isLocalPick={false}
          isMobile={isMobile}
          mobileDetailOpen
          unresolved={false}
          title="Hosts"
          description="in Personal"
          headerAction={undefined}
          mobileListNotice={null}
          listPane={<div />}
          detailPane={
            <HostIdentityCard
              host={HOST}
              displayName={HOST_NAME}
              version={VERSION}
              nameAction={null}
              nameInput={null}
              busy={false}
              busySessionCount={0}
              busyBreakdown={null}
              actions={null}
              healthAction={null}
              lifecycleLine={null}
            >
              <HostOverviewTabs
                tab="overview"
                onSelectTab={() => undefined}
                isMobile={isMobile}
                badges={NO_HOST_OVERVIEW_TAB_BADGES}
                bodies={bodies()}
              />
            </HostIdentityCard>
          }
          onCloseMobileDetail={() => undefined}
        />
      </div>
    </div>
  );
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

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
    requestId: () => `host-auto-update-row-${String(++requestCounter)}`,
    handlers: {},
  });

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
