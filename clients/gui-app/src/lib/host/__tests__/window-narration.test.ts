import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import type {
  HostLeaseSnapshot,
  SelectionIncompatibility,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  admitTaggedRemoteOpen,
  CURRENT_PACKAGED_HOST_ADMISSION_FIXTURE,
} from "@traycer-clients/shared/test-fixtures/tagged-host-admission";
import {
  deriveNoHostVariant,
  deriveWindowNarration,
  findLease,
  hostUpdateActionApplies,
  hostUpdateSkew,
  isServingLease,
  windowNarrationAwaitsDiscovery,
  type WindowNarrationInput,
} from "@/lib/host/window-narration";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import { useWindowNarration } from "@/hooks/host/use-window-narration";
import {
  noteHostDoorState,
  useHostDoorStateStore,
} from "@/stores/host/host-door-state-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { poolSessionPresence } from "@traycer-clients/shared/host-transport/remote/pool-session-presence";

const windowNarrationBinding = vi.hoisted(() => ({
  directory: {
    hasConcludedDiscovery: () => true,
    awaitsFirstListing: () => false,
    hasFailedDiscovery: () => false,
    getLocalHostId: () => null,
    onChange: () => ({ dispose: () => undefined }),
  },
}));

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostBinding: () => ({ directory: windowNarrationBinding.directory }),
  };
});

vi.mock("@/hooks/host/use-host-previous-account", () => ({
  useHostPreviousAccount: () => null,
}));

function incompatibility(
  overrides: Partial<SelectionIncompatibility>,
): SelectionIncompatibility {
  return {
    code: "protocol-major-behind",
    hostVersion: "1.0.0",
    minSupportedVersion: "1.2.0",
    clientCompatibility: null,
    ...overrides,
  };
}

function lease(overrides: Partial<HostLeaseSnapshot>): HostLeaseSnapshot {
  const base = {
    hostId: "host-a",
    status: "connecting" as const,
    dead: null,
  };
  return { ...base, ...overrides } as HostLeaseSnapshot;
}

function deadLease(
  hostId: string,
  dead: HostLeaseSnapshot["dead"],
): HostLeaseSnapshot {
  return { hostId, status: "dead", dead } as HostLeaseSnapshot;
}

function baseInput(
  overrides: Partial<WindowNarrationInput>,
): WindowNarrationInput {
  return {
    attached: true,
    effectiveHostId: null,
    targetHostId: null,
    leases: [],
    hasBeenServed: false,
    servedByComputer: false,
    // Desktop can boot a local host, making launch grace possible.
    localHostExpected: true,
    // Assume discovery has answered even when the fleet is empty.
    discoveryConcluded: true,
    discoveryFailed: false,
    // Restart grace also needs the target to match this machine's ID.
    localHostId: "host-local",
    ...overrides,
  };
}

describe("isServingLease", () => {
  it("is false for a null lease", () => {
    expect(isServingLease(null)).toBe(false);
  });

  it("is true for ready and degraded", () => {
    expect(isServingLease(lease({ status: "ready", dead: null }))).toBe(true);
    expect(isServingLease(lease({ status: "degraded", dead: null }))).toBe(
      true,
    );
  });

  it("is false for connecting, restarting-expected, and dead", () => {
    expect(isServingLease(lease({ status: "connecting", dead: null }))).toBe(
      false,
    );
    expect(
      isServingLease(lease({ status: "restarting-expected", dead: null })),
    ).toBe(false);
    expect(isServingLease(deadLease("host-a", { reason: "offline" }))).toBe(
      false,
    );
  });
});

describe("findLease", () => {
  it("returns null for a null hostId", () => {
    expect(findLease([lease({ hostId: "host-a" })], null)).toBeNull();
  });

  it("finds by hostId, else null", () => {
    const leases = [lease({ hostId: "host-a" }), lease({ hostId: "host-b" })];
    expect(findLease(leases, "host-b")?.hostId).toBe("host-b");
    expect(findLease(leases, "host-z")).toBeNull();
  });
});

describe("deriveWindowNarration", () => {
  it("is silent when not attached, regardless of the rest of the input", () => {
    const state = deriveWindowNarration(
      baseInput({
        attached: false,
        effectiveHostId: null,
        hasBeenServed: false,
        leases: [deadLease("host-a", { reason: "offline" })],
      }),
    );
    expect(state).toEqual({ kind: "silent" });
  });

  it("narrates no-usable-host on ∅ once the window has been served (the ∅ arm)", () => {
    const state = deriveWindowNarration(
      baseInput({
        attached: true,
        effectiveHostId: null,
        hasBeenServed: true,
      }),
    );
    expect(state).toEqual({
      kind: "narrating",
      cause: "no-usable-host",
      variant: { kind: "offline" },
    });
  });

  describe("the pre-serve ∅ grace", () => {
    /**
     * Before first service, attachment can precede fleet publication and a
     * local restart can leave no incumbent. Empty or unsettled leases are
     * inconclusive. A dead lease normally ends launch grace, unless a
     * local target is restarting and the verdict is merely offline.
     */
    it("narrates cold-start when nothing has concluded yet (empty fleet at launch)", () => {
      const state = deriveWindowNarration(
        baseInput({
          attached: true,
          effectiveHostId: null,
          hasBeenServed: false,
          leases: [],
        }),
      );
      expect(state).toEqual({
        kind: "narrating",
        cause: "cold-start",
        variant: { kind: "offline" },
      });
    });

    it("narrates cold-start while the local host is cycling (restarting-expected)", () => {
      const state = deriveWindowNarration(
        baseInput({
          attached: true,
          effectiveHostId: null,
          hasBeenServed: false,
          leases: [lease({ hostId: "host-a", status: "restarting-expected" })],
        }),
      );
      expect(state).toEqual({
        kind: "narrating",
        cause: "cold-start",
        variant: { kind: "offline" },
      });
    });

    it("yields to the ∅ scan as soon as ANY lease is dead - a conclusion is a verdict", () => {
      const state = deriveWindowNarration(
        baseInput({
          attached: true,
          effectiveHostId: null,
          hasBeenServed: false,
          leases: [deadLease("host-a", { reason: "offline" })],
        }),
      );
      expect(state).toEqual({
        kind: "narrating",
        cause: "no-usable-host",
        variant: { kind: "offline" },
      });
    });

    it("holds the grace through a dead lease while the TARGET is restarting - the authority is waiting on purpose", () => {
      // The authority briefly declines a usable remote to avoid switching twice
      // while an unproven local target restarts. A retired host must not turn
      // that wait into an outage.
      const state = deriveWindowNarration(
        baseInput({
          attached: true,
          effectiveHostId: null,
          hasBeenServed: false,
          targetHostId: "host-local",
          leases: [
            lease({ hostId: "host-local", status: "restarting-expected" }),
            lease({ hostId: "host-remote", status: "ready" }),
            deadLease("host-retired", { reason: "offline" }),
          ],
        }),
      );
      expect(state).toEqual({
        kind: "narrating",
        cause: "cold-start",
        variant: { kind: "offline" },
      });
    });

    it("P2 FIX - yields to an ACTIONABLE verdict even while the target is restarting: an incompatible other host still gets update-host", () => {
      // The restart status can last 15 minutes, well beyond the authority's
      // 20-second hold. The startup card still offers Retry, but hiding an
      // actionable update could block the user for the whole outage.
      const detail = {
        code: "protocol-major-behind",
        hostVersion: "1.2.3",
        minSupportedVersion: "1.3.0",
        clientCompatibility: null,
      } as const;
      const state = deriveWindowNarration(
        baseInput({
          attached: true,
          effectiveHostId: null,
          hasBeenServed: false,
          targetHostId: "host-local",
          leases: [
            lease({ hostId: "host-local", status: "restarting-expected" }),
            deadLease("host-remote", { reason: "incompatible", detail }),
          ],
        }),
      );
      expect(state).toEqual({
        kind: "narrating",
        cause: "no-usable-host",
        variant: {
          kind: "update-host",
          hostId: "host-remote",
          isTargetHost: false,
          detail,
        },
      });
    });

    it("does not show local launch progress for a restarting remote computer", () => {
      const state = deriveWindowNarration(
        baseInput({
          attached: true,
          effectiveHostId: null,
          hasBeenServed: false,
          targetHostId: "host-local",
          localHostId: "host-local",
          leases: [
            lease({ hostId: "host-remote", status: "restarting-expected" }),
            deadLease("host-local", { reason: "offline" }),
          ],
        }),
      );
      expect(state).toEqual({
        kind: "narrating",
        cause: "no-usable-host",
        variant: { kind: "offline" },
      });
    });

    it("P2 FIX - and still holds it for a merely-offline fleet: the gate is the VERDICT, not the presence of a dead lease", () => {
      // A retired host resolves to offline, so restart grace still applies.
      const state = deriveWindowNarration(
        baseInput({
          attached: true,
          effectiveHostId: null,
          hasBeenServed: false,
          targetHostId: "host-local",
          leases: [
            lease({ hostId: "host-local", status: "restarting-expected" }),
            deadLease("host-retired", { reason: "removed" }),
          ],
        }),
      );
      expect(state).toEqual({
        kind: "narrating",
        cause: "cold-start",
        variant: { kind: "offline" },
      });
    });

    it("does not extend that exception past the first service - a restarting target after serving is the ∅ verdict", () => {
      const state = deriveWindowNarration(
        baseInput({
          attached: true,
          effectiveHostId: null,
          hasBeenServed: true,
          targetHostId: "host-local",
          leases: [
            lease({ hostId: "host-local", status: "restarting-expected" }),
            deadLease("host-retired", { reason: "offline" }),
          ],
        }),
      );
      expect(state).toEqual({
        kind: "narrating",
        cause: "no-usable-host",
        variant: { kind: "offline" },
      });
    });

    it("keeps update-host reachable at first launch - the grace must not swallow a dead incompatible host", () => {
      // A dead lease can offer an immediate fix even at launch.
      const detail = {
        code: "protocol-major-behind",
        hostVersion: "1.2.3",
        minSupportedVersion: "1.3.0",
        clientCompatibility: null,
      } as const;
      const state = deriveWindowNarration(
        baseInput({
          attached: true,
          effectiveHostId: null,
          hasBeenServed: false,
          targetHostId: "host-a",
          leases: [deadLease("host-a", { reason: "incompatible", detail })],
        }),
      );
      expect(state).toEqual({
        kind: "narrating",
        cause: "no-usable-host",
        variant: {
          kind: "update-host",
          hostId: "host-a",
          isTargetHost: true,
          detail,
        },
      });
    });

    it("does not apply on a shell that cannot boot a local host", () => {
      // Web and mobile cannot boot a local host. Once discovery answers, an
      // empty fleet means none is available.
      const state = deriveWindowNarration(
        baseInput({
          attached: true,
          effectiveHostId: null,
          hasBeenServed: false,
          leases: [],
          localHostExpected: false,
        }),
      );
      expect(state).toEqual({
        kind: "narrating",
        cause: "no-usable-host",
        variant: { kind: "offline" },
      });
    });
  });

  describe("the pre-discovery ∅ arm", () => {
    /**
     * Before the first listing, the fleet looks identical to an account with no
     * hosts. On shells without local startup grace, wait for discovery before
     * showing an offline verdict.
     */
    it("is silent on ∅ while discovery has not answered", () => {
      const state = deriveWindowNarration(
        baseInput({
          attached: true,
          effectiveHostId: null,
          leases: [],
          localHostExpected: false,
          discoveryConcluded: false,
        }),
      );
      expect(state).toEqual({ kind: "silent" });
    });

    it("is silent after a re-attach withdraws the answer, whatever this window has already served", () => {
      // An identity change clears both the fleet and the discovery answer, even
      // after service. Pending discovery can silence the window again.
      const state = deriveWindowNarration(
        baseInput({
          attached: true,
          effectiveHostId: null,
          leases: [],
          hasBeenServed: true,
          localHostExpected: false,
          discoveryConcluded: false,
        }),
      );
      expect(state).toEqual({ kind: "silent" });
    });

    it("narrates cold-start for a fleet that has answered with a connecting remote - the ∅ arm is never reached", () => {
      // Selection can use a connecting remote. This is cold start until first
      // service, then the narrator stays silent.
      const state = deriveWindowNarration(
        baseInput({
          attached: true,
          effectiveHostId: "host-a",
          leases: [
            lease({ hostId: "host-a", status: "connecting", dead: null }),
          ],
          localHostExpected: false,
          discoveryConcluded: true,
        }),
      );
      expect(state).toEqual({
        kind: "narrating",
        cause: "cold-start",
        variant: { kind: "offline" },
      });
    });

    it("does NOT wait over an incompatible lease - an actionable ∅ is not a vacuum", () => {
      // Leases and discovery are read independently. An available update must
      // remain visible while discovery is pending.
      const detail = incompatibility({});
      const state = deriveWindowNarration(
        baseInput({
          attached: true,
          effectiveHostId: null,
          targetHostId: "host-a",
          leases: [deadLease("host-a", { reason: "incompatible", detail })],
          localHostExpected: false,
          discoveryConcluded: false,
        }),
      );
      expect(state).toEqual({
        kind: "narrating",
        cause: "no-usable-host",
        variant: {
          kind: "update-host",
          hostId: "host-a",
          isTargetHost: true,
          detail,
        },
      });
    });

    it("still waits when the scan would have said offline anyway", () => {
      const state = deriveWindowNarration(
        baseInput({
          attached: true,
          effectiveHostId: null,
          leases: [deadLease("host-a", { reason: "offline" })],
          localHostExpected: false,
          discoveryConcluded: false,
        }),
      );
      expect(state).toEqual({ kind: "silent" });
    });

    it("waits over a CONNECTING lease that has not produced an effective host", () => {
      // A connecting row alone supplies neither a discovery answer nor an
      // actionable verdict.
      const state = deriveWindowNarration(
        baseInput({
          attached: true,
          effectiveHostId: null,
          leases: [lease({ hostId: "host-a", status: "connecting" })],
          localHostExpected: false,
          discoveryConcluded: false,
        }),
      );
      expect(state).toEqual({ kind: "silent" });
    });

    it("waits over a RESTARTING-EXPECTED lease on a shell with no local host", () => {
      // Restart grace requires a local target. This remote lease leaves the
      // scan offline, so pending discovery still delays the verdict.
      const state = deriveWindowNarration(
        baseInput({
          attached: true,
          effectiveHostId: null,
          targetHostId: "host-remote",
          leases: [
            lease({ hostId: "host-remote", status: "restarting-expected" }),
          ],
          localHostExpected: false,
          localHostId: null,
          discoveryConcluded: false,
        }),
      );
      expect(state).toEqual({ kind: "silent" });
    });

    it("narrates that same restarting remote once discovery concludes", () => {
      const state = deriveWindowNarration(
        baseInput({
          attached: true,
          effectiveHostId: null,
          targetHostId: "host-remote",
          leases: [
            lease({ hostId: "host-remote", status: "restarting-expected" }),
          ],
          localHostExpected: false,
          localHostId: null,
          discoveryConcluded: true,
        }),
      );
      expect(state).toEqual({
        kind: "narrating",
        cause: "no-usable-host",
        variant: { kind: "offline" },
      });
    });

    it("narrates host-list-unavailable instead of offline when discovery concluded on a failure", () => {
      const state = deriveWindowNarration(
        baseInput({
          attached: true,
          effectiveHostId: null,
          leases: [],
          localHostExpected: false,
          discoveryConcluded: true,
          discoveryFailed: true,
        }),
      );
      expect(state).toEqual({
        kind: "narrating",
        cause: "no-usable-host",
        variant: { kind: "host-list-unavailable" },
      });
    });

    it("keeps an actionable update-host verdict over a failed discovery", () => {
      const detail = incompatibility({});
      const state = deriveWindowNarration(
        baseInput({
          attached: true,
          effectiveHostId: null,
          targetHostId: "host-a",
          leases: [deadLease("host-a", { reason: "incompatible", detail })],
          localHostExpected: false,
          discoveryConcluded: true,
          discoveryFailed: true,
        }),
      );
      expect(state).toEqual({
        kind: "narrating",
        cause: "no-usable-host",
        variant: {
          kind: "update-host",
          hostId: "host-a",
          isTargetHost: true,
          detail,
        },
      });
    });

    it("keeps the desktop pre-serve cold-start grace over a failed discovery", () => {
      const state = deriveWindowNarration(
        baseInput({
          attached: true,
          effectiveHostId: null,
          leases: [],
          localHostExpected: true,
          discoveryConcluded: true,
          discoveryFailed: true,
        }),
      );
      expect(state).toEqual({
        kind: "narrating",
        cause: "cold-start",
        variant: { kind: "offline" },
      });
    });

    it("does not silence a shell that can boot a local host", () => {
      const state = deriveWindowNarration(
        baseInput({
          attached: true,
          effectiveHostId: null,
          leases: [],
          localHostExpected: true,
          discoveryConcluded: false,
        }),
      );
      expect(state).toEqual({
        kind: "narrating",
        cause: "cold-start",
        variant: { kind: "offline" },
      });
    });

    it("does not silence a window that already has an effective host", () => {
      const state = deriveWindowNarration(
        baseInput({
          attached: true,
          effectiveHostId: "host-a",
          leases: [lease({ hostId: "host-a", status: "ready", dead: null })],
          localHostExpected: false,
          discoveryConcluded: false,
        }),
      );
      expect(state).toEqual({ kind: "silent" });
      expect(
        windowNarrationAwaitsDiscovery({
          attached: true,
          effectiveHostId: "host-a",
          localHostExpected: false,
          discoveryConcluded: false,
          leases: [],
          targetHostId: null,
        }),
      ).toBe(false);
    });
  });

  describe("windowNarrationAwaitsDiscovery", () => {
    // The attach cover and narrator must share this predicate to avoid showing
    // two cards or leaving a frame empty.
    it("is false while unattached - the attach cover already owns that window", () => {
      expect(
        windowNarrationAwaitsDiscovery({
          attached: false,
          effectiveHostId: null,
          localHostExpected: false,
          discoveryConcluded: false,
          leases: [],
          targetHostId: null,
        }),
      ).toBe(false);
    });

    it("is true only for an attached ∅ on a no-local-host shell with no answer", () => {
      expect(
        windowNarrationAwaitsDiscovery({
          attached: true,
          effectiveHostId: null,
          localHostExpected: false,
          discoveryConcluded: false,
          leases: [],
          targetHostId: null,
        }),
      ).toBe(true);
      expect(
        windowNarrationAwaitsDiscovery({
          attached: true,
          effectiveHostId: null,
          localHostExpected: true,
          discoveryConcluded: false,
          leases: [],
          targetHostId: null,
        }),
      ).toBe(false);
      expect(
        windowNarrationAwaitsDiscovery({
          attached: true,
          effectiveHostId: null,
          localHostExpected: false,
          discoveryConcluded: true,
          leases: [],
          targetHostId: null,
        }),
      ).toBe(false);
    });
  });

  it("narrates cold-start when the effective host exists but has never served and is not currently serving", () => {
    const state = deriveWindowNarration(
      baseInput({
        attached: true,
        effectiveHostId: "host-a",
        leases: [lease({ hostId: "host-a", status: "connecting", dead: null })],
        hasBeenServed: false,
      }),
    );
    expect(state).toEqual({
      kind: "narrating",
      cause: "cold-start",
      variant: { kind: "offline" },
    });
  });

  /**
   * Both cold-start paths use offline so the startup card never carries
   * an update verdict about another machine.
   */
  it("stays offline at cold-start even with an incompatible lease elsewhere in the fleet", () => {
    const state = deriveWindowNarration(
      baseInput({
        attached: true,
        effectiveHostId: "host-a",
        leases: [
          lease({ hostId: "host-a", status: "connecting", dead: null }),
          deadLease("host-b", {
            reason: "incompatible",
            detail: incompatibility({}),
          }),
        ],
        hasBeenServed: false,
      }),
    );
    expect(state).toEqual({
      kind: "narrating",
      cause: "cold-start",
      variant: { kind: "offline" },
    });
  });

  it("is silent once the effective host's lease is ready", () => {
    const state = deriveWindowNarration(
      baseInput({
        attached: true,
        effectiveHostId: "host-a",
        leases: [lease({ hostId: "host-a", status: "ready", dead: null })],
        hasBeenServed: false,
      }),
    );
    expect(state).toEqual({ kind: "silent" });
  });

  it("is silent when the effective host's lease is degraded (a degraded host IS serving)", () => {
    const state = deriveWindowNarration(
      baseInput({
        attached: true,
        effectiveHostId: "host-a",
        leases: [lease({ hostId: "host-a", status: "degraded", dead: null })],
        hasBeenServed: false,
      }),
    );
    expect(state).toEqual({ kind: "silent" });
  });

  it("latches silent once served: hasBeenServed true + a merely-connecting lease stays silent", () => {
    const state = deriveWindowNarration(
      baseInput({
        attached: true,
        effectiveHostId: "host-a",
        leases: [lease({ hostId: "host-a", status: "connecting", dead: null })],
        hasBeenServed: true,
      }),
    );
    expect(state).toEqual({ kind: "silent" });
  });
});

describe("deriveNoHostVariant precedence", () => {
  it("1. names the TARGET host when it is dead-incompatible, even beside another incompatible host", () => {
    const targetDetail = incompatibility({ code: "target-behind" });
    const otherDetail = incompatibility({ code: "other-behind" });
    const leases = [
      deadLease("host-other", { reason: "incompatible", detail: otherDetail }),
      deadLease("host-target", {
        reason: "incompatible",
        detail: targetDetail,
      }),
    ];
    const variant = deriveNoHostVariant(leases, "host-target");
    expect(variant).toEqual({
      kind: "update-host",
      hostId: "host-target",
      detail: targetDetail,
      // The local update action requires the named host to be the target.
      isTargetHost: true,
    });
  });

  it("2. no target incompatibility, some other lease is dead-incompatible => update-host on it", () => {
    const detail = incompatibility({ code: "other-behind" });
    const leases = [
      deadLease("host-target", { reason: "offline" }),
      deadLease("host-other", { reason: "incompatible", detail }),
    ];
    const variant = deriveNoHostVariant(leases, "host-target");
    expect(variant).toEqual({
      kind: "update-host",
      hostId: "host-other",
      detail,
      // Updating would reprovision this machine. canManageHost checks whether
      // the target is local, but the card can name another host.
      isTargetHost: false,
    });
  });

  it("3. empty lease list => offline", () => {
    const variant = deriveNoHostVariant([], null);
    expect(variant).toEqual({ kind: "offline" });
  });
});

describe("hostUpdateSkew / hostUpdateActionApplies", () => {
  it("names the HOST as the outdated leg when the host version is behind the client", () => {
    const detail = incompatibility({ hostVersion: "1.0.0" });
    const skew = hostUpdateSkew(detail, "1.2.0");
    expect(skew.direction).toBe("host-outdated");
    expect(hostUpdateActionApplies(detail, "1.2.0")).toBe(true);
  });

  it("names the CLIENT as the outdated leg when the host version is ahead of the client, and withholds the action", () => {
    const detail = incompatibility({ hostVersion: "2.0.0" });
    const skew = hostUpdateSkew(detail, "1.2.0");
    expect(skew.direction).toBe("client-outdated");
    expect(hostUpdateActionApplies(detail, "1.2.0")).toBe(false);
  });
});

describe("update-client: the host's structured epoch rejection", () => {
  const requirement = {
    minimumCompatibilityEpoch: 2,
    observedCompatibilityEpoch: 1,
    failure: "below-minimum" as const,
    observedClientKind: "desktop",
    observedClientAppVersion: "1.1.10",
    observedClientAppVersionStatus: "valid" as const,
    minimumKnownClientAppVersion: "1.2.0-rc.2",
    upgradeChannel: "rc" as const,
  };

  it("takes precedence over the generic update-host variant on the target arm", () => {
    // Host and client versions have no shared ordering. The host's explicit
    // requirement identifies the client as the side to update.
    const variant = deriveNoHostVariant(
      [
        deadLease("host-a", {
          reason: "incompatible",
          detail: incompatibility({ clientCompatibility: requirement }),
        }),
      ],
      "host-a",
    );
    expect(variant).toEqual({
      kind: "update-client",
      hostId: "host-a",
      isTargetHost: true,
      requirement,
    });
  });

  it("takes precedence on the fallback arm too, and keeps isTargetHost false", () => {
    const variant = deriveNoHostVariant(
      [
        deadLease("host-target", { reason: "offline" }),
        deadLease("host-b", {
          reason: "incompatible",
          detail: incompatibility({ clientCompatibility: requirement }),
        }),
      ],
      "host-target",
    );
    expect(variant).toEqual({
      kind: "update-client",
      hostId: "host-b",
      isTargetHost: false,
      requirement,
    });
  });

  it.each(
    (["desktop", "mobile"] as const).flatMap((clientKind) =>
      ([true, false] as const).map((servedByPool) => ({
        clientKind,
        servedByPool,
      })),
    ),
  )(
    "uses the current floor-3 admission fatal for epoch-2 $clientKind with pool=$servedByPool",
    ({ clientKind, servedByPool }) => {
      const currentHost = CURRENT_PACKAGED_HOST_ADMISSION_FIXTURE;
      const admission = admitTaggedRemoteOpen(currentHost, {
        bearer: "",
        authz: { v: 2, grant: "fixture-host-token" },
        clientIdentity: {
          kind: clientKind,
          compatibilityEpoch: 2,
          appVersion: clientKind === "desktop" ? "1.5.4" : "1.5.5",
        },
      });
      expect(admission.kind).toBe("fatal");
      if (admission.kind !== "fatal") {
        throw new Error("the epoch-2 OPEN did not receive the floor refusal");
      }
      const clientCompatibility =
        admission.details.clientCompatibilityRequirement;
      if (clientCompatibility === undefined) {
        throw new Error("the floor refusal omitted its structured requirement");
      }
      const state = deriveWindowNarration(
        baseInput({
          effectiveHostId: null,
          targetHostId: "epoch-3-host",
          servedByPool,
          leases: [
            deadLease("epoch-3-host", {
              reason: "incompatible",
              detail: incompatibility({ clientCompatibility }),
            }),
          ],
        }),
      );

      expect(state).toEqual(
        servedByPool
          ? { kind: "silent" }
          : {
              kind: "narrating",
              cause: "no-usable-host",
              variant: {
                kind: "update-client",
                hostId: "epoch-3-host",
                isTargetHost: true,
                requirement: clientCompatibility,
              },
            },
      );
    },
  );

  it("falls back to update-host when the host said nothing structured", () => {
    // Older hosts and method-manifest mismatches can lack epoch details.
    const variant = deriveNoHostVariant(
      [
        deadLease("host-a", {
          reason: "incompatible",
          detail: incompatibility({ clientCompatibility: null }),
        }),
      ],
      "host-a",
    );
    expect(variant.kind).toBe("update-host");
  });

  it("is reachable as the ∅ verdict, and is NOT softened by the cold-start grace", () => {
    // An epoch rejection offers an immediate fix that must stay visible during
    // startup.
    const state = deriveWindowNarration(
      baseInput({
        effectiveHostId: null,
        targetHostId: "host-a",
        hasBeenServed: false,
        leases: [
          deadLease("host-a", {
            reason: "incompatible",
            detail: incompatibility({ clientCompatibility: requirement }),
          }),
        ],
      }),
    );
    expect(state).toEqual({
      kind: "narrating",
      cause: "no-usable-host",
      variant: {
        kind: "update-client",
        hostId: "host-a",
        isTargetHost: true,
        requirement,
      },
    });
  });
});

const WINDOW_NARRATION_HOST_ID = "host-window-narration";

function renderWindowNarrationHook(serving: boolean) {
  act(() => {
    useSelectionAuthorityStore.getState().applyKernelSnapshot({
      attached: true,
      targetHostId: WINDOW_NARRATION_HOST_ID,
      effectiveHostId: serving ? WINDOW_NARRATION_HOST_ID : null,
      servingPeer: serving
        ? { kind: "computer", hostId: WINDOW_NARRATION_HOST_ID }
        : null,
      noPeerPresentation: null,
      leases: [
        {
          hostId: WINDOW_NARRATION_HOST_ID,
          status: serving ? ("ready" as const) : ("connecting" as const),
          dead: null,
        },
      ],
      selectionRevision: 1,
    });
  });

  // `useHostClaim` reaches `useQueryClient()`, so every render needs a client.
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return renderHook(() => useWindowNarration(), {
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children),
  });
}

function publishPoolNarration(
  noPeerPresentation: "connecting" | "offline" | null,
  serving: boolean,
  selectionRevision: number,
): void {
  publishPoolNarrationWithLeases(
    noPeerPresentation,
    serving,
    selectionRevision,
    [],
  );
}

function publishPoolNarrationWithLeases(
  noPeerPresentation: "connecting" | "offline" | null,
  serving: boolean,
  selectionRevision: number,
  leases: readonly HostLeaseSnapshot[],
): void {
  act(() => {
    useSelectionAuthorityStore.getState().applyKernelSnapshot({
      attached: true,
      targetHostId: null,
      effectiveHostId: null,
      servingPeer: serving ? { kind: "pool" } : null,
      noPeerPresentation,
      leases,
      selectionRevision,
    });
  });
}

function renderPoolWindowNarration() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return renderHook(() => useWindowNarration(), {
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children),
  });
}

describe("useWindowNarration door states through the real stores", () => {
  afterEach(() => {
    cleanup();
    useSelectionAuthorityStore.getState().reset();
    useHostDoorStateStore.setState({ byHost: new Map() });
  });

  it("shows the connecting then offline card from the authority and closes when the pool serves", () => {
    publishPoolNarration("connecting", false, 1);
    const { result } = renderPoolWindowNarration();
    expect(result.current.narration).toEqual({
      kind: "narrating",
      cause: "cold-start",
      variant: { kind: "offline" },
      noPeerWait: true,
    });

    publishPoolNarration("offline", false, 2);
    expect(result.current.narration).toEqual({
      kind: "narrating",
      cause: "no-usable-host",
      variant: { kind: "offline" },
    });

    publishPoolNarration(null, true, 3);
    expect(result.current.narration).toEqual({ kind: "silent" });
  });

  it("is silent while another computer serves and this machine's own still starts, and keeps a cover that needs a person", () => {
    const servingHostId = "host-serving-meanwhile";
    act(() => {
      useSelectionAuthorityStore.getState().applyKernelSnapshot({
        attached: true,
        targetHostId: WINDOW_NARRATION_HOST_ID,
        effectiveHostId: WINDOW_NARRATION_HOST_ID,
        servingPeer: { kind: "computer", hostId: servingHostId },
        noPeerPresentation: null,
        leases: [
          {
            hostId: WINDOW_NARRATION_HOST_ID,
            status: "connecting",
            dead: null,
          },
          { hostId: servingHostId, status: "ready", dead: null },
        ],
        selectionRevision: 1,
      });
    });
    const { result } = renderPoolWindowNarration();
    expect(result.current.narration).toEqual({ kind: "silent" });

    act(() => {
      noteHostDoorState({
        hostId: WINDOW_NARRATION_HOST_ID,
        kind: "not-a-member",
        detail: null,
      });
    });
    expect(result.current.narration).toEqual({
      kind: "narrating",
      cause: "door-state",
      variant: { kind: "team-membership-required" },
    });
  });

  it("covers this machine's own host while nobody is signed in on it, and no other computer the app tries meanwhile", () => {
    const triedHostId = "host-tried-meanwhile";
    const select = (effectiveHostId: string, selectionRevision: number) => {
      act(() => {
        useSelectionAuthorityStore.getState().applyKernelSnapshot({
          attached: true,
          targetHostId: WINDOW_NARRATION_HOST_ID,
          effectiveHostId,
          servingPeer: { kind: "computer", hostId: effectiveHostId },
          noPeerPresentation: null,
          leases: [
            { hostId: effectiveHostId, status: "connecting", dead: null },
          ],
          selectionRevision,
        });
      });
    };
    const { result } = renderWindowNarrationHook(true);
    expect(result.current.narration).toEqual({ kind: "silent" });
    act(() => {
      for (const hostId of [triedHostId, WINDOW_NARRATION_HOST_ID])
        noteHostDoorState({ hostId, kind: "nobody-signed-in", detail: null });
    });

    select(triedHostId, 101);
    expect(result.current).toEqual({
      narration: { kind: "silent" },
      doorCoverHostId: null,
    });

    select(WINDOW_NARRATION_HOST_ID, 102);
    expect(result.current).toEqual({
      narration: {
        kind: "narrating",
        cause: "door-state",
        variant: { kind: "nobody-signed-in", hostId: WINDOW_NARRATION_HOST_ID },
      },
      doorCoverHostId: WINDOW_NARRATION_HOST_ID,
    });
  });

  it("covers a not-admitted target while no host serves", () => {
    const { result } = renderWindowNarrationHook(false);
    act(() => {
      noteHostDoorState({
        hostId: WINDOW_NARRATION_HOST_ID,
        kind: "not-admitted",
        detail: null,
      });
    });

    expect(result.current.narration).toEqual({
      kind: "narrating",
      cause: "door-state",
      variant: { kind: "not-admitted" },
    });
  });

  it("keeps the not-admitted cover over a ready host that has served this window", () => {
    const { result } = renderWindowNarrationHook(true);
    act(() => {
      noteHostDoorState({
        hostId: WINDOW_NARRATION_HOST_ID,
        kind: "not-admitted",
        detail: null,
      });
    });

    expect(result.current.narration).toEqual({
      kind: "narrating",
      cause: "door-state",
      variant: { kind: "not-admitted" },
    });
  });

  it("uses the token-unavailable cover while nothing serves", () => {
    const { result } = renderWindowNarrationHook(false);
    act(() => {
      noteHostDoorState({
        hostId: WINDOW_NARRATION_HOST_ID,
        kind: "token-unavailable",
        detail: null,
      });
    });

    expect(result.current.narration).toEqual({
      kind: "narrating",
      cause: "door-state",
      variant: { kind: "token-unavailable", hostId: WINDOW_NARRATION_HOST_ID },
    });
  });

  it("uses the keys-unavailable cover while nothing serves", () => {
    const { result } = renderWindowNarrationHook(false);
    act(() => {
      noteHostDoorState({
        hostId: WINDOW_NARRATION_HOST_ID,
        kind: "keys-unavailable",
        detail: null,
      });
    });

    expect(result.current.narration).toEqual({
      kind: "narrating",
      cause: "door-state",
      variant: { kind: "keys-unavailable", hostId: WINDOW_NARRATION_HOST_ID },
    });
  });

  it("uses the clock-skew cover while nothing serves", () => {
    const { result } = renderWindowNarrationHook(false);
    act(() => {
      noteHostDoorState({
        hostId: WINDOW_NARRATION_HOST_ID,
        kind: "clock-skew",
        detail: null,
      });
    });

    expect(result.current.narration).toEqual({
      kind: "narrating",
      cause: "door-state",
      variant: { kind: "clock-skew", hostId: WINDOW_NARRATION_HOST_ID },
    });
  });

  it("uses the token-expired cover while nothing serves", () => {
    const { result } = renderWindowNarrationHook(false);
    act(() => {
      noteHostDoorState({
        hostId: WINDOW_NARRATION_HOST_ID,
        kind: "token-expired",
        detail: null,
      });
    });

    expect(result.current.narration).toEqual({
      kind: "narrating",
      cause: "door-state",
      variant: { kind: "token-expired", hostId: WINDOW_NARRATION_HOST_ID },
    });
  });

  it("uses the enrolment-broken cover while nothing serves", () => {
    const { result } = renderWindowNarrationHook(false);
    act(() => {
      noteHostDoorState({
        hostId: WINDOW_NARRATION_HOST_ID,
        kind: "enrolment-broken",
        detail: null,
      });
    });

    expect(result.current.narration).toEqual({
      kind: "narrating",
      cause: "door-state",
      variant: { kind: "enrolment-broken", hostId: WINDOW_NARRATION_HOST_ID },
    });
  });

  it("uses the membership-removed cover while nothing serves", () => {
    const { result } = renderWindowNarrationHook(false);
    act(() => {
      noteHostDoorState({
        hostId: WINDOW_NARRATION_HOST_ID,
        kind: "membership-removed",
        detail: null,
      });
    });

    expect(result.current.narration).toEqual({
      kind: "narrating",
      cause: "door-state",
      variant: { kind: "membership-removed", hostId: WINDOW_NARRATION_HOST_ID },
    });
  });

  it("keeps the current offline result for host-claimed while nothing serves", () => {
    const { result } = renderWindowNarrationHook(false);
    act(() => {
      noteHostDoorState({
        hostId: WINDOW_NARRATION_HOST_ID,
        kind: "host-claimed",
        detail: null,
      });
    });

    expect(result.current.narration).toEqual({
      kind: "narrating",
      cause: "no-usable-host",
      variant: { kind: "offline" },
    });
  });

  it("covers an older host with the update cover while nothing serves", () => {
    const { result } = renderWindowNarrationHook(false);
    act(() => {
      noteHostDoorState({
        hostId: WINDOW_NARRATION_HOST_ID,
        kind: "older-host",
        detail: null,
      });
    });

    expect(result.current.narration).toEqual({
      kind: "narrating",
      cause: "no-usable-host",
      variant: {
        kind: "update-host",
        hostId: WINDOW_NARRATION_HOST_ID,
        isTargetHost: true,
        detail: {
          code: "older-host",
          hostVersion: null,
          minSupportedVersion: MINIMUM_HOST_VERSION,
          clientCompatibility: null,
        },
      },
    });
  });

  it("shows the reason code for an unrecognised refusal while nothing serves", () => {
    const { result } = renderWindowNarrationHook(false);
    act(() => {
      noteHostDoorState({
        hostId: WINDOW_NARRATION_HOST_ID,
        kind: "unrecognised-refusal",
        detail: { code: "UNAUTHORIZED", doorReason: "some_future_reason" },
      });
    });

    expect(result.current.narration).toEqual({
      kind: "narrating",
      cause: "no-usable-host",
      variant: { kind: "unrecognised-refusal", code: "UNAUTHORIZED" },
    });
  });

  it("uses the team-membership cover for not-a-member while nothing serves", () => {
    const { result } = renderWindowNarrationHook(false);
    act(() => {
      noteHostDoorState({
        hostId: WINDOW_NARRATION_HOST_ID,
        kind: "not-a-member",
        detail: null,
      });
    });

    expect(result.current.narration).toEqual({
      kind: "narrating",
      cause: "door-state",
      variant: { kind: "team-membership-required" },
    });
  });

  it("keeps the no-door result when access checks are delayed", () => {
    const { result } = renderWindowNarrationHook(false);
    act(() => {
      noteHostDoorState({
        hostId: WINDOW_NARRATION_HOST_ID,
        kind: "access-check-delayed",
        detail: null,
      });
    });

    expect(result.current.narration).toEqual({
      kind: "narrating",
      cause: "no-usable-host",
      variant: { kind: "offline" },
    });
  });

  it("shows the current stopped card over a stale held answer", () => {
    const state = deriveWindowNarration(
      baseInput({
        attached: true,
        effectiveHostId: WINDOW_NARRATION_HOST_ID,
        targetHostId: WINDOW_NARRATION_HOST_ID,
        doorState: {
          hostId: WINDOW_NARRATION_HOST_ID,
          kind: "local-record-stalled",
          detail: null,
        },
        previousAccount: {
          held: true,
          planRef: "old-plan",
          settings: [],
          signIns: 0,
        },
      }),
    );

    expect(state).toEqual({
      kind: "narrating",
      cause: "local-record-stalled",
      variant: { kind: "offline" },
    });
  });

  it("is silent when an unrecognised refusal arrives after the host has served", () => {
    const { result } = renderWindowNarrationHook(true);
    act(() => {
      noteHostDoorState({
        hostId: WINDOW_NARRATION_HOST_ID,
        kind: "unrecognised-refusal",
        detail: { code: "UNAUTHORIZED", doorReason: "some_future_reason" },
      });
    });

    expect(result.current.narration).toEqual({ kind: "silent" });
  });
});

describe("useWindowNarration when Traycer cloud refuses this app's version", () => {
  const POOL_USER = "user-1";
  const poolDoor = () =>
    poolSessionPresence.versionDoor(POOL_HOST_ID, POOL_USER);

  function poolNamesAppAsOutdated(): void {
    act(() => {
      poolDoor().refused({
        code: "INCOMPATIBLE",
        reason: "refused",
        incompatibleMethods: null,
        upgradeGuidance: {
          clientShouldUpgrade: true,
          hostShouldUpgrade: false,
        },
      });
    });
  }

  afterEach(() => {
    cleanup();
    poolDoor().admitted();
    useSelectionAuthorityStore.getState().reset();
  });

  it("shows the connecting card while the wait runs, then asks for the update once it runs out", () => {
    poolNamesAppAsOutdated();
    publishPoolNarration("connecting", false, 1);
    const { result } = renderPoolWindowNarration();
    expect(result.current.narration).toEqual({
      kind: "narrating",
      cause: "cold-start",
      variant: { kind: "offline" },
      noPeerWait: true,
    });

    publishPoolNarration("offline", false, 2);

    expect(result.current.narration).toEqual({
      kind: "narrating",
      cause: "no-usable-host",
      variant: { kind: "update-client-for-pool" },
    });
  });

  it("goes silent once the pool admits the app and serves", () => {
    poolNamesAppAsOutdated();
    publishPoolNarration("offline", false, 1);
    const { result } = renderPoolWindowNarration();
    expect(result.current.narration).toMatchObject({
      variant: { kind: "update-client-for-pool" },
    });

    act(() => {
      poolDoor().admitted();
    });
    publishPoolNarration(null, true, 2);

    expect(result.current.narration).toEqual({ kind: "silent" });
  });

  it("shows the update card as soon as the refusal arrives after the wait ran out", () => {
    publishPoolNarration("offline", false, 1);
    const { result } = renderPoolWindowNarration();
    expect(result.current.narration).toMatchObject({
      variant: { kind: "offline" },
    });

    poolNamesAppAsOutdated();

    expect(result.current.narration).toEqual({
      kind: "narrating",
      cause: "no-usable-host",
      variant: { kind: "update-client-for-pool" },
    });
  });

  it("keeps today's offline card when the refusal names the pool as the side to update", () => {
    act(() => {
      poolDoor().refused({
        code: "INCOMPATIBLE",
        reason: "refused",
        incompatibleMethods: null,
        upgradeGuidance: {
          clientShouldUpgrade: false,
          hostShouldUpgrade: true,
        },
      });
    });
    publishPoolNarration("offline", false, 1);
    const { result } = renderPoolWindowNarration();

    expect(result.current.narration).toEqual({
      kind: "narrating",
      cause: "no-usable-host",
      variant: { kind: "offline" },
    });
  });

  it("keeps the update a computer's incompatible lease names ahead of the pool's", () => {
    poolNamesAppAsOutdated();
    publishPoolNarrationWithLeases("offline", false, 1, [
      deadLease("host-a", {
        reason: "incompatible",
        detail: incompatibility({ clientCompatibility: null }),
      }),
    ]);
    const { result } = renderPoolWindowNarration();

    expect(result.current.narration).toMatchObject({
      kind: "narrating",
      variant: { kind: "update-host", hostId: "host-a" },
    });
  });
});
