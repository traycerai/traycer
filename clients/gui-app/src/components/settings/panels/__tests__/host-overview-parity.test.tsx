// The Overview re-provides a scoped STREAM binding beside its unary one (for
// the Data & migration group), and the real hook reads `useAuthService` -
// which this suite deliberately does not stand up. `null` keeps the panel on
// the ambient stream, the arrangement every assertion below already assumed.
vi.mock("@/components/settings/host-scope/use-scoped-stream-binding", () => ({
  useScopedStreamBinding: () => null,
}));

// The Overview's whole premise: local and remote render from the SAME
// components reading the SAME RPCs. Mocked at the scope/binding boundary the
// same way `shell-settings-panel.test.tsx` does — these suites render the
// panel bare, without the host runtime and query providers the real
// `useHostScope` needs.
const scopeOverrides = vi.hoisted((): { current: Record<string, unknown> } => ({
  current: {},
}));
vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    WINDOW_HOST_SELECTION: {
      scopedHostId: null,
      setScopedHostId: () => undefined,
      defaultsToFirstHost: false,
    },
    useHostScope: () => hostScopeFixture(scopeOverrides.current),
    // The Overview's upgrade card counts the window's computers through the
    // scope for the window's own selection.
    useHostScopeFor: () => hostScopeFixture(scopeOverrides.current),
  };
});

const hostBindingMock = vi.hoisted(
  (): {
    current: {
      readonly hostClient: unknown;
      readonly directory: OverviewHostDirectory;
    } | null;
  } => ({
    current: null,
  }),
);
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return { ...actual, useHostBinding: () => hostBindingMock.current };
});

import { cleanup, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { HostSettingsPanel } from "@/components/settings/panels/host-settings-panel";
import { HOST_OVERVIEW_TABS } from "@/components/settings/panels/host-overview.definitions";
import {
  buildOverviewHostFixture,
  openHostHeaderMenu,
  overviewHostDirectoryFixture,
  selectHostOverviewTab,
  type OverviewHostDirectory,
} from "@/components/settings/panels/__tests__/host-overview-test-support";

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  scopeOverrides.current = {};
  hostBindingMock.current = null;
});

// Both hosts need account records to include registry-backed controls.
// Keep the real host ID here and normalize keyed test IDs in the snapshot.
function registryItemFor(hostId: string): HostListItem {
  return {
    hostId,
    displayName: "Studio Mac",
    platform: "darwin-arm64",
    kind: "personal",
    publicKey: "pk",
    createdAt: "2026-01-01T00:00:00Z",
    updatePolicy: "manual",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.4.2",
      lastSeenAt: "2026-01-01T00:00:00Z",
    },
  };
}

interface OverviewSemanticSnapshot {
  /** Sorted test IDs compare the panel's rows and controls. */
  readonly testIds: readonly string[];
  /** The accessible name of every rendered `button`, sorted. */
  readonly buttonNames: readonly string[];
  /** Every section/group heading's text, sorted. */
  readonly headingTexts: readonly string[];
  readonly displayedName: string;
  /** Compare the label text so swapped labels fail too. */
  readonly kindLabel: string | null;
  readonly recoveryConsolePresent: boolean;
  /** The header menu's items, without the removal one. */
  readonly menuItems: readonly string[];
  /** Check separately so parity cannot hide a missing removal action. */
  readonly removalItem: string | null;
  /** Controls can match even when the explanatory prose differs. */
  readonly bodyTextWithoutLocalOnlyDifferences: string;
}

// A stale scope name catches fallback to that name from the identity RPC.
// Share it across hosts because the panel description uses it legitimately.
// Masking the name would also hide differences in the rest of the prose.
const SHARED_ROW_NAME = "stale-registry-label";

// Assert each exception separately so none can disappear unnoticed.
const LOCAL_ONLY_SNAPSHOT_DIFFERENCES = [
  // The kind label reads "Computer" on one and "Host" on the other. One
  // label, one slot, one word different — asserted verbatim below.
  "kindLabel",
  // Two verbs on two planes: "Remove Traycer" uninstalls components from THIS
  // computer over the CLI bridge, "Remove from account" ends registry
  // membership and touches nothing on the machine. Asserted below per variant.
  "removalItem",
] as const satisfies readonly (keyof OverviewSemanticSnapshot)[];

type SnapshotWithoutLocalOnlyDifferences = Omit<
  OverviewSemanticSnapshot,
  (typeof LOCAL_ONLY_SNAPSHOT_DIFFERENCES)[number]
>;

function omitLocalOnlyDifferences(
  snapshot: OverviewSemanticSnapshot,
): SnapshotWithoutLocalOnlyDifferences {
  const excluded: readonly string[] = LOCAL_ONLY_SNAPSHOT_DIFFERENCES;
  const kept = Object.entries(snapshot).filter(
    ([key]) => !excluded.includes(key),
  );
  return Object.fromEntries(kept) as SnapshotWithoutLocalOnlyDifferences;
}

// Compare host-keyed controls without hiding differences in the rest of the ID.
function normalizeTestId(testId: string, hostId: string): string {
  return testId.split(hostId).join("<HOST_ID>");
}

function accessibleButtonName(button: Element): string {
  const ariaLabel = button.getAttribute("aria-label");
  if (ariaLabel !== null && ariaLabel.length > 0) return ariaLabel;
  return button.textContent.replace(/\s+/g, " ").trim();
}

async function renderOverviewSnapshot(options: {
  readonly hostId: string;
  readonly isLocalMachine: boolean;
  readonly effectiveName: string;
  readonly rowName: string;
  /** Different from the scope row's `version` (which defaults to `1.4.2`) so
   *  a surface that ever fell back to the row's stale version instead of the
   *  RPC's current one would visibly show the wrong number. */
  readonly hostVersion: string;
}): Promise<OverviewSemanticSnapshot> {
  const fixture = buildOverviewHostFixture({
    hostId: options.hostId,
    isLocalMachine: options.isLocalMachine,
    effectiveName: options.effectiveName,
    hostVersion: options.hostVersion,
  });

  scopeOverrides.current = {
    host: hostScopeOptionFixture({
      hostId: options.hostId,
      isLocalMachine: options.isLocalMachine,
      kind: options.isLocalMachine ? "personal" : null,
      connectable: true,
      name: options.rowName,
      item: registryItemFor(options.hostId),
      entry: options.isLocalMachine
        ? null
        : {
            hostId: options.hostId,
            label: options.hostId,
            kind: "remote",
            websocketUrl: "wss://relay.traycer.ai/rpc/abc123",
            // The scope row's own version: at or above what this app reads,
            // or the Diagnostics tab draws the update notice
            // for it, which the local computer's row never gets.
            version: MINIMUM_HOST_VERSION,
            transportDialability: "dialable",
          },
    }),
    hostId: options.hostId,
    status: "ready",
    client: fixture.client,
  };
  hostBindingMock.current = {
    hostClient: fixture.client,
    directory: overviewHostDirectoryFixture(),
  };

  const runnerHost: IRunnerHost = new MockRunnerHost({
    signInUrl: "https://example.invalid/signin",
    authnBaseUrl: "https://example.invalid",
    localHost: options.isLocalMachine
      ? {
          hostId: options.hostId,
          availability: "available" as const,
          websocketUrl: "ws://127.0.0.1:8765",
          version: "1.5.0",
          pid: 4821,
          systemHostName: options.hostId,
          displayName: options.hostId,
        }
      : null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostSettingsPanel />
      </RunnerHostProvider>
    </QueryClientProvider>,
  );

  const displayedName = (await screen.findByText(options.effectiveName))
    .textContent;

  // Only visited panes stay mounted. Visit every available tab before
  // comparing the whole container.
  for (const tab of HOST_OVERVIEW_TABS) {
    if (screen.queryByTestId(`host-overview-tab-${tab}`) === null) {
      continue;
    }
    await selectHostOverviewTab(tab);
  }

  const testIds = Array.from(view.container.querySelectorAll("[data-testid]"))
    .map((node) =>
      normalizeTestId(node.getAttribute("data-testid") ?? "", options.hostId),
    )
    .sort();

  // Portals sit outside the panel. Check dialog copy in the owning suites
  // and read the header menu separately below.
  const bodyRoot = view.container.cloneNode(true);
  if (!(bodyRoot instanceof HTMLElement)) {
    throw new Error("expected an element clone for the body-text comparison");
  }
  for (const node of localOnlyNodes(bodyRoot)) node.remove();
  const bodyTextWithoutLocalOnlyDifferences = bodyRoot.textContent
    // The Host ID row displays each fixture's ID. Keep SHARED_ROW_NAME intact.
    .split(options.hostId)
    .join("<HOST_ID>")
    .replace(/\s+/gu, " ")
    .trim();

  const buttonNames = within(view.container)
    .getAllByRole("button")
    .map(accessibleButtonName)
    .sort();

  const headingTexts = within(view.container)
    .getAllByRole("heading")
    .map((heading) => heading.textContent.trim())
    .sort();

  const recoveryConsolePresent =
    screen.queryByTestId("settings-host-identity") !== null;
  const kindLabel = readKindLabel(view.container);

  // Last: an open menu hides the page behind it from the queries above.
  const items = within(await openHostHeaderMenu())
    .getAllByRole("menuitem")
    .map((item) => item.getAttribute("data-testid") ?? "");
  const isRemoval = (id: string): boolean => id.startsWith("settings-remove-");

  return {
    testIds,
    menuItems: items.filter((id) => !isRemoval(id)),
    removalItem: items.find(isRemoval) ?? null,
    buttonNames,
    headingTexts,
    displayedName,
    kindLabel,
    recoveryConsolePresent,
    bodyTextWithoutLocalOnlyDifferences,
  };
}

describe("<HostSettingsPanel /> Overview local/remote parity", () => {
  it("renders the identical Overview surface for a local and a remote host reading the same RPC fixtures", async () => {
    const local = await renderOverviewSnapshot({
      hostId: "host-local",
      isLocalMachine: true,
      effectiveName: "Studio Mac",
      rowName: SHARED_ROW_NAME,
      hostVersion: "1.5.0",
    });
    cleanup();
    const remote = await renderOverviewSnapshot({
      hostId: "host-remote",
      isLocalMachine: false,
      effectiveName: "Studio Mac",
      rowName: SHARED_ROW_NAME,
      hostVersion: "1.5.0",
    });

    expect(omitLocalOnlyDifferences(remote)).toEqual(
      omitLocalOnlyDifferences(local),
    );

    // Two equally incomplete panels would pass parity. Require the shared
    // controls explicitly. Neither mock has the CLI bridge for the tools hint.
    expect(local.testIds).toEqual(
      expect.arrayContaining([
        "host-overview-running",
        "host-settings-link-worktrees",
        "host-overview-details",
        "host-overview-about-added",
        "host-overview-about-host-id",
        "host-overview-installation-missing",
        "host-overview-service",
      ]),
    );
    expect(local.testIds).not.toContain("host-overview-command-line-tools");
    expect(local.menuItems).toEqual([
      "host-overview-restart",
      "host-overview-run-doctor",
      "host-overview-copy-host-id",
      "host-overview-copy-diagnostics",
    ]);

    expect(local.displayedName).toBe("Studio Mac");
    expect(remote.displayedName).toBe("Studio Mac");
  });

  it("differs ONLY on the kind label — Computer vs Host, named and asserted", async () => {
    const local = await renderOverviewSnapshot({
      hostId: "host-local",
      isLocalMachine: true,
      effectiveName: "Studio Mac",
      rowName: SHARED_ROW_NAME,
      hostVersion: "1.5.0",
    });
    cleanup();
    const remote = await renderOverviewSnapshot({
      hostId: "host-remote",
      isLocalMachine: false,
      effectiveName: "Studio Mac",
      rowName: SHARED_ROW_NAME,
      hostVersion: "1.5.0",
    });

    // The local fixture includes a loopback URL and PID. Neither belongs here.
    expect(local.bodyTextWithoutLocalOnlyDifferences).not.toContain(
      "ws://127.0.0.1",
    );
    expect(local.bodyTextWithoutLocalOnlyDifferences).not.toContain("pid 4821");
    expect(remote.bodyTextWithoutLocalOnlyDifferences).not.toContain(
      "via relay",
    );

    expect(local.kindLabel).toBe("Computer");
    expect(remote.kindLabel).toBe("Host");

    expect(local.recoveryConsolePresent).toBe(false);
    expect(remote.recoveryConsolePresent).toBe(false);

    // Remote removal ends account membership. Local uninstall needs a CLI
    // bridge, which the mock lacks.
    expect(remote.removalItem).toBe("settings-remove-host-from-account");
    expect(local.removalItem).toBeNull();
  });

  it("shows the running version on the fact line and the registry version nowhere", async () => {
    // The registry reports 1.4.2 while host.status reports 1.5.0. Check the
    // header and all mounted panes to catch a second, stale version.
    await renderOverviewSnapshot({
      hostId: "host-local",
      isLocalMachine: true,
      effectiveName: "Studio Mac",
      rowName: SHARED_ROW_NAME,
      hostVersion: "1.5.0",
    });
    expectVersionPlacement({ running: "1.5.0", reported: "1.4.2" });
    cleanup();

    await renderOverviewSnapshot({
      hostId: "host-remote",
      isLocalMachine: false,
      effectiveName: "Studio Mac",
      rowName: SHARED_ROW_NAME,
      hostVersion: "1.5.0",
    });
    expectVersionPlacement({ running: "1.5.0", reported: "1.4.2" });
  });
});

// Remove just the identity label node. Removing matching words globally
// would also hide differences in the body copy.
function localOnlyNodes(root: HTMLElement): readonly Element[] {
  const nodes: Element[] = [];

  // Reject duplicate labels before excluding them from the comparison.
  const settledLabels = kindLabelNodes(root);
  if (settledLabels.length > 1) {
    throw new Error(
      `expected exactly one kind label in the identity card, found ${settledLabels.length}`,
    );
  }
  nodes.push(...settledLabels);
  return nodes;
}

function expectVersionPlacement(versions: {
  readonly running: string;
  readonly reported: string;
}): void {
  // The fact line is the header row the health word sits on — NOT the whole
  // `host-identity-card`, which is a section around the tab bodies too.
  const healthLine = screen.getByTestId("host-identity-health").closest("div");
  if (healthLine === null) {
    throw new Error("expected the health word inside the fact line");
  }
  expect(healthLine.textContent).toContain(`v${versions.running}`);
  expect(document.body.textContent).not.toContain(versions.reported);
}

// Read the same name-row label that localOnlyNodes excludes.
function readKindLabel(root: HTMLElement): string | null {
  const labels = kindLabelNodes(root);
  return labels.length === 1 ? labels[0].textContent.trim() : null;
}

/** The kind label on the identity card's name row. */
function kindLabelNodes(root: HTMLElement): readonly Element[] {
  const nameRow = root.querySelector('[data-testid="host-identity-name-row"]');
  if (nameRow === null) return [];
  return Array.from(nameRow.querySelectorAll("span")).filter(
    (child) =>
      child.children.length === 0 &&
      (child.textContent.trim() === "Computer" ||
        child.textContent.trim() === "Host" ||
        child.textContent.trim() === "Sandbox"),
  );
}
