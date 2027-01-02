import { opencodeProviderRow } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { describe, expect, it } from "vitest";
import type {
  ProviderCliCandidate,
  ProviderCliState,
  ProviderManagedInstallErrorReason,
  ProviderManagedInstallState,
} from "@traycer/protocol/host/provider-schemas";
import { providerManagedInstallErrorReasonSchema } from "@traycer/protocol/host/provider-schemas";
import {
  newBotPack,
  newBotRail,
  providerUpdateSlot,
  packTrustCause,
  providerPackErrorDetail,
  providerPackBlocksExecution,
  providerPackPreparingByHarnessId,
  providerPackPreparingForProvider,
  providerPackPreparingForSandboxAgent,
  providerPackPreparingLabel,
  providerPackPreparingShortLabel,
  providerPackRetryable,
  providerPackSendOffReason,
  type ProviderPackPreparing,
} from "@/components/providers/provider-pack-readiness";

function providerState(
  providerId: ProviderCliState["providerId"],
  managedInstallState: ProviderManagedInstallState | null | undefined,
): ProviderCliState {
  return providerStateWith(providerId, managedInstallState, {
    candidates: [],
    availabilityPending: false,
  });
}

function providerStateWith(
  providerId: ProviderCliState["providerId"],
  managedInstallState: ProviderManagedInstallState | null | undefined,
  fallback: {
    readonly candidates: readonly ProviderCliCandidate[];
    readonly availabilityPending: boolean;
  },
): ProviderCliState {
  return {
    providerId,
    enabled: true,
    disabledBy: null,
    selected: { kind: "bundled" },
    candidates: [...fallback.candidates],
    auth: { status: "unknown", badgeText: null, label: null, detail: null },
    authPending: false,
    checkedAt: null,
    apiKey: { supported: false, configured: false, source: null },
    terminalAgentArgs: "",
    envOverrides: [],
    loginCapability: null,
    availabilityPending: fallback.availabilityPending,
    profiles: [],
    managedInstallState,
    versionVisibility: null,
    advisory: null,
    nativeCapabilities: {
      supportedTabs: ["general", "env", "usage"],
      mcp: null,
      plugins: null,
      skills: null,
      modelProviders: null,
    },
  };
}

function candidate(
  kind: ProviderCliCandidate["kind"],
  available: boolean,
): ProviderCliCandidate {
  return {
    kind,
    path: available ? `/usr/local/bin/${kind}` : "",
    version: null,
    available,
    versionPending: false,
  };
}

// The copy and retryability assertions below all describe the BLOCKING voice -
// a provider with nothing to fall back on. These builders pin
// `fallbackRunnable: false` in one place so that stays deliberate rather than
// incidental; the non-blocking voice has its own describe block.
function blockingDownload(percent: number | null): ProviderPackPreparing {
  return {
    kind: "downloading",
    percent,
    retryAtMs: null,
    reason: null,
    fallbackRunnable: false,
  };
}

function blockingFailure(
  reason: ProviderManagedInstallErrorReason,
  retryAtMs: number | null,
): ProviderPackPreparing {
  return {
    kind: "error",
    percent: null,
    retryAtMs,
    reason,
    fallbackRunnable: false,
  };
}

// Asserting through a null-rejecting helper rather than a `!`: a case that
// stopped producing a state at all would otherwise pass every "does not block"
// assertion below for entirely the wrong reason.
function blocksExecution(preparing: ProviderPackPreparing | null): boolean {
  if (preparing === null) {
    throw new Error("expected a preparing state, got null");
  }
  return providerPackBlocksExecution(preparing);
}

describe("providerPackPreparingForProvider: which states say anything", () => {
  // The three quiet answers, each for a different reason - see the function's
  // own doc comment. Getting any of these wrong locks users out of a provider
  // the host would happily spawn, which is strictly worse than the bug this
  // gate exists to fix.
  it.each([
    ["a null state (old host / unmanaged store)", null],
    ["installed", { status: "installed" as const }],
    [
      "absent (still shipping bundled bytes pre-cutover)",
      { status: "absent" as const },
    ],
  ])("stays quiet on %s", (_label, state) => {
    expect(
      providerPackPreparingForProvider(providerState("claude-code", state)),
    ).toBeNull();
  });

  it("stays quiet when the key is absent on an old wire", () => {
    expect(
      providerPackPreparingForProvider(providerState("claude-code", undefined)),
    ).toBeNull();
  });

  it("reports downloading and preserves the percent", () => {
    expect(
      providerPackPreparingForProvider(
        providerState("claude-code", { status: "downloading", percent: 42 }),
      ),
    ).toEqual(blockingDownload(42));
  });

  // N13: a live sibling host owns the transfer, so there is no observable byte
  // count. Null must survive to the renderer as null - coercing it to 0 would
  // render a stalled-looking 0% bar for a download that is actually moving.
  it("reports downloading with a null percent and keeps it null", () => {
    expect(
      providerPackPreparingForProvider(
        providerState("claude-code", { status: "downloading", percent: null }),
      ),
    ).toEqual(blockingDownload(null));
  });

  it("reports error and carries the reason and retry time through", () => {
    expect(
      providerPackPreparingForProvider(
        providerState("claude-code", {
          status: "error",
          reason: "disk-full",
          message: "ENOSPC",
          retryAtMs: 1_700_000_000_000,
        }),
      ),
    ).toEqual(blockingFailure("disk-full", 1_700_000_000_000));
  });
});

/**
 * The gate's actual question. `providers.list` reports a managed pack's
 * lifecycle; it does NOT report whether the provider can run, and reading the
 * second off the first is what dimmed every provider on the machine behind
 * `Preparing… 0%` during boot convergence - which enqueues every enabled pack
 * at once, on hosts whose bundled binaries were sitting right there.
 *
 * The host is the reference implementation and these tests are written against
 * it: `resolveProviderCli` only throws `preparing` after custom, managed, PATH
 * and bundled have all missed. A client stricter than that is a client
 * refusing turns the host would have run.
 */
describe("fallback awareness: preparing vs unable to run", () => {
  it.each([
    ["a bundled binary", "bundled" as const],
    ["a PATH-discovered binary", "path" as const],
    ["a custom path the user configured", "custom" as const],
  ])("does not block a download behind %s", (_label, kind) => {
    const preparing = providerPackPreparingForProvider(
      providerStateWith(
        "claude-code",
        { status: "downloading", percent: 0 },
        { candidates: [candidate(kind, true)], availabilityPending: false },
      ),
    );
    expect(preparing).not.toBeNull();
    // Still REPORTED - a surface that wants to show background progress can.
    expect(preparing?.kind).toBe("downloading");
    // ...but it takes nothing away.
    expect(preparing?.fallbackRunnable).toBe(true);
    expect(blocksExecution(preparing)).toBe(false);
  });

  it("blocks when every candidate is unavailable", () => {
    // The case the gated-and-labelled design was built for, and the one that
    // becomes normal after the bundled binaries stop shipping: nothing on disk
    // to fall back to, so the turn genuinely cannot run.
    const preparing = providerPackPreparingForProvider(
      providerStateWith(
        "claude-code",
        { status: "downloading", percent: 0 },
        {
          candidates: [candidate("bundled", false), candidate("path", false)],
          availabilityPending: false,
        },
      ),
    );
    expect(preparing?.fallbackRunnable).toBe(false);
    expect(blocksExecution(preparing)).toBe(true);
  });

  it("blocks a failed pack only when it has nowhere to fall back to", () => {
    // A failure is not special here. The user's Claude Code on PATH does not
    // stop working because a managed copy hit ENOSPC.
    const withFallback = providerPackPreparingForProvider(
      providerStateWith(
        "claude-code",
        {
          status: "error",
          reason: "disk-full",
          message: "ENOSPC",
          retryAtMs: null,
        },
        { candidates: [candidate("path", true)], availabilityPending: false },
      ),
    );
    expect(blocksExecution(withFallback)).toBe(false);

    const alone = providerPackPreparingForProvider(
      providerState("claude-code", {
        status: "error",
        reason: "disk-full",
        message: "ENOSPC",
        retryAtMs: null,
      }),
    );
    expect(blocksExecution(alone)).toBe(true);
  });

  it("does not block while the shell probe is still settling", () => {
    // `availabilityPending` means `candidates` UNDER-reports: the PATH probe
    // has not finished. The execute path awaits that same probe before it
    // decides, so a binary this snapshot cannot see yet is one the host would
    // spawn. Fail open for the poll tick rather than dim a working provider.
    const preparing = providerPackPreparingForProvider(
      providerStateWith(
        "claude-code",
        { status: "downloading", percent: 0 },
        { candidates: [], availabilityPending: true },
      ),
    );
    expect(blocksExecution(preparing)).toBe(false);
  });
});

describe("providerPackPreparingByHarnessId", () => {
  it("keys by GUI harness id, not provider id, and omits ready providers", () => {
    const map = providerPackPreparingByHarnessId(
      [
        providerState("claude-code", { status: "downloading", percent: 10 }),
        providerState("codex", { status: "installed" }),
        providerState("amp", null),
      ],
      null,
    );

    // `claude-code` (wire) -> `claude` (GUI). A map keyed by the wire id would
    // silently never match the rail, which reads harness ids.
    expect([...map.keys()]).toEqual(["claude"]);
    expect(map.get("claude")?.percent).toBe(10);
  });
});

describe("preparing labels", () => {
  it("shows a percent when one is known", () => {
    expect(
      providerPackPreparingLabel(blockingDownload(42), "Claude Code"),
    ).toBe("Preparing Claude Code… 42%");
    expect(providerPackPreparingShortLabel(blockingDownload(42))).toBe(
      "Preparing… 42%",
    );
  });

  it("omits the percent entirely when it is unknown, rather than saying 0%", () => {
    expect(
      providerPackPreparingLabel(blockingDownload(null), "Claude Code"),
    ).toBe("Preparing Claude Code…");
    expect(providerPackPreparingShortLabel(blockingDownload(null))).toBe(
      "Preparing…",
    );
  });

  it("gives a failed pack distinct copy per reason, never a progress phrase", () => {
    const failed = (
      reason: "disk-full" | "network" | "verification" | "unknown",
    ) =>
      providerPackPreparingLabel(blockingFailure(reason, null), "Claude Code");
    expect(failed("disk-full")).toContain("disk space");
    expect(failed("network")).toContain("back online");
    expect(failed("verification")).toContain("failed verification");
    expect(failed("unknown")).toContain("retry");
    // A stuck install must never read like a slow one.
    for (const reason of [
      "disk-full",
      "network",
      "verification",
      "unknown",
    ] as const) {
      expect(failed(reason)).not.toContain("Preparing");
    }
    expect(
      providerPackPreparingShortLabel(blockingFailure("network", null)),
    ).toContain("Setup failed - the download could not be reached");
  });
});

/**
 * The non-blocking voice. These strings go in front of a user whose provider
 * WORKS - the pack is downloading or failed behind a bundled/PATH/custom
 * binary the host will happily spawn. Softening the blocking copy would not
 * have been enough: "Claude Code setup failed" is simply false there, and
 * "Preparing Claude Code…" announces a wait that is not happening.
 *
 * The shared strings name the managed copy's update only - never the
 * provider's readiness, and never a download percentage the user is not
 * waiting on.
 */
describe("labels for an install that blocks nothing", () => {
  const runnable = (
    kind: ProviderPackPreparing["kind"],
    percent: number | null,
  ): ProviderPackPreparing => ({
    kind,
    percent,
    retryAtMs: null,
    reason: kind === "error" ? "network" : null,
    fallbackRunnable: true,
  });

  it("names a background managed download without a percentage", () => {
    expect(
      providerPackPreparingLabel(runnable("downloading", 42), "Claude Code"),
    ).toBe("Updating Claude Code in background");
    expect(
      providerPackPreparingLabel(runnable("downloading", null), "Claude Code"),
    ).toBe("Updating Claude Code in background");
    expect(providerPackPreparingShortLabel(runnable("downloading", 42))).toBe(
      "Updating in background",
    );
    expect(providerPackPreparingShortLabel(runnable("downloading", null))).toBe(
      "Updating in background",
    );
  });

  it("names a non-blocking managed failure without the blocking setup line", () => {
    expect(
      providerPackPreparingLabel(runnable("error", null), "Claude Code"),
    ).toBe(
      "Claude Code update failed - the download could not be reached. Retry when you're back online.",
    );
    expect(providerPackPreparingShortLabel(runnable("error", null))).toBe(
      "Update failed - the download could not be reached. Retry when you're back online.",
    );
  });

  it("never borrows the gating copy or a percentage", () => {
    for (const preparing of [
      runnable("downloading", 42),
      runnable("downloading", null),
      runnable("error", null),
    ]) {
      const label = providerPackPreparingLabel(preparing, "Claude Code");
      // "Preparing X…" is the disabled composer's line; "X setup failed" is the
      // dead-provider line. Neither describes a provider the user can run.
      expect(label).not.toContain("Preparing Claude Code");
      expect(label).not.toContain("Claude Code setup failed");
      expect(label).not.toMatch(/%/);
      const short = providerPackPreparingShortLabel(preparing);
      expect(short).not.toBe("Setup failed");
      expect(short).not.toContain("Preparing");
      expect(short).not.toMatch(/%/);
    }
  });
});

/**
 * `unrepairable` is a terminal non-retryable reason (see
 * `providerManagedInstallErrorReasonSchema`): the bytes verified against their
 * signed digest and were defective anyway, so the registry holds the identical
 * blob fleet-wide and no reinstall can change the outcome. The exhaustive
 * allow-list test below covers the broader default-deny policy.
 *
 * The failure these two describes exist to catch is a QUIET one - the enum
 * grows, the new member lands in `providerPackErrorDetail`'s deliberately
 * fail-open `default:` arm, and the user is told to "retry to try again" for a
 * build that can never work. Nothing throws, nothing logs; the copy is just
 * wrong forever. So both assertions are on the PROPERTY (no retry is promised,
 * no retry is offered) rather than on a string this file also authored.
 */
const detailFor = (reason: ProviderManagedInstallErrorReason): string =>
  providerPackPreparingLabel(blockingFailure(reason, null), "Claude Code");

describe("the terminal `unrepairable` reason", () => {
  it("never tells the user to retry a build that can never work", () => {
    const copy = detailFor("unrepairable");
    // This terminal reason's detail must never promise a retry, in any casing.
    expect(copy).not.toMatch(/retry/i);
    // ...and it is not the fail-open fallback wearing different words: the
    // `unknown` arm is the closest neighbour that DOES route to a retry, so a
    // copy identical to it would mean the new `case` never ran.
    expect(copy).not.toBe(detailFor("unknown"));
    // Still the failed line, not a progress phrase.
    expect(copy).toContain("Claude Code setup failed");
    expect(copy).not.toContain("Preparing");
  });

  it("is non-retryable, like every reason outside the allow-list", () => {
    expect(providerPackRetryable(blockingFailure("unrepairable", null))).toBe(
      false,
    );
    // A download in flight has nothing to retry either, and for the opposite
    // reason - it has not failed.
    expect(providerPackRetryable(blockingDownload(42))).toBe(false);
  });

  it("withholds the retry for a host that cannot verify the registry", () => {
    // The trap that made `providerPackRetryable` an allow-list. Under the old
    // exclusion form (`reason !== "unrepairable"`) this new member was
    // retryable BY DEFAULT - the rail would draw a button whose click reaches
    // `providers.ensurePack` on a host with no install machinery at all.
    // Offered-then-failed, reintroduced by a one-line vocabulary addition.
    expect(
      providerPackRetryable(blockingFailure("trust-unavailable", null)),
    ).toBe(false);
  });

  it("default-denies retry for every protocol reason outside the explicit allow-list", () => {
    // Enumerating the CLOSED SET from the schema itself, not a hand-copied
    // member list: a new protocol reason that is not on the allow-list must
    // stay non-retryable. That is the load-bearing default-deny property -
    // stronger than naming one terminal reason, and constructible without
    // casts.
    const retryable = new Set<ProviderManagedInstallErrorReason>([
      "disk-full",
      "network",
      "verification",
      "live-owner-stalled",
      "unknown",
    ]);

    for (const reason of providerManagedInstallErrorReasonSchema.options) {
      expect(providerPackRetryable(blockingFailure(reason, null))).toBe(
        retryable.has(reason),
      );
    }
  });
});

/**
 * The other pole. `live-owner-stalled` means a SIBLING Traycer process on this
 * machine holds the pack's download lease and stopped advancing its progress
 * token, so this host stopped waiting behind it. It is fully retryable, with a
 * real `retryAtMs`. A stalled sibling is no evidence of network trouble.
 */
describe("the retryable `live-owner-stalled` reason", () => {
  it("blames the sibling process, not the user's connection", () => {
    const copy = detailFor("live-owner-stalled");
    // The misdirection this member exists to prevent. Reported as `network`
    // (the neighbouring plausible arm) the user is sent to check a connection
    // that is fine; reported as `unknown` they are told nothing at all.
    expect(copy).not.toMatch(/online|connection|network/i);
    expect(copy).not.toBe(detailFor("network"));
    expect(copy).not.toBe(detailFor("unknown"));
    // It names what actually happened, in the user's terms - and names the
    // STORE rather than the machine, because the lease record carries no
    // machine identity and "on this device" is false in the one topology that
    // makes this reason common.
    expect(copy).toContain("another Traycer process using this Traycer folder");
    expect(copy).not.toContain("on this device");
    // Still the failed line, not a progress phrase.
    expect(copy).toContain("Claude Code setup failed");
    expect(copy).not.toContain("Preparing");
  });

  it("keeps the retry - this failure is a genuine try-again", () => {
    // Paired with the `unrepairable` test above deliberately: same enum, same
    // function, opposite answers. A gate that only ever said "no retry" would
    // pass that test and strand this one with no action at all.
    expect(detailFor("live-owner-stalled")).toMatch(/retry/i);
    expect(
      providerPackRetryable(
        // The wire's own distinction: a real future retry time, where
        // `unrepairable` always travels with null.
        blockingFailure("live-owner-stalled", 1_700_000_000_000),
      ),
    ).toBe(true);
  });
});

// OpenCode ships two Managed lines, each its own pack. The provider-level
// `managedInstallState` and bundled candidate describe the 1.x line only, so
// readiness has to follow the line the selection names: a plain `bundled` is
// the 2.x row, `line: 1` the 1.x row.
describe("OpenCode managed lines: readiness follows the selected line", () => {
  const installed: ProviderManagedInstallState = { status: "installed" };
  const failed: ProviderManagedInstallState = {
    status: "error",
    reason: "network",
    message: "Download failed",
    retryAtMs: null,
  };
  const downloading: ProviderManagedInstallState = {
    status: "downloading",
    percent: 40,
  };

  function managedLine(
    line: 1 | 2,
    managedInstallState: ProviderManagedInstallState,
    available: boolean,
  ): NonNullable<ProviderCliState["managedLines"]>[number] {
    return {
      line,
      candidate: { ...candidate("bundled", available), kind: "bundled" },
      packId: `opencode-${line}`,
      managedInstallState,
      managedVersions: null,
      managedVersionsUnavailable: null,
    };
  }

  function opencode(args: {
    readonly selected: ProviderCliState["selected"];
    readonly legacy: ProviderManagedInstallState;
    readonly legacyBundledAvailable: boolean;
    readonly lines: NonNullable<ProviderCliState["managedLines"]>;
    readonly path: boolean;
  }): ProviderCliState {
    return {
      ...providerStateWith("opencode", args.legacy, {
        candidates: [
          candidate("bundled", args.legacyBundledAvailable),
          ...(args.path ? [candidate("path", true)] : []),
        ],
        availabilityPending: false,
      }),
      selected: args.selected,
      managedLines: args.lines,
    };
  }

  function blocked(provider: ProviderCliState): boolean | "quiet" {
    const preparing = providerPackPreparingForProvider(provider);
    return preparing === null
      ? "quiet"
      : providerPackBlocksExecution(preparing);
  }

  it("a plain bundled selection reads the 2.x row, not the broken 1.x pack", () => {
    const provider = opencode({
      selected: { kind: "bundled" },
      legacy: failed,
      legacyBundledAvailable: false,
      lines: [managedLine(1, failed, false), managedLine(2, installed, true)],
      path: false,
    });
    expect(blocked(provider)).toBe("quiet");
  });

  it("an explicit line 1 selection reads the 1.x row, whose failure blocks", () => {
    const provider = opencode({
      selected: { kind: "bundled", line: 1 },
      legacy: failed,
      legacyBundledAvailable: false,
      lines: [managedLine(1, failed, false), managedLine(2, installed, true)],
      path: false,
    });
    expect(blocked(provider)).toBe(true);
  });

  it("a plain bundled selection blocks on a 2.x download even when the 1.x pack is installed", () => {
    const provider = opencode({
      selected: { kind: "bundled" },
      legacy: installed,
      legacyBundledAvailable: true,
      lines: [
        managedLine(1, installed, true),
        managedLine(2, downloading, false),
      ],
      path: false,
    });
    expect(blocked(provider)).toBe(true);
  });

  it("an explicit line 1 selection ignores the 2.x download", () => {
    const provider = opencode({
      selected: { kind: "bundled", line: 1 },
      legacy: installed,
      legacyBundledAvailable: true,
      lines: [
        managedLine(1, installed, true),
        managedLine(2, downloading, false),
      ],
      path: false,
    });
    expect(blocked(provider)).toBe("quiet");
  });

  it("the other line's runnable bundled binary does not rescue the selected line", () => {
    const provider = opencode({
      selected: { kind: "bundled" },
      legacy: installed,
      legacyBundledAvailable: true,
      lines: [managedLine(1, installed, true), managedLine(2, failed, false)],
      path: false,
    });
    expect(blocked(provider)).toBe(true);
  });

  it("an error on the selected line informs without blocking when that line has a runnable candidate", () => {
    const provider = opencode({
      selected: { kind: "bundled" },
      legacy: installed,
      legacyBundledAvailable: false,
      lines: [managedLine(1, installed, false), managedLine(2, failed, true)],
      path: false,
    });
    expect(blocked(provider)).toBe(false);
  });

  it("keeps the external PATH fallback: a PATH selection is not gated by a broken managed row", () => {
    const provider = opencode({
      selected: { kind: "path" },
      legacy: failed,
      legacyBundledAvailable: false,
      lines: [managedLine(1, failed, false), managedLine(2, failed, false)],
      path: true,
    });
    expect(blocked(provider)).toBe(false);
  });

  it("line 1 still falls back to an available PATH binary; line 2 has no external fallback", () => {
    const provider = (
      selected: ProviderCliState["selected"],
    ): ProviderCliState =>
      opencode({
        selected,
        legacy: failed,
        legacyBundledAvailable: false,
        lines: [managedLine(1, failed, false), managedLine(2, failed, false)],
        path: true,
      });
    expect(blocked(provider({ kind: "bundled", line: 1 }))).toBe(false);
    expect(blocked(provider({ kind: "bundled" }))).toBe(true);
  });

  it("a bound chat's line overrides a plain bundled selection in the by-harness map", () => {
    const provider = opencode({
      selected: { kind: "bundled" },
      legacy: failed,
      legacyBundledAvailable: false,
      lines: [managedLine(1, failed, false), managedLine(2, installed, true)],
      path: false,
    });
    expect(providerPackPreparingByHarnessId([provider], null).size).toBe(0);
    expect(providerPackPreparingByHarnessId([provider], 2).size).toBe(0);
    expect(
      providerPackPreparingByHarnessId([provider], 1).get("opencode")?.kind,
    ).toBe("error");
  });

  it("a bound chat's line does not override a PATH selection", () => {
    const provider = opencode({
      selected: { kind: "path" },
      legacy: failed,
      legacyBundledAvailable: false,
      lines: [managedLine(1, failed, false), managedLine(2, failed, false)],
      path: true,
    });
    const preparing = providerPackPreparingByHarnessId([provider], 2).get(
      "opencode",
    );
    if (preparing === undefined) throw new Error("expected a state");
    expect(providerPackBlocksExecution(preparing)).toBe(false);
  });

  // A bound line-2 chat keeps running on 2.x whatever the new-chat selection
  // is, so a PATH or custom selection that has nothing runnable must not hide
  // line 2's pack state, and the provider-level state (line 1's) is no
  // evidence either way.
  describe("a bound line 2 chat under an external selection", () => {
    function externalSelection(args: {
      readonly selected: ProviderCliState["selected"];
      readonly externalKind: "path" | "custom";
      readonly externalAvailable: boolean;
      readonly legacy: ProviderManagedInstallState;
      readonly lines: NonNullable<ProviderCliState["managedLines"]>;
    }): ProviderCliState {
      const { selected, externalKind, externalAvailable, legacy, lines } = args;
      return {
        ...providerStateWith("opencode", legacy, {
          candidates: [
            candidate("bundled", false),
            candidate(externalKind, externalAvailable),
          ],
          availabilityPending: false,
        }),
        selected,
        managedLines: lines,
      };
    }

    function boundLine2Blocks(provider: ProviderCliState): boolean | "quiet" {
      const preparing = providerPackPreparingByHarnessId([provider], 2).get(
        "opencode",
      );
      return preparing === undefined
        ? "quiet"
        : providerPackBlocksExecution(preparing);
    }

    it.each([
      ["path", { kind: "path" as const }],
      ["custom", { kind: "custom" as const, path: "/usr/local/bin/custom" }],
    ])(
      "blocks on line 2's download when the %s selection has no runnable binary",
      (kind, selected) => {
        const provider = externalSelection({
          selected,
          externalKind: kind === "path" ? "path" : "custom",
          externalAvailable: false,
          legacy: installed,
          lines: [
            managedLine(1, installed, true),
            managedLine(2, downloading, false),
          ],
        });
        expect(boundLine2Blocks(provider)).toBe(true);
      },
    );

    it("blocks the direct provider readiness on line 2 when the PATH selection has no runnable binary and no chat is bound", () => {
      const provider = externalSelection({
        selected: { kind: "path" },
        externalKind: "path",
        externalAvailable: false,
        legacy: installed,
        lines: [
          managedLine(1, installed, true),
          managedLine(2, downloading, false),
        ],
      });
      const preparing = providerPackPreparingForProvider(provider);
      if (preparing === null) throw new Error("expected a preparing state");
      expect(preparing.kind).toBe("downloading");
      expect(providerPackBlocksExecution(preparing)).toBe(true);
    });

    it.each([
      ["path", { kind: "path" as const }],
      ["custom", { kind: "custom" as const, path: "/usr/local/bin/custom" }],
    ])(
      "is ready when line 2 is installed although line 1 is downloading (%s selection, nothing runnable)",
      (kind, selected) => {
        const provider = externalSelection({
          selected,
          externalKind: kind === "path" ? "path" : "custom",
          externalAvailable: false,
          legacy: downloading,
          lines: [
            managedLine(1, downloading, false),
            managedLine(2, installed, true),
          ],
        });
        expect(boundLine2Blocks(provider)).toBe("quiet");
      },
    );

    it.each([
      ["path", { kind: "path" as const }],
      ["custom", { kind: "custom" as const, path: "/usr/local/bin/custom" }],
    ])(
      "a runnable %s binary keeps precedence over line 2's download",
      (kind, selected) => {
        const provider = externalSelection({
          selected,
          externalKind: kind === "path" ? "path" : "custom",
          externalAvailable: true,
          legacy: installed,
          lines: [
            managedLine(1, installed, true),
            managedLine(2, downloading, false),
          ],
        });
        expect(boundLine2Blocks(provider)).not.toBe(true);
      },
    );
  });
});

describe("what a held send says", () => {
  function reasonFor(preparing: ProviderPackPreparing): string {
    return providerPackSendOffReason(preparing, "Claude Code");
  }

  it("says what the picker says during a download", () => {
    expect(reasonFor(blockingDownload(40))).toBe(
      providerPackPreparingLabel(blockingDownload(40), "Claude Code"),
    );
  });

  it("says where to retry after a failure that can be retried", () => {
    expect(reasonFor(blockingFailure("network", null))).toMatch(
      /In the agent picker, click Claude Code to retry or pick another agent\.$/,
    );
  });

  it("offers only another agent after a failure that cannot be retried", () => {
    const reason = reasonFor(blockingFailure("unrepairable", null));

    expect(reason).toMatch(/You can also pick another agent\.$/);
    expect(reason).not.toContain("to retry");
  });
});

describe("New bot pack", () => {
  const product = {
    ...providerState("openrouter", { status: "installed" }),
    candidates: [candidate("path", true)],
  };
  const engine = opencodeProviderRow(
    { status: "error", reason: "network", message: "offline", retryAtMs: null },
    { enabled: false },
  );
  it("keeps a chat on its own failed line when the default and an external binary run the other line", () => {
    const custom = { ...candidate("custom", true), version: "1.9.0" };
    const providers = [
      {
        ...engine,
        enabled: true,
        selected: { kind: "custom" as const, path: custom.path },
        candidates: [custom],
      },
    ];
    expect(newBotPack("opencode", providers, 2)).toMatchObject({
      line: 2,
      pending: true,
    });
    expect(newBotRail(providers, true, 2).targets.get("opencode")).toBe(
      engine.managedLines?.[1].packId,
    );
    expect(newBotPack("opencode", providers, 1)?.pending).toBe(false);
    expect(newBotPack("openrouter", [engine, product], 1)?.pending).toBe(false);
  });
  it("uses the shared line even when OpenCode is off and the sibling has a runnable line 1", () => {
    expect(newBotPack("openrouter", [engine, product], null)).toMatchObject({
      pending: true,
      line: 2,
      pack: engine.managedLines?.[1].packId,
      preparing: { kind: "error" },
    });
    expect(
      newBotPack("openrouter", [engine, { ...product, enabled: false }], null),
    ).toBeNull();
  });
  it("waits without guessing a retry target and leaves a legacy host to its existing gate", () => {
    expect(
      newBotPack(
        "openrouter",
        [{ ...engine, availabilityPending: true }, product],
        null,
      ),
    ).toMatchObject({ pending: true, line: null, pack: null });
    expect(
      newBotPack(
        "openrouter",
        [providerState("opencode", null), product],
        null,
      ),
    ).toBeNull();
  });
  it("lets the host choose the line if disabled OpenCode has no custom version", () => {
    const custom = candidate("custom", true);
    const external = {
      ...engine,
      selected: { kind: "custom" as const, path: custom.path },
      candidates: [custom],
    };
    const providers = [external, product];
    expect(newBotPack("openrouter", providers, null)).toEqual({
      pending: false,
      line: null,
      pack: null,
      preparing: null,
    });
    const { rows, targets } = newBotRail(providers, true, null);
    expect(rows.has("openrouter")).toBe(false);
    expect(targets.get("openrouter")).toBeNull();
    expect(
      newBotPack(
        "openrouter",
        [
          { ...external, candidates: [{ ...custom, version: "1.0.0" }] },
          product,
        ],
        null,
      ),
    ).toMatchObject({ pending: false, line: 1 });
  });
  it("scopes the unselected OpenRouter rail too, including the Retry method floor", () => {
    const providers = [
      providerState("pi", { status: "installed" }),
      engine,
      product,
    ];
    const { rows, targets } = newBotRail(providers, true, null);
    expect(rows.get("openrouter")?.kind).toBe("error");
    expect(targets.get("openrouter")).toBe(engine.managedLines?.[1].packId);
    const unsupported = newBotRail(providers, false, null);
    expect(unsupported.targets.get("openrouter")).toBeNull();
    expect(unsupported.rows.get("openrouter")?.retryUnavailable).toBe(true);
    const ready = newBotRail(
      [
        opencodeProviderRow({ status: "installed" }, { enabled: false }),
        {
          ...product,
          managedInstallState:
            engine.managedLines?.[1].managedInstallState ?? null,
        },
      ],
      true,
      null,
    );
    expect(ready.rows.has("openrouter")).toBe(false);
  });
  it.each([null, { status: "absent" } as const])(
    "never offers a line 1 failure when the current line has no install (%s)",
    (state) => {
      const failed = {
        ...product,
        managedInstallState:
          engine.managedLines?.[1].managedInstallState ?? null,
      };
      const { rows, targets } = newBotRail(
        [opencodeProviderRow(state, { enabled: false }), failed],
        true,
        null,
      );
      expect(rows.has("openrouter")).toBe(false);
      expect(targets.get("openrouter")).toBeNull();
    },
  );
  it("keeps a proven fallback runnable", () => {
    expect(
      newBotPack(
        "pi",
        [
          {
            ...providerState("pi", { status: "downloading", percent: null }),
            candidates: [candidate("path", true)],
          },
        ],
        null,
      ),
    ).toMatchObject({ pending: false });
  });

  it.each([
    [null, "could not verify this provider download"],
    ["registry-unreachable", "signing keys"],
    [
      "install-manager-unavailable",
      "could not verify the available versions of this provider",
    ],
    ["registry-not-yet-checked", "has not finished checking"],
    ["registry-unconfigured", "no provider registry configured"],
  ] as const)(
    "uses only line 2's evidence for Traycer and sandbox setup (%s)",
    (cause, detail) => {
      const failed = {
        status: "error",
        reason: "trust-unavailable",
        message: "untrusted diagnostic",
        retryAtMs: null,
      } as const;
      const row = opencodeProviderRow(failed, {});
      const opencode = {
        ...row,
        managedVersionsUnavailable: { reason: "registry-unreachable" as const },
        managedLines: row.managedLines?.map((line) =>
          line.line === 1
            ? line
            : {
                ...line,
                managedVersionsUnavailable:
                  cause === null ? null : { reason: cause },
              },
        ),
      };
      const providers = [
        {
          ...providerState("traycer", null),
          packId: "opencode",
          managedLines: [],
        },
        { ...opencode, packId: "opencode" },
      ];
      const update = providerUpdateSlot(providers, "traycer");
      if (update?.managedInstallState?.status !== "error")
        throw new Error("missing second line failure");
      expect(
        providerPackErrorDetail(
          update.managedInstallState.reason,
          packTrustCause(update),
        ),
      ).toContain(detail);
      const { rows, targets } = newBotRail(providers, true, 2);
      expect(targets.get("traycer")).toBe("opencode-2");
      for (const state of [
        rows.get("traycer"),
        providerPackPreparingForSandboxAgent("traycer", providers, 2),
      ]) {
        if (!state) throw new Error("missing Traycer pack");
        const label = providerPackPreparingLabel(state, "Traycer");
        expect(label).toContain("Traycer setup failed");
        expect(label).toContain(detail);
        expect(label).not.toContain("untrusted diagnostic");
        expect(providerPackPreparingShortLabel(state)).toContain(detail);
        expect(label.includes("signing keys")).toBe(
          cause === "registry-unreachable",
        );
        expect(providerPackRetryable(state)).toBe(false);
      }
    },
  );

  it("names the failed pack verification even when a usable copy still runs", () => {
    const row = opencodeProviderRow(
      {
        status: "error",
        reason: "trust-unavailable",
        message: "hidden",
        retryAtMs: null,
      },
      {},
    );
    const opencode = {
      ...row,
      managedLines: row.managedLines?.map((line) =>
        line.line === 1
          ? line
          : {
              ...line,
              candidate: { ...line.candidate, available: true },
              managedVersions: {
                available: [],
                autoDownload: true,
                pinnedVersion: null,
                updateAvailable: null,
                sharedWithProviders: [],
                totalSizeBytes: null,
              },
            },
      ),
    };
    const state = newBotRail(
      [providerState("traycer", null), opencode],
      true,
      2,
    ).rows.get("traycer");
    if (!state) throw new Error("missing Traycer update");
    expect(providerPackBlocksExecution(state)).toBe(false);
    expect(providerPackPreparingLabel(state, "Traycer")).toBe(
      "Traycer update failed - Traycer could not verify the available versions of this provider.",
    );
    expect(providerPackPreparingShortLabel(state)).toBe(
      "Update failed - Traycer could not verify the available versions of this provider.",
    );
  });
});
