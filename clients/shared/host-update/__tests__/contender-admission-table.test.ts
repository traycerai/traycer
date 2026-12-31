import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { __setBootIdForTest } from "@traycer/protocol/config/boot-id";
import { __resetHeldInProcessForTest } from "../lock";
import { updateAttemptRecordPath } from "../paths";
import type {
  HostUpdateAttemptClaimBaseline,
  HostUpdateAttemptRecord,
} from "../record";
import {
  withLifecycleTeardownContender,
  withSupervisorRelaunchContender,
  withUpdateContender,
  withUpdateExecutorCompletionSegment,
  type SupervisorRelaunchInstalledIdentity,
  type UpdateContenderAdmission,
  type UpdateContenderExecutionContext,
  type UpdateContenderOutcome,
} from "../contender";

// Admission x record-shape table. Every cell is a LITERAL, written out by
// hand and never derived from a production helper: the point is that any
// change to what an existing admission does over any record shape reddens a
// named cell. `lifecycle-teardown-maintenance` was added additively; its rows
// live in their own describe so the existing rows can be run alone against the
// pre-change `contender.ts`.

type Cell = "ran" | "yield" | "refuse" | "record-fail-closed";

type ShapeName =
  | "absent"
  | "complete"
  | "failed"
  | "superseded"
  | "downloading"
  | "preparing-null"
  | "preparing-resume-apply"
  | "preparing-activate"
  | "applying"
  | "waiting-for-work"
  | "waiting-to-activate-claim"
  | "waiting-to-activate-claimless"
  | "restarting"
  | "verifying"
  | "faulted";

type ShapeTable = { readonly [shape in ShapeName]: Cell };

type ExistingAdmission = Exclude<
  UpdateContenderAdmission,
  "lifecycle-teardown-maintenance"
>;

const SHAPE_NAMES: readonly ShapeName[] = [
  "absent",
  "complete",
  "failed",
  "superseded",
  "downloading",
  "preparing-null",
  "preparing-resume-apply",
  "preparing-activate",
  "applying",
  "waiting-for-work",
  "waiting-to-activate-claim",
  "waiting-to-activate-claimless",
  "restarting",
  "verifying",
  "faulted",
];

const INSTALL_GENERATION = "install-7|2026-01-01T00:00:00.000Z|abc123|1.2.3";

const roots: string[] = [];

async function freshHome(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "contender-admission-table-"));
  roots.push(root);
  return join(root, "host-home");
}

afterEach(async () => {
  __setBootIdForTest(undefined);
  __resetHeldInProcessForTest();
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

function record(
  overrides: Partial<HostUpdateAttemptRecord>,
): HostUpdateAttemptRecord {
  return {
    schemaVersion: 2,
    attemptId: "attempt-1",
    generation: 1,
    sequence: 1,
    trigger: "manual",
    targetVersion: "1.2.3",
    phase: "downloading",
    execution: "active",
    continuation: null,
    progress: null,
    startedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    completedAt: null,
    error: null,
    ...overrides,
  };
}

const CLAIM: HostUpdateAttemptClaimBaseline = {
  installedVersion: "1.2.3",
  installGeneration: INSTALL_GENERATION,
  stageFingerprint: null,
  allowDowngrade: false,
  acceptStoreFormatLoss: false,
};

const INSTALLED: SupervisorRelaunchInstalledIdentity = {
  installedVersion: "1.2.3",
  installGeneration: INSTALL_GENERATION,
  executableMatches: async () => true,
};

/** The on-disk content for a shape: a record, raw text, or nothing at all. */
function contentFor(shape: ShapeName): HostUpdateAttemptRecord | string | null {
  switch (shape) {
    case "absent":
      return null;
    case "complete":
      return record({
        phase: "complete",
        execution: "terminal",
        completedAt: "2026-01-01T00:10:00.000Z",
      });
    case "failed":
      return record({
        phase: "failed",
        execution: "terminal",
        completedAt: "2026-01-01T00:10:00.000Z",
        error: {
          code: "HOST_UPDATE_FAILED",
          message: "test failure",
          phase: "failed",
        },
      });
    case "superseded":
      return record({
        phase: "superseded",
        execution: "terminal",
        completedAt: "2026-01-01T00:10:00.000Z",
      });
    case "downloading":
      return record({ phase: "downloading", execution: "active" });
    case "preparing-null":
      return record({ phase: "preparing", execution: "active" });
    case "preparing-resume-apply":
      return record({
        phase: "preparing",
        execution: "active",
        continuation: "resume-apply",
      });
    case "preparing-activate":
      return record({
        phase: "preparing",
        execution: "active",
        continuation: "activate",
      });
    case "applying":
      return record({ phase: "applying", execution: "active" });
    case "waiting-for-work":
      return record({
        phase: "waiting-for-work",
        execution: "parked",
        continuation: "resume-apply",
        claim: CLAIM,
      });
    case "waiting-to-activate-claim":
      return record({
        phase: "waiting-to-activate",
        execution: "parked",
        continuation: "activate",
        claim: CLAIM,
      });
    case "waiting-to-activate-claimless":
      return record({
        phase: "waiting-to-activate",
        execution: "parked",
        continuation: "activate",
      });
    case "restarting":
      return record({
        phase: "restarting",
        execution: "active",
        continuation: "resume-apply",
      });
    case "verifying":
      return record({
        phase: "verifying",
        execution: "active",
        continuation: "resume-apply",
      });
    case "faulted":
      return "{ this is not a v2 attempt record";
  }
}

async function seed(hostHomeDir: string, shape: ShapeName): Promise<void> {
  const content = contentFor(shape);
  if (content === null) return;
  await mkdir(hostHomeDir, { recursive: true });
  await writeFile(
    updateAttemptRecordPath(hostHomeDir),
    typeof content === "string" ? content : `${JSON.stringify(content)}\n`,
  );
}

function cellOf(outcome: UpdateContenderOutcome<string>): Cell {
  switch (outcome.kind) {
    case "ran":
      return "ran";
    case "nonterminal-attempt":
      return outcome.disposition;
    case "record-fail-closed":
      return "record-fail-closed";
    case "busy":
    case "held-in-process":
    case "lock-not-live":
      throw new Error(`unexpected outcome ${outcome.kind}`);
  }
}

/**
 * Enters each admission by the public door that reaches it: the executor
 * through its completion segment, the relaunch through its entry point with
 * ONE fixed identity reader (installed version = the target, generation =
 * the claim fixture's), everything else through `withUpdateContender`.
 */
async function enter(
  hostHomeDir: string,
  admission: UpdateContenderAdmission,
  onContext: (context: UpdateContenderExecutionContext) => void,
): Promise<UpdateContenderOutcome<string>> {
  const base = {
    hostHomeDir,
    reason: "admission-table",
    waitMs: 0,
    pollIntervalMs: 10,
  };
  const run = async (
    _capability: unknown,
    context: UpdateContenderExecutionContext,
  ): Promise<string> => {
    onContext(context);
    return "ran";
  };
  if (admission === "attempt-executor") {
    return withUpdateExecutorCompletionSegment(base, run);
  }
  if (admission === "supervisor-relaunch-maintenance") {
    return withSupervisorRelaunchContender(
      { ...base, readInstalledIdentity: async () => INSTALLED },
      run,
    );
  }
  if (admission === "lifecycle-teardown-maintenance") {
    return withLifecycleTeardownContender(
      { ...base, readInstalledIdentity: async () => INSTALLED },
      run,
    );
  }
  return withUpdateContender({ ...base, admission }, run);
}

const EXISTING_ADMISSION_TABLE: {
  readonly [admission in ExistingAdmission]: ShapeTable;
} = {
  "legacy-update-shadow": {
    absent: "ran",
    complete: "ran",
    failed: "ran",
    superseded: "ran",
    downloading: "yield",
    "preparing-null": "yield",
    "preparing-resume-apply": "yield",
    "preparing-activate": "yield",
    applying: "yield",
    "waiting-for-work": "yield",
    "waiting-to-activate-claim": "yield",
    "waiting-to-activate-claimless": "yield",
    restarting: "yield",
    verifying: "yield",
    faulted: "record-fail-closed",
  },
  "stage-maintenance": {
    absent: "ran",
    complete: "ran",
    failed: "ran",
    superseded: "ran",
    downloading: "yield",
    "preparing-null": "yield",
    "preparing-resume-apply": "yield",
    "preparing-activate": "yield",
    applying: "yield",
    "waiting-for-work": "yield",
    "waiting-to-activate-claim": "yield",
    "waiting-to-activate-claimless": "yield",
    restarting: "yield",
    verifying: "yield",
    faulted: "record-fail-closed",
  },
  "service-maintenance": {
    absent: "ran",
    complete: "ran",
    failed: "ran",
    superseded: "ran",
    downloading: "refuse",
    "preparing-null": "refuse",
    "preparing-resume-apply": "refuse",
    "preparing-activate": "refuse",
    applying: "refuse",
    "waiting-for-work": "refuse",
    "waiting-to-activate-claim": "refuse",
    "waiting-to-activate-claimless": "refuse",
    restarting: "refuse",
    verifying: "refuse",
    faulted: "record-fail-closed",
  },
  "desktop-activation-maintenance": {
    absent: "ran",
    complete: "ran",
    failed: "ran",
    superseded: "ran",
    downloading: "refuse",
    "preparing-null": "refuse",
    "preparing-resume-apply": "refuse",
    "preparing-activate": "refuse",
    applying: "refuse",
    "waiting-for-work": "refuse",
    "waiting-to-activate-claim": "refuse",
    "waiting-to-activate-claimless": "refuse",
    restarting: "refuse",
    verifying: "refuse",
    faulted: "record-fail-closed",
  },
  "uninstall-maintenance": {
    absent: "ran",
    complete: "ran",
    failed: "ran",
    superseded: "ran",
    downloading: "refuse",
    "preparing-null": "refuse",
    "preparing-resume-apply": "refuse",
    "preparing-activate": "refuse",
    applying: "refuse",
    "waiting-for-work": "refuse",
    "waiting-to-activate-claim": "refuse",
    "waiting-to-activate-claimless": "refuse",
    restarting: "refuse",
    verifying: "refuse",
    faulted: "record-fail-closed",
  },
  "runtime-repair-maintenance": {
    absent: "ran",
    complete: "ran",
    failed: "ran",
    superseded: "ran",
    downloading: "refuse",
    "preparing-null": "refuse",
    "preparing-resume-apply": "refuse",
    "preparing-activate": "refuse",
    applying: "refuse",
    "waiting-for-work": "refuse",
    "waiting-to-activate-claim": "refuse",
    "waiting-to-activate-claimless": "refuse",
    restarting: "refuse",
    verifying: "refuse",
    faulted: "record-fail-closed",
  },
  "host-uninstall-maintenance": {
    absent: "ran",
    complete: "ran",
    failed: "ran",
    superseded: "ran",
    downloading: "ran",
    "preparing-null": "ran",
    "preparing-resume-apply": "ran",
    "preparing-activate": "ran",
    applying: "ran",
    "waiting-for-work": "ran",
    "waiting-to-activate-claim": "ran",
    "waiting-to-activate-claimless": "ran",
    restarting: "ran",
    verifying: "ran",
    faulted: "record-fail-closed",
  },
  "desktop-install-maintenance": {
    absent: "ran",
    complete: "ran",
    failed: "ran",
    superseded: "ran",
    downloading: "ran",
    "preparing-null": "ran",
    "preparing-resume-apply": "ran",
    "preparing-activate": "ran",
    applying: "ran",
    "waiting-for-work": "ran",
    "waiting-to-activate-claim": "ran",
    "waiting-to-activate-claimless": "ran",
    restarting: "ran",
    verifying: "ran",
    faulted: "record-fail-closed",
  },
  "recovery-maintenance": {
    absent: "ran",
    complete: "ran",
    failed: "ran",
    superseded: "ran",
    downloading: "ran",
    "preparing-null": "ran",
    "preparing-resume-apply": "ran",
    "preparing-activate": "ran",
    applying: "ran",
    "waiting-for-work": "ran",
    "waiting-to-activate-claim": "ran",
    "waiting-to-activate-claimless": "ran",
    restarting: "ran",
    verifying: "ran",
    faulted: "record-fail-closed",
  },
  "attempt-executor": {
    absent: "ran",
    complete: "ran",
    failed: "ran",
    superseded: "ran",
    downloading: "ran",
    "preparing-null": "ran",
    "preparing-resume-apply": "ran",
    "preparing-activate": "ran",
    applying: "ran",
    "waiting-for-work": "ran",
    "waiting-to-activate-claim": "ran",
    "waiting-to-activate-claimless": "ran",
    restarting: "ran",
    verifying: "ran",
    faulted: "record-fail-closed",
  },
  "supervisor-relaunch-maintenance": {
    absent: "ran",
    complete: "ran",
    failed: "ran",
    superseded: "ran",
    // `ran`, not `refuse`, since the interrupted-updater admission: every
    // fixture here carries a long-past `updatedAt` and no live holder, which
    // is the INTERRUPTED shape (`deriveAttemptLiveness`). A record written
    // within the staleness window, or one whose lock is held, still refuses -
    // `contender.test.ts` pins both.
    downloading: "ran",
    "preparing-null": "ran",
    "preparing-resume-apply": "ran",
    "preparing-activate": "ran",
    applying: "refuse",
    "waiting-for-work": "ran",
    "waiting-to-activate-claim": "ran",
    "waiting-to-activate-claimless": "refuse",
    restarting: "ran",
    verifying: "ran",
    faulted: "record-fail-closed",
  },
};

describe("existing admissions x record shapes (pinned to the pre-lifecycle-teardown outputs)", () => {
  for (const admission of Object.keys(
    EXISTING_ADMISSION_TABLE,
  ) as ExistingAdmission[]) {
    for (const shape of SHAPE_NAMES) {
      it(`${admission} over ${shape}`, async () => {
        const hostHomeDir = await freshHome();
        await seed(hostHomeDir, shape);
        const outcome = await enter(hostHomeDir, admission, () => undefined);
        expect(cellOf(outcome)).toBe(
          EXISTING_ADMISSION_TABLE[admission][shape],
        );
      });
    }
  }
});

const LIFECYCLE_TEARDOWN_TABLE: ShapeTable = {
  absent: "ran",
  complete: "ran",
  failed: "ran",
  superseded: "ran",
  downloading: "refuse",
  "preparing-null": "refuse",
  "preparing-resume-apply": "refuse",
  "preparing-activate": "refuse",
  applying: "refuse",
  "waiting-for-work": "ran",
  "waiting-to-activate-claim": "ran",
  "waiting-to-activate-claimless": "refuse",
  restarting: "refuse",
  verifying: "refuse",
  faulted: "record-fail-closed",
};

describe("lifecycle-teardown-maintenance x record shapes", () => {
  for (const shape of SHAPE_NAMES) {
    it(`over ${shape}`, async () => {
      const hostHomeDir = await freshHome();
      await seed(hostHomeDir, shape);
      const outcome = await enter(
        hostHomeDir,
        "lifecycle-teardown-maintenance",
        () => undefined,
      );
      expect(cellOf(outcome)).toBe(LIFECYCLE_TEARDOWN_TABLE[shape]);
    });
  }

  it.each(["waiting-for-work", "waiting-to-activate-claim"] as const)(
    "over the %s park the callback sees that record as activeAttempt and the file is untouched",
    async (shape) => {
      const hostHomeDir = await freshHome();
      await seed(hostHomeDir, shape);
      const path = updateAttemptRecordPath(hostHomeDir);
      const before = await readFile(path, "utf8");
      const seen: UpdateContenderExecutionContext[] = [];
      const outcome = await enter(
        hostHomeDir,
        "lifecycle-teardown-maintenance",
        (context) => {
          seen.push(context);
        },
      );
      expect(outcome.kind).toBe("ran");
      expect(seen).toHaveLength(1);
      expect(seen[0].activeAttempt).toEqual(contentFor(shape));
      expect(await readFile(path, "utf8")).toBe(before);
    },
  );

  // A claimless `waiting-to-activate` is refused, not admitted - the
  // teardown judges the park the same way `supervisor-relaunch-maintenance`
  // would, which fails closed with no baseline to prove the installed
  // generation is this attempt's. The record is left standing untouched:
  // refusing takes no lock-holding write, only the read that decided it.
  it("over the waiting-to-activate-claimless park: refused, the file is untouched", async () => {
    const hostHomeDir = await freshHome();
    await seed(hostHomeDir, "waiting-to-activate-claimless");
    const path = updateAttemptRecordPath(hostHomeDir);
    const before = await readFile(path, "utf8");

    const outcome = await enter(
      hostHomeDir,
      "lifecycle-teardown-maintenance",
      () => undefined,
    );

    expect(cellOf(outcome)).toBe("refuse");
    expect(await readFile(path, "utf8")).toBe(before);
  });

  // A claim whose installGeneration disagrees with the installed
  // identity is the same "not this attempt's bytes" failure as no claim at
  // all - refused, never admitted just because a claim object is present.
  it("over a waiting-to-activate park whose claim generation disagrees with the installed identity: refused", async () => {
    const hostHomeDir = await freshHome();
    await mkdir(hostHomeDir, { recursive: true });
    await writeFile(
      updateAttemptRecordPath(hostHomeDir),
      `${JSON.stringify(
        record({
          phase: "waiting-to-activate",
          execution: "parked",
          continuation: "activate",
          claim: {
            ...CLAIM,
            installGeneration: "mismatched-generation-does-not-match-installed",
          },
        }),
      )}\n`,
    );

    const outcome = await enter(
      hostHomeDir,
      "lifecycle-teardown-maintenance",
      () => undefined,
    );

    expect(cellOf(outcome)).toBe("refuse");
  });

  // An installed-identity read that fails (no readable install record)
  // is unverifiable, not "assume the park is fine" - refused, the same
  // answer `supervisorRelaunchDisposition` gives `installed === null`.
  it("over a matching waiting-to-activate-claim park, when the installed-identity reader returns null: refused", async () => {
    const hostHomeDir = await freshHome();
    await seed(hostHomeDir, "waiting-to-activate-claim");

    const outcome = await withLifecycleTeardownContender(
      {
        hostHomeDir,
        reason: "admission-table",
        waitMs: 0,
        pollIntervalMs: 10,
        readInstalledIdentity: async () => null,
      },
      async () => "ran",
    );

    expect(cellOf(outcome)).toBe("refuse");
  });

  // The reader is not optional plumbing - entering through the raw
  // `withUpdateContender` (no reader supplied at all, the shape every
  // pre-existing admission still uses) must fail CLOSED over a
  // `waiting-to-activate` park, exactly like a supplied-but-failing reader
  // above. `dispositionForAttempt` reads `readInstalledIdentity === null` as
  // "no reader was SUPPLIED", which `lifecycleTeardownDisposition` must
  // refuse rather than treat as license to admit unconditionally - the exact
  // regression this whole file's `waiting-to-activate-claimless` cell change
  // exists to catch.
  it("entered through the raw withUpdateContender (no reader) over waiting-to-activate-claim: refused", async () => {
    const hostHomeDir = await freshHome();
    await seed(hostHomeDir, "waiting-to-activate-claim");

    const outcome = await withUpdateContender(
      {
        hostHomeDir,
        reason: "admission-table",
        waitMs: 0,
        pollIntervalMs: 10,
        admission: "lifecycle-teardown-maintenance",
      },
      async () => "ran",
    );

    expect(cellOf(outcome)).toBe("refuse");
  });
});

// The two doors a freshly booted machine gets its host through: the
// supervisor's start and the register step. The record is written one second
// ago, so only the boot can make it read as interrupted.
describe("records left active by another boot", () => {
  type Door = "supervisor start" | "register step";

  interface BootCase {
    readonly label: string;
    readonly shape: ShapeName;
    readonly installed: SupervisorRelaunchInstalledIdentity | null;
    readonly fromAnotherBoot: Cell;
    /** What each door answers over the same record of this boot. */
    readonly otherwise: { readonly [door in Door]: Cell };
  }

  function installedAs(
    installedVersion: string,
    executableIntact: boolean,
  ): SupervisorRelaunchInstalledIdentity {
    return {
      ...INSTALLED,
      installedVersion,
      executableMatches: async () => executableIntact,
    };
  }

  const TARGET = "1.2.3";
  const PREVIOUS = "1.2.2";
  const REFUSED = {
    "supervisor start": "refuse",
    "register step": "refuse",
  } as const;
  const START_ONLY = {
    "supervisor start": "ran",
    "register step": "refuse",
  } as const;

  const CASES: readonly BootCase[] = [
    ...(
      ["downloading", "preparing-null", "preparing-resume-apply"] as const
    ).map((shape): BootCase => ({
      label: shape,
      shape,
      installed: installedAs(PREVIOUS, true),
      fromAnotherBoot: "ran",
      otherwise: REFUSED,
    })),
    ...(["preparing-activate", "restarting", "verifying"] as const).map(
      (shape): BootCase => ({
        label: `${shape} with the target installed`,
        shape,
        installed: installedAs(TARGET, true),
        fromAnotherBoot: "ran",
        otherwise: START_ONLY,
      }),
    ),
    {
      label: "applying over a whole previous version",
      shape: "applying",
      installed: installedAs(PREVIOUS, true),
      fromAnotherBoot: "ran",
      otherwise: REFUSED,
    },
    {
      label: "applying over a whole target version",
      shape: "applying",
      installed: installedAs(TARGET, true),
      fromAnotherBoot: "ran",
      otherwise: REFUSED,
    },
    {
      label: "applying over a damaged executable",
      shape: "applying",
      installed: installedAs(TARGET, false),
      fromAnotherBoot: "refuse",
      otherwise: REFUSED,
    },
    {
      label: "applying with nothing installed",
      shape: "applying",
      installed: null,
      fromAnotherBoot: "refuse",
      otherwise: REFUSED,
    },
  ];

  async function knock(
    door: Door,
    bootCase: BootCase,
    recordBootId: string | undefined,
  ): Promise<{ cell: Cell; before: string; after: string }> {
    const hostHomeDir = await freshHome();
    const seeded = contentFor(bootCase.shape);
    if (seeded === null || typeof seeded === "string") {
      throw new Error(`${bootCase.shape} is not a record`);
    }
    await mkdir(hostHomeDir, { recursive: true });
    const path = updateAttemptRecordPath(hostHomeDir);
    const before = `${JSON.stringify({
      ...seeded,
      updatedAt: new Date(Date.now() - 1_000).toISOString(),
      bootId: recordBootId,
    })}\n`;
    await writeFile(path, before);
    __setBootIdForTest("boot-b");

    const options = {
      hostHomeDir,
      reason: "admission-table",
      waitMs: 0,
      pollIntervalMs: 10,
      readInstalledIdentity: async () => bootCase.installed,
    };
    const outcome =
      door === "supervisor start"
        ? await withSupervisorRelaunchContender(options, async () => "ran")
        : await withLifecycleTeardownContender(options, async () => "ran");
    return {
      cell: cellOf(outcome),
      before,
      after: await readFile(path, "utf8"),
    };
  }

  describe.each(["supervisor start", "register step"] as const)(
    "%s",
    (door) => {
      it.each(CASES)("$label, another boot", async (bootCase) => {
        const answer = await knock(door, bootCase, "boot-a");

        expect(answer.cell).toBe(bootCase.fromAnotherBoot);
        expect(answer.after).toBe(answer.before);
      });

      it.each(CASES)("$label, this boot", async (bootCase) => {
        const answer = await knock(door, bootCase, "boot-b");

        expect(answer.cell).toBe(bootCase.otherwise[door]);
        expect(answer.after).toBe(answer.before);
      });

      it.each(CASES)("$label, no boot id", async (bootCase) => {
        const answer = await knock(door, bootCase, undefined);

        expect(answer.cell).toBe(bootCase.otherwise[door]);
        expect(answer.after).toBe(answer.before);
      });
    },
  );

  // Age is no way out of a swap: only the boot is.
  it.each(["boot-b", undefined])(
    "keeps refusing an old applying record that names boot %s",
    async (recordBootId) => {
      const hostHomeDir = await freshHome();
      await mkdir(hostHomeDir, { recursive: true });
      await writeFile(
        updateAttemptRecordPath(hostHomeDir),
        `${JSON.stringify(
          record({ phase: "applying", bootId: recordBootId }),
        )}\n`,
      );
      __setBootIdForTest("boot-b");

      const outcome = await enter(
        hostHomeDir,
        "supervisor-relaunch-maintenance",
        () => undefined,
      );

      expect(cellOf(outcome)).toBe("refuse");
    },
  );
});
