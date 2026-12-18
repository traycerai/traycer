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

import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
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

/**
 * The account-backed registry item, so BOTH variants render the whole page —
 * including the account-backed half that `item: null` used to hide from this
 * comparison entirely. Same value for both variants except `hostId`, which
 * `registryItemFor` stamps in: `HostRegistryUpdates` keys several of its own
 * testids by it (`host-auto-update-${hostId}`, …), and normalizing that back
 * out is `normalizeTestId`'s job below, not this fixture's.
 */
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
  /** Every `data-testid` under the panel root, sorted — the real "same
   *  surface" assertion: two pages that render the same set of rows and
   *  controls agree on this even if nothing else were checked. */
  readonly testIds: readonly string[];
  /** The accessible name of every rendered `button`, sorted. */
  readonly buttonNames: readonly string[];
  /** Every section/group heading's text, sorted. */
  readonly headingTexts: readonly string[];
  readonly displayedName: string;
  /**
   * The kind label's TEXT — "Computer" or "Host" — rather than whether a
   * label is there at all.
   *
   * The predecessor was `thisComputerTagPresent`, a boolean, because only a
   * local host got a tag and a remote one got nothing. Both kinds are
   * labelled now, in the picker's own vocabulary, so the structural
   * difference is gone and what is left is one string. That makes this
   * comparison STRICTER than the boolean it replaces: a missing label on either
   * side, or a label on the wrong side, now fails rather than being the expected
   * asymmetry.
   */
  readonly kindLabel: string | null;
  readonly recoveryConsolePresent: boolean;
  /**
   * Every testid inside the Danger zone — the group and its removal controls —
   * which the surface comparison filters out.
   *
   * Captured rather than merely excluded, because "excluded" and "unasserted"
   * are not the same thing and the difference is where a regression hides: with
   * these only filtered, deleting the remote row entirely would leave both
   * variants agreeing on its absence and this suite green.
   */
  readonly removalTestIds: readonly string[];
  /**
   * ORDINARY BODY TEXT — the panel's whole rendered text, with the three named
   * differences deleted from it.
   *
   * The structural fields above (testids, button names, headings) miss exactly
   * one class of divergence: prose. There is a fourth, unlisted visual
   * difference hiding in precisely that gap — `HostRegistryUpdates` forked its
   * auto-update sentence on `isLocalHost`, so the same fixtures produced
   * different Updates explanations for local and remote while every structural
   * field stayed equal and this suite stayed green.
   *
   * Deleting (rather than masking) the known-different fragments is what makes
   * the remainder directly comparable: a placeholder would itself differ,
   * because one side never had the fragment at all.
   *
   * The Danger zone is dropped whole, and the whole zone is now exactly the
   * removal plane: it draws removal rows only, and nothing at all for a host
   * with no removal action, so its heading splits local from remote just as
   * the row under it does. The File edit snapshots row that once shared the
   * zone — the reason an earlier version dropped only the removal row — lives
   * on the Data tab now, where its prose is compared with everything else. The
   * zone's presence is still compared via `removalTestIds` above, and its
   * behaviour is covered end-to-end by `host-danger-zone.test.tsx`; everything
   * else — identity card, Updates, Ports, Data, Installation — is compared
   * verbatim.
   */
  readonly bodyTextWithoutLocalOnlyDifferences: string;
}

/**
 * The scope row's `name` — the registry `displayName` — deliberately DIFFERENT
 * from the identity RPC's `effectiveName`, and deliberately the SAME for both
 * variants.
 *
 * Different from `effectiveName` is the pin: the page must render what the host
 * says it is called, so a fallback to this string fails `findByText` outright.
 *
 * Same across variants is what lets the prose comparison run without a
 * normalization. Dropping the previous per-variant names' masking
 * `.split(rowName)` was proposed on the grounds that `rowName` had no
 * legitimate occurrence left in the compared prose. That premise is wrong —
 * `host-settings-panel.tsx` renders it in the panel description ("Status,
 * updates and maintenance for …"), which is shared prose and squarely inside
 * the comparison. Adding a second exclusion for that description would have
 * re-opened the same blind spot one line lower. Sharing one name removes the
 * need for any masking at all, and the stale-name fallback stays caught.
 */
const SHARED_ROW_NAME = "stale-registry-label";

/**
 * The local-only differences this snapshot is EXPECTED to carry, named so a
 * failure elsewhere in the snapshot cannot hide behind "well, something has
 * to differ". Each entry says why it is legitimate, and the test asserts
 * every one of them explicitly instead of just excluding it.
 */
const LOCAL_ONLY_SNAPSHOT_DIFFERENCES = [
  // The kind label reads "Computer" on one and "Host" on the other. One
  // label, one slot, one word different — asserted verbatim below.
  "kindLabel",
  // The Danger zone sits on a third capability plane the page was never meant
  // to unify: "Remove Traycer" uninstalls components from THIS computer over
  // the CLI bridge, "Remove from account" ends registry membership and touches
  // nothing on the machine. They are, in that file's own words, "not two
  // versions of one action", and the zone draws nothing else. Asserted below
  // per variant.
  "removalTestIds",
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

/** `data-testid` values that embed the host's own id normalize to one token,
 * so `host-auto-update-host-local` and `host-auto-update-host-remote` — the
 * SAME row, differently keyed — compare equal. Anything that differs for a
 * reason OTHER than the host id stays different and fails the test, which is
 * the point. */
function normalizeTestId(testId: string, hostId: string): string {
  return testId.split(hostId).join("<HOST_ID>");
}

/**
 * The Danger Zone — the page's REMOVAL plane, set aside as one subtree.
 *
 * `HostDangerZone`'s own comments settle this: "Remove Traycer" uninstalls
 * components from THIS computer over the CLI bridge; "Remove from account"
 * ends registry membership and touches nothing on the machine. They are "not
 * two versions of one action" — a local host with no CLI bridge (this
 * fixture's `MockRunnerHost` carries none) gets NEITHER control, and a
 * registered remote host gets the account one. That is not the Overview
 * restructure's "one page, same components" claim failing; it is a third
 * capability plane the page was never meant to unify.
 *
 * The whole group rather than its removal controls, because the zone draws
 * removal rows ONLY and renders nothing without one: its heading and its own
 * testid split local from remote exactly as the row does. Set aside is not
 * unasserted — `removalTestIds` captures every testid in here and the tests
 * pin it per variant, so a row of any other kind growing in the zone fails.
 * The snapshots row the zone used to share (clear file-edit snapshots, its
 * size read) is on the Data tab now and stays in the comparison, so a real
 * regression there still fails the test.
 */
const DANGER_ZONE_SELECTOR = '[data-testid="host-danger-zone"]';

function insideDangerZone(node: Element): boolean {
  return node.closest(DANGER_ZONE_SELECTOR) !== null;
}

function accessibleButtonName(button: Element): string {
  const ariaLabel = button.getAttribute("aria-label");
  if (ariaLabel !== null && ariaLabel.length > 0) return ariaLabel;
  return button.textContent.replace(/\s+/g, " ").trim();
}

/**
 * Renders one variant (local or remote) against a caller-supplied fixture and
 * reduces the DOM to a complete structural snapshot. Never a raw text diff:
 * the "Computer" tag legitimately differs between the two variants, and a
 * whole-tree diff would fail on it instead of proving the page itself is
 * identical.
 *
 * The endpoint line used to be the other named exception — `ws://… · pid N`
 * locally against `via <relay origin>` remotely. It is gone with the meta row
 * itself, so parity here is now STRICTER than the snapshot it replaced: the two
 * variants differ on one tag and the danger zone's removal plane, and on
 * nothing else.
 */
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
      // Deliberately DIFFERENT from `effectiveName`: if the page ever reads the
      // scope row's name instead of `host.identity.get`'s answer, this pins
      // that regression by making the wrong source visibly wrong.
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
            // or the Worktrees and Diagnostics tabs draw the update notice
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

  // Visit every tab available to this host so its body force-mounts: the
  // comparison below reads the WHOLE container, and an unvisited tab's body is
  // not in the DOM at all (`host-overview-tabs.tsx`'s
  // `forceMount={visited.has(value) ? true : undefined}`) — without this, only
  // the default Installation tab's
  // controls would ever reach the snapshot, and the Danger Zone's local/remote removal split
  // (the whole point of `removalTestIds`) would silently compare two empty
  // lists.
  for (const tab of HOST_OVERVIEW_TABS) {
    if (screen.queryByTestId(`host-overview-tab-${tab}`) === null) {
      continue;
    }
    await selectHostOverviewTab(tab);
  }

  const testIdNodes = Array.from(
    view.container.querySelectorAll("[data-testid]"),
  );
  const testIds = testIdNodes
    .filter((node) => !insideDangerZone(node))
    .map((node) =>
      normalizeTestId(node.getAttribute("data-testid") ?? "", options.hostId),
    )
    .sort();

  const removalTestIds = testIdNodes
    .filter((node) => insideDangerZone(node))
    .map((node) => node.getAttribute("data-testid") ?? "")
    .sort();

  // REACH OF THIS COMPARISON: the rendered panel subtree only. Radix renders
  // dialogs through a portal, outside `view.container`, so no confirmation copy
  // is visible here — dialog copy is pinned directly in the suite that owns the
  // dialog (`host-danger-zone.test.tsx` for both danger-zone confirmations).
  // Don't extend this machinery to portals; add the direct pin instead.
  //
  // Node-exact subtraction, never global string deletion.
  //
  // Deleting the kind label's word as a string would also erase it from any real
  // fork that happened to contain it — the blind spot this comparison exists
  // to close. Removing the exact nodes leaves everything else compared
  // verbatim. The Danger zone goes as ONE node: it holds removal rows and
  // nothing else, and the shared File edit snapshots row that once made
  // dropping it whole too blunt now lives on the Data tab, inside the
  // comparison (see `DANGER_ZONE_SELECTOR`).
  const bodyRoot = view.container.cloneNode(true);
  if (!(bodyRoot instanceof HTMLElement)) {
    throw new Error("expected an element clone for the body-text comparison");
  }
  for (const node of localOnlyNodes(bodyRoot)) node.remove();
  const bodyTextWithoutLocalOnlyDifferences = bodyRoot.textContent
    // The Host ID row renders the id on purpose, and the two variants must have
    // different ids to be two hosts at all. This is the ONE fixture artifact
    // normalized here; the scope row's `name` deliberately is NOT — see
    // `SHARED_ROW_NAME`.
    .split(options.hostId)
    .join("<HOST_ID>")
    .replace(/\s+/gu, " ")
    .trim();

  const buttonNames = within(view.container)
    .getAllByRole("button")
    .filter((button) => !insideDangerZone(button))
    .map(accessibleButtonName)
    .sort();

  const headingTexts = within(view.container)
    .getAllByRole("heading")
    .filter((heading) => !insideDangerZone(heading))
    .map((heading) => heading.textContent.trim())
    .sort();

  return {
    testIds,
    buttonNames,
    headingTexts,
    displayedName,
    kindLabel: readKindLabel(view.container),
    recoveryConsolePresent:
      screen.queryByTestId("settings-host-identity") !== null,
    removalTestIds,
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

    // The whole surface — every testid, every button, every heading — is the
    // SAME between the two variants once the two settled, named, local-only
    // differences are set aside. Anything else that differs fails here.
    expect(omitLocalOnlyDifferences(remote)).toEqual(
      omitLocalOnlyDifferences(local),
    );

    // The Installation tab's shared half is INSIDE that equality, not beside
    // it: the account facts (the date and unseen line), inline rows (platform,
    // architecture, the running version, the registry version, and the host
    // id), the unmanaged install line, and the OS service group. Pinned on
    // `local` — `remote` equals it — so the comparison cannot pass by both
    // sides losing them. The command-line tools hint follows its presence
    // rule on both: it needs a local CLI bridge, which neither variant's
    // `MockRunnerHost` carries.
    expect(local.testIds).toEqual(
      expect.arrayContaining([
        "host-overview-about",
        "host-overview-about-added",
        "host-overview-about-facts",
        "host-overview-about-host-id",
        "host-overview-about-last-seen",
        "host-overview-about-version",
        "host-overview-about-platform",
        "host-overview-install-record",
        "host-overview-installation-empty",
        "host-overview-service",
      ]),
    );
    expect(local.testIds).not.toContain("host-overview-about-architecture");
    expect(local.testIds).not.toContain("settings-host-install-version");
    expect(local.testIds).not.toContain("host-overview-command-line-tools");

    // The name came from `host.identity.get`'s `effectiveName` in BOTH cases —
    // not the scope row's `name`, which was deliberately different.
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

    // The retired meta row, pinned as ABSENT for both. A reader who remembers
    // `ws://… · pid N` would otherwise assume it moved rather than went, and
    // the local variant is still rendered against a snapshot that HAS a
    // loopback URL and a pid — so this is a real assertion, not a tautology.
    expect(local.bodyTextWithoutLocalOnlyDifferences).not.toContain(
      "ws://127.0.0.1",
    );
    expect(local.bodyTextWithoutLocalOnlyDifferences).not.toContain("pid 4821");
    expect(remote.bodyTextWithoutLocalOnlyDifferences).not.toContain(
      "via relay",
    );

    // One label each, in the SAME slot, differing only in the word — the
    // picker's own vocabulary. Asserted per variant rather than merely "they
    // differ", so a label that vanished, or two that swapped, fails here.
    expect(local.kindLabel).toBe("Computer");
    expect(remote.kindLabel).toBe("Host");

    // The recovery console is absent in both — not a local/remote difference
    // at all, so it stays inside the main equality check too; asserted here
    // explicitly as well since it is exactly the surface this restructure
    // moved off the page.
    expect(local.recoveryConsolePresent).toBe(false);
    expect(remote.recoveryConsolePresent).toBe(false);

    // The third named difference, asserted rather than just filtered.
    //
    // A registered remote host gets the zone with the account-removal control
    // in it, and nothing else. The local variant gets NO zone here — not
    // because local hosts have no removal verb, but because this fixture's
    // `MockRunnerHost` carries no CLI bridge and `HostDangerZone` draws nothing
    // without one. Both halves are stated so that deleting the remote row,
    // growing a local zone that should not exist without a bridge, or adding a
    // row of any other kind to the zone fails here instead of passing as "they
    // agree".
    expect(remote.removalTestIds).toEqual([
      "host-danger-zone",
      "settings-remove-host-from-account",
    ]);
    expect(local.removalTestIds).toEqual([]);
  });

  it("shows the running version on the fact line and the registry version in About", async () => {
    // The defect: both a `host.status.hostVersion` and the
    // registry row's `version` used to render as the host's version at once.
    // The registry says "1.4.2" here twice over — the scope row's `version`
    // (`hostScopeOptionFixture`'s default) and the account record's
    // `status.appVersion` (`registryItemFor`) — against the RPC's "1.5.0".
    //
    // The account's figure has ONE sanctioned place now: Installation ▸
    // Installation shows what the account last heard, labelled "Last reported
    // version", and only because it differs from the running version. The
    // header states no version at all, for both variants, and "1.4.2" must
    // appear nowhere but that one labelled row, whichever tab it is on.
    const local = await renderOverviewSnapshot({
      hostId: "host-local",
      isLocalMachine: true,
      effectiveName: "Studio Mac",
      rowName: SHARED_ROW_NAME,
      hostVersion: "1.5.0",
    });
    await expectVersionPlacement({ running: "1.5.0", reported: "1.4.2" });
    cleanup();

    const remote = await renderOverviewSnapshot({
      hostId: "host-remote",
      isLocalMachine: false,
      effectiveName: "Studio Mac",
      rowName: SHARED_ROW_NAME,
      hostVersion: "1.5.0",
    });
    await expectVersionPlacement({ running: "1.5.0", reported: "1.4.2" });

    // Belt and braces on the fixture itself: if this ever reads "1.5.0" back
    // from the row instead of the RPC, the whole pin above is vacuous.
    expect(local.displayedName).toBe("Studio Mac");
    expect(remote.displayedName).toBe("Studio Mac");
  });
});

/**
 * The exact DOM nodes that legitimately differ between the two variants.
 *
 * Returned as nodes rather than strings so the caller deletes precisely them —
 * a string deletion would also strip the same words wherever else they appear,
 * which is how a genuine copy fork could hide inside its own exclusion.
 */
function localOnlyNodes(root: HTMLElement): readonly Element[] {
  const nodes: Element[] = [];

  // The kind label, located by WHERE IT LIVES — not by its text.
  //
  // Matching every leaf span in the panel by text would remove a genuine
  // local-only fork rendering the same word elsewhere along with the settled
  // label — the exclusion swallowing the very class of difference it exists to
  // expose. Scoping to the identity card's state-and-kind row, where the
  // settled label sits beside the state, keeps a stray same-text span anywhere
  // else inside the compared prose, where it breaks equality on its own.
  //
  // EXACTLY ONE is required, and that requirement now carries its own weight.
  // It used to be redundant with `thisComputerTagPresent`'s
  // `screen.queryByText(...)`, whose singular query threw on a duplicate before
  // any exclusion mattered — a safety borrowed from another field's failure
  // mode, one refactor away from evaporating. `readKindLabel` reads this
  // same row, so the check below is the only thing standing between a
  // duplicated label and a green run.
  const settledLabels = kindLabelNodes(root);
  if (settledLabels.length > 1) {
    throw new Error(
      `expected exactly one kind label in the identity card, found ${settledLabels.length}`,
    );
  }
  nodes.push(...settledLabels);

  // The Danger zone, whole: it holds removal rows and nothing else, so the
  // group IS the settled exception (see `DANGER_ZONE_SELECTOR`).
  const dangerZone = root.querySelector(DANGER_ZONE_SELECTOR);
  if (dangerZone !== null) nodes.push(dangerZone);
  return nodes;
}

/**
 * The version invariant, read off the page currently rendered: neither the
 * RPC's `running` version nor the registry's `reported` one is on the
 * fact line carries the running version, and `reported` appears exactly once
 * on the whole page (every tab is mounted, the Updates tab's answer card and
 * version list included) — as the value of Installation's "Last reported
 * version" row, with no freshness suffix.
 *
 * The scope fixture's clock is `nowMs: 0` and the registry stamp is
 * `2026-01-01`, so Last seen reads "Just now".
 */
async function expectVersionPlacement(versions: {
  readonly running: string;
  readonly reported: string;
}): Promise<void> {
  // The health line is the header row the health word sits on — NOT the whole
  // `host-identity-card`, which is a section around the tab bodies too and so
  // contains Installation.
  const healthLine = screen.getByTestId("host-identity-health").closest("div");
  if (healthLine === null) {
    throw new Error("expected the health word inside the health line");
  }
  expect(healthLine.textContent).toContain(`v${versions.running}`);
  expect(healthLine.textContent).not.toContain(versions.reported);

  // `host.status` is what makes the running version differ from the registry.
  // Until it answers, the header falls back to the scope row and this row is
  // absent.
  const aboutVersion = await waitFor(() => {
    const row = screen.getByTestId("host-overview-about-version");
    expect(row.textContent).toBe(`v${versions.reported}`);
    return row;
  });
  expect(aboutVersion.closest("dd")?.previousElementSibling?.textContent).toBe(
    "Last reported version",
  );
  const reportedOccurrences =
    document.body.textContent.split(versions.reported).length - 1;
  expect(reportedOccurrences).toBe(1);
}

/**
 * The identity card's kind label text, or `null` when there is none.
 *
 * Reads the same scoped row `localOnlyNodes` deletes, deliberately: the field
 * and the exclusion must agree on WHICH node is the settled difference, or the
 * snapshot would compare prose that still contains the tag it claims to have
 * set aside.
 */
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
