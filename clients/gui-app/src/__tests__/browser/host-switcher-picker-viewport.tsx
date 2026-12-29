import { useState, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { HostSwitcher } from "@/components/settings/host-scope/host-switcher";
import { NO_HOST_OPTION_REFUSALS } from "@/components/settings/host-scope/host-option-model";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { TooltipProvider } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import {
  buildHostScopeOptions,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import "@/lib/theme-applier";
import "@/index.css";

const HOSTS: readonly HostScopeOption[] = Array.from(
  { length: 32 },
  (_, index) => {
    const id = `picker-host-${String(index + 1).padStart(2, "0")}`;
    return hostScopeOptionFixture({
      hostId: id,
      name:
        `Remote computer ${String(index + 1).padStart(2, "0")} · ` +
        "regional build and test worker with a deliberately long identifying label ".repeat(
          2,
        ),
      isLocalMachine: false,
      isActive: index === 0,
    });
  },
);

const DEMO_HOSTS: readonly HostScopeOption[] = [
  hostScopeOptionFixture({
    hostId: "compact-pro",
    name: "Pro",
    isLocalMachine: true,
    isActive: false,
  }),
  hostScopeOptionFixture({
    hostId: "compact-air",
    name: "Air",
    isLocalMachine: false,
    isActive: false,
  }),
  hostScopeOptionFixture({
    hostId: "compact-sandbox",
    name: "Preview sandbox",
    isLocalMachine: false,
    isActive: false,
    kind: "sandbox",
    sandbox: {
      state: "suspended",
      registryState: "suspended",
      frozen: false,
      summary: sandboxSummaryFixture({
        id: "compact-sandbox-summary",
        hostId: "compact-sandbox",
        kind: "agent",
        displayName: "Preview sandbox",
        state: "suspended",
        frozen: false,
        priceMcPerHour: { awakeMc: 120, suspendedMc: 4, stoppedMc: 2 },
      }),
      teamOwned: false,
      ownerKind: "user",
    },
  }),
  hostScopeOptionFixture({
    hostId: "compact-offline",
    name: "Build Mac",
    isLocalMachine: false,
    isActive: false,
    connectable: false,
    health: {
      state: "offline",
      label: "Offline",
      detail: null,
      tone: "idle",
    },
  }),
  hostScopeOptionFixture({
    hostId: "compact-long",
    name: "Remote workstation · East region · Preview environment",
    isLocalMachine: false,
    isActive: false,
  }),
];

/** A Settings-sized account: enough sandboxes, agent ones among them, to show every filter. */
const MANY_HOSTS: readonly HostScopeOption[] = [
  DEMO_HOSTS[1],
  DEMO_HOSTS[0],
  DEMO_HOSTS[3],
  ...Array.from({ length: 277 }, (_, index) => {
    const id = `many-sandbox-${String(index)}`;
    const state = index % 3 === 0 ? "awake" : "suspended";
    return hostScopeOptionFixture({
      hostId: id,
      name: `a2-${String(index)} pending-stop hooks`,
      isLocalMachine: false,
      isActive: false,
      kind: "sandbox",
      sandbox: {
        state,
        registryState: state,
        frozen: false,
        summary: sandboxSummaryFixture({
          id: `${id}-summary`,
          hostId: id,
          kind: "agent",
          burst: index % 2 === 0,
          displayName: `a2-${String(index)} pending-stop hooks`,
          state,
          frozen: false,
          priceMcPerHour: { awakeMc: 120, suspendedMc: 4, stoppedMc: 2 },
        }),
        teamOwned: false,
        ownerKind: "user",
      },
    });
  }),
];

function oldComputers(): readonly HostScopeOption[] {
  const registry = (["connectable", "offline"] as const).map(
    (connectivity): HostListItem => ({
      hostId: connectivity,
      displayName: connectivity === "connectable" ? "Linux" : "Build Mac",
      platform: connectivity === "connectable" ? "linux-x64" : "darwin-arm64",
      kind: "personal",
      publicKey: "pk",
      createdAt: "2026-01-01T00:00:00Z",
      updatePolicy: "manual",
      status: {
        connectivity,
        viewerReachability: "unknown",
        clientCloud: "ok",
        updateState: "current",
        appVersion: "1.5.5-staging.345.gecc5e7f",
        lastSeenAt: "2026-01-01T00:00:00Z",
      },
    }),
  );
  return buildHostScopeOptions({
    registry,
    directory: registry.map((item) =>
      hostListItemToDirectoryEntry(item, "wss://relay.example.test/attach"),
    ),
    leases: [],
    authorityAttached: true,
    localHostId: null,
    activeHostId: null,
    localService: undefined,
    localPlatform: null,
    hasLiveSession: () => false,
    localHostSettingUp: false,
    localHostTerminalRunNote: null,
    sandboxes: null,
    sandboxListFailed: false,
    nowMs: Date.now(),
  });
}

/** A real HostSwitcher with enough long rows to force a bounded, scrollable menu. */
export function Fixture(): ReactElement {
  const params = new URLSearchParams(window.location.search);
  const demo = params.has("demo");
  const rightAligned = params.has("right");
  const many = params.has("many");
  let hosts = demo ? DEMO_HOSTS : HOSTS;
  if (many) hosts = MANY_HOSTS;
  if (params.has("old")) hosts = [DEMO_HOSTS[0], ...oldComputers()];
  const [selected, setSelected] = useState<HostScopeOption>(hosts[0]);
  const [lastAction, setLastAction] = useState("none");

  return (
    <TooltipProvider delayDuration={0}>
      <main className="p-3">
        <div
          data-testid="host-switcher-picker-stage"
          className={cn(
            "w-full",
            many ? "max-w-60" : "max-w-sm",
            rightAligned && "ms-auto",
          )}
        >
          <HostSwitcher
            refusalByHostId={NO_HOST_OPTION_REFUSALS}
            inertExceptHostId={null}
            hosts={hosts}
            selected={selected}
            onSelect={(hostId) => {
              const next = hosts.find((host) => host.hostId === hostId);
              if (next !== undefined) setSelected(next);
              setLastAction(`selected:${hostId}`);
            }}
            action={{
              kind: many ? "add-host" : "manage-hosts",
              onSelect: () => setLastAction("manage-hosts"),
            }}
            surface={many ? "rail" : "field"}
            intent={demo ? "bind" : "view"}
            consequence={
              many ? { heading: "Hosts in Personal", hint: "" } : null
            }
            disabled={false}
            isLoading={false}
            listsFailed={false}
            accountHasHost={false}
            onRetryLists={() => undefined}
            updateViewForHost={null}
            environmentLabelForHost={null}
            composer={null}
          />
        </div>
        <output
          data-testid="host-switcher-picker-last-action"
          className={demo ? "sr-only" : undefined}
        >
          {lastAction}
        </output>
      </main>
    </TooltipProvider>
  );
}

const root = document.querySelector("#root");
if (root === null) throw new Error("host switcher picker fixture root missing");
createRoot(root).render(<Fixture />);
