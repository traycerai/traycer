import { describe, expect, it } from "vitest";
import {
  describeUpdateOperation,
  operationProgressBytes,
  operationProgressPercent,
  showsProgressBar,
} from "@/components/home/host-update-operation-copy";
import {
  UNKNOWN_FLEET_UPDATE_VIEW,
  type FleetUpdateView,
} from "@/lib/host/fleet-update/fleet-update-view";
import type { HostBusyBreakdownV2 } from "@traycer/protocol/host/status/index";

// The retained-phase copy. `describeUpdateOperation` is the one place a
// `lastKnownKind` becomes the "Last seen: …" sentence, and
// `needsQualifiedMarker` must be false for it — the sentence already carries
// the qualification, and a caller appending its own "(last known)" would say
// the same thing twice.

function retainedView(overrides: Partial<FleetUpdateView>): FleetUpdateView {
  return {
    ...UNKNOWN_FLEET_UPDATE_VIEW,
    kind: "unknown",
    qualified: true,
    lastKnownKind: "downloading",
    lastObservedAtMs: 1_000,
    targetVersion: "1.9.0",
    ...overrides,
  };
}

describe("describeUpdateOperation — retained last-known phase copy", () => {
  it('reads "Last seen: Downloading update to v…" for a retained downloading phase', () => {
    const copy = describeUpdateOperation({
      view: retainedView({}),
      hostName: "host-a",
      cliFloorBlocked: false,
    });
    expect(copy.primary).toBe("Last seen: Downloading update to v1.9.0");
  });

  it("needsQualifiedMarker is FALSE for a retained-phase sentence — it already carries the qualification inline", () => {
    const copy = describeUpdateOperation({
      view: retainedView({}),
      hostName: "host-a",
      cliFloorBlocked: false,
    });
    expect(copy.needsQualifiedMarker).toBe(false);
  });

  it('a bare unknown with NO retained phase reads the generic "Update state unknown" and DOES need the marker', () => {
    const copy = describeUpdateOperation({
      view: {
        ...UNKNOWN_FLEET_UPDATE_VIEW,
        qualified: true,
      },
      hostName: "host-a",
      cliFloorBlocked: false,
    });
    expect(copy.primary).toBe("Update state unknown");
    expect(copy.needsQualifiedMarker).toBe(true);
  });

  it("a LIVE qualified view (e.g. indeterminate liveness) still needs the marker — carriesQualificationInline requires kind === 'unknown'", () => {
    const copy = describeUpdateOperation({
      view: {
        ...UNKNOWN_FLEET_UPDATE_VIEW,
        kind: "downloading",
        qualified: true,
        targetVersion: "1.9.0",
      },
      hostName: "host-a",
      cliFloorBlocked: false,
    });
    expect(copy.primary).toBe("Downloading update to v1.9.0");
    expect(copy.needsQualifiedMarker).toBe(true);
  });

  it("a retained IDLE phase reads without a target version suffix, since idle names no target", () => {
    const copy = describeUpdateOperation({
      view: retainedView({ lastKnownKind: "idle", targetVersion: null }),
      hostName: "host-a",
      cliFloorBlocked: false,
    });
    expect(copy.primary).toBe("Last seen: Host is up to date");
  });

  it("a retained `unknown` lastKnownKind (unreachable through normal projection, but a table this switch must still cover) falls back to the generic sentence", () => {
    const copy = describeUpdateOperation({
      view: retainedView({ lastKnownKind: "unknown" }),
      hostName: "host-a",
      cliFloorBlocked: false,
    });
    expect(copy.primary).toBe("Update state unknown");
  });
});

// The coarse `updateProgress` marker's own view kind. `updating` is the
// marker's whole vocabulary for "in flight, phase unknown" — the legacy
// `traycer host update` path names no finer phase, so the sentence must not
// pretend to one either.
describe("describeUpdateOperation — the coarse 'updating' kind", () => {
  it('with no target version, reads "Updating host"', () => {
    const copy = describeUpdateOperation({
      view: {
        ...UNKNOWN_FLEET_UPDATE_VIEW,
        kind: "updating",
        qualified: false,
        progress: { kind: "indeterminate", bytes: null, totalBytes: null },
      },
      hostName: "host-a",
      cliFloorBlocked: false,
    });
    expect(copy.primary).toBe("Updating host");
  });

  it('with a target version, reads "Updating host to v<target>"', () => {
    const copy = describeUpdateOperation({
      view: {
        ...UNKNOWN_FLEET_UPDATE_VIEW,
        kind: "updating",
        qualified: false,
        targetVersion: "2.1.0",
        progress: { kind: "indeterminate", bytes: null, totalBytes: null },
      },
      hostName: "host-a",
      cliFloorBlocked: false,
    });
    expect(copy.primary).toBe("Updating host to v2.1.0");
  });

  it("showsProgressBar is true for an updating view with indeterminate progress", () => {
    const view: FleetUpdateView = {
      ...UNKNOWN_FLEET_UPDATE_VIEW,
      kind: "updating",
      qualified: false,
      progress: { kind: "indeterminate", bytes: null, totalBytes: null },
    };
    expect(showsProgressBar(view)).toBe(true);
  });
});

// Measured byte progress must render independently of percentage — both
// bytes-only and percent+bytes — and never on the `none` arm.
describe("operationProgressBytes / operationProgressPercent", () => {
  it("bytes-only (percent absent): operationProgressBytes renders, operationProgressPercent is null", () => {
    const view: FleetUpdateView = {
      ...UNKNOWN_FLEET_UPDATE_VIEW,
      kind: "downloading",
      progress: {
        kind: "indeterminate",
        bytes: 80_000_000,
        totalBytes: 200_000_000,
      },
    };
    expect(operationProgressPercent(view)).toBeNull();
    expect(operationProgressBytes(view)).not.toBeNull();
  });

  it("percent + bytes both present: both render", () => {
    const view: FleetUpdateView = {
      ...UNKNOWN_FLEET_UPDATE_VIEW,
      kind: "downloading",
      progress: {
        kind: "determinate",
        percent: 42.4,
        bytes: 80_000_000,
        totalBytes: 200_000_000,
      },
    };
    expect(operationProgressPercent(view)).toBe(42);
    expect(operationProgressBytes(view)).not.toBeNull();
  });

  it("progress.kind: 'none' renders neither, regardless of any stray bytes value", () => {
    const view: FleetUpdateView = {
      ...UNKNOWN_FLEET_UPDATE_VIEW,
      kind: "idle",
      progress: { kind: "none" },
    };
    expect(operationProgressPercent(view)).toBeNull();
    expect(operationProgressBytes(view)).toBeNull();
  });

  it("no bytes measured at all: operationProgressBytes is null", () => {
    const view: FleetUpdateView = {
      ...UNKNOWN_FLEET_UPDATE_VIEW,
      kind: "downloading",
      progress: { kind: "indeterminate", bytes: null, totalBytes: null },
    };
    expect(operationProgressBytes(view)).toBeNull();
  });
});

// showsProgressBar: shared by the banner and the Overview card. A live
// operation draws the bar; a RETAINED phase ("Last seen: …") must not — an
// animated indeterminate bar is a present-tense claim no amount of qualifying
// copy beside it withdraws. The measured numbers still render regardless
// (that is `operationProgressBytes`/`operationProgressPercent`, unaffected by
// this predicate).
describe("showsProgressBar", () => {
  it("a LIVE indeterminate operation shows the bar", () => {
    const view: FleetUpdateView = {
      ...UNKNOWN_FLEET_UPDATE_VIEW,
      kind: "downloading",
      progress: { kind: "indeterminate", bytes: 80_000_000, totalBytes: null },
    };
    expect(showsProgressBar(view)).toBe(true);
  });

  it("a RETAINED (unknown + lastKnownKind) view with measured bytes shows NO bar, even though the byte text still renders", () => {
    const view: FleetUpdateView = {
      ...UNKNOWN_FLEET_UPDATE_VIEW,
      kind: "unknown",
      qualified: true,
      lastKnownKind: "downloading",
      lastObservedAtMs: 1_000,
      progress: {
        kind: "indeterminate",
        bytes: 80_000_000,
        totalBytes: 200_000_000,
      },
    };
    expect(showsProgressBar(view)).toBe(false);
    // The numbers are a different question and are unaffected by this gate.
    expect(operationProgressBytes(view)).not.toBeNull();
  });

  it("progress.kind: 'none' never shows a bar", () => {
    const view: FleetUpdateView = {
      ...UNKNOWN_FLEET_UPDATE_VIEW,
      kind: "idle",
      progress: { kind: "none" },
    };
    expect(showsProgressBar(view)).toBe(false);
  });

  it("waiting-for-work never shows a bar even with progress present — a live parked bar would read as a stall", () => {
    const view: FleetUpdateView = {
      ...UNKNOWN_FLEET_UPDATE_VIEW,
      kind: "waiting-for-work",
      progress: { kind: "indeterminate", bytes: null, totalBytes: null },
    };
    expect(showsProgressBar(view)).toBe(false);
  });

  it("a LIVE determinate operation shows the bar", () => {
    const view: FleetUpdateView = {
      ...UNKNOWN_FLEET_UPDATE_VIEW,
      kind: "downloading",
      progress: {
        kind: "determinate",
        percent: 42,
        bytes: null,
        totalBytes: null,
      },
    };
    expect(showsProgressBar(view)).toBe(true);
  });
});

/**
 * The CLI-floor substitution belongs to a work park only. A zero or unknown
 * session count stays unquantified; an unmet floor names its own remedy. The
 * mounted Overview pins where this surface gets the floor finding, and the
 * banner suites pin that it has no floor lane.
 */
describe("describeUpdateOperation — a work park under an unmet CLI floor", () => {
  function parkView(blockingSessionCount: number | null): FleetUpdateView {
    return {
      ...UNKNOWN_FLEET_UPDATE_VIEW,
      kind: "waiting-for-work",
      qualified: false,
      targetVersion: "1.3.0-rc.3",
      blockingSessionCount,
    };
  }

  it("names the command-line tools and points at installation help, NOT the session count", () => {
    const copy = describeUpdateOperation({
      view: parkView(0),
      hostName: "host-a",
      cliFloorBlocked: true,
    });
    expect(copy.primary).toBe(
      "Update waits for Traycer's command-line tools to be updated — see installation help",
    );
    // The floor sentence must replace the count entirely. This assertion
    // prevents a partial substitution that keeps a session claim alongside
    // the remedy.
    expect(copy.primary).not.toContain("session");
    // The accessible label is built from the same sentence, so a screen reader
    // gets the substitution too rather than the one rendering that quietly
    // kept reading the old branch.
    expect(copy.accessibleLabel).toBe(`host-a: ${copy.primary}`);
  });

  it("a positive session count does NOT keep the count sentence — the floor outranks it", () => {
    // Deliberate, and the one place this decision is visible. Even with real
    // live work, finishing it does not resume this park: no CLI on that
    // machine can carry the release. Naming the sessions would send someone to
    // close them for nothing, and the sentence would then flip to the tools
    // one anyway the moment the last session ended.
    expect(
      describeUpdateOperation({
        view: parkView(2),
        hostName: "host-a",
        cliFloorBlocked: true,
      }).primary,
    ).toBe(
      "Update waits for Traycer's command-line tools to be updated — see installation help",
    );
  });

  it("with the floor MET, a zero or unknown session count stays unquantified", () => {
    expect(
      describeUpdateOperation({
        view: parkView(0),
        hostName: "host-a",
        cliFloorBlocked: false,
      }).primary,
    ).toBe("Update waits for work to finish");
    expect(
      describeUpdateOperation({
        view: parkView(null),
        hostName: "host-a",
        cliFloorBlocked: false,
      }).primary,
    ).toBe("Update waits for work to finish");
  });

  it("substitutes on the WORK park only — an unmet floor annotates no other phase", () => {
    // The guard on the flag becoming a general "this host is floored" marker.
    // A download in flight is not blocked by a floor the summary walk found on
    // some other candidate, and `waiting-to-activate` names a RESTART into
    // bytes that are already placed — which no CLI upgrade unblocks, so
    // substituting there would trade one wrong sentence for another.
    expect(
      describeUpdateOperation({
        view: { ...parkView(0), kind: "downloading" },
        hostName: "host-a",
        cliFloorBlocked: true,
      }).primary,
    ).toBe("Downloading update to v1.3.0-rc.3");
    expect(
      describeUpdateOperation({
        view: { ...parkView(0), kind: "waiting-to-activate" },
        hostName: "host-a",
        cliFloorBlocked: true,
      }).primary,
    ).toBe("Update installed — restart host to finish");
  });

  it("a RETAINED work park carries the substitution too, under the last-seen prefix", () => {
    // `phaseSentence` is shared by the live and retained paths on purpose, so
    // this needs no arm of its own — but it is worth a pin, because the
    // alternative (substituting only live) is the kind of split that lets one
    // of two renderings of the same fact drift.
    expect(
      describeUpdateOperation({
        view: {
          ...parkView(0),
          kind: "unknown",
          lastKnownKind: "waiting-for-work",
          qualified: true,
        },
        hostName: "host-a",
        cliFloorBlocked: true,
      }).primary,
    ).toBe(
      "Last seen: Update waits for Traycer's command-line tools to be updated — see installation help",
    );
  });
});

describe("describeUpdateOperation — work the session total does not name", () => {
  function breakdown(
    overrides: Partial<HostBusyBreakdownV2>,
  ): HostBusyBreakdownV2 {
    return {
      workingAgents: 0,
      activeTerminalAgents: 0,
      busyTerminals: 0,
      shells: 0,
      scheduledWakes: 0,
      ...overrides,
    };
  }

  function workPark(
    blockingSessionCount: number | null,
    blockingBreakdown: HostBusyBreakdownV2 | null,
  ): FleetUpdateView {
    return {
      ...UNKNOWN_FLEET_UPDATE_VIEW,
      kind: "waiting-for-work",
      qualified: false,
      targetVersion: "1.3.0",
      blockingSessionCount,
      blockingBreakdown,
    };
  }

  function sentence(view: FleetUpdateView): string {
    return describeUpdateOperation({
      view,
      hostName: "host-a",
      cliFloorBlocked: false,
    }).primary;
  }

  it("keeps a live shell unquantified when the session total is zero", () => {
    expect(sentence(workPark(0, breakdown({ shells: 1 })))).toBe(
      "Update waits for work to finish",
    );
  });

  it("keeps one-off command work unquantified at zero sessions", () => {
    // One-off commands and pending terminal creates produce the same
    // all-zero activity breakdown even when they hold the update.
    expect(sentence(workPark(0, breakdown({})))).toBe(
      "Update waits for work to finish",
    );
  });

  it("keeps the released positive count for a live plain terminal", () => {
    expect(sentence(workPark(1, breakdown({ busyTerminals: 1 })))).toBe(
      "Update waits for 1 session to finish",
    );
  });

  it("keeps the released positive count when the host reports a working agent", () => {
    expect(sentence(workPark(1, breakdown({ workingAgents: 1 })))).toBe(
      "Update waits for 1 session to finish",
    );
  });

  it("keeps the released positive count for provider background work alongside a TUI session", () => {
    expect(
      sentence(
        workPark(2, breakdown({ workingAgents: 1, activeTerminalAgents: 1 })),
      ),
    ).toBe("Update waits for 2 sessions to finish");
  });

  it("retains the exact count for terminal-agent-only work and for hosts without a typed split", () => {
    expect(sentence(workPark(1, breakdown({ activeTerminalAgents: 1 })))).toBe(
      "Update waits for 1 session to finish",
    );
    expect(sentence(workPark(2, null))).toBe(
      "Update waits for 2 sessions to finish",
    );
  });

  it("keeps the released positive count even when the typed split is all zero", () => {
    expect(sentence(workPark(1, breakdown({})))).toBe(
      "Update waits for 1 session to finish",
    );
  });
});

// Q11. The sentence itself, at the module that owns it — the Overview card's
// suite pins that the card MOUNTS it, which is a different failure.
describe("describeUpdateOperation — finalizing-record", () => {
  function finalizingView(targetVersion: string | null): FleetUpdateView {
    return {
      ...UNKNOWN_FLEET_UPDATE_VIEW,
      kind: "finalizing-record",
      qualified: false,
      attemptId: "attempt-1",
      targetVersion,
    };
  }

  it("states a FACT, not an action in progress", () => {
    // Was "Finalizing the update record." — present-continuous, and wrong:
    // nothing is in progress, the next update RUN concludes the record, and
    // this card has no expiry of its own. A claim of ongoing work would get
    // falser the longer it stayed on screen. The closing clause is what makes
    // the fact bearable — it says nothing is owed of the reader.
    expect(
      describeUpdateOperation({
        view: finalizingView("2.1.0"),
        hostName: "host-a",
        cliFloorBlocked: false,
      }).primary,
    ).toBe(
      "Updated to v2.1.0. The update record is still open; the next update reconciles it.",
    );
  });

  it("the null-target arm of the pure function — not a host state on this route", () => {
    // Exercises `to === ""`, which nothing else does.
    //
    // A UNIT test of a total function, deliberately not framed as a host
    // scenario. `describeUpdateOperation` takes `targetVersion: string | null`
    // so it must handle null, but no host can present one HERE:
    // `targetVersion` is `z.string().min(1)` on the wire and
    // `attemptOperationView` — the only producer of this kind — copies it
    // unmodified. The branch is genuinely live for other kinds, which reach
    // this module from the record and coarse legs with a null target.
    //
    // It was titled "when the host named no target" and that was wrong, in the
    // AA3 class: a claim of reachability the wire contract forbids. Both null
    // rows in this file carried it, from the same production comment.
    expect(
      describeUpdateOperation({
        view: finalizingView(null),
        hostName: "host-a",
        cliFloorBlocked: false,
      }).primary,
    ).toBe(
      "Updated. The update record is still open; the next update reconciles it.",
    );
  });

  it("is announced POLITELY and needs no qualified marker", () => {
    // `assertive` is reserved for `failed`. Interrupting a screen-reader user
    // with alert semantics to tell them their update succeeded is the failure
    // treatment arriving through the accessibility channel alone — which is
    // exactly the split this module's `assertive` flag was added to close.
    const copy = describeUpdateOperation({
      view: finalizingView("2.1.0"),
      hostName: "host-a",
      cliFloorBlocked: false,
    });
    expect(copy.assertive).toBe(false);
    expect(copy.needsQualifiedMarker).toBe(false);
    expect(copy.accessibleLabel).toBe(`host-a: ${copy.primary}`);
  });
});

// Q19/Q23. Pinned at the module that owns the sentence — the card suite pins
// that the card mounts it, and the banner suite pins the affordances.
describe("describeUpdateOperation — verification-refused", () => {
  function refusedView(targetVersion: string | null): FleetUpdateView {
    return {
      ...UNKNOWN_FLEET_UPDATE_VIEW,
      kind: "verification-refused",
      qualified: false,
      attemptId: "attempt-1",
      targetVersion,
    };
  }

  it("names what the host DID, and carries no terminal punctuation", () => {
    // "Installed", never "Updated": Q11's sentence may claim the update landed
    // because the version proves it; this one may not.
    //
    // UNTERMINATED, and that is the module's convention rather than an
    // oversight: of the strings this module returns, fourteen end without a
    // full stop and exactly one — `finalizing-record` — does not. The closest
    // structural precedent is the floor park, a full sentence with an
    // affordance tail, also unterminated.
    //
    // The mixed punctuation here was raised as a nit, then withdrawn
    // on that count: the comparison had been against this string's two
    // NAMED neighbours instead of against the whole set, and "match
    // `finalizing-record`, not `unavailable`" is a choice between neighbours,
    // not a convention. Adding the period would have moved a conforming string
    // toward the single deviation.
    expect(
      describeUpdateOperation({
        view: refusedView("2.1.0"),
        hostName: "host-a",
        cliFloorBlocked: false,
      }).primary,
    ).toBe(
      "Installed v2.1.0. The host is running but refused Traycer's authenticated check, so the update was not verified — see Diagnostics",
    );
  });

  it("the null-target arm of the pure function — not a host state on this route", () => {
    // The `versionLabel(null)` arm: reviewed by eye, never exercised until now.
    // Same standing as `finalizing-record`'s `to === ""` row above, and the
    // same caveat — the signature admits null so the function must handle it,
    // but `targetVersion` is `z.string().min(1)` on the wire and
    // `attemptOperationView` is the only producer of this kind, so no host
    // reaches it here.
    expect(
      describeUpdateOperation({
        view: refusedView(null),
        hostName: "host-a",
        cliFloorBlocked: false,
      }).primary,
    ).toBe(
      "Installed. The host is running but refused Traycer's authenticated check, so the update was not verified — see Diagnostics",
    );
  });

  it("is announced POLITELY — alert semantics are reserved for `failed`", () => {
    const copy = describeUpdateOperation({
      view: refusedView("2.1.0"),
      hostName: "host-a",
      cliFloorBlocked: false,
    });
    expect(copy.assertive).toBe(false);
    expect(copy.needsQualifiedMarker).toBe(false);
  });
});

describe("describeUpdateOperation — failed with the store-format floor code", () => {
  const failedView = (
    overrides: Partial<FleetUpdateView>,
  ): FleetUpdateView => ({
    ...UNKNOWN_FLEET_UPDATE_VIEW,
    kind: "failed",
    targetVersion: "2.1.0",
    errorMessage: "raw CLI refusal; pass --accept-store-format-loss",
    errorCode: null,
    ...overrides,
  });

  it("says the update would install a host that cannot read this data and points at Settings › Host, without the raw CLI text", () => {
    const copy = describeUpdateOperation({
      view: failedView({ errorCode: "E_HOST_STORE_FORMAT_FLOOR" }),
      hostName: "host-a",
      cliFloorBlocked: false,
    });
    expect(copy.primary).toContain("Settings › Host");
    expect(copy.primary).toMatch(/cannot read|unable to read|can't read/i);
    expect(copy.primary).not.toContain("--accept-store-format-loss");
    expect(copy.primary).not.toContain("raw CLI refusal");
  });

  it.each([
    ["another code", "E_SOMETHING_ELSE"],
    ["no code", null],
  ])("keeps today's sentence for %s", (_name, errorCode) => {
    const copy = describeUpdateOperation({
      view: failedView({ errorCode, errorMessage: "disk on fire" }),
      hostName: "host-a",
      cliFloorBlocked: false,
    });
    expect(copy.primary).toBe("Update failed: disk on fire");
  });
});
