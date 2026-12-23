import { beforeEach, describe, expect, it } from "vitest";
import type {
  CanonicalTerminalSessionInfo,
  CanonicalTerminalSessionInfoWithCurrentCwd,
} from "@traycer/protocol/host/terminal/unary-schemas";
import type { PlainTerminalProjection } from "@traycer/protocol/host/terminal/plain-schemas";
import {
  landingPanelLayoutFor,
  landingTabRefKey,
  landingTerminalTabs,
  parsePersistedLandingPanelState,
  useLandingPanelStore,
  type LandingTerminalTabRef,
} from "@/stores/home/landing-panel-store";
import {
  reconcileHostAuthoritativeLandingTerminalTabs,
  adoptListedProviderLoginSessions,
  reconcileLandingTerminalTabs,
  resolveLandingTerminalSyncedTitle,
  retiredProviderLoginPredecessors,
  resolveLandingTerminalTitleCwd,
} from "@/components/home/terminal-panel/landing-terminal-reconciliation";
import { resolveLandingTerminalAvailability } from "@/components/home/terminal-panel/landing-terminal-availability";
import {
  resolveLandingTerminalLaunchCwd,
  type LandingTerminalHostContext,
} from "@/components/home/terminal-panel/landing-terminal-host-context";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";

const HOST_A = "host-a";
const HOST_B = "host-b";
const LANDING_PAGE_ID = "landing-page";

function tab(input: {
  readonly instanceId: string;
  readonly sessionId: string;
  readonly hostId: string;
}): LandingTerminalTabRef {
  return {
    kind: "terminal",
    instanceId: input.instanceId,
    sessionId: input.sessionId,
    hostId: input.hostId,
    cwd: "/workspace/project",
    name: "project",
    titleSource: "default",
  };
}

function session(input: {
  readonly sessionId: string;
  readonly status: "running" | "exited";
}): CanonicalTerminalSessionInfo {
  return {
    sessionId: input.sessionId,
    scope: { kind: "independent" },
    sessionKind: "terminal",
    cwd: "/workspace/project",
    shellCommand: "zsh",
    shellArgs: [],
    cols: 80,
    rows: 24,
    status: input.status,
    exitCode: input.status === "running" ? null : 0,
    exitReason: input.status === "running" ? null : "process-exit",
    createdAt: 1,
    title: null,
    activeProcessName: null,
  };
}

function liveSession(input: {
  readonly sessionId: string;
  readonly currentCwd: string;
  readonly activeProcessName: string | null;
}): CanonicalTerminalSessionInfoWithCurrentCwd {
  return {
    ...session({ sessionId: input.sessionId, status: "running" }),
    currentCwd: input.currentCwd,
    activeProcessName: input.activeProcessName,
  };
}

function plainTerminal(input: {
  readonly terminalId: string;
  readonly hostId: string;
  readonly launchCwd: string;
  readonly manualTitle: string | null;
  readonly runtime:
    | { readonly status: "dormant" }
    | {
        readonly status: "running";
        readonly currentCwd: string;
        readonly activeProcessName: string | null;
      };
}): PlainTerminalProjection {
  return {
    record: {
      terminalId: input.terminalId,
      hostId: input.hostId,
      scope: { kind: "independent" },
      launch: {
        cwd: input.launchCwd,
        shellCommand: "/bin/zsh",
        shellArgs: ["-l"],
      },
      manualTitle: input.manualTitle,
      revision: 2,
      createdAt: "2026-08-16T10:00:00.000Z",
      updatedAt: "2026-08-16T10:01:00.000Z",
    },
    runtime:
      input.runtime.status === "dormant"
        ? { status: "dormant" }
        : {
            status: "running",
            sessionId: input.terminalId,
            currentCwd: input.runtime.currentCwd,
            activeProcessName: input.runtime.activeProcessName,
            cols: 100,
            rows: 30,
          },
  };
}

describe("landing terminal lifecycle", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useLandingPanelStore.getState().resetForTests();
  });

  it("keeps probe capability states distinct", () => {
    expect(resolveLandingTerminalAvailability(null, undefined, null)).toBe(
      "no-active-host",
    );
    expect(resolveLandingTerminalAvailability(HOST_A, undefined, null)).toBe(
      "unknown",
    );
    expect(
      resolveLandingTerminalAvailability(
        HOST_A,
        undefined,
        new HostRpcError({
          code: "DOWNGRADE_UNSUPPORTED",
          message: "old host",
          requestId: "probe",
          method: "terminal.list",
          fatalDetails: null,
        }),
      ),
    ).toBe("unsupported");
    expect(
      resolveLandingTerminalAvailability(HOST_A, { sessions: [] }, null),
    ).toBe("supported");
  });

  it("preserves persisted state while the terminal has no host", () => {
    useLandingPanelStore
      .getState()
      .addTab(tab({ instanceId: "a", sessionId: "session-a", hostId: HOST_A }));
    useLandingPanelStore.getState().setPanelOpen(LANDING_PAGE_ID, true);

    expect(resolveLandingTerminalAvailability(null, undefined, null)).toBe(
      "no-active-host",
    );
    expect(useLandingPanelStore.getState().tabs).toHaveLength(1);
    expect(
      landingPanelLayoutFor(useLandingPanelStore.getState(), LANDING_PAGE_ID)
        .panelOpen,
    ).toBe(true);
  });

  it("parses capable-host acknowledgement without discarding legacy import evidence", () => {
    expect(
      parsePersistedLandingPanelState({
        tabs: [
          {
            ...tab({
              instanceId: "canonical",
              sessionId: "terminal-1",
              hostId: HOST_A,
            }),
            hostAuthorityAcknowledged: true,
            pendingCreate: true,
            sourceStoreVersion: 1,
          },
        ],
        activeInstanceId: "canonical",
        pendingKills: [],
      }).tabs,
    ).toEqual([
      {
        ...tab({
          instanceId: "canonical",
          sessionId: "terminal-1",
          hostId: HOST_A,
        }),
        hostAuthorityAcknowledged: true,
        pendingCreate: true,
        sourceStoreVersion: 1,
      },
    ]);
  });

  it("keeps local presentation order and selection while replacing capable-host semantics", () => {
    const first = {
      ...tab({
        instanceId: "first",
        sessionId: "terminal-1",
        hostId: HOST_A,
      }),
      cwd: "/stale/cwd",
      name: "Stale local name",
      titleSource: "default" as const,
    };
    const canonical = plainTerminal({
      terminalId: "terminal-1",
      hostId: HOST_A,
      launchCwd: "/canonical/launch",
      manualTitle: "Host title",
      runtime: {
        status: "running",
        currentCwd: "/canonical/live",
        activeProcessName: "vitest",
      },
    });
    const discovered = plainTerminal({
      terminalId: "terminal-2",
      hostId: HOST_A,
      launchCwd: "/discovered",
      manualTitle: null,
      runtime: { status: "dormant" },
    });

    const result = reconcileHostAuthoritativeLandingTerminalTabs({
      tabs: [first],
      hostId: HOST_A,
      terminals: [canonical, discovered],
      excludedTerminalKeys: new Set(),
      mintInstanceId: () => "discovered-instance",
      providerLoginProviderFor: () => null,
    });

    expect(result.tabs.map((entry) => entry.instanceId)).toEqual([
      "first",
      "discovered-instance",
    ]);
    expect(result.tabs[0]).toMatchObject({
      instanceId: "first",
      sessionId: "terminal-1",
      hostId: HOST_A,
      cwd: "/canonical/launch",
      name: "Host title",
      titleSource: "manual",
      hostAuthorityAcknowledged: true,
      pendingCreate: false,
    });
    expect(result.tabs[1]).toMatchObject({
      sessionId: "terminal-2",
      cwd: "/discovered",
      name: "discovered · New Terminal",
      hostAuthorityAcknowledged: true,
    });
  });

  it("removes only acknowledged refs omitted by a capable host snapshot", () => {
    const acknowledged = {
      ...tab({
        instanceId: "acknowledged",
        sessionId: "deleted",
        hostId: HOST_A,
      }),
      hostAuthorityAcknowledged: true,
    };
    const legacyEvidence = tab({
      instanceId: "legacy",
      sessionId: "not-imported",
      hostId: HOST_A,
    });
    const result = reconcileHostAuthoritativeLandingTerminalTabs({
      tabs: [acknowledged, legacyEvidence],
      hostId: HOST_A,
      terminals: [],
      excludedTerminalKeys: new Set(),
      mintInstanceId: () => "unused",
      providerLoginProviderFor: () => null,
    });

    expect(result.tabs).toEqual([legacyEvidence]);
    expect(result.exitedInstanceIds).toEqual(["acknowledged"]);
  });

  it("converges two client presentations on host rename and close without sharing order or selection", () => {
    const renamed = plainTerminal({
      terminalId: "shared-terminal",
      hostId: HOST_A,
      launchCwd: "/host/launch",
      manualTitle: "Renamed on host",
      runtime: {
        status: "running",
        currentCwd: "/host/live",
        activeProcessName: "bun",
      },
    });
    const clientAShared = {
      ...tab({
        instanceId: "a-shared",
        sessionId: "shared-terminal",
        hostId: HOST_A,
      }),
      hostAuthorityAcknowledged: true,
    };
    const clientBShared = {
      ...tab({
        instanceId: "b-shared",
        sessionId: "shared-terminal",
        hostId: HOST_A,
      }),
      hostAuthorityAcknowledged: true,
    };
    const clientA = reconcileHostAuthoritativeLandingTerminalTabs({
      tabs: [clientAShared],
      hostId: HOST_A,
      terminals: [renamed],
      excludedTerminalKeys: new Set(),
      mintInstanceId: () => "unused-a",
      providerLoginProviderFor: () => null,
    });
    const clientB = reconcileHostAuthoritativeLandingTerminalTabs({
      tabs: [clientBShared],
      hostId: HOST_A,
      terminals: [renamed],
      excludedTerminalKeys: new Set(),
      mintInstanceId: () => "unused-b",
      providerLoginProviderFor: () => null,
    });

    expect(clientA.tabs.map((entry) => entry.instanceId)).toEqual(["a-shared"]);
    expect(clientA.tabs[0]?.name).toBe("Renamed on host");
    expect(clientB.tabs[0]?.name).toBe("Renamed on host");

    const closedA = reconcileHostAuthoritativeLandingTerminalTabs({
      tabs: clientA.tabs,
      hostId: HOST_A,
      terminals: [],
      excludedTerminalKeys: new Set(),
      mintInstanceId: () => "unused-a-close",
      providerLoginProviderFor: () => null,
    });
    const closedB = reconcileHostAuthoritativeLandingTerminalTabs({
      tabs: clientB.tabs,
      hostId: HOST_A,
      terminals: [],
      excludedTerminalKeys: new Set(),
      mintInstanceId: () => "unused-b-close",
      providerLoginProviderFor: () => null,
    });
    expect(closedA.tabs).toEqual([]);
    expect(closedB.tabs).toEqual([]);
  });

  it("restores collapse, width, and fullscreen independently by landing page", () => {
    const restored = parsePersistedLandingPanelState({
      tabs: [],
      activeInstanceId: null,
      layoutsByLandingPageId: {
        "draft-a": {
          panelOpen: false,
          panelWidthFraction: 0.3,
          maximized: false,
        },
        "draft-b": {
          panelOpen: true,
          panelWidthFraction: 0.48,
          maximized: true,
        },
      },
      pendingKills: [],
    });

    expect(landingPanelLayoutFor(restored, "draft-a")).toEqual({
      panelOpen: false,
      panelWidthFraction: 0.3,
      maximized: false,
    });
    expect(landingPanelLayoutFor(restored, "draft-b")).toEqual({
      panelOpen: true,
      panelWidthFraction: 0.48,
      maximized: true,
    });
  });

  it("collapses every open layout when the shared terminal set becomes empty", () => {
    const store = useLandingPanelStore.getState();
    store.setPanelOpen("draft-a", true);
    store.setPanelOpen("draft-b", true);
    store.addTab(
      tab({ instanceId: "only", sessionId: "s-only", hostId: HOST_A }),
    );

    store.closeTab("draft-b", "only");

    const state = useLandingPanelStore.getState();
    expect(landingPanelLayoutFor(state, "draft-a").panelOpen).toBe(false);
    expect(landingPanelLayoutFor(state, "draft-b").panelOpen).toBe(false);
  });

  it("preserves a v1 layout without coupling later page changes", () => {
    const restored = parsePersistedLandingPanelState({
      tabs: [],
      activeInstanceId: null,
      panelOpen: true,
      panelWidthFraction: 0.48,
      pendingKills: [],
    });
    useLandingPanelStore.setState(restored);

    expect(landingPanelLayoutFor(restored, "draft-a")).toEqual({
      panelOpen: true,
      panelWidthFraction: 0.48,
      maximized: false,
    });

    useLandingPanelStore.getState().setPanelOpen("draft-a", false);

    expect(
      landingPanelLayoutFor(useLandingPanelStore.getState(), "draft-a"),
    ).toMatchObject({ panelOpen: false, panelWidthFraction: 0.48 });
    expect(
      landingPanelLayoutFor(useLandingPanelStore.getState(), "draft-b"),
    ).toMatchObject({ panelOpen: true, panelWidthFraction: 0.48 });
  });

  it("adopts a running host session before any auto-spawn decision", () => {
    const result = reconcileLandingTerminalTabs({
      tabs: [],
      activeHostId: HOST_A,
      sessions: [session({ sessionId: "orphan", status: "running" })],
      excludedSessionKeys: new Set(),
      mintInstanceId: () => "adopted-instance",
      providerLoginProviderFor: () => null,
    });

    expect(result.tabs).toEqual([
      {
        ...tab({
          instanceId: "adopted-instance",
          sessionId: "orphan",
          hostId: HOST_A,
        }),
        name: "project · New Terminal",
      },
    ]);
    expect(result.adoptedTabs).toHaveLength(1);
    // The panel uses this non-empty result to skip its final auto-spawn step.
    expect(result.tabs.length === 0).toBe(false);
  });

  it("adopts an unmatched running session as a provider sign-in tab when providerLoginProviderFor resolves a provider", () => {
    const result = reconcileLandingTerminalTabs({
      tabs: [],
      activeHostId: HOST_A,
      sessions: [session({ sessionId: "signin-session", status: "running" })],
      excludedSessionKeys: new Set(),
      mintInstanceId: () => "adopted-signin-instance",
      providerLoginProviderFor: (sessionId) =>
        sessionId === "signin-session" ? "reasonix" : null,
    });

    expect(result.adoptedTabs).toEqual([
      {
        kind: "terminal",
        instanceId: "adopted-signin-instance",
        sessionId: "signin-session",
        hostId: HOST_A,
        cwd: "/workspace/project",
        name: "Reasonix sign-in",
        titleSource: "manual",
        origin: "provider-login",
        originProviderId: "reasonix",
      },
    ]);
    // Adoption folds straight into `tabs` too - there was nothing to merge
    // against.
    expect(result.tabs).toEqual(result.adoptedTabs);
    // Not the cwd-derived default title a plain adoption of this identical
    // session produces below - the marker name replaces it entirely rather
    // than decorating it.
    expect(result.adoptedTabs[0]?.name).not.toBe("project · New Terminal");
  });

  it("adopts no unmatched EXITED session, registry-claimed or not", () => {
    const result = reconcileLandingTerminalTabs({
      tabs: [],
      activeHostId: HOST_A,
      sessions: [
        session({ sessionId: "signin-session", status: "exited" }),
        session({ sessionId: "plain-session", status: "exited" }),
      ],
      excludedSessionKeys: new Set(),
      mintInstanceId: () => "never",
      providerLoginProviderFor: (sessionId) =>
        sessionId === "signin-session" ? "reasonix" : null,
    });
    expect(result.adoptedTabs).toEqual([]);
  });

  it("adopts the same unmatched running session as an ordinary tab when providerLoginProviderFor returns null", () => {
    const result = reconcileLandingTerminalTabs({
      tabs: [],
      activeHostId: HOST_A,
      sessions: [session({ sessionId: "signin-session", status: "running" })],
      excludedSessionKeys: new Set(),
      mintInstanceId: () => "adopted-signin-instance",
      providerLoginProviderFor: () => null,
    });

    // Same session as the sign-in test above; only providerLoginProviderFor's
    // answer differs, and behaviour is exactly the pre-existing adoption path:
    // cwd-derived default title, no origin/originProviderId.
    expect(result.adoptedTabs).toEqual([
      {
        ...tab({
          instanceId: "adopted-signin-instance",
          sessionId: "signin-session",
          hostId: HOST_A,
        }),
        name: "project · New Terminal",
      },
    ]);
  });

  it("reclassifies an already-MATCHED ordinary tab once its sign-in provenance arrives", () => {
    // The tab this window adopted BEFORE it was told what the session is: the
    // peer's `storage` write had not landed yet, so the first pass adopted it
    // plain. From then on the session is matched, so the adoption branch never
    // sees it again - only the matched arm can recover it.
    const result = reconcileLandingTerminalTabs({
      tabs: [
        tab({
          instanceId: "already-adopted",
          sessionId: "signin-session",
          hostId: HOST_A,
        }),
      ],
      activeHostId: HOST_A,
      sessions: [session({ sessionId: "signin-session", status: "running" })],
      excludedSessionKeys: new Set(),
      mintInstanceId: () => "unused-instance",
      providerLoginProviderFor: (sessionId) =>
        sessionId === "signin-session" ? "reasonix" : null,
    });

    // Same instance, so no tile remount and no second tab for one session.
    expect(result.tabs).toEqual([
      {
        kind: "terminal",
        instanceId: "already-adopted",
        sessionId: "signin-session",
        hostId: HOST_A,
        cwd: "/workspace/project",
        name: "Reasonix sign-in",
        titleSource: "manual",
        origin: "provider-login",
        originProviderId: "reasonix",
      },
    ]);
    expect(result.adoptedTabs).toEqual([]);
    // Without the marker the tile falls through to a bootstrap that would
    // `terminal.create` a bare shell under this id.
    expect(result.tabs[0]?.origin).toBe("provider-login");
  });

  it("never UN-classifies a sign-in tab whose bounded provenance record has been evicted", () => {
    const result = reconcileLandingTerminalTabs({
      tabs: [
        {
          ...tab({
            instanceId: "sign-in",
            sessionId: "signin-session",
            hostId: HOST_A,
          }),
          name: "Reasonix sign-in",
          titleSource: "manual",
          origin: "provider-login",
          originProviderId: "reasonix",
        },
      ],
      activeHostId: HOST_A,
      sessions: [session({ sessionId: "signin-session", status: "running" })],
      excludedSessionKeys: new Set(),
      mintInstanceId: () => "unused-instance",
      // The registry keeps 32 entries; a busy window evicts this one while the
      // terminal is still live. The tab must keep what it was classified as.
      providerLoginProviderFor: () => null,
    });

    expect(result.tabs[0]).toMatchObject({
      instanceId: "sign-in",
      name: "Reasonix sign-in",
      titleSource: "manual",
      origin: "provider-login",
      originProviderId: "reasonix",
    });
  });

  it("keeps a MATCHED tab that late provenance classifies, even though its session has exited", () => {
    const result = reconcileLandingTerminalTabs({
      tabs: [
        tab({
          instanceId: "already-adopted",
          sessionId: "signin-session",
          hostId: HOST_A,
        }),
      ],
      activeHostId: HOST_A,
      // Exited, which for an ordinary tab means "drop it". The exit check has
      // to read the CLASSIFIED tab, not the raw one, or the sign-in tab is
      // retracted on the very pass that identified it - taking its "Start
      // again" button with it.
      sessions: [session({ sessionId: "signin-session", status: "exited" })],
      excludedSessionKeys: new Set(),
      mintInstanceId: () => "unused-instance",
      providerLoginProviderFor: () => "reasonix",
    });

    expect(result.exitedInstanceIds).toEqual([]);
    expect(result.tabs).toHaveLength(1);
    expect(result.tabs[0]).toMatchObject({
      instanceId: "already-adopted",
      origin: "provider-login",
      originProviderId: "reasonix",
    });
  });

  it("leaves a matched OTHER-host tab alone even when this host's registry knows its session id", () => {
    const result = reconcileLandingTerminalTabs({
      tabs: [
        tab({
          instanceId: "other-host",
          sessionId: "signin-session",
          hostId: HOST_B,
        }),
      ],
      activeHostId: HOST_A,
      sessions: [session({ sessionId: "signin-session", status: "running" })],
      excludedSessionKeys: new Set(),
      mintInstanceId: () => "adopted-instance",
      // Deliberately answers for every id: the classifier is only ever asked
      // about sessions on the terminal's current host.
      providerLoginProviderFor: () => "reasonix",
    });

    expect(
      result.tabs.find((entry) => entry.instanceId === "other-host"),
    ).toEqual(
      tab({
        instanceId: "other-host",
        sessionId: "signin-session",
        hostId: HOST_B,
      }),
    );
  });

  it("suppresses adoption after an offline close and across a reload", () => {
    useLandingPanelStore.getState().addTab(
      tab({
        instanceId: "closed",
        sessionId: "session-close",
        hostId: HOST_A,
      }),
    );
    const closed = useLandingPanelStore
      .getState()
      .closeTab(LANDING_PAGE_ID, "closed");
    expect(closed?.sessionId).toBe("session-close");

    const restored = parsePersistedLandingPanelState({
      tabs: [],
      activeInstanceId: null,
      layoutsByLandingPageId: {
        [LANDING_PAGE_ID]: {
          panelOpen: false,
          panelWidthFraction: 0.36,
          maximized: false,
        },
      },
      pendingKills: [{ hostId: HOST_A, sessionId: "session-close" }],
    });
    const result = reconcileLandingTerminalTabs({
      tabs: landingTerminalTabs(restored.tabs),
      activeHostId: HOST_A,
      sessions: [session({ sessionId: "session-close", status: "running" })],
      excludedSessionKeys: new Set([
        landingTabRefKey({
          kind: "terminal",
          hostId: HOST_A,
          sessionId: "session-close",
        }),
      ]),
      mintInstanceId: () => "would-be-adopted",
      providerLoginProviderFor: () => null,
    });

    // The persisted record above carries no provenance, so this also pins the
    // back-compat reading, which is conservative in opposite directions per
    // field: unacknowledged, withholding the clear-on-absent-projection
    // shortcut rather than granting it; and possibly mid-create, so a
    // `killed: false` answer cannot retire it before the bounded reprieve is
    // spent.
    expect(restored.pendingKills).toEqual([
      {
        kind: "terminal",
        hostId: HOST_A,
        sessionId: "session-close",
        hostAuthorityAcknowledged: false,
        pendingCreate: true,
      },
    ]);
    expect(result.tabs).toEqual([]);
    expect(result.adoptedTabs).toEqual([]);
  });

  it("drops an exited session during restore instead of recreating it", () => {
    const result = reconcileLandingTerminalTabs({
      tabs: [tab({ instanceId: "exit", sessionId: "ended", hostId: HOST_A })],
      activeHostId: HOST_A,
      sessions: [session({ sessionId: "ended", status: "exited" })],
      excludedSessionKeys: new Set(),
      mintInstanceId: () => "unused",
      providerLoginProviderFor: () => null,
    });

    expect(result.tabs).toEqual([]);
    expect(result.exitedInstanceIds).toEqual(["exit"]);
    expect(result.collapseWhenEmpty).toBe(true);
  });

  it("keeps a provider-login tab whose session exited, instead of dropping it like a plain tab", () => {
    const signInTab: LandingTerminalTabRef = {
      ...tab({
        instanceId: "sign-in",
        sessionId: "ended-signin",
        hostId: HOST_A,
      }),
      // Real sign-in tabs are always titleSource "manual" (see
      // `openLandingSignInTerminal`), which also isolates this test from the
      // default-title rename path exercised elsewhere in this file.
      titleSource: "manual",
      origin: "provider-login",
      originProviderId: "reasonix",
    };
    const result = reconcileLandingTerminalTabs({
      tabs: [signInTab],
      activeHostId: HOST_A,
      sessions: [session({ sessionId: "ended-signin", status: "exited" })],
      excludedSessionKeys: new Set(),
      mintInstanceId: () => "unused",
      // This session is already matched to `signInTab` above, so adoption's
      // `providerLoginProviderFor` is never consulted for it - this test is
      // about the exited-tab survival rule, not adoption.
      providerLoginProviderFor: () => null,
    });

    expect(result.tabs).toEqual([signInTab]);
    expect(result.exitedInstanceIds).toEqual([]);
    expect(result.collapseWhenEmpty).toBe(false);
  });

  it("re-keys a terminal-id collision without changing its bound host or cwd", () => {
    useLandingPanelStore
      .getState()
      .addTab(
        tab({ instanceId: "collision", sessionId: "taken", hostId: HOST_A }),
      );
    useLandingPanelStore.getState().rekeyTab("collision", "fresh");

    expect(useLandingPanelStore.getState().tabs).toEqual([
      tab({ instanceId: "collision", sessionId: "fresh", hostId: HOST_A }),
    ]);
  });

  it("leaves other computers' refs untouched when reconciling the terminal's host", () => {
    const result = reconcileLandingTerminalTabs({
      tabs: [
        tab({ instanceId: "active", sessionId: "current", hostId: HOST_A }),
      ],
      activeHostId: HOST_A,
      sessions: [session({ sessionId: "current", status: "running" })],
      excludedSessionKeys: new Set(),
      mintInstanceId: () => "unused",
      providerLoginProviderFor: () => null,
    });

    expect(result.tabs.map((entry) => entry.instanceId)).toEqual(["active"]);
  });

  it("refreshes default titles from live metadata without overwriting manual names", () => {
    const defaultTab = tab({
      instanceId: "default",
      sessionId: "default-session",
      hostId: HOST_A,
    });
    const manualTab = {
      ...tab({
        instanceId: "manual",
        sessionId: "manual-session",
        hostId: HOST_A,
      }),
      name: "Pinned name",
      titleSource: "manual" as const,
    };
    useLandingPanelStore.getState().addTab(defaultTab);
    useLandingPanelStore.getState().addTab(manualTab);

    useLandingPanelStore.getState().syncDefaultTitle("default", "gui · vim");
    useLandingPanelStore.getState().syncDefaultTitle("manual", "gui · vim");

    expect(useLandingPanelStore.getState().tabs).toEqual([
      { ...defaultTab, name: "gui · vim" },
      manualTab,
    ]);
  });

  it("falls back only until the live cwd field has been reported", () => {
    expect(
      resolveLandingTerminalTitleCwd({
        currentCwd: null,
        currentCwdReported: false,
        launchCwd: "/workspace/project",
      }),
    ).toBe("/workspace/project");
    expect(
      resolveLandingTerminalTitleCwd({
        currentCwd: null,
        currentCwdReported: true,
        launchCwd: "/workspace/project",
      }),
    ).toBeNull();
  });

  it("waits for the first stream snapshot before syncing a default title", () => {
    const streamState = {
      title: null,
      activeProcessName: "vim",
      currentCwd: "/workspace/project/packages/gui",
      currentCwdReported: true,
      launchCwd: "/workspace/project",
    };

    expect(
      resolveLandingTerminalSyncedTitle({
        ...streamState,
        snapshotLoaded: false,
      }),
    ).toBeNull();
    expect(
      resolveLandingTerminalSyncedTitle({
        ...streamState,
        snapshotLoaded: true,
      }),
    ).toBe("gui · vim");
  });

  it("reconciles default titles from the latest cwd and active process", () => {
    const defaultTab = tab({
      instanceId: "default",
      sessionId: "default-session",
      hostId: HOST_A,
    });
    const manualTab = {
      ...tab({
        instanceId: "manual",
        sessionId: "manual-session",
        hostId: HOST_A,
      }),
      name: "Pinned name",
      titleSource: "manual" as const,
    };
    const result = reconcileLandingTerminalTabs({
      tabs: [defaultTab, manualTab],
      activeHostId: HOST_A,
      sessions: [
        liveSession({
          sessionId: "default-session",
          currentCwd: "/workspace/project/packages/gui",
          activeProcessName: "vim",
        }),
        liveSession({
          sessionId: "manual-session",
          currentCwd: "/workspace/project/packages/host",
          activeProcessName: "bun",
        }),
      ],
      excludedSessionKeys: new Set(),
      mintInstanceId: () => "unused",
      providerLoginProviderFor: () => null,
    });

    expect(result.tabs).toEqual([
      { ...defaultTab, name: "gui · vim" },
      manualTab,
    ]);
  });

  it("does not restore a launch-directory prefix for an explicit empty cwd", () => {
    const defaultTab = tab({
      instanceId: "default",
      sessionId: "default-session",
      hostId: HOST_A,
    });
    const result = reconcileLandingTerminalTabs({
      tabs: [defaultTab],
      activeHostId: HOST_A,
      sessions: [
        liveSession({
          sessionId: "default-session",
          currentCwd: "",
          activeProcessName: "vim",
        }),
      ],
      excludedSessionKeys: new Set(),
      mintInstanceId: () => "unused",
      providerLoginProviderFor: () => null,
    });

    expect(result.tabs).toEqual([{ ...defaultTab, name: "vim" }]);
  });
});

describe("adoptListedProviderLoginSessions", () => {
  const providerLoginProviderFor = (sessionId: string) =>
    sessionId === "signin-session" ? ("reasonix" as const) : null;

  it("adopts a registry-claimed running session that has no tab, in the sign-in shape", () => {
    const adopted = adoptListedProviderLoginSessions({
      tabs: [],
      activeHostId: HOST_A,
      sessions: [
        session({ sessionId: "signin-session", status: "running" }),
        session({ sessionId: "ordinary-session", status: "running" }),
      ],
      excludedSessionKeys: new Set(),
      mintInstanceId: () => "adopted-signin-instance",
      providerLoginProviderFor,
    });

    // The ordinary session is left alone: on a capable host the plain
    // projection is the authority over it, and adopting it from the list
    // would race that arm with a second, unacknowledged tab.
    expect(adopted).toEqual([
      {
        kind: "terminal",
        instanceId: "adopted-signin-instance",
        sessionId: "signin-session",
        hostId: HOST_A,
        cwd: "/workspace/project",
        name: "Reasonix sign-in",
        titleSource: "manual",
        origin: "provider-login",
        originProviderId: "reasonix",
      },
    ]);
  });

  it("adopts nothing for a session that already has a tab on this host, whatever that tab's shape", () => {
    const adopted = adoptListedProviderLoginSessions({
      tabs: [
        tab({
          instanceId: "existing",
          sessionId: "signin-session",
          hostId: HOST_A,
        }),
      ],
      activeHostId: HOST_A,
      sessions: [session({ sessionId: "signin-session", status: "running" })],
      excludedSessionKeys: new Set(),
      mintInstanceId: () => "never",
      providerLoginProviderFor,
    });

    // Reclassifying that tab is the reconciliation pass's job
    // (`classifyLandingTab`); this only fills an ABSENCE.
    expect(adopted).toEqual([]);
  });

  it("adopts nothing for a tombstoned session", () => {
    const tombstoned = adoptListedProviderLoginSessions({
      tabs: [],
      activeHostId: HOST_A,
      sessions: [session({ sessionId: "signin-session", status: "running" })],
      // Closed here; the kill is still in flight, so the host still lists it.
      excludedSessionKeys: new Set([
        landingTabRefKey({
          kind: "terminal",
          hostId: HOST_A,
          sessionId: "signin-session",
        }),
      ]),
      mintInstanceId: () => "never",
      providerLoginProviderFor,
    });
    expect(tombstoned).toEqual([]);
  });

  it("never adopts an EXITED session, even a registry-claimed one - an ended tab belongs to the window that had it", () => {
    // The host lists an exited sign-in through a grace window and evicts it
    // on `terminal.kill`, so which exited retry is "the one" changes with
    // every close; every rule built on that resurrected some retry. The
    // window that opened the sign-in keeps its ended tab through the exit
    // (the matched arm); any other window starts fresh from the picker.
    const adopted = adoptListedProviderLoginSessions({
      tabs: [],
      activeHostId: HOST_A,
      sessions: [session({ sessionId: "signin-session", status: "exited" })],
      excludedSessionKeys: new Set(),
      mintInstanceId: () => "never",
      providerLoginProviderFor,
    });
    expect(adopted).toEqual([]);
  });

  it("does not adopt an exited sign-in whose provider has a RUNNING sign-in on the host - the predecessor a restart killed", () => {
    const adopted = adoptListedProviderLoginSessions({
      tabs: [],
      activeHostId: HOST_A,
      sessions: [
        session({ sessionId: "signin-session", status: "exited" }),
        session({ sessionId: "signin-session-2", status: "running" }),
      ],
      excludedSessionKeys: new Set(),
      mintInstanceId: () => "adopted-live-instance",
      providerLoginProviderFor: (sessionId) =>
        sessionId.startsWith("signin-session") ? "reasonix" : null,
    });
    // The window that pressed "Start again" retired the dead tab; this one
    // must not raise it beside the live successor.
    expect(adopted.map((entry) => entry.sessionId)).toEqual([
      "signin-session-2",
    ]);
  });

  it("does not let another host's tab for the same session id stand in", () => {
    const adopted = adoptListedProviderLoginSessions({
      tabs: [
        tab({
          instanceId: "other-host",
          sessionId: "signin-session",
          hostId: HOST_B,
        }),
      ],
      activeHostId: HOST_A,
      sessions: [session({ sessionId: "signin-session", status: "running" })],
      excludedSessionKeys: new Set(),
      mintInstanceId: () => "adopted-signin-instance",
      providerLoginProviderFor,
    });

    expect(adopted.map((entry) => entry.instanceId)).toEqual([
      "adopted-signin-instance",
    ]);
  });
});

describe("retiredProviderLoginPredecessors", () => {
  const signInTab = (input: {
    readonly instanceId: string;
    readonly sessionId: string;
    readonly providerId: "reasonix" | "copilot";
  }): LandingTerminalTabRef => ({
    ...tab({
      instanceId: input.instanceId,
      sessionId: input.sessionId,
      hostId: HOST_A,
    }),
    origin: "provider-login",
    originProviderId: input.providerId,
  });
  const providerLoginProviderFor = (sessionId: string) => {
    if (sessionId.startsWith("signin-")) return "reasonix" as const;
    if (sessionId.startsWith("copilot-")) return "copilot" as const;
    return null;
  };

  it("retires this host's exited sign-in tab for a provider the listing shows a running successor for", () => {
    // Another window pressed "Start again": the host killed the predecessor
    // this window still shows as an ended tab, and lists the successor.
    const retired = retiredProviderLoginPredecessors({
      tabs: [
        signInTab({
          instanceId: "old-signin",
          sessionId: "signin-old",
          providerId: "reasonix",
        }),
        // Another provider's ended tab is untouched: nothing newer listed.
        signInTab({
          instanceId: "copilot-ended",
          sessionId: "copilot-old",
          providerId: "copilot",
        }),
        // An ordinary tab is never a predecessor.
        tab({ instanceId: "plain", sessionId: "plain-1", hostId: HOST_A }),
      ],
      activeHostId: HOST_A,
      sessions: [
        session({ sessionId: "signin-old", status: "exited" }),
        session({ sessionId: "signin-new", status: "running" }),
        session({ sessionId: "copilot-old", status: "exited" }),
      ],
      providerLoginProviderFor,
    });
    expect(retired).toEqual(["old-signin"]);
  });

  it("retires the predecessor even when the successor is ALREADY a tab here - adopted as ordinary before its record arrived, classified since", () => {
    const retired = retiredProviderLoginPredecessors({
      tabs: [
        signInTab({
          instanceId: "old-signin",
          sessionId: "signin-old",
          providerId: "reasonix",
        }),
        signInTab({
          instanceId: "new-signin",
          sessionId: "signin-new",
          providerId: "reasonix",
        }),
      ],
      activeHostId: HOST_A,
      sessions: [
        session({ sessionId: "signin-old", status: "exited" }),
        session({ sessionId: "signin-new", status: "running" }),
      ],
      providerLoginProviderFor,
    });
    // Nothing is adopted in this pass (both sessions are tabbed), and the
    // predecessor still has to go.
    expect(retired).toEqual(["old-signin"]);
  });

  it("keeps every ended tab while nothing for its provider runs - a newer EXITED sign-in supersedes nothing", () => {
    const retired = retiredProviderLoginPredecessors({
      tabs: [
        signInTab({
          instanceId: "older",
          sessionId: "signin-older",
          providerId: "reasonix",
        }),
      ],
      activeHostId: HOST_A,
      sessions: [
        {
          ...session({ sessionId: "signin-older", status: "exited" }),
          createdAt: 1,
        },
        {
          ...session({ sessionId: "signin-newest", status: "exited" }),
          createdAt: 2,
        },
      ],
      providerLoginProviderFor,
    });
    expect(retired).toEqual([]);
  });

  it("never retires a tab whose own session is still running, nor one whose provider has nothing newer listed", () => {
    const retired = retiredProviderLoginPredecessors({
      tabs: [
        signInTab({
          instanceId: "live-signin",
          sessionId: "signin-live",
          providerId: "reasonix",
        }),
        // Aged out of the grace listing entirely, and nothing newer listed
        // for its provider: the ended tab stays, it is still the restart
        // surface.
        signInTab({
          instanceId: "copilot-absent",
          sessionId: "copilot-gone",
          providerId: "copilot",
        }),
      ],
      activeHostId: HOST_A,
      sessions: [
        session({ sessionId: "signin-live", status: "running" }),
        session({ sessionId: "signin-new", status: "running" }),
      ],
      providerLoginProviderFor,
    });
    expect(retired).toEqual([]);
  });

  it("the legacy arm drops the retired predecessor while adopting its successor", () => {
    const result = reconcileLandingTerminalTabs({
      tabs: [
        signInTab({
          instanceId: "old-signin",
          sessionId: "signin-old",
          providerId: "reasonix",
        }),
      ],
      activeHostId: HOST_A,
      sessions: [
        session({ sessionId: "signin-old", status: "exited" }),
        session({ sessionId: "signin-new", status: "running" }),
      ],
      excludedSessionKeys: new Set(),
      mintInstanceId: () => "new-signin",
      providerLoginProviderFor,
    });
    expect(result.tabs.map((entry) => entry.instanceId)).toEqual([
      "new-signin",
    ]);
  });

  it("a tombstoned RUNNING successor still retires its predecessor, and retiring the last tab collapses the panel", () => {
    // The user closed the running successor here; its kill is in flight and
    // the host still lists it running. The exited predecessor stays retired
    // (it is not coming back), nothing is adopted (the successor is
    // tombstoned), and the pass ends with no tabs - which must collapse the
    // panel, or the settlement's empty-panel path spawns a plain shell right
    // after the user closed the sign-in.
    const sessions = [
      session({ sessionId: "signin-old", status: "exited" }),
      session({ sessionId: "signin-new", status: "running" }),
    ];
    const excludedSessionKeys = new Set([
      landingTabRefKey({
        kind: "terminal",
        hostId: HOST_A,
        sessionId: "signin-new",
      }),
    ]);
    const result = reconcileLandingTerminalTabs({
      tabs: [
        signInTab({
          instanceId: "old-signin",
          sessionId: "signin-old",
          providerId: "reasonix",
        }),
      ],
      activeHostId: HOST_A,
      sessions,
      excludedSessionKeys,
      mintInstanceId: () => "never",
      providerLoginProviderFor,
    });
    expect(result.tabs).toEqual([]);
    expect(result.adoptedTabs).toEqual([]);
    expect(result.collapseWhenEmpty).toBe(true);
  });
});

describe("revealPanel", () => {
  beforeEach(() => {
    useLandingPanelStore.getState().resetForTests();
  });

  it("opens the named pages and records the reveal; clearPanelReveal retires it", () => {
    const store = useLandingPanelStore.getState();
    store.setPanelOpen("page-a", false);
    store.setPanelOpen("page-b", false);

    store.revealPanel({
      landingPageIds: ["page-a", "page-b"],
      everyPage: false,
      instanceId: "sign-in-instance",
    });

    const state = useLandingPanelStore.getState();
    expect(landingPanelLayoutFor(state, "page-a").panelOpen).toBe(true);
    expect(landingPanelLayoutFor(state, "page-b").panelOpen).toBe(true);
    // A page it did not name keeps its own layout.
    expect(state.fallbackLayout?.panelOpen ?? false).toBe(false);
    expect(state.panelReveal).toBe("sign-in-instance");

    state.clearPanelReveal();
    expect(useLandingPanelStore.getState().panelReveal).toBeNull();
  });

  it("with everyPage opens the named pages AND every other - each keyed layout and the fallback - and still records the reveal", () => {
    const store = useLandingPanelStore.getState();
    store.setPanelOpen("page-closed", false);

    store.revealPanel({
      landingPageIds: ["page-initiating"],
      everyPage: true,
      instanceId: "sign-in-instance",
    });

    const state = useLandingPanelStore.getState();
    expect(landingPanelLayoutFor(state, "page-closed").panelOpen).toBe(true);
    expect(landingPanelLayoutFor(state, "page-never-seen").panelOpen).toBe(
      true,
    );
    // The initiating page still records a layout of its own.
    expect(state.layoutsByLandingPageId["page-initiating"]?.panelOpen).toBe(
      true,
    );
    expect(state.panelReveal).toBe("sign-in-instance");
  });

  it("does not persist the reveal", async () => {
    useLandingPanelStore.getState().revealPanel({
      landingPageIds: [],
      everyPage: true,
      instanceId: "sign-in-instance",
    });
    await useLandingPanelStore.persist.rehydrate();
    const persisted = JSON.parse(
      window.localStorage.getItem(
        useLandingPanelStore.persist.getOptions().name ?? "",
      ) ?? "{}",
    ) as { state?: Record<string, unknown> };
    expect(persisted.state).not.toHaveProperty("panelReveal");
  });
});

describe("resolveLandingTerminalLaunchCwd", () => {
  const hostAHome: LandingTerminalHostContext = {
    hostId: HOST_A,
    homeCwd: "/Users/dev",
  };
  const hostANullHome: LandingTerminalHostContext = {
    hostId: HOST_A,
    homeCwd: null,
  };
  const hostBHome: LandingTerminalHostContext = {
    hostId: HOST_B,
    homeCwd: "/Users/other",
  };

  it("prefers the primary workspace over host home", () => {
    expect(
      resolveLandingTerminalLaunchCwd("/workspace/project", hostAHome, HOST_A),
    ).toBe("/workspace/project");
  });

  it("falls back to the home directory reconciled for the terminal's host", () => {
    expect(resolveLandingTerminalLaunchCwd(null, hostAHome, HOST_A)).toBe(
      "/Users/dev",
    );
  });

  it("never returns another host's home path", () => {
    expect(resolveLandingTerminalLaunchCwd(null, hostBHome, HOST_A)).toBeNull();
    expect(resolveLandingTerminalLaunchCwd(null, hostAHome, HOST_B)).toBeNull();
  });

  it("returns null when homeCwd is bridged null or context is missing", () => {
    expect(
      resolveLandingTerminalLaunchCwd(null, hostANullHome, HOST_A),
    ).toBeNull();
    expect(resolveLandingTerminalLaunchCwd(null, null, HOST_A)).toBeNull();
    expect(resolveLandingTerminalLaunchCwd(null, hostAHome, null)).toBeNull();
  });
});

describe("adoptHostTerminal", () => {
  beforeEach(() => {
    useLandingPanelStore.getState().resetForTests();
  });

  it("rekeys a tab to the canonical terminal id returned by a capable host", () => {
    useLandingPanelStore.getState().addTab(
      tab({
        instanceId: "local",
        sessionId: "legacy-evidence",
        hostId: HOST_A,
      }),
    );
    const canonical = plainTerminal({
      terminalId: "canonical-terminal",
      hostId: HOST_A,
      launchCwd: "/host/launch",
      manualTitle: "Host title",
      runtime: {
        status: "running",
        currentCwd: "/host/live",
        activeProcessName: "bun",
      },
    });

    // Matched on instanceId + hostId only: importLegacy's canonical winner may
    // carry a different terminalId than the legacy evidence sent, and this is
    // exactly the pointer swap `adoptHostTerminal` must still perform.
    useLandingPanelStore.getState().adoptHostTerminal("local", canonical);

    expect(useLandingPanelStore.getState().tabs).toEqual([
      {
        kind: "terminal",
        instanceId: "local",
        sessionId: "canonical-terminal",
        hostId: HOST_A,
        cwd: "/host/launch",
        name: "Host title",
        titleSource: "manual",
        hostAuthorityAcknowledged: true,
        pendingCreate: false,
        sourceStoreVersion: 1,
      },
    ]);
  });

  it("leaves a tab bound to a different host untouched", () => {
    const otherHostTab = tab({
      instanceId: "local",
      sessionId: "legacy-evidence",
      hostId: HOST_B,
    });
    useLandingPanelStore.getState().addTab(otherHostTab);
    const canonical = plainTerminal({
      terminalId: "canonical-terminal",
      hostId: HOST_A,
      launchCwd: "/host/launch",
      manualTitle: null,
      runtime: { status: "dormant" },
    });

    useLandingPanelStore.getState().adoptHostTerminal("local", canonical);

    expect(useLandingPanelStore.getState().tabs).toEqual([otherHostTab]);
  });
});

describe("reconcileHostAuthoritativeLandingTerminalTabs identity reuse", () => {
  it("returns the original tab reference when acknowledged fields are unchanged", () => {
    const seed = tab({
      instanceId: "shared",
      sessionId: "terminal-1",
      hostId: HOST_A,
    });
    const projection = plainTerminal({
      terminalId: "terminal-1",
      hostId: HOST_A,
      launchCwd: "/host/launch",
      manualTitle: "Host title",
      runtime: {
        status: "running",
        currentCwd: "/host/live",
        activeProcessName: "bun",
      },
    });
    const first = reconcileHostAuthoritativeLandingTerminalTabs({
      tabs: [seed],
      hostId: HOST_A,
      terminals: [projection],
      excludedTerminalKeys: new Set(),
      mintInstanceId: () => "unused",
      providerLoginProviderFor: () => null,
    }).tabs[0];

    const second = reconcileHostAuthoritativeLandingTerminalTabs({
      tabs: [first],
      hostId: HOST_A,
      terminals: [projection],
      excludedTerminalKeys: new Set(),
      mintInstanceId: () => "unused",
      providerLoginProviderFor: () => null,
    });

    // Stream frames bump `projectionSequence` constantly, so an object
    // rebuilt on every pass would re-render every tab consumer for data that
    // never actually changed.
    expect(second.tabs[0]).toBe(first);

    const renamed = plainTerminal({
      terminalId: "terminal-1",
      hostId: HOST_A,
      launchCwd: "/host/launch",
      manualTitle: "Renamed on host",
      runtime: {
        status: "running",
        currentCwd: "/host/live",
        activeProcessName: "bun",
      },
    });
    const afterRename = reconcileHostAuthoritativeLandingTerminalTabs({
      tabs: [first],
      hostId: HOST_A,
      terminals: [renamed],
      excludedTerminalKeys: new Set(),
      mintInstanceId: () => "unused",
      providerLoginProviderFor: () => null,
    });

    expect(afterRename.tabs[0]).not.toBe(first);
    expect(afterRename.tabs[0]?.name).toBe("Renamed on host");
  });
});

/**
 * The tombstone's provenance is what lets the drain tell an absent plain
 * projection apart from a dead session. These pin the mapping itself, so the
 * shape assertions in the drain suites are reading a spec rather than a
 * tautology.
 */
describe("close tombstone provenance", () => {
  // Tombstones are durable by design, so they survive into the next test unless
  // the store is reset - and a leaked one reads as this test having written two.
  beforeEach(() => {
    useLandingPanelStore.getState().resetForTests();
  });

  it("records the acknowledgement that makes an absent projection proof of death", () => {
    const store = useLandingPanelStore.getState();
    store.addTab({
      ...tab({ instanceId: "ack", sessionId: "s-ack", hostId: HOST_A }),
      hostAuthorityAcknowledged: true,
    });

    store.closeTab("draft-a", "ack");

    expect(useLandingPanelStore.getState().pendingKills).toEqual([
      {
        kind: "terminal",
        hostId: HOST_A,
        sessionId: "s-ack",
        hostAuthorityAcknowledged: true,
        pendingCreate: false,
      },
    ]);
  });

  it("records a create that had not settled", () => {
    const store = useLandingPanelStore.getState();
    store.addTab({
      ...tab({ instanceId: "new", sessionId: "s-new", hostId: HOST_A }),
      pendingCreate: true,
    });

    store.closeTab("draft-a", "new");

    // The session id is the one the CLIENT handed `terminal.plain.create`, so
    // the terminal that lands after this close is exactly the one named here.
    expect(useLandingPanelStore.getState().pendingKills).toEqual([
      {
        kind: "terminal",
        hostId: HOST_A,
        sessionId: "s-new",
        hostAuthorityAcknowledged: false,
        pendingCreate: true,
      },
    ]);
  });

  it("records a legacy session as unacknowledged, not as a settled plain terminal", () => {
    const store = useLandingPanelStore.getState();
    store.addTab(
      tab({ instanceId: "legacy", sessionId: "s-legacy", hostId: HOST_B }),
    );

    store.closeTab("draft-a", "legacy");

    expect(useLandingPanelStore.getState().pendingKills).toEqual([
      {
        kind: "terminal",
        hostId: HOST_B,
        sessionId: "s-legacy",
        hostAuthorityAcknowledged: false,
        pendingCreate: false,
      },
    ]);
  });

  it("parses a tombstone written before provenance existed conservatively on BOTH fields", () => {
    // The conservative reading on purpose - and the two fields are conservative
    // in OPPOSITE directions.
    //
    // Acknowledgement defaults to `false`: defaulting it to `true` would hand
    // every pre-existing tombstone the clear-on-absent-projection shortcut this
    // change exists to withdraw.
    //
    // `pendingCreate` defaults to TRUE, because it is what buys the reprieve on
    // a `killed: false` answer. At `false`, a record persisted by an older build
    // while its `terminal.plain.create` was still in flight would be cleared by
    // the first "already gone" answer after the update, and the create landing
    // afterwards leaves a live PTY with nothing owed against it. Only ABSENCE
    // means unknown; an explicit `false` is believed.
    const restored = parsePersistedLandingPanelState({
      tabs: [],
      activeInstanceId: null,
      pendingKills: [
        { hostId: HOST_A, sessionId: "s-old" },
        {
          hostId: HOST_A,
          sessionId: "s-settled",
          hostAuthorityAcknowledged: true,
          pendingCreate: false,
        },
      ],
    });

    expect(restored.pendingKills).toEqual([
      {
        kind: "terminal",
        hostId: HOST_A,
        sessionId: "s-old",
        hostAuthorityAcknowledged: false,
        pendingCreate: true,
      },
      {
        kind: "terminal",
        hostId: HOST_A,
        sessionId: "s-settled",
        hostAuthorityAcknowledged: true,
        pendingCreate: false,
      },
    ]);
  });

  it("coerces non-boolean provenance rather than trusting persisted JSON", () => {
    const restored = parsePersistedLandingPanelState({
      tabs: [],
      activeInstanceId: null,
      pendingKills: [
        {
          hostId: HOST_A,
          sessionId: "s-junk",
          hostAuthorityAcknowledged: "yes",
          pendingCreate: 1,
        },
      ],
    });

    expect(restored.pendingKills).toEqual([
      {
        kind: "terminal",
        hostId: HOST_A,
        sessionId: "s-junk",
        hostAuthorityAcknowledged: false,
        pendingCreate: false,
      },
    ]);
  });
});
