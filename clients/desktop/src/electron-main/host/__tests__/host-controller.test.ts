import { execFileSync, spawn } from "node:child_process";
import { SERVICE_REGISTRATION_DISABLED_CODE } from "../host-controller-types";
import { setAppliedLocalHostCapability } from "../local-host-capability";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __setBootIdForTest } from "@traycer/protocol/config/boot-id";
import electronLog from "electron-log";
import { sandboxHome } from "../../__tests__/sandbox-home";
import { exitedChildPid } from "./child-pid-test-support";

// Mocking boundary: the CLI subprocess wrapper (`../../cli/traycer-cli`),
// the macOS SMAppService bindings (`../../app/host-login-item`), and
// `waitForHostReady`'s own polling (`../host-readiness` - its polling
// mechanics are a pre-existing primitive, not part of this ticket) are
// mocked. `./host-state`, `./host-paths`, `./host-removal-state`, and
// `./desktop-cli-lock` are REAL - installed/staged/pid records are read from
// and written to a real temp `$HOME/.traycer` tree per test, so state
// derivation and the desktop lock are genuinely exercised, not simulated.

const compatibilityFloor = vi.hoisted(() => ({ useReleaseFloor: false }));

const stagedReadEio = vi.hoisted(
  (): { path: string | null; remaining: number } => ({
    path: null,
    remaining: 0,
  }),
);

const installReadEio = vi.hoisted(
  (): { path: string | null; remaining: number } => ({
    path: null,
    remaining: 0,
  }),
);

const attemptRecordUnreadable = vi.hoisted(() => ({ remaining: 0 }));

const parkLatchReadEio = vi.hoisted(
  (): { path: string | null; remaining: number } => ({
    path: null,
    remaining: 0,
  }),
);

vi.mock(
  "@traycer/protocol/host/minimum-host-version",
  async (importOriginal) => {
    const protocol =
      await importOriginal<
        typeof import("@traycer/protocol/host/minimum-host-version")
      >();
    return {
      ...protocol,
      // The existing fixtures use 1.x stand-ins for current hosts. The
      // released-host cases below use the actual protocol floor.
      get MINIMUM_HOST_VERSION() {
        return compatibilityFloor.useReleaseFloor
          ? protocol.MINIMUM_HOST_VERSION
          : "1.6.0";
      },
    };
  },
);

vi.mock("electron", () => ({
  app: {
    getPath: vi.fn(() => join(process.env.HOME ?? "/tmp", "userData")), // home-use HOME read Electron user data path
    isPackaged: false,
    getAppPath: vi.fn(() => "/tmp"),
    // The fence's other half of the identity pair, beside the CLI manifest
    // version. Deliberately a plain release ABOVE `LOCK_AWARE_DESKTOP_FLOOR`
    // rather than a `-test`-tagged one: a below-floor stub would still admit
    // here, but only via the non-release WAIVER arm, so every row past the
    // cohort gate would be exercising the fence's exception path by accident.
    // This value admits by the ordinary comparison, which is what a shipped
    // Desktop does.
    getVersion: vi.fn(() => "9.9.9"),
  },
}));

vi.mock("electron-log", () => ({
  default: {
    transports: { file: { level: "info" }, console: { level: "info" } },
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock("../../cli/traycer-cli", () => ({
  resolveBundledTraycerCliInvocation: vi.fn(async () => ({
    command: "fixture",
    args: [],
  })),
  runBundledTraycerCliJson: vi.fn(async () => ({})),
  streamBundledTraycerCliJson: vi.fn(async () => ({ data: {} })),
  TraycerCliError: class extends Error {
    readonly code: string;
    readonly details: unknown = null;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
}));

vi.mock("../../ipc/host-management-ipc", () => ({
  refreshRegistryUpdateState: vi.fn(),
}));

vi.mock("../../cli/cli-discovery", () => ({
  resolveBundledCliPath: vi.fn(async () => null),
  // Q8's compatibility fence reads the installed CLI's version at the
  // decision (`host-controller.ts`'s `readCompatibilityIdentities`). `null`
  // is the value production documents as ADMITTED - the fence detects an old
  // *installed* CLI and is structurally silent about one invoked from
  // elsewhere on `PATH` - so this stub leaves the fence open and the rows
  // that exercise it keep testing what they were written to test.
  readCliManifest: vi.fn(async () => null),
  // No version metadata, as in a local build: no supervisor predates it.
  BUNDLED_CLI_LOCAL_VERSION: "0.0.0-local",
  readBundledCliVersion: vi.fn(async () => "0.0.0-local"),
}));

vi.mock("../../app/host-login-item", () => ({
  probeHostLoginItemRefresh: vi.fn(async () => "allowed"),
  hostManagesHostLoginItem: vi.fn(async () => false),
  hostLoginItemRemoved: vi.fn(() => true),
  registerHostLoginItem: vi.fn(async () => "enabled"),
  unregisterHostLoginItemGuarded: vi.fn(async () => true),
  retireCompetingCliRegistrationAtLaunchGuarded: vi.fn(
    async () => "not-applicable",
  ),
  hasUnappliedPendingLoginItemRevision: vi.fn(async () => false),
  readHostStartLoginItemStatus: vi.fn(() => "enabled"),
  readHostLaunchdJobs: vi.fn(async () => "loaded"),
  readHostLoginItemStatus: vi.fn(() => "enabled"),
  readHostLaunchdJobTarget: vi.fn(async () => ({ kind: "absent" })),
  readLegacyHostLaunchdJobTarget: vi.fn(async () => ({ kind: "absent" })),
  readParkedRegistrationTakeover: vi.fn(async () => ({
    kind: "no-takeover",
    reason: "primary-manageable",
  })),
}));

vi.mock("../host-readiness", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../host-readiness")>();
  return {
    ...actual,
    waitForHostReady: vi.fn(async () => ({
      ready: true,
      version: "1.0.0",
      pid: 1,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    })),
  };
});

vi.mock("@traycer-clients/shared/host-client/host-activity-probe", () => ({
  probeHostActivityBusy: vi.fn(async () => false),
}));

const olderHostActivityRead = vi.hoisted(() => ({
  read: vi.fn<() => Promise<OlderHostActivity | "idle" | null>>(),
}));
vi.mock("../older-host-activity", () => ({
  readOlderHostActivity: olderHostActivityRead.read,
}));

vi.mock("../../app/update-preferences", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../app/update-preferences")>();
  return {
    ...actual,
    prereleaseUpdatesEnabled: vi.fn(() => false),
  };
});

// Use the shipped cohort policy unless a test needs the continuation.
const desktopExecutorCohortMock = vi.hoisted(() => ({
  decide: vi.fn(),
  /**
   * Reinstates the REAL shipped cohort policy as this mock's default.
   *
   * Load-bearing, and it cost a false green to learn why: the factory below
   * installs the real implementation exactly once, but `eligibleDesktopCohort()`
   * overrides it with `mockReturnValue`, and `vi.clearAllMocks()` clears call
   * history WITHOUT restoring implementations. So one test opting into an
   * eligible cohort silently made EVERY later test in this file run under an
   * eligible cohort - including the ones whose whole point is to assert the
   * shipped shadow-disabled default.
   *
   * That leak was invisible while the continuation self-deadlocked, because a
   * deadlocked continuation fell through to the same plain restart the
   * fall-through tests expected. Fixing the deadlock is what exposed it.
   */
  restoreShippedCohort: (): void => {},
}));
vi.mock("../update-executor-cohort", async () => {
  const actual = await vi.importActual<
    typeof import("../update-executor-cohort")
  >("../update-executor-cohort");
  desktopExecutorCohortMock.restoreShippedCohort = (): void => {
    desktopExecutorCohortMock.decide.mockImplementation(
      actual.decideDesktopUpdateExecutorCohort,
    );
  };
  desktopExecutorCohortMock.restoreShippedCohort();
  return {
    ...actual,
    decideDesktopUpdateExecutorCohort: desktopExecutorCohortMock.decide,
  };
});

// Inject proof write failures without faking capability liveness.
// Other tests use the real writeAdoptionProof.
const writeAdoptionProofMock = vi.hoisted(() => ({
  write: vi.fn(),
  restoreShipped: (): void => {},
}));

// Use the real probe against the temporary home unless a test needs to
// control the holder verdict for an active attempt.
const probeAttemptHolderMock = vi.hoisted(() => ({
  probe: vi.fn(),
  restoreShipped: (): void => {},
}));

const attemptReadHook = vi.hoisted(() => ({
  afterRead: null as ((hostHome: string) => Promise<void>) | null,
}));

const attemptOpenGap = vi.hoisted(() => ({
  path: null as string | null,
  step: null as (() => void) | null,
}));

/** Runs once, when a restart note's temporary file is opened. */
const restartNoteOpened = vi.hoisted(() => ({
  step: null as (() => void) | null,
}));

const supervisorListingRace = vi.hoisted(() => ({
  path: null as string | null,
  before: null as (() => void) | null,
  after: null as (() => void) | null,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      if (
        String(args[0]) === stagedReadEio.path &&
        stagedReadEio.remaining > 0
      ) {
        stagedReadEio.remaining -= 1;
        throw Object.assign(new Error("transient staged.json read failure"), {
          code: "EIO",
        });
      }
      if (
        String(args[0]) === installReadEio.path &&
        installReadEio.remaining > 0
      ) {
        installReadEio.remaining -= 1;
        throw Object.assign(new Error("transient install.json read failure"), {
          code: "EIO",
        });
      }
      if (
        String(args[0]) === parkLatchReadEio.path &&
        parkLatchReadEio.remaining > 0
      ) {
        parkLatchReadEio.remaining -= 1;
        throw Object.assign(new Error("transient park latch read failure"), {
          code: "EIO",
        });
      }
      return actual.readFile(...args);
    },
    readdir: async (...args: Parameters<typeof actual.readdir>) => {
      const race = supervisorListingRace;
      if (String(args[0]) !== race.path) return actual.readdir(...args);
      const before = race.before;
      const after = race.after;
      race.path = null;
      race.before = null;
      race.after = null;
      before?.();
      const entries = await actual.readdir(...args);
      after?.();
      return entries;
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      if (
        process.platform === "win32" &&
        String(args[0]) === attemptOpenGap.path
      ) {
        rmSync(attemptOpenGap.path);
      }
      if (basename(String(args[0])).startsWith(".stop-intent.")) {
        const step = restartNoteOpened.step;
        restartNoteOpened.step = null;
        step?.();
      }
      try {
        return await actual.open(...args);
      } catch (error) {
        if (
          String(args[0]) === attemptOpenGap.path &&
          (error as NodeJS.ErrnoException).code === "ENOENT"
        ) {
          const step = attemptOpenGap.step;
          attemptOpenGap.path = null;
          attemptOpenGap.step = null;
          step?.();
        }
        throw error;
      }
    },
  };
});

// The tombstone must be withdrawn before the failed commit. Final state
// alone can't establish that order.
const terminalOrderEvents = vi.hoisted(() => ({
  events: [] as string[],
  reset: (): void => {},
}));
terminalOrderEvents.reset = (): void => {
  terminalOrderEvents.events.length = 0;
};

const observedTeardownTargets = vi.hoisted(() => ({ values: [] as unknown[] }));

vi.mock("@traycer-clients/shared/host-update", async () => {
  const actual = await vi.importActual<
    typeof import("@traycer-clients/shared/host-update")
  >("@traycer-clients/shared/host-update");
  writeAdoptionProofMock.restoreShipped = (): void => {
    writeAdoptionProofMock.write.mockImplementation(actual.writeAdoptionProof);
  };
  writeAdoptionProofMock.restoreShipped();
  probeAttemptHolderMock.restoreShipped = (): void => {
    probeAttemptHolderMock.probe.mockImplementation(actual.probeAttemptHolder);
  };
  probeAttemptHolderMock.restoreShipped();
  return {
    ...actual,
    readUpdateAttemptRecord: async (
      ...args: Parameters<typeof actual.readUpdateAttemptRecord>
    ) => {
      if (attemptRecordUnreadable.remaining > 0) {
        attemptRecordUnreadable.remaining -= 1;
        return { kind: "unreadable", cause: "EIO" };
      }
      const snapshot = await actual.readUpdateAttemptRecord(...args);
      const afterRead = attemptReadHook.afterRead;
      if (afterRead !== null) {
        attemptReadHook.afterRead = null;
        await afterRead(args[0]);
      }
      return snapshot;
    },
    readUpdateAttemptRecordProvingAbsence: async (hostHomeDir: string) => {
      if (attemptRecordUnreadable.remaining > 0) {
        attemptRecordUnreadable.remaining -= 1;
        return { kind: "unreadable", cause: "EIO" };
      }
      return actual.readUpdateAttemptRecordProvingAbsence(hostHomeDir);
    },
    writeAdoptionProof: writeAdoptionProofMock.write,
    probeAttemptHolder: probeAttemptHolderMock.probe,
    commitAttemptMutationWithCapability: async (
      capability: Parameters<
        typeof actual.commitAttemptMutationWithCapability
      >[0],
      hostHomeDir: string,
      intent: Parameters<typeof actual.commitAttemptMutationWithCapability>[2],
    ) => {
      if (intent.kind === "advance" && intent.advance.phase === "failed") {
        terminalOrderEvents.events.push("terminalize-commit");
      }
      return actual.commitAttemptMutationWithCapability(
        capability,
        hostHomeDir,
        intent,
      );
    },
  };
});

// Parks `getStatus()`'s own reads, by name, so a test can see which were
// issued while none has answered. `null` passes every read straight through.
const statusReadGate = vi.hoisted(() => ({
  hold: null as ((read: string) => Promise<void>) | null,
}));

// Says when the update-attempt lock is asked for, and under which reason. By
// then the lock has already seen whether this process holds it.
const updateLockAsk = vi.hoisted(() => ({
  onAsk: null as ((reason: string) => void) | null,
}));

vi.mock("@traycer-clients/shared/host-update/lock", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@traycer-clients/shared/host-update/lock")
    >();
  return {
    ...actual,
    acquireUpdateAttemptLock: (
      ...args: Parameters<typeof actual.acquireUpdateAttemptLock>
    ) => {
      const acquisition = actual.acquireUpdateAttemptLock(...args);
      updateLockAsk.onAsk?.(args[0].reason);
      return acquisition;
    },
  };
});

// The broadcaster's change check asks the endpoint a real HEAD. Under fake
// timers its absolute deadline can pass before that I/O settles, so a case that
// needs a quiet check answers it here instead (the loopback HEAD is measured in
// `local-host-endpoint.test.ts` and the broadcaster suite). While `enabled` it
// answers every such HEAD; the real WebSocket upgrade probe is never touched.
const headStub = vi.hoisted(() => ({ enabled: false }));

vi.mock("../local-host-endpoint", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../local-host-endpoint")>();
  return {
    ...actual,
    probeLocalHostEndpoint: (
      ...args: Parameters<typeof actual.probeLocalHostEndpoint>
    ) =>
      headStub.enabled && args[1].kind === "answer"
        ? Promise.resolve(true)
        : actual.probeLocalHostEndpoint(...args),
  };
});

vi.mock("../host-state", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../host-state")>();
  return {
    ...actual,
    readDesktopHostStagedRecord: async (
      ...args: Parameters<typeof actual.readDesktopHostStagedRecord>
    ) => {
      await statusReadGate.hold?.("staged");
      return actual.readDesktopHostStagedRecord(...args);
    },
    readRunningRuntimeVersion: async (
      ...args: Parameters<typeof actual.readRunningRuntimeVersion>
    ) => {
      await statusReadGate.hold?.("running-version");
      return actual.readRunningRuntimeVersion(...args);
    },
    readRunningHostEvidence: async (
      ...args: Parameters<typeof actual.readRunningHostEvidence>
    ) => {
      await statusReadGate.hold?.("running-version");
      return actual.readRunningHostEvidence(...args);
    },
  };
});

vi.mock("../host-removal-state", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../host-removal-state")>();
  return {
    ...actual,
    isHostRemovedByUser: async () => {
      await statusReadGate.hold?.("removed-by-user");
      return actual.isHostRemovedByUser();
    },
  };
});

vi.mock("../update-mutation", async () => {
  const actual =
    await vi.importActual<typeof import("../update-mutation")>(
      "../update-mutation",
    );
  return {
    ...actual,
    unregisterHostLoginItemWithAttempt: (
      ...args: Parameters<typeof actual.unregisterHostLoginItemWithAttempt>
    ) => {
      observedTeardownTargets.values.push(args[2]);
      return actual.unregisterHostLoginItemWithAttempt(...args);
    },
    clearRestartTombstoneWithAttempt: async (
      capability: Parameters<typeof actual.clearRestartTombstoneWithAttempt>[0],
      layout: Parameters<typeof actual.clearRestartTombstoneWithAttempt>[1],
    ) => {
      terminalOrderEvents.events.push("clear-tombstone");
      return actual.clearRestartTombstoneWithAttempt(capability, layout);
    },
  };
});

import {
  resolveBundledTraycerCliInvocation,
  runBundledTraycerCliJson,
  streamBundledTraycerCliJson,
  TraycerCliError,
  type NdjsonEvent,
  type StreamTraycerCliResult,
} from "../../cli/traycer-cli";
import { prereleaseUpdatesEnabled } from "../../app/update-preferences";
import { duringHostPolicyWrite } from "../automatic-update-policy";
import {
  probeHostLoginItemRefresh,
  hasUnappliedPendingLoginItemRevision,
  hostLoginItemRemoved,
  hostManagesHostLoginItem,
  readHostStartLoginItemStatus,
  readHostLaunchdJobs,
  readHostLaunchdJobTarget,
  readLegacyHostLaunchdJobTarget,
  readHostLoginItemStatus,
  readParkedRegistrationTakeover,
  registerHostLoginItem,
  retireCompetingCliRegistrationAtLaunchGuarded,
  unregisterHostLoginItemGuarded,
  type RegisterHostLoginItemResult,
} from "../../app/host-login-item";
import {
  readBundledCliVersion,
  resolveBundledCliPath,
} from "../../cli/cli-discovery";
import { waitForHostReady } from "../host-readiness";
import { retireCompetingCliRegistrationWithContender } from "../launch-repair-contender";
import {
  publishLocalHostUnresponsive,
  setLocalHostStillUnresponsiveCheck,
} from "../local-host-unresponsive";
import { unresponsiveHostRestartIntent } from "../../ipc/host-ipc";
import { HOST_ENDPOINT_CHECK_TIMEOUT_MS } from "../host-endpoint-check-timeout";
import {
  onHostControllerStatusBroadcast,
  registerHostControllerStatusBroadcast,
  type HostControllerStatusBroadcastBridge,
} from "../../ipc/host-controller-status-broadcast";
import {
  deriveHostUpdateMenuVersion,
  runLaunchHostConvergeReconcile,
} from "../../startup/host-launch-converge";
import { markSentryEnabled } from "../../app/crash-reporter-state";
import { MINIMUM_HOST_VERSION } from "@traycer/protocol/host/minimum-host-version";
import { probeHostActivityBusy } from "@traycer-clients/shared/host-client/host-activity-probe";
import type {
  HostStartStatus,
  OlderHostActivity,
} from "@traycer-clients/shared/platform/runner-host";
import { ownProcessStartIdentity } from "@traycer-clients/shared/host-lock/process-identity";
import { encodeInstallGeneration } from "@traycer-clients/shared/host-version/install-generation";
import {
  DESKTOP_LOCK_POLL_INTERVAL_MS,
  DESKTOP_LOCK_WAIT_MS,
  HostController,
  type HostControllerHostLifecycle,
} from "../host-controller";
import {
  createPendingActivationIdleMonitor,
  IDLE_ACTIVATION_ARMED,
  type BoundIdlePark,
  type BoundIdleTarget,
  type PendingActivationIdleMonitor,
} from "../pending-activation-idle-monitor";
import {
  HOST_NOT_SERVICE_RUN_MESSAGE,
  HOST_REMOVED_BY_USER_MESSAGE,
  HOST_RESTART_TARGET_CHANGED_MESSAGE,
  HOST_RUN_UNCONFIRMED_MESSAGE,
  HOST_STARTUP_TURNED_OFF_NOTE,
  HOST_UNINSTALL_HOST_BUSY_MESSAGE,
  HOST_UNINSTALL_HOST_RUNNING_MESSAGE,
  HOST_UPDATE_SERVICE_DISABLED_MESSAGE,
  HOST_UPDATED_SERVICE_DISABLED_MESSAGE,
  SERVICE_TASK_LEFT_IN_PLACE_MESSAGE,
  SERVICE_TASK_NOT_OWNED_CODE,
  SERVICE_TASK_NOT_OWNED_MESSAGE,
  type HostControllerStatus,
  type LifecycleAdmissionBlock,
  type LocalAttemptFacts,
  type LocalHostMutationIntent,
  type MutationLaneStatus,
  type MutationProgress,
  type ReprovisionGuardVerdict,
} from "../host-controller-types";
import { HOST_UPDATE_NOTICES } from "@traycer-clients/shared/platform/host-service-notices";
import {
  getHostFsLayout,
  cliLockPath,
  labelForEnvironment,
  smAppServiceAgentLabelId,
} from "../host-paths";
import {
  consumeHostStartAdoption,
  readHostStartAdoptionNonce,
} from "@traycer-clients/shared/host-start-adoption";
import {
  HOST_UPDATE_PARK_LATCH_TTL_MS,
  hostUpdateParkLatchPath,
  readHostUpdateParkLatch,
  writeHostUpdateParkLatch,
  type HostUpdateParkLatch,
  type HostUpdateParkReason,
} from "../host-update-park-latch";
import { encodeStageFingerprint } from "@traycer-clients/shared/host-version/stage-fingerprint";
import { HOST_APP_FLOOR_REASON } from "@traycer-clients/shared/host-version/client-floor-reason";
import { readHostTeardownProcesses } from "@traycer-clients/shared/host-lifecycle";
import { HOST_UPDATE_SERVICE_UNSTARTABLE_EXIT_CODE } from "@traycer/protocol/host/lifecycle-constants";
import {
  HostLifecyclePolicyStore,
  type SupervisorRunRead,
} from "../host-lifecycle-policy";
import { DEV_DESKTOP_SLOT_ENV } from "../dev-desktop-slot";
import { acquireDesktopCliLock } from "../desktop-cli-lock";
import { __setBusyWaitObserverForTest } from "@traycer-clients/shared/host-lock/cross-process-lock";
import {
  __resetHostRemovalStateForTest,
  clearHostRemovedByUser,
  hostRemovalStatePath,
  isHostRemovedByUser,
  markHostRemovedByUser,
  readHostRemovalState,
} from "../host-removal-state";
import {
  __setAsyncProcessLivenessReaderForTest,
  __setAsyncProcessStartIdentityReaderForTest,
} from "../process-identity";
import {
  updateAttemptLockPath,
  updateAttemptRecordPath,
} from "@traycer/protocol/config/host-update-attempt-paths";
import { hostStopIntentPath } from "@traycer/protocol/config/host-stop-intent";
import { ownPidStartFingerprintAsync } from "@traycer/protocol/config/credentials-lock";
import { recordClaimPath } from "@traycer/protocol/config/record-claim";
import {
  serializeSupervisorRecord,
  SUPERVISOR_CAPABILITY_LIFECYCLE_POLICY_V1,
  supervisorRecordPath,
} from "@traycer/protocol/config/supervisor-record";
import type {
  HostUpdateAttemptExecution,
  HostUpdateAttemptPhase,
} from "@traycer/protocol/config/host-update-attempt";
import {
  acquireUpdateAttemptLock,
  commitAttemptMutationWithCapability,
  probeAttemptHolder,
  readUpdateAttemptRecord,
  withUpdateContender,
  writeAdoptionProof,
  type AttemptHolderEvidence,
  type HostUpdateAttemptIdentity,
  type LockMetadata,
  readHostDownloadFailure,
  readHostUpdateLastAttempt,
  writeHostUpdateLastAttempt,
  RECOMMENDED_ATTEMPT_STALENESS_MS,
  TERMINAL_ATTEMPT_RETENTION_MS,
} from "@traycer-clients/shared/host-update";

let restoreHome: (() => void) | undefined;
const ORIGINAL_DEV_DESKTOP_SLOT = process.env[DEV_DESKTOP_SLOT_ENV];
let workHome: string;

// RM: the terminal-started-host reader every `newController*` helper below
// threads into `HostController` as `supervisorRun`. Reset to the
// no-supervisor default in `beforeEach`; RM's own tests override it.
const readSupervisorRunMock = vi.fn<() => Promise<SupervisorRunRead>>();
// The teardown's proving read. Answers what `readSupervisorRunMock` answers
// unless a test reads through a real store.
const readSupervisorRunProvingAbsenceMock =
  vi.fn<() => Promise<SupervisorRunRead | "in-motion">>();
const SUPERVISOR_RUN_PORT = {
  supervisorProvenGone: vi.fn(async () => true),
  readSupervisorRun: readSupervisorRunMock,
  readSupervisorRunProvingAbsence: readSupervisorRunProvingAbsenceMock,
};

beforeEach(() => {
  compatibilityFloor.useReleaseFloor = false;
  statusReadGate.hold = null;
  stagedReadEio.path = null;
  stagedReadEio.remaining = 0;
  installReadEio.path = null;
  installReadEio.remaining = 0;
  attemptRecordUnreadable.remaining = 0;
  parkLatchReadEio.path = null;
  parkLatchReadEio.remaining = 0;
  updateLockAsk.onAsk = null;
  attemptReadHook.afterRead = null;
  attemptOpenGap.path = null;
  attemptOpenGap.step = null;
  observedTeardownTargets.values = [];
  supervisorListingRace.path = null;
  supervisorListingRace.before = null;
  supervisorListingRace.after = null;
  workHome = mkdtempSync(join(tmpdir(), "traycer-host-controller-"));
  restoreHome = sandboxHome(workHome);
  delete process.env[DEV_DESKTOP_SLOT_ENV];
  // `withDesktopCliLock`'s `open(path, "wx", ...)` needs the lock file's
  // parent directory to already exist (production always has it - the CLI
  // slot setup creates it early); a fresh temp HOME does not.
  mkdirSync(join(workHome, ".traycer", "cli"), { recursive: true });
  // `host-removal-state.ts`'s in-memory cache + memoized store handle are
  // module-level and would otherwise leak the previous test's sentinel
  // value across this test's fresh temp userData dir.
  __resetHostRemovalStateForTest();
  vi.mocked(hostManagesHostLoginItem).mockResolvedValue(false);
  vi.mocked(prereleaseUpdatesEnabled).mockReturnValue(false);
  vi.mocked(runBundledTraycerCliJson).mockResolvedValue({});
  vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({ data: {} });
  vi.mocked(waitForHostReady).mockResolvedValue({
    ready: true,
    version: "1.0.0",
    pid: 1,
    startedAt: "2026-01-01T00:00:00.000Z",
    reason: "ready",
  });
  vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(false);
  // `loaded` keeps every restart on the CLI path it always took; the rows that
  // pin the register-instead-of-restart route set `neither-loaded` themselves.
  vi.mocked(readHostStartLoginItemStatus).mockReturnValue("enabled");
  vi.mocked(readHostLaunchdJobs).mockResolvedValue("loaded");
  vi.mocked(readHostLoginItemStatus).mockReturnValue("enabled");
  vi.mocked(readHostLaunchdJobTarget).mockResolvedValue({ kind: "absent" });
  vi.mocked(readLegacyHostLaunchdJobTarget).mockResolvedValue({
    kind: "absent",
  });
  vi.mocked(readParkedRegistrationTakeover).mockResolvedValue({
    kind: "no-takeover",
    reason: "primary-manageable",
  });
  vi.mocked(registerHostLoginItem).mockResolvedValue("enabled");
  vi.mocked(unregisterHostLoginItemGuarded).mockResolvedValue(true);
  vi.mocked(probeHostActivityBusy).mockResolvedValue(false);
  olderHostActivityRead.read.mockReset();
  olderHostActivityRead.read.mockResolvedValue(null);
  vi.mocked(resolveBundledCliPath).mockResolvedValue(null);
  SUPERVISOR_RUN_PORT.supervisorProvenGone.mockReset();
  readSupervisorRunMock.mockReset();
  readSupervisorRunMock.mockResolvedValue({
    state: "not-running",
    supervisorPid: null,
    admittedAs: null,
    cliVersion: null,
  });
  readSupervisorRunProvingAbsenceMock.mockReset();
  readSupervisorRunProvingAbsenceMock.mockImplementation(() =>
    readSupervisorRunMock(),
  );
});

afterEach(() => {
  restoreHome?.();
  if (ORIGINAL_DEV_DESKTOP_SLOT === undefined) {
    delete process.env[DEV_DESKTOP_SLOT_ENV];
  } else {
    process.env[DEV_DESKTOP_SLOT_ENV] = ORIGINAL_DEV_DESKTOP_SLOT;
  }
  __setBusyWaitObserverForTest(null);
  rmSync(workHome, { recursive: true, force: true });
  vi.clearAllMocks();
  // AFTER `clearAllMocks`, which does not restore implementations. Without
  // this, one `eligibleDesktopCohort()` leaks into every subsequent test.
  desktopExecutorCohortMock.restoreShippedCohort();
  writeAdoptionProofMock.restoreShipped();
  probeAttemptHolderMock.restoreShipped();
  terminalOrderEvents.reset();
  attemptOpenGap.path = null;
  attemptOpenGap.step = null;
  supervisorListingRace.path = null;
  supervisorListingRace.before = null;
  supervisorListingRace.after = null;
});

function fakeHostLifecycle(): HostControllerHostLifecycle & {
  readonly notifyRespawningCalls: number[];
} {
  const calls: number[] = [];
  return {
    get notifyRespawningCalls() {
      return calls;
    },
    notifyRespawning: () => {
      calls.push(1);
    },
    ensureWatcherInstalled: vi.fn(),
    reloadSnapshotFromDisk: vi.fn(async () => ({
      hostId: "host-1",
      websocketUrl: "ws://127.0.0.1:55555/rpc",
      version: "1.0.0",
      pid: process.pid,
      systemHostName: "test-host",
      displayName: "Test Host",
      availability: "available",
    })),
  };
}

// Treat a live fixture PID as reachable without binding a TCP listener.
// Inject a false probe to model a live process with a dead endpoint.
function newController(environment: "production" | "dev"): HostController {
  return newControllerWithReachability(environment, async () => true);
}

function newControllerWithReachability(
  environment: "production" | "dev",
  reachabilityProbe: (websocketUrl: string) => Promise<boolean>,
): HostController {
  return newControllerWithLockTiming(
    environment,
    reachabilityProbe,
    DESKTOP_LOCK_WAIT_MS,
    DESKTOP_LOCK_POLL_INTERVAL_MS,
  );
}

function newControllerWithLifecycle(
  lifecycle: HostControllerHostLifecycle,
  reachabilityProbe: (websocketUrl: string) => Promise<boolean>,
  mayUpdateAutomatically: (() => Promise<boolean>) | undefined,
): HostController {
  return new HostController({
    environment: "production",
    hostLifecycle: lifecycle,
    reachabilityProbe,
    desktopLockWaitMs: DESKTOP_LOCK_WAIT_MS,
    desktopLockPollIntervalMs: DESKTOP_LOCK_POLL_INTERVAL_MS,
    supervisorRun: SUPERVISOR_RUN_PORT,
    mayUpdateAutomatically: mayUpdateAutomatically ?? (async () => true),
  });
}

// Fixup A9: the desktop-held cli-lock's wait/poll is now an injectable
// `HostControllerOptions` field (production: `DESKTOP_LOCK_WAIT_MS`/
// `DESKTOP_LOCK_POLL_INTERVAL_MS`, matching the CLI's own 30s `waitMs` -
// fixup A8) rather than a hardcoded module constant every call site read
// directly. Every existing test funnels through `newControllerWithReachability`
// above, which passes the real production timing unchanged - the
// "desktop-held cli-lock: two-process test" still exercises a genuine
// multi-second poll against a real worker process. Only the
// exhausted-lock-wait contract test below needs the wait to actually
// elapse inside a unit test, so it calls this lower-level helper directly
// with a small override instead.
function newControllerWithLockTiming(
  environment: "production" | "dev",
  reachabilityProbe: (websocketUrl: string) => Promise<boolean>,
  desktopLockWaitMs: number,
  desktopLockPollIntervalMs: number,
): HostController {
  return new HostController({
    environment,
    hostLifecycle: fakeHostLifecycle(),
    reachabilityProbe,
    desktopLockWaitMs,
    desktopLockPollIntervalMs,
    supervisorRun: SUPERVISOR_RUN_PORT,
    mayUpdateAutomatically: async () => true,
  });
}

interface InstallRecordFields {
  readonly installId?: string | null;
  readonly version: string;
  readonly runtimeVersion?: string | null;
  readonly installedAt?: string;
  readonly archiveSha256?: string | null;
}

function writeInstallRecord(
  environment: "production" | "dev",
  fields: InstallRecordFields,
): void {
  const layout = getHostFsLayout(environment);
  mkdirSync(layout.installDir, { recursive: true });
  writeFileSync(
    layout.installRecordFile,
    JSON.stringify({
      installId: fields.installId ?? "install-1",
      version: fields.version,
      runtimeVersion: fields.runtimeVersion ?? null,
      installedAt: fields.installedAt ?? "2026-01-01T00:00:00.000Z",
      archiveSha256: fields.archiveSha256 ?? "a".repeat(64),
      platform: process.platform,
      arch: process.arch,
      source: { kind: "registry", value: fields.version },
      signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
      signatureKeyId: "test-key",
      sizeBytes: 1,
      executablePath: join(layout.installDir, "traycer-host"),
    }),
  );
}

function readInstallRecordVersion(
  environment: "production" | "dev",
): string | undefined {
  const layout = getHostFsLayout(environment);
  if (!existsSync(layout.installRecordFile)) return undefined;
  const raw = JSON.parse(readFileSync(layout.installRecordFile, "utf8")) as {
    readonly version?: string;
  };
  return raw.version;
}

function writeStagedRecord(
  environment: "production" | "dev",
  version: string,
  runtimeVersion: string | null,
): void {
  const layout = getHostFsLayout(environment);
  mkdirSync(layout.stagedDir, { recursive: true });
  writeFileSync(
    layout.stagedRecordFile,
    JSON.stringify({
      stageId: `stage-${version}`,
      version,
      runtimeVersion,
    }),
  );
}

const activationInstallGeneration = encodeInstallGeneration({
  installId: "install-1",
  version: "1.7.0",
  installedAt: "2026-01-01T00:00:00.000Z",
  archiveSha256: "a".repeat(64),
});

function writeActivationPark(fields: {
  readonly attemptId: string;
  readonly generation: number;
  readonly sequence: number;
  readonly waitingApply?: "automatic" | "manual";
  readonly installedVersion?: string;
  readonly installGeneration?: string;
}): void {
  const layout = getHostFsLayout("production");
  mkdirSync(layout.rootDir, { recursive: true });
  writeFileSync(
    updateAttemptRecordPath(layout.rootDir),
    JSON.stringify({
      schemaVersion: 2,
      attemptId: fields.attemptId,
      generation: fields.generation,
      sequence: fields.sequence,
      trigger: fields.waitingApply ?? "manual",
      targetVersion: fields.waitingApply
        ? "1.8.0"
        : (fields.installedVersion ?? "1.7.0"),
      phase: fields.waitingApply ? "waiting-for-work" : "waiting-to-activate",
      execution: "parked",
      continuation: fields.waitingApply ? "resume-apply" : "activate",
      progress: null,
      startedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      completedAt: null,
      error: null,
      claim: {
        installedVersion: fields.installedVersion ?? "1.7.0",
        installGeneration:
          fields.installGeneration ?? activationInstallGeneration,
        stageFingerprint: fields.waitingApply ? "stage-1.8.0" : null,
        allowDowngrade: false,
        acceptStoreFormatLoss: false,
      },
    }),
  );
}

function writePidMetadata(
  environment: "production" | "dev",
  fields: {
    readonly version: string;
    readonly pid: number;
    readonly websocketUrl?: string;
    readonly startedAt?: string;
    // Omitted reproduces a pid.json written before the field existed, which
    // must read as "cannot compare identity" rather than as a mismatch.
    readonly processStartIdentity?: string;
  },
): void {
  const layout = getHostFsLayout(environment);
  mkdirSync(layout.rootDir, { recursive: true });
  writeFileSync(
    layout.pidMetadataFile,
    JSON.stringify({
      hostId: "host-1",
      websocketUrl: fields.websocketUrl ?? "ws://127.0.0.1:55555/rpc",
      version: fields.version,
      pid: fields.pid,
      startedAt: fields.startedAt ?? new Date().toISOString(),
      ...(fields.processStartIdentity === undefined
        ? {}
        : { processStartIdentity: fields.processStartIdentity }),
    }),
  );
}

function removePidMetadata(environment: "production" | "dev"): void {
  const layout = getHostFsLayout(environment);
  try {
    rmSync(layout.pidMetadataFile, { force: true });
  } catch {
    // absent is the point
  }
}

function restartNotePath(): string {
  return hostStopIntentPath(getHostFsLayout("production").rootDir);
}

function packagedMacHost(running: boolean): HostController {
  vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
  const controller = newController("production");
  writeInstallRecord("production", {
    version: "1.7.0",
    runtimeVersion: "1.7.0",
  });
  if (running) {
    writePidMetadata("production", {
      version: "1.7.0",
      pid: process.pid,
      websocketUrl: "ws://127.0.0.1:55555/rpc",
    });
  }
  vi.mocked(probeHostActivityBusy).mockResolvedValue(false);
  vi.mocked(waitForHostReady).mockResolvedValue({
    ready: true,
    version: "1.7.0",
    pid: process.pid,
    startedAt: "2026-01-01T00:00:00.000Z",
    reason: "ready",
  });
  return controller;
}

/** Answers with `result` once the caller has allowed the bootout. */
function registerAfterConfirm(result: RegisterHostLoginItemResult): {
  readonly noteAtBootout: () => unknown;
} {
  let noteAtBootout: unknown = "no bootout";
  vi.mocked(registerHostLoginItem).mockImplementationOnce(
    async (_revalidate, confirmTarget) => {
      if (confirmTarget !== null && !(await confirmTarget())) {
        return "deferred-busy";
      }
      noteAtBootout = statSync(restartNotePath(), {
        throwIfNoEntry: false,
      })?.isFile()
        ? JSON.parse(readFileSync(restartNotePath(), "utf8"))
        : "no restart note";
      return result;
    },
  );
  return { noteAtBootout: () => noteAtBootout };
}

/** A folder in the note's place: its rename fails. */
function blockRestartNote(): void {
  mkdirSync(join(restartNotePath(), "occupied"), { recursive: true });
}

/** The update lock is gone by the time the next note is written. */
function loseAuthorityDuringNextNote(): void {
  restartNoteOpened.step = () =>
    rmSync(updateAttemptLockPath(getHostFsLayout("production").rootDir));
}

/** Deferred control over a mocked async call - resolve/reject on demand. */
function deferred<T>(): {
  readonly promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
} {
  let resolve: (value: T) => void = () => undefined;
  let reject: (err: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const REMOVED = {
  data: { removedInstallDir: true, serviceUninstalled: true },
};

/** Packaged macOS: the CLI stops the host, then answers the full uninstall. */
function answerMacRemoval(
  uninstall: () => Promise<StreamTraycerCliResult<unknown>>,
): void {
  vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) =>
    opts.args.includes("--prepare-removal")
      ? { data: { stopped: true } }
      : uninstall(),
  );
}

function uninstallCalls(): readonly string[] {
  return vi
    .mocked(streamBundledTraycerCliJson)
    .mock.calls.map(([opts]) => opts.args.join(" "))
    .filter((command) => command.startsWith("host uninstall"));
}

const PREPARE_REMOVAL =
  "host uninstall --prepare-removal --lifecycle-origin desktop";
const REMOVE_STOPPED =
  "host uninstall --all --require-stopped --lifecycle-origin desktop";

/** The CLI kept the install after it had turned off automatic start. */
function keptAfterDeregistering(): TraycerCliError {
  return Object.assign(
    new TraycerCliError("E_HOST_UNINSTALL_HOST_RUNNING", "kept"),
    { details: { serviceDeregistrationRequested: true } },
  );
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

// Mirrors the REAL `traycer host available --json` wire shape (pinned by
// the contract test in `traycer-cli/src/commands/__tests__/host-available.test.ts`):
// `{ manifest: { latest, versions[].platforms[platformKey] }, manifestUrl,
// platformKey }`, NOT a flat `{latest, versions[].platformAsset}` shape
// (fixup A1 - every fixture using the old flat shape validated the parsing
// bug rather than catching it).
function availableSnapshotFixture(
  latest: string,
  availableVersions: readonly string[],
): unknown {
  return {
    manifest: {
      schemaVersion: 1,
      generatedAt: "2026-01-01T00:00:00.000Z",
      latest,
      versions: availableVersions.map((version) => ({
        version,
        releasedAt: "2026-01-01T00:00:00.000Z",
        releaseNotesUrl: `https://github.com/traycerai/traycer/releases/tag/host-v${version}`,
        yanked: false,
        deprecationReason: null,
        requiredCliVersion: null,
        platforms: {
          "darwin-arm64": {
            available: true,
            unavailableReason: null,
            url: `https://example.com/host-${version}.tar.gz`,
            sizeBytes: 1,
            sha256: "a".repeat(64),
            signatureUrl: `https://example.com/host-${version}.tar.gz.minisig`,
            signatureAlgorithm: "minisign",
            publicKeyId: "test-key",
          },
        },
      })),
    },
    manifestUrl: "https://example.com/versions.json",
    platformKey: "darwin-arm64",
    includePreReleases: false,
  };
}

function unavailableSnapshotFixture(version: string, reason: string): unknown {
  return {
    manifest: {
      latest: version,
      versions: [
        {
          version,
          yanked: false,
          platforms: {
            "darwin-arm64": { available: false, unavailableReason: reason },
          },
        },
      ],
    },
    manifestUrl: "https://example.com/versions.json",
    platformKey: "darwin-arm64",
  };
}

// ---------------------------------------------------------------------------
// The mock-factory census.
//
// A vi.mock factory replaces the whole module. Missing exports can go
// unnoticed until a production path uses them.
// ---------------------------------------------------------------------------
const MOCK_FACTORY_CENSUS: readonly {
  readonly module: string;
  readonly moduleBasename: string;
  readonly importers: readonly string[];
}[] = [
  {
    module: "../../cli/cli-discovery",
    moduleBasename: "cli/cli-discovery",
    importers: ["../host-controller.ts"],
  },
  {
    module: "../../app/host-login-item",
    moduleBasename: "app/host-login-item",
    importers: [
      "../host-controller.ts",
      "../update-mutation.ts",
      "../substrate-backfill-contender.ts",
    ],
  },
];

/** The VALUE names a file imports from a module - type-only specifiers are
 * erased before runtime, so a factory owes nothing for them. */
function valueImportsFrom(
  source: string,
  moduleBasename: string,
): readonly string[] {
  const pattern = new RegExp(
    String.raw`import\s*\{([^}]*)\}\s*from\s*"[^"]*${moduleBasename}"`,
    "g",
  );
  const names: string[] = [];
  for (const match of source.matchAll(pattern)) {
    for (const raw of match[1].split(",")) {
      const specifier = raw.trim();
      if (specifier.length === 0) continue;
      if (specifier.startsWith("type ")) continue;
      // `a as b` imports `a`; the local alias is not the module's export.
      names.push(specifier.split(/\s+as\s+/)[0].trim());
    }
  }
  return [...new Set(names)].sort();
}

describe("mock factory census", () => {
  it.each(MOCK_FACTORY_CENSUS)(
    "$module: the factory provides every value production imports",
    async ({ module, moduleBasename, importers }) => {
      const mocked = (await import(module)) as Record<string, unknown>;
      const missing: string[] = [];
      for (const importer of importers) {
        const source = readFileSync(join(__dirname, importer), "utf8");
        for (const name of valueImportsFrom(source, moduleBasename)) {
          if (!(name in mocked)) missing.push(`${importer} -> ${name}`);
        }
      }
      // Named, not counted: the whole point is that the next added import
      // reddens with the symbol in the message.
      expect(missing).toEqual([]);
    },
  );

  // The census above reads MODULE exports, and that is not the whole surface
  // a factory owes. The same Q8 line that added `readCliManifest` also added
  // `app.getVersion()`, and `app` is one export whose METHODS production calls
  // - invisible to an export-name check, and it fails the same opaque way
  // (`app.getVersion is not a function`, 10ms, no clue whose fault). This row
  // covers that shape for the namespaces this suite stubs by hand.
  it.each([
    {
      module: "electron",
      namespace: "app",
      importers: ["../host-controller.ts"],
    },
  ])(
    "$module: the $namespace stub carries every member production reaches",
    async ({ module, namespace, importers }) => {
      const mocked = (await import(module)) as Record<
        string,
        Record<string, unknown>
      >;
      const stub = mocked[namespace];
      const missing: string[] = [];
      for (const importer of importers) {
        const source = readFileSync(join(__dirname, importer), "utf8");
        // Property reads as well as calls - `app.isPackaged` is a member this
        // suite already had to stub, and it is never called.
        const used = new Set(
          [
            ...source.matchAll(
              new RegExp(
                String.raw`(?<![\w.$])${namespace}\.([A-Za-z_$][\w$]*)`,
                "g",
              ),
            ),
          ].map((match) => match[1]),
        );
        for (const member of [...used].sort()) {
          if (!(member in stub)) missing.push(`${importer} -> ${member}`);
        }
      }
      expect(missing).toEqual([]);
    },
  );

  it.each(MOCK_FACTORY_CENSUS)(
    "$module: the factory stubs nothing the real module does not export",
    async ({ module }) => {
      const mocked = (await import(module)) as Record<string, unknown>;
      const actual = (await vi.importActual(module)) as Record<string, unknown>;
      // The other direction, so the factory cannot keep a stub for a name
      // production renamed or deleted - a dead stub is indistinguishable from
      // a live one until someone reads both files side by side.
      const orphaned = Object.keys(mocked)
        .filter((name) => name !== "default")
        .filter((name) => !(name in actual))
        .sort();
      expect(orphaned).toEqual([]);
    },
  );
});

// ---------------------------------------------------------------------------
// Headline guardrail: "the screenshot race becomes a test" - `convergeReady`
// submitted while a mutation is in flight resolves once its turn comes,
// instead of being rejected the way the deleted `trackHostOperation`
// single-flight guard used to reject a second concurrent call synchronously.
// ---------------------------------------------------------------------------
describe("headline: convergeReady during an in-flight mutation resolves, never rejects", () => {
  it("convergeReady queued behind an in-flight applyStaged waits for it, then resolves ok - not a rejection", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", null);
    writePidMetadata("production", { version: "1.8.0", pid: process.pid });
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.8.0",
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });

    const applyStarted = deferred<void>();
    const applyGate = deferred<{ data: unknown }>();
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("apply")) {
        applyStarted.resolve(undefined);
        return applyGate.promise;
      }
      if (opts.args.includes("ensure")) {
        return {
          data: {
            running: true,
            runtimeVersion: "1.8.0",
            version: "1.8.0",
            action: "started",
          },
        };
      }
      return { data: {} };
    });

    const applyPromise = controller.applyStaged("manual", false);
    await applyStarted.promise;

    let convergeSettled = false;
    const convergePromise = controller
      .convergeReady(false, { kind: "background" }, "keep-installed")
      .then((outcome) => {
        convergeSettled = true;
        return outcome;
      });
    await flushMicrotasks();

    // Both calls are still pending - `convergeReady` is queued, not rejected.
    expect(convergeSettled).toBe(false);

    applyGate.resolve({
      data: {
        outcome: "applied",
        record: { version: "1.8.0" },
        runningActivated: true,
        installGeneration: null,
      },
    });

    const applyOutcome = await applyPromise;
    expect(applyOutcome.kind).toBe("ok");

    const convergeOutcome = await convergePromise;
    expect(convergeOutcome).toEqual({
      kind: "ok",
      value: { running: true, version: "1.8.0" },
    });
  });

  it("two concurrent applyStaged submissions both resolve - no 'Another host operation' rejection", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", null);
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: {
        outcome: "applied",
        record: { version: "1.8.0" },
        runningActivated: true,
        installGeneration: null,
      },
    });

    const [first, second] = await Promise.all([
      controller.applyStaged("manual", false),
      controller.applyStaged("manual", false),
    ]);
    expect(first.kind).toBe("ok");
    expect(second.kind).toBe("ok");
  });

  it('the literal string "Another host operation" does not appear anywhere in host-controller.ts', async () => {
    const { readFile } = await import("node:fs/promises");
    const source = await readFile(
      join(__dirname, "..", "host-controller.ts"),
      "utf8",
    );
    expect(source).not.toContain("Another host operation");
  });
});

// ---------------------------------------------------------------------------
// Mutation lane: wait-never-reject, FIFO ordering, no starvation.
// ---------------------------------------------------------------------------
describe("mutation lane: wait-never-reject", () => {
  it("a failed job does not starve the next queued job", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new Error("boom"),
    );
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValueOnce({
      data: { activated: true },
    });

    const first = await controller.respawn({ kind: "background" }, "force");
    expect(first.kind).toBe("failed");

    const second = await controller.respawn({ kind: "background" }, "force");
    expect(second.kind).toBe("ok");
  });

  it("submissions run in FIFO order, never overlapping (retargets the deleted host-registration-cycle-coordination.test.ts mutual-exclusion coverage)", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    // Fixup C2: `applyStaged` short-circuits to a synthetic "ok" without
    // ever invoking the CLI when there's no staged version - a staged
    // record is required for `applyStagedCliOwned` (and therefore this
    // test's `order` tracking) to run at all.
    writeStagedRecord("production", "1.8.0", "1.8.0");

    let concurrentHolders = 0;
    let maxConcurrentHolders = 0;
    const order: string[] = [];
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      concurrentHolders += 1;
      maxConcurrentHolders = Math.max(maxConcurrentHolders, concurrentHolders);
      order.push(opts.args.join(" "));
      await new Promise((resolve) => setTimeout(resolve, 5));
      concurrentHolders -= 1;
      return { data: { activated: true } };
    });

    await Promise.all([
      controller.respawn({ kind: "background" }, "force"),
      controller.applyStaged("manual", false),
      controller.respawn({ kind: "background" }, "force"),
    ]);

    expect(maxConcurrentHolders).toBe(1);
    // Fixup C2: the title's own "FIFO order" claim was never checked - only
    // mutual exclusion was. The second `respawn()` coalesces with the first
    // (same key, still in flight). `applyStaged`'s production preflight
    // revalidates the extant stage before consuming it, but that in-lane
    // pass is manifest-only. The one automatic download stays on the
    // independent lane before apply owns the mutation lane.
    expect(order).toEqual([
      "host restart --force --defer-if-parked --lifecycle-origin desktop",
      "host download --automatic",
      [
        "host apply --expected-stage-fingerprint stage-1.8.0",
        "--desktop-staged-target 1.8.0",
        "--lifecycle-origin desktop",
      ].join(" "),
    ]);
  });

  it("pushes the real apply lane's start, progress, and immediate settlement", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.8.0",
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });
    const statuses: Array<MutationLaneStatus | null> = [];
    const progresses: MutationProgress[] = [];
    const unsubscribeStatus = controller.onMutationStatus((status) => {
      statuses.push(status);
    });
    const unsubscribeProgress = controller.onMutationProgress((progress) => {
      progresses.push(progress);
    });
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) return { data: {} };
      opts.onEvent({
        type: "progress",
        stage: "apply",
        percent: 50,
        bytes: 50,
        totalBytes: 100,
        message: "applying",
        workUnits: null,
      });
      return {
        data: {
          outcome: "applied",
          record: { version: "1.8.0", runtimeVersion: "1.8.0" },
          runningActivated: true,
          installGeneration: null,
        },
      };
    });

    const outcome = await controller.applyStaged("manual", false);
    unsubscribeProgress();
    unsubscribeStatus();

    expect(outcome.kind).toBe("ok");
    expect(
      await readHostUpdateLastAttempt(getHostFsLayout("production").rootDir),
    ).toMatchObject({
      initiator: "desktop",
      outcome: "complete",
      targetVersion: "1.8.0",
    });
    expect(statuses).toEqual([
      expect.objectContaining({ kind: "apply", progress: null }),
      expect.objectContaining({
        kind: "apply",
        progress: expect.objectContaining({ stage: "apply", percent: 50 }),
      }),
      null,
    ]);
    expect(progresses).toEqual([
      expect.objectContaining({ stage: "apply", percent: 50 }),
    ]);
  });
});

// ---------------------------------------------------------------------------
// v1.1.7 update-flow review findings re-derived onto the HostController:
//   Mo-A - a live host + `requires-approval` must not be booted out for a
//          futile register cycle (only the user can approve the login item).
//   Mi-1 - a bare progress heartbeat must hold the last concrete numbers
//          instead of blanking the progress bar to null.
// ---------------------------------------------------------------------------
describe("update-flow findings: Mo-A approval preflight, Mi-1 heartbeat carry-forward", () => {
  it("Mo-A: a running host + requires-approval fails fast with the approval message and never boots the healthy host out", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    vi.mocked(readHostLoginItemStatus).mockReturnValue("requires-approval");
    vi.mocked(readHostStartLoginItemStatus).mockReturnValue(
      "requires-approval",
    );
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });

    const outcome = await controller.activateInstalled(true, true);

    expect(outcome.kind).toBe("failed");
    if (outcome.kind === "failed") {
      expect(outcome.message).toContain("disabled by macOS");
    }
    expect(await controller.getHostStartStatus()).toMatchObject({
      state: "running",
      reason: "requires-approval",
      fallbackDisabled: false,
    });
    // The preflight fires before `registerHostLoginItem`'s leading bootout, so
    // the healthy host is left running rather than killed by a cycle that
    // could never re-enable it.
    expect(registerHostLoginItem).not.toHaveBeenCalled();
  });

  it("Mi-1: a bare progress heartbeat holds the last concrete percent/bytes instead of blanking the bar", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.8.0",
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });
    const progresses: MutationProgress[] = [];
    const unsubscribeProgress = controller.onMutationProgress((p) => {
      progresses.push(p);
    });
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) return { data: {} };
      opts.onEvent({
        type: "progress",
        stage: "apply",
        percent: 50,
        bytes: 50,
        totalBytes: 100,
        message: "applying",
        workUnits: null,
      });
      // A watchdog heartbeat: liveness only, every numeric field null.
      opts.onEvent({
        type: "progress",
        stage: "apply",
        percent: null,
        bytes: null,
        totalBytes: null,
        message: null,
        workUnits: null,
      });
      return {
        data: {
          outcome: "applied",
          record: { version: "1.8.0", runtimeVersion: "1.8.0" },
          runningActivated: true,
          installGeneration: null,
        },
      };
    });

    const outcome = await controller.applyStaged("manual", false);
    unsubscribeProgress();

    expect(outcome.kind).toBe("ok");
    expect(progresses).toEqual([
      expect.objectContaining({
        stage: "apply",
        percent: 50,
        bytes: 50,
        totalBytes: 100,
      }),
      expect.objectContaining({
        stage: "apply",
        percent: 50,
        bytes: 50,
        totalBytes: 100,
      }),
    ]);
  });

  it("a registry liveness tick keeps the running stage, but a real stage transition still lands", async () => {
    // `registry-*` ticks are emitted from inside whatever stage is already
    // running, so letting one overwrite `stage` flipped the renderer's
    // heading away from "Downloading Traycer Host…" and back on every
    // retry - constant flicker on the throttled links the retry budget
    // exists for. The tick's message must still come through.
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.8.0",
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });
    const progresses: MutationProgress[] = [];
    const unsubscribeProgress = controller.onMutationProgress((p) => {
      progresses.push(p);
    });
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) return { data: {} };
      opts.onEvent({
        type: "progress",
        stage: "download",
        percent: 45,
        bytes: 45,
        totalBytes: 100,
        message: "downloading host 1.8.0",
        workUnits: null,
      });
      opts.onEvent({
        type: "progress",
        stage: "registry-archive-backoff",
        percent: null,
        bytes: null,
        totalBytes: null,
        message: "retrying host archive shortly",
        workUnits: null,
      });
      opts.onEvent({
        type: "progress",
        stage: "extract",
        percent: null,
        bytes: null,
        totalBytes: null,
        message: "extracting host 1.8.0",
        workUnits: null,
      });
      return {
        data: {
          outcome: "applied",
          record: { version: "1.8.0", runtimeVersion: "1.8.0" },
          runningActivated: true,
          installGeneration: null,
        },
      };
    });

    const outcome = await controller.applyStaged("manual", false);
    unsubscribeProgress();

    expect(outcome.kind).toBe("ok");
    expect(progresses).toEqual([
      expect.objectContaining({ stage: "download", percent: 45 }),
      // A heartbeat retains both stage and progress.
      expect.objectContaining({
        stage: "download",
        percent: 45,
        bytes: 45,
        totalBytes: 100,
        message: "retrying host archive shortly",
        workUnits: null,
      }),
      expect.objectContaining({
        stage: "extract",
        percent: null,
        bytes: null,
        totalBytes: null,
      }),
    ]);
  });

  it("a genuine stage transition blanks the bar instead of inheriting a COMPLETED download's numbers", async () => {
    // Extract has no measured progress yet. Carrying over a full download
    // bar makes setup look finished while it may still take minutes.
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.8.0",
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });
    const progresses: MutationProgress[] = [];
    const unsubscribeProgress = controller.onMutationProgress((p) => {
      progresses.push(p);
    });
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) return { data: {} };
      opts.onEvent({
        type: "progress",
        stage: "download",
        percent: 100,
        bytes: 838_860_800,
        totalBytes: 838_860_800,
        message: "downloading host 1.8.0",
        workUnits: null,
      });
      opts.onEvent({
        type: "progress",
        stage: "extract",
        percent: null,
        bytes: null,
        totalBytes: null,
        message: "extracting host 1.8.0",
        workUnits: null,
      });
      return {
        data: {
          outcome: "applied",
          record: { version: "1.8.0", runtimeVersion: "1.8.0" },
          runningActivated: true,
          installGeneration: null,
        },
      };
    });

    const outcome = await controller.applyStaged("manual", false);
    unsubscribeProgress();

    expect(outcome.kind).toBe("ok");
    // Positive first: the download's own numbers DID land, so the absences below
    // are not satisfied by a lane that never reported anything.
    expect(progresses[0]).toEqual(
      expect.objectContaining({
        stage: "download",
        percent: 100,
        bytes: 838_860_800,
        totalBytes: 838_860_800,
      }),
    );
    expect(progresses[1]).toEqual(
      expect.objectContaining({
        stage: "extract",
        percent: null,
        bytes: null,
        totalBytes: null,
        message: "extracting host 1.8.0",
        workUnits: null,
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// Submissions with the same coalescing key share an in-flight job.
// Count CLI calls because serial jobs would also both resolve.
// ---------------------------------------------------------------------------
describe("coalescing: duplicate in-flight submissions join rather than re-execute", () => {
  it("P10/V6: identical apply intents coalesce across their preflight and in-lane eligibility verification", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");

    const downloadGate = deferred<void>();
    let availableCalls = 0;
    let downloadCalls = 0;
    let applyCalls = 0;
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("available")) {
        availableCalls += 1;
        return availableSnapshotFixture("1.8.0", ["1.8.0"]);
      }
      return {};
    });
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) {
        downloadCalls += 1;
        await downloadGate.promise;
        return { data: {} };
      }
      if (opts.args.includes("apply")) {
        applyCalls += 1;
        return {
          data: {
            outcome: "applied",
            record: { version: "1.8.0" },
            runningActivated: true,
            installGeneration: null,
          },
        };
      }
      return { data: {} };
    });

    const first = controller.applyStaged("manual", false);
    const second = controller.applyStaged("manual", false);
    expect(first).toBe(second);
    await vi.waitFor(() => {
      expect(downloadCalls).toBe(1);
    });

    downloadGate.resolve(undefined);
    await Promise.all([first, second]);

    expect(availableCalls).toBe(1);
    // Coalescing retains one off-lane eligibility pass and one download;
    // no mutation-lane registry probe is permitted.
    expect(downloadCalls).toBe(1);
    expect(applyCalls).toBe(1);
  });

  it("P10: identical activation intents coalesce before their registry preflight", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });

    let availableCalls = 0;
    let restartCalls = 0;
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("available")) {
        availableCalls += 1;
        return availableSnapshotFixture("1.7.0", ["1.7.0"]);
      }
      return {};
    });
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("restart")) {
        restartCalls += 1;
        return { data: { activated: true } };
      }
      return { data: {} };
    });

    const first = controller.activateInstalled(false, true);
    const second = controller.activateInstalled(false, true);
    expect(first).toBe(second);
    await Promise.all([first, second]);

    expect(availableCalls).toBe(1);
    expect(restartCalls).toBe(1);
  });

  it("P10: concurrent stageLatest calls share the production reconcile and download", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });

    const downloadGate = deferred<void>();
    let availableCalls = 0;
    let downloadCalls = 0;
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("available")) {
        availableCalls += 1;
        return availableSnapshotFixture("1.8.0", ["1.8.0"]);
      }
      return {};
    });
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) {
        downloadCalls += 1;
        await downloadGate.promise;
      }
      return { data: {} };
    });

    const first = controller.stageLatest();
    const second = controller.stageLatest();
    expect(first).toBe(second);
    await vi.waitFor(() => {
      expect(downloadCalls).toBe(1);
    });

    downloadGate.resolve(undefined);
    await Promise.all([first, second]);

    expect(availableCalls).toBe(1);
    expect(downloadCalls).toBe(1);
  });

  it("two simultaneous respawn() calls execute the restart once; both callers resolve with the same outcome", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    let restartCalls = 0;
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async () => {
      restartCalls += 1;
      return { data: { activated: true } };
    });

    const [first, second] = await Promise.all([
      controller.respawn({ kind: "background" }, "force"),
      controller.respawn({ kind: "background" }, "force"),
    ]);

    expect(restartCalls).toBe(1);
    expect(first).toEqual({ kind: "ok", value: { activated: true } });
    expect(second).toEqual({ kind: "ok", value: { activated: true } });
  });

  it("two simultaneous installVersion calls with the same pin AND force join into one install", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    let installCalls = 0;
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async () => {
      installCalls += 1;
      return { data: { version: "1.8.0", installGeneration: null } };
    });

    const [first, second] = await Promise.all([
      controller.installVersion("1.8.0", false),
      controller.installVersion("1.8.0", false),
    ]);

    expect(installCalls).toBe(1);
    expect(first.kind).toBe("ok");
    expect(second.kind).toBe("ok");
  });

  it("two simultaneous installVersion calls with a DIFFERENT force do not coalesce - both execute", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    let installCalls = 0;
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async () => {
      installCalls += 1;
      return { data: { version: "1.8.0", installGeneration: null } };
    });

    await Promise.all([
      controller.installVersion("1.8.0", false),
      controller.installVersion("1.8.0", true),
    ]);

    expect(installCalls).toBe(2);
  });

  it("a second respawn() submitted AFTER the first has fully settled runs fresh, not joined to the stale settled promise", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    let restartCalls = 0;
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async () => {
      restartCalls += 1;
      return { data: { activated: true } };
    });

    await controller.respawn({ kind: "background" }, "force");
    await controller.respawn({ kind: "background" }, "force");

    expect(restartCalls).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Two independent lanes: a download never starts while a mutation owns the
// host, and re-kicks once the mutation completes.
// ---------------------------------------------------------------------------
describe("two lanes: mutation vs download independence", () => {
  // The CLI marks a host that would refuse this app unavailable.
  it("stageLatest downloads nothing when the latest host is unavailable here", async () => {
    const controller = newController("production");
    await writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) =>
      args.includes("available")
        ? unavailableSnapshotFixture("1.8.0", HOST_APP_FLOOR_REASON)
        : {},
    );
    const downloads: string[][] = [];
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) downloads.push([...opts.args]);
      return { data: {} };
    });

    await controller.stageLatest();

    expect(runBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.arrayContaining(["available"]),
    );
    expect(downloads).toEqual([]);
  });

  it("stageLatest defers starting a new download while a mutation is active, then re-kicks once it settles", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });

    const mutationGate = deferred<{ data: unknown }>();
    const downloadCalls: string[][] = [];
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("restart")) return mutationGate.promise;
      if (opts.args.includes("download")) {
        downloadCalls.push([...opts.args]);
        return { data: {} };
      }
      return { data: {} };
    });
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("available")) {
        return availableSnapshotFixture("1.8.0", ["1.8.0"]);
      }
      return {};
    });

    const respawnPromise = controller.respawn({ kind: "background" }, "force");
    await flushMicrotasks();

    const stageLatestPromise = controller.stageLatest();
    await flushMicrotasks();
    // Mutation lane still owns the host - no download call was made yet.
    expect(downloadCalls).toHaveLength(0);

    mutationGate.resolve({ data: { activated: true } });
    await respawnPromise;
    await stageLatestPromise;
    // `enqueueMutation`'s finally re-kicks the pending stageLatest - real fs
    // reads (isHostRemovedByUser, install/staged records) are in the path
    // before the download call, so poll rather than assume a fixed number
    // of microtask ticks is enough.
    await vi.waitFor(() => {
      if (downloadCalls.length === 0)
        throw new Error("download not kicked yet");
    });

    expect(downloadCalls.length).toBeGreaterThan(0);
  });

  // Fixup A6: `stageLatest`'s synchronous `mutationStatus !== null` guard
  // only covers callers that start AFTER a mutation is already active. This
  // proves the OTHER direction - a mutation starting WHILE the registry
  // probe (an async gap) is still in flight must still be caught, by a
  // re-check made atomically with the decision to start the download.
  it("re-checks mutation state after the registry probe, not just at entry - a mutation starting mid-probe still defers the download", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", null);

    const probeGate = deferred<void>();
    // Separately gated from the probe - respawn's OWN CLI call must stay
    // pending for the length of this test, or its `finally` would clear
    // `mutationStatus` back to null before the assertion below runs and the
    // test would pass for the wrong reason (respawn already having
    // finished) rather than genuinely exercising the re-check.
    const restartGate = deferred<{ data: unknown }>();
    const downloadCalls: string[][] = [];
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("available")) {
        await probeGate.promise;
        return availableSnapshotFixture("1.8.0", ["1.8.0"]);
      }
      return {};
    });
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) {
        downloadCalls.push([...opts.args]);
        return { data: {} };
      }
      if (opts.args.includes("restart")) return restartGate.promise;
      return { data: {} };
    });

    // stageLatest's synchronous entry check passes (nothing is active yet)
    // and it blocks mid-probe.
    const stagePromise = controller.stageLatest();
    await flushMicrotasks();

    // A mutation starts WHILE the probe above is still pending, and stays
    // active (gated on restartGate).
    const respawnPromise = controller.respawn({ kind: "background" }, "force");
    await flushMicrotasks();

    probeGate.resolve(undefined);
    await stagePromise;

    // The re-check must have caught the now-active mutation and deferred -
    // no download call despite the probe having resolved eligible.
    expect(downloadCalls).toHaveLength(0);

    restartGate.resolve({ data: { activated: true } });
    await respawnPromise;
    await vi.waitFor(() => {
      if (downloadCalls.length === 0)
        throw new Error("download not kicked yet");
    });
    expect(downloadCalls.length).toBeGreaterThan(0);
  });

  // Fixup A6: `applyStaged`'s preflight reconcile (registry probe + possible
  // download) must run BEFORE the exclusive mutation lane is entered, so a
  // WAN download never holds every other mutation hostage - the exact
  // gate-pressure bug this ticket exists to eliminate.
  it("applyStaged's preflight download reconcile does not hold the exclusive mutation lane - a concurrent convergeReady is not blocked on it", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", null);

    const downloadGate = deferred<unknown>();
    // Signals that the preflight download has actually been ENTERED. The
    // property under test is "convergeReady is not blocked while apply sits
    // in its preflight download", so apply must provably be sitting there
    // before convergeReady starts. `flushMicrotasks()` cannot establish that:
    // it is three promise turns, while `applyStaged` first crosses real fs
    // reads. Losing that race makes this test either time out or - worse -
    // pass without ever exercising the concurrency it claims to prove.
    const downloadStarted = deferred<void>();
    let ensureCalled = false;
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("available")) {
        return availableSnapshotFixture("1.8.0", ["1.8.0"]);
      }
      return {};
    });
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) {
        downloadStarted.resolve(undefined);
        await downloadGate.promise;
        return { data: {} };
      }
      if (opts.args.includes("ensure")) {
        ensureCalled = true;
        return {
          data: {
            running: true,
            runtimeVersion: "1.7.0",
            version: "1.7.0",
            action: "noop",
          },
        };
      }
      return { data: {} };
    });

    const applyPromise = controller.applyStaged("manual", false);
    await downloadStarted.promise;

    const convergePromise = controller.convergeReady(
      false,
      {
        kind: "background",
      },
      "keep-installed",
    );
    // The download is still gated (unresolved) while convergeReady reaches
    // its own CLI call - real fs reads (readRunningHostIdentity et al.) are
    // in the path first, so poll rather than assume a fixed number of
    // microtask ticks is enough. If the exclusive lane were held across the
    // download, this would never resolve until `downloadGate` is released.
    await vi.waitFor(() => {
      if (!ensureCalled) throw new Error("ensure not reached yet");
    });
    expect(ensureCalled).toBe(true);

    downloadGate.resolve(undefined);
    await applyPromise;
    await convergePromise;
  });

  // Reconcile before entering the lane so a download cannot block mutations.
  it("activateInstalled's preflight download reconcile (ready-update-supersedes-debt path) does not hold the exclusive mutation lane", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", null);

    const downloadGate = deferred<unknown>();
    // See the sibling applyStaged test: the preflight download must provably
    // have been entered before convergeReady starts, or this proves nothing.
    const downloadStarted = deferred<void>();
    let ensureCalled = false;
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("available")) {
        return availableSnapshotFixture("1.8.0", ["1.8.0"]);
      }
      return {};
    });
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) {
        downloadStarted.resolve(undefined);
        await downloadGate.promise;
        return { data: {} };
      }
      if (opts.args.includes("ensure")) {
        ensureCalled = true;
        return {
          data: {
            running: true,
            runtimeVersion: "1.7.0",
            version: "1.7.0",
            action: "noop",
          },
        };
      }
      return { data: {} };
    });

    const activatePromise = controller.activateInstalled(false, true);
    await downloadStarted.promise;

    const convergePromise = controller.convergeReady(
      false,
      {
        kind: "background",
      },
      "keep-installed",
    );
    await vi.waitFor(() => {
      if (!ensureCalled) throw new Error("ensure not reached yet");
    });
    expect(ensureCalled).toBe(true);

    downloadGate.resolve(undefined);
    await activatePromise;
    await convergePromise;
  });
});

// ---------------------------------------------------------------------------
// Fixup C5: the download lane's `finally` used to unconditionally null
// `downloadStatus` right after the `catch` block above wrote `lastError`
// into it - the terminal error was written and erased in the same tick, so
// `getStatus().download` could never observe a failed download (ticket 4
// needs this to render download-lane failures).
// ---------------------------------------------------------------------------
describe("download lane: terminal lastError is observable via canonical status (fixup C5)", () => {
  it("keeps lastError readable from getStatus() after a failed download, until the next attempt starts fresh", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("available")) {
        return availableSnapshotFixture("1.8.0", ["1.8.0"]);
      }
      return {};
    });
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) {
        throw new Error("network unreachable");
      }
      return { data: {} };
    });

    await controller.stageLatest();

    const status = await controller.getStatus();
    expect(status.download).toEqual({
      version: "1.8.0",
      progress: null,
      lastError: "network unreachable",
    });

    // A clean settle (this attempt succeeds) clears the lane rather than
    // leaving a stale error behind.
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) {
        return { data: {} };
      }
      return { data: {} };
    });
    await controller.stageLatest();
    expect((await controller.getStatus()).download).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Desktop-held cli-lock sections (Tech Plan "cli-lock" rule 3): the SAME
// file-lock protocol the CLI itself uses, so a real cross-process CLI
// mutation and a desktop-driven SMAppService cycle exclude each other.
// ---------------------------------------------------------------------------
describe("desktop-held cli-lock: two-process test", () => {
  // A lock holder alone leaves disk unchanged. A real terminal uninstall
  // proves exclusion and forces Desktop to reread state after acquisition.
  it("V1: a packaged-macOS registerService call yields to a real terminal host uninstall, then detects its post-lock supersession", async ({
    skip,
  }) => {
    if (process.platform !== "linux" && process.platform !== "darwin") {
      skip("The real CLI fixture needs POSIX service-manager shims.");
      return;
    }
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    // Use a real multi-run slot, not dev's legacy path. The controller, the
    // worker, and the source CLI must all carry this exact value: if any
    // side drops slot resolution, they contend on different .lock files and
    // desktop registers before the terminal uninstall wins.
    const slot = basename(workHome).toLowerCase();
    process.env[DEV_DESKTOP_SLOT_ENV] = slot;
    // The checked-in real CLI source is a dev build, so exercise the dev
    // slot: that makes the terminal command and desktop controller address
    // the identical live lock and install record without a test-only CLI.
    // The terminal CLI holds the lock before Desktop starts; a 1s poll keeps
    // Desktop's retries few while it waits.
    const controller = newControllerWithLockTiming(
      "dev",
      async () => true,
      DESKTOP_LOCK_WAIT_MS,
      1_000,
    );
    const installRecordFile = getHostFsLayout("dev").installRecordFile;
    writeInstallRecord("dev", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });

    const lockPath = cliLockPath("dev");
    mkdirSync(join(workHome, ".traycer", "cli", "dev-runs", slot), {
      recursive: true,
    });
    const barrierDir = join(workHome, "barrier");
    mkdirSync(barrierDir, { recursive: true });
    const cliLockAcquiredPath = join(barrierDir, "cli-lock-acquired");
    const cliLockReleasePath = join(barrierDir, "cli-lock-release");
    const cliExitPath = join(barrierDir, "cli-exit");

    const serviceManagerPath = join(workHome, "service-manager");
    const serviceManagerLog = join(barrierDir, "service-manager-argv");
    const unitQuery = `systemctl --user --all show --property=ActiveState,SubState,MainPID,ControlPID,Job,LoadState,UnitFileState ai.traycer.host.dev.${slot}.service`;
    mkdirSync(serviceManagerPath, { recursive: true });
    writeFileSync(serviceManagerLog, "");
    for (const name of ["systemctl", "launchctl"]) {
      writeFileSync(
        join(serviceManagerPath, name),
        [
          "#!/bin/sh",
          'command="${0##*/} $*"',
          'printf "%s\\n" "$command" >> "$WORKER_SERVICE_MANAGER_LOG" || exit 125',
          'case "$command" in',
          `  "${unitQuery}") printf "ActiveState=inactive\\nSubState=dead\\nMainPID=0\\nControlPID=0\\nJob=\\nLoadState=not-found\\nUnitFileState=\\n" ;;`,
          '  "launchctl print "*) exit 113 ;;',
          "  *) exit 125 ;;",
          "esac",
          "",
        ].join("\n"),
        { mode: 0o700 },
      );
    }

    const workerScript = join(
      __dirname,
      "fixtures",
      "desktop-cli-lock-worker.ts",
    );
    const worker = spawn("bun", ["run", workerScript], {
      env: {
        ...process.env,
        WORKER_LOCK_PATH: lockPath,
        WORKER_BARRIER_DIR: barrierDir,
        WORKER_CLI_ENTRY: join(
          process.cwd(),
          "..",
          "traycer-cli",
          "src",
          "index.ts",
        ),
        WORKER_ENVIRONMENT: "dev",
        WORKER_DEV_DESKTOP_SLOT: slot,
        WORKER_CLI_LOCK_ACQUIRED_MARKER: cliLockAcquiredPath,
        WORKER_CLI_LOCK_RELEASE_MARKER: cliLockReleasePath,
        WORKER_SERVICE_MANAGER_PATH: serviceManagerPath,
        WORKER_SERVICE_MANAGER_LOG: serviceManagerLog,
      },
    });
    const workerExit = new Promise<number | null>((resolve) => {
      worker.once("exit", (code) => resolve(code));
    });

    // A terminal CLI that exits without the lock never writes its marker, so
    // that wait reports the CLI's own output instead of a bare timeout.
    const waitForFile = async (
      path: string,
      failIfCliExited: boolean,
    ): Promise<void> => {
      const { stat } = await import("node:fs/promises");
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        const exists = await stat(path)
          .then(() => true)
          .catch(() => false);
        if (exists) return;
        // The marker is checked again after the exit record: a CLI that took
        // the lock and finished between the two reads has written both.
        if (failIfCliExited && existsSync(cliExitPath) && !existsSync(path)) {
          throw new Error(
            `terminal CLI exited before ${path}: ${readFileSync(cliExitPath, "utf8")}`,
          );
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`timed out waiting for ${path}`);
    };

    await waitForFile(join(barrierDir, "held"), false);
    // The worker holds the shared lock before it starts the terminal CLI.
    expect(existsSync(installRecordFile)).toBe(true);
    writeFileSync(join(barrierDir, "mutate"), "");

    // This marker is written by the REAL CLI's `withCliLock` callback,
    // immediately after it acquires the shared lock and before host-uninstall
    // enters its critical section. The CLI then holds the lock until the
    // release marker below exists.
    await waitForFile(cliLockAcquiredPath, true);

    // Desktop is seen waiting when its own acquisition loop finds a lock
    // held by the terminal command and sleeps before trying again. A Desktop
    // that skipped the lock, or gave up at the first busy read, settles
    // without ever reaching that point. The terminal uninstall holds the
    // update-attempt lock around its cli-lock section and a registration
    // takes that lock first, so that is the lock Desktop waits on.
    let resolveDesktopWaiting: (waiting: {
      path: string;
      pid: number;
      reason: string;
    }) => void = () => undefined;
    const desktopWaiting = new Promise<{
      path: string;
      pid: number;
      reason: string;
    }>((resolve) => {
      resolveDesktopWaiting = resolve;
    });
    __setBusyWaitObserverForTest((path, holder) => {
      if (holder !== null) {
        resolveDesktopWaiting({
          path,
          pid: holder.pid,
          reason: holder.reason,
        });
      }
    });
    let registerSettled = false;
    const registerPromise = controller
      .registerService({ kind: "background" })
      .finally(() => {
        registerSettled = true;
      });
    type FirstEvent =
      | {
          kind: "waiting";
          holder: { path: string; pid: number; reason: string };
        }
      | { kind: "settled"; early: unknown };
    const first = await Promise.race([
      desktopWaiting.then((holder): FirstEvent => ({
        kind: "waiting",
        holder,
      })),
      registerPromise.then((early): FirstEvent => ({ kind: "settled", early })),
    ]);
    if (first.kind === "settled") {
      throw new Error(
        `Desktop finished without waiting on the terminal CLI's lock: ${JSON.stringify(first.early)}`,
      );
    }
    const waitedOn = first.holder;
    expect(waitedOn.path).toBe(
      updateAttemptLockPath(getHostFsLayout("dev").rootDir),
    );
    expect(waitedOn.reason).toBe("host-uninstall");
    expect(waitedOn.pid).not.toBe(process.pid);
    expect(waitedOn.pid).not.toBe(worker.pid);
    // While the terminal command holds the lock, Desktop has done nothing.
    expect(registerSettled).toBe(false);
    expect(registerHostLoginItem).not.toHaveBeenCalled();
    expect(existsSync(installRecordFile)).toBe(true);

    writeFileSync(cliLockReleasePath, "");
    await waitForFile(cliExitPath, false);
    const cliExit = JSON.parse(readFileSync(cliExitPath, "utf8")) as {
      exitCode: number | null;
      stdout: string;
      stderr: string;
    };
    if (cliExit.exitCode !== 0) {
      throw new Error(
        `terminal host uninstall failed (${cliExit.exitCode}): ${cliExit.stdout}${cliExit.stderr}`,
      );
    }
    await waitForFile(join(barrierDir, "mutated"), false);
    expect(existsSync(installRecordFile)).toBe(false);
    expect(
      readFileSync(serviceManagerLog, "utf8")
        .trimEnd()
        .split("\n")
        .filter(
          (command) =>
            command !== "" &&
            !command.startsWith("launchctl print ") &&
            command !== unitQuery,
        ),
    ).toEqual([]);
    const outcome = await registerPromise;
    // Proves the post-acquisition reread (fixup B12): if desktop had acted
    // on the pre-wait snapshot it could only have read before this point
    // (when the install still existed) instead of re-reading after
    // acquiring the lock, this would be `{kind: "ok"}` and
    // `registerHostLoginItem` would have been called against an install
    // that no longer exists.
    expect(outcome).toEqual({
      kind: "failed",
      message: "No host installed.",
      errorCode: null,
    });
    expect(registerHostLoginItem).not.toHaveBeenCalled();

    expect(await workerExit).toBe(0);
  }, 30_000);
});

// ---------------------------------------------------------------------------
// Fixup A7: the packaged-macOS null-runtime activation cycle used to call
// `stampIfNullRuntime` (which spawns `host stamp-runtime` - a CLI subprocess
// that reacquires this SAME desktop-held lock file) from INSIDE the
// `withDesktopCliLock` closure. Nesting a CLI-locked section inside a
// desktop-locked one deadlocks the subprocess against its own caller until
// the desktop's own subprocess timeout swallows the error - activation then
// reports success while the stamp silently never lands. `runBundledTraycerCliJson`
// is mocked here to make a REAL acquisition attempt against the SAME lock
// file `runLockedMacActivationCycle` uses (`./desktop-cli-lock` is real, not
// mocked, per this suite's mocking boundary) - proving genuine contention
// (or its absence) rather than merely asserting call order.
// ---------------------------------------------------------------------------
describe("desktop-held lock vs CLI subprocess: sequenced, not nested (fixup A7)", () => {
  it("stamp-runtime's CLI subprocess call happens after the desktop lock has released, not while still held", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: null,
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });

    const lockPath = cliLockPath("production");
    // `activateInstalled` also runs `stageLatest`'s registry `available`
    // check through this same CLI subprocess wrapper, so the wrapper is
    // called more than once now. This test's invariant is ORDERING (the
    // stamp-runtime call happens after the desktop lock releases), not the
    // total call count - so only the stamp-runtime-shaped call probes the
    // lock; every other call is a harmless passthrough.
    const acquireAttempts: Array<"acquired" | "busy"> = [];
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (!args.includes("stamp-runtime")) {
        return { outcome: "unrelated" };
      }
      const outcome = await acquireDesktopCliLock({
        lockPath,
        reason: "stamp-runtime-probe",
        waitMs: 0,
        pollIntervalMs: 25,
      });
      acquireAttempts.push(outcome.kind === "acquired" ? "acquired" : "busy");
      if (outcome.kind === "acquired") {
        await outcome.handle.release();
      }
      return { outcome: "stamped" };
    });

    const outcome = await controller.activateInstalled(true, true);

    expect(outcome.kind).toBe("ok");
    const stampCalls = vi
      .mocked(runBundledTraycerCliJson)
      .mock.calls.filter(([args]) => args.includes("stamp-runtime"));
    expect(stampCalls).toHaveLength(1);
    expect(acquireAttempts).toEqual(["acquired"]);
  });
});

// ---------------------------------------------------------------------------
// Inject a shorter desktop wait and poll interval to exhaust a real lock
// wait in milliseconds. A lock-taking CLI child still needs at least the
// CLI's own 30-second lock wait.
// ---------------------------------------------------------------------------
describe("desktop-held lock: exhausted-wait terminal contract is deferred (fixup A9)", () => {
  it("resolves 'deferred' once the injected lock wait is genuinely exhausted against a held lock, without hanging or throwing", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newControllerWithLockTiming(
      "production",
      async () => true,
      150,
      25,
    );
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });

    const lockPath = cliLockPath("production");
    const held = await acquireDesktopCliLock({
      lockPath,
      reason: "test-held-elsewhere",
      waitMs: 0,
      pollIntervalMs: 25,
    });
    if (held.kind !== "acquired") {
      throw new Error("failed to seed a held lock for this test");
    }

    const outcome = await controller.activateInstalled(true, true);

    expect(outcome.kind).toBe("deferred");
    await held.handle.release();
  });
});

// ---------------------------------------------------------------------------
// Lock-contention terminal contract: ONE class, `deferred`, for every
// mutation - convergeReady included. This SUPERSEDES fixup B3, which split
// convergeReady off to "failed" + a Retry-worded message for the renderer's
// live "connecting to host" gate. That gate's automatic converge is retired
// (D14/C5); convergeReady's launch-time caller is now the selection
// authority's ensure - a background actor - and the engine turns a `failed`
// completion into a 30s dead-lease cooldown, i.e. the "No host is
// available" modal over a healthy machine whose lock the desktop's own
// launch reconcile happened to hold. A held lock means nothing ran and
// nothing was learned about the host; the surviving manual surfaces
// (Settings converge, doctor) throw the outcome message whatever its kind.
// What this pin still protects from B3's era: contention during the
// packaged-mac ACTIVATION CYCLE (after the ensure CLI call) resolves
// cleanly - no hang, no throw.
// ---------------------------------------------------------------------------
describe("lock-contention terminal contract: convergeReady defers like every other mutation (supersedes fixup B3)", () => {
  it("convergeReady on packaged macOS resolves deferred when the desktop lock is held during the activation cycle", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newControllerWithLockTiming(
      "production",
      async () => true,
      150,
      25,
    );
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { action: "noop", version: "1.7.0", runtimeVersion: "1.7.0" },
    });

    const lockPath = cliLockPath("production");
    const held = await acquireDesktopCliLock({
      lockPath,
      reason: "test-held-elsewhere",
      waitMs: 0,
      pollIntervalMs: 25,
    });
    if (held.kind !== "acquired") {
      throw new Error("failed to seed a held lock for this test");
    }

    // force: true - skips the "noop && !force" early return (same as B6's
    // force test above) so this genuinely reaches the locked activation
    // cycle's desktop-lock acquisition instead of short-circuiting first.
    const outcome = await controller.convergeReady(
      true,
      {
        kind: "background",
      },
      "keep-installed",
    );

    expect(outcome.kind).toBe("deferred");
    await held.handle.release();
  });
});

// ---------------------------------------------------------------------------
// Canonical status: activation-state derivation + convergence across a
// simulated app restart (a fresh HostController reading the same on-disk
// state - exactly what production sees on a real relaunch, since nothing
// HostController tracks that matters here is held in memory).
// ---------------------------------------------------------------------------
describe("canonical status: reads are issued together", () => {
  it("requests the staged, running-version and removed-by-user reads before any of them answers", async () => {
    const release = deferred<void>();
    const allRequested = deferred<void>();
    const requested = new Set<string>();
    statusReadGate.hold = (read) => {
      requested.add(read);
      if (requested.size === 3) allRequested.resolve();
      return release.promise;
    };

    const status = newController("production").getStatus();
    // Never settles if one read waits for another's answer.
    await allRequested.promise;

    expect(requested).toEqual(
      new Set(["staged", "running-version", "removed-by-user"]),
    );
    release.resolve();
    await status;
  });

  it("assembles every field for an installed, reachable host with a newer parked stage", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new Error("ECONNRESET"),
    );
    // Leaves a `lastEnsureFailure` for the reachable read below to clear.
    const ensure = await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );
    expect(ensure.kind).toBe("failed");
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    await writeHostUpdateParkLatch(getHostFsLayout("production"), {
      stageFingerprint: encodeStageFingerprint("stage-1.8.0"),
      reason: "disabled",
      latchedAtMs: Date.now(),
    });
    await markHostRemovedByUser();

    await expect(controller.getStatus()).resolves.toMatchObject({
      localAttempt: null,
      installedVersion: "1.7.0",
      installedRuntimeVersion: "1.7.0",
      stagedVersion: "1.8.0",
      runningRuntimeVersion: "1.7.0",
      updateReady: true,
      activation: "activated",
      reachable: true,
      removedByUser: true,
      lastEnsureFailure: null,
      updateDeferral: {
        message: HOST_UPDATE_SERVICE_DISABLED_MESSAGE,
        code: "E_SERVICE_REGISTRATION_DISABLED",
      },
    });
  });
});

describe("canonical status: activation-state derivation", () => {
  it("unavailable when there is no reachable running host", async () => {
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    removePidMetadata("production");
    const status = await newController("production").getStatus();
    expect(status.activation).toBe("unavailable");
    expect(status.reachable).toBe(false);
  });

  // Fixup A3: a well-formed but stale pid.json (endpoint probe fails) must
  // not report `reachable`/`activated` - `getStatus` shares the same
  // `readRunningRuntimeVersion` reader `recoverIfDown` uses.
  it("unavailable when pid.json parses and the pid is alive but the endpoint probe reports unreachable", async () => {
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    const status = await newControllerWithReachability(
      "production",
      async () => false,
    ).getStatus();
    expect(status.activation).toBe("unavailable");
    expect(status.reachable).toBe(false);
    expect(status.runningRuntimeVersion).toBeNull();
  });

  it("A1: rejects a wrong-shape pid endpoint before the status probe can bless it", async () => {
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", {
      version: "1.7.0",
      pid: process.pid,
      websocketUrl: "ws://127.0.0.1:55555/not-rpc",
    });
    const probe = vi.fn(async () => true);

    const status = await newControllerWithReachability(
      "production",
      probe,
    ).getStatus();

    expect(status.reachable).toBe(false);
    expect(probe).not.toHaveBeenCalled();
  });

  it("P7/V5: rejects a recycled PID whose kernel creation stamp positively differs", async () => {
    // Both operands present and same-platform, so the comparison can reach a
    // POSITIVE "different" - the only verdict entitled to reject a live pid.
    // The stub keeps the platform tag deterministic across runners.
    const restore = __setAsyncProcessStartIdentityReaderForTest(
      async () => "linux:boot-a 1",
    );
    try {
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      writePidMetadata("production", {
        version: "1.7.0",
        pid: process.pid,
        processStartIdentity: "linux:boot-a 2",
      });

      const status = await newControllerWithReachability(
        "production",
        async () => true,
      ).getStatus();

      expect(status.reachable).toBe(false);
      expect(status.activation).toBe("unavailable");
    } finally {
      __setAsyncProcessStartIdentityReaderForTest(restore);
    }
  });

  // F3: endpoint reachability is the positive liveness proof. A failed
  // process-start probe cannot turn that proof into a false "down" result;
  // identity only rejects a positively established recycled PID.
  it("F3: keeps a handshake-reachable host online when its OS identity probe is indeterminate", async () => {
    const restore = __setAsyncProcessStartIdentityReaderForTest(
      async () => null,
    );
    try {
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      // A recorded identity IS present, so the row exercises a failed PROBE
      // rather than the easier missing-record path.
      writePidMetadata("production", {
        version: "1.7.0",
        pid: process.pid,
        processStartIdentity: "linux:boot-a 1",
      });

      const status = await newControllerWithReachability(
        "production",
        async () => true,
      ).getStatus();

      expect(status.reachable).toBe(true);
      expect(status.activation).toBe("activated");
    } finally {
      __setAsyncProcessStartIdentityReaderForTest(restore);
    }
  });

  it("F4: awaits the async identity probe instead of synchronously shelling out from getStatus", async () => {
    const livenessGate = deferred<"alive" | "dead" | "indeterminate">();
    const livenessReader = vi.fn(async () => livenessGate.promise);
    const startReader = vi.fn(async () => "linux:boot-a 1");
    const restoreLiveness =
      __setAsyncProcessLivenessReaderForTest(livenessReader);
    const restoreStart =
      __setAsyncProcessStartIdentityReaderForTest(startReader);
    try {
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      writePidMetadata("production", {
        version: "1.7.0",
        pid: process.pid,
        processStartIdentity: "linux:boot-a 1",
      });
      const statusPromise = newControllerWithReachability(
        "production",
        async () => true,
      ).getStatus();
      await vi.waitFor(() => {
        expect(livenessReader).toHaveBeenCalledOnce();
      });
      // `getStatus()` has reached the production identity path but cannot
      // finish until its off-thread probe returns. A synchronous replacement
      // bypasses this reader entirely and fails this boundary assertion.
      expect(startReader).not.toHaveBeenCalled();

      livenessGate.resolve("alive");
      await expect(statusPromise).resolves.toMatchObject({ reachable: true });
      expect(startReader).toHaveBeenCalledOnce();
    } finally {
      __setAsyncProcessStartIdentityReaderForTest(restoreStart);
      __setAsyncProcessLivenessReaderForTest(restoreLiveness);
    }
  });

  it("reports a handshake-reachable stale record unavailable when the PID is confirmed dead", async () => {
    const restoreLiveness = __setAsyncProcessLivenessReaderForTest(
      async () => "dead",
    );
    try {
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      writePidMetadata("production", {
        version: "1.7.0",
        pid: 999_999,
      });

      const status = await newControllerWithReachability(
        "production",
        async () => true,
      ).getStatus();

      expect(status.reachable).toBe(false);
      expect(status.activation).toBe("unavailable");
    } finally {
      __setAsyncProcessLivenessReaderForTest(restoreLiveness);
    }
  });

  it("A1: rejects a handshake-reachable legacy pid record when liveness proves its PID dead", async () => {
    const restoreLiveness = __setAsyncProcessLivenessReaderForTest(
      async () => "dead",
    );
    try {
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      const layout = getHostFsLayout("production");
      mkdirSync(layout.rootDir, { recursive: true });
      writeFileSync(
        layout.pidMetadataFile,
        JSON.stringify({
          hostId: "host-1",
          websocketUrl: "ws://127.0.0.1:55555/rpc",
          version: "1.7.0",
          pid: 999_999,
        }),
      );

      const status = await newControllerWithReachability(
        "production",
        async () => true,
      ).getStatus();

      expect(status.reachable).toBe(false);
      expect(status.runningRuntimeVersion).toBeNull();
    } finally {
      __setAsyncProcessLivenessReaderForTest(restoreLiveness);
    }
  });

  it("A1: rejects a handshake-reachable malformed-publication record when liveness proves its PID dead", async () => {
    const restoreLiveness = __setAsyncProcessLivenessReaderForTest(
      async () => "dead",
    );
    try {
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      writePidMetadata("production", {
        version: "1.7.0",
        pid: 999_999,
        startedAt: "not-a-timestamp",
      });

      const status = await newControllerWithReachability(
        "production",
        async () => true,
      ).getStatus();

      expect(status.reachable).toBe(false);
      expect(status.runningRuntimeVersion).toBeNull();
    } finally {
      __setAsyncProcessLivenessReaderForTest(restoreLiveness);
    }
  });

  it("activationUnknown when the install record's runtimeVersion is null but the host is reachable", async () => {
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: null,
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    const status = await newController("production").getStatus();
    expect(status.activation).toBe("activationUnknown");
  });

  it("pendingActivation when the running runtime stamp differs from the installed one", async () => {
    writeInstallRecord("production", {
      version: "1.8.0",
      runtimeVersion: "1.8.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    const status = await newController("production").getStatus();
    expect(status.activation).toBe("pendingActivation");
  });

  it("activated when the running runtime stamp equals the installed one", async () => {
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    const status = await newController("production").getStatus();
    expect(status.activation).toBe("activated");
  });

  it("a legacy null-runtime install record converges within one activation cycle across two simulated app launches", async () => {
    // Launch 1: an install record predating runtime stamping (runtimeVersion
    // null) with no host running - `activateInstalled` cycles it and, since
    // the record itself has a null stamp, stamps immediately from its own
    // readiness observation (installGeneration attested from disk, per the
    // Tech Plan's stamp-runtime CAS).
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: null,
      installId: "install-legacy",
    });
    removePidMetadata("production");
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("restart")) {
        return {
          data: {
            installGeneration: "legacy-command-generation",
            runtimeVersion: null,
            runtimeWasNull: true,
          },
        };
      }
      return { data: {} };
    });
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("stamp-runtime")) return { outcome: "stamped" };
      return {};
    });

    const launch1 = newController("production");
    // A real activation needs a running host identity for stamp-runtime's
    // observed pid/startedAt/version - publish it as the CLI-owned restart
    // "would" once the host is actually up.
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    const activated = await launch1.activateInstalled(false, true);
    expect(activated.kind).toBe("ok");
    expect(runBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.arrayContaining(["stamp-runtime"]),
    );

    // Simulate the CLI having durably written the stamp to install.json (a
    // real `host stamp-runtime` call does this; the mock above doesn't
    // touch disk, so the test asserts the convergence contract explicitly).
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
      installId: "install-legacy",
    });

    // Launch 2: a fresh controller instance (nothing in-memory carries
    // over) reads the now-converged on-disk state directly - `activated`,
    // no restart needed.
    const launch2 = newController("production");
    const status2 = await launch2.getStatus();
    expect(status2.activation).toBe("activated");
  });
});

// Ticket 07 §5.2.7 / retention (`isTerminalRetentionExpired`): `getStatus()`'s
// `localAttempt` is the host-DOWN window's only observation, so an aged-out
// terminal record must not resurface a week-old failure as the freshest
// available fact. Direct JSON writes, mirroring `attemptRecordFields` /
// `writeAttemptRecord` in the "F3: routeForceRestartContinuation via respawn"
// describe block below - a terminal record's shape, not the legal
// claim/commit path, is what `readLocalAttemptFacts` reads.
describe("canonical status: localAttempt retention (Ticket 07 §5.2.7)", () => {
  function writeTerminalAttemptRecord(overrides: {
    readonly updatedAt: string;
    readonly completedAt: string | null;
  }): void {
    const layout = getHostFsLayout("production");
    mkdirSync(layout.rootDir, { recursive: true });
    writeFileSync(
      updateAttemptRecordPath(layout.rootDir),
      JSON.stringify({
        schemaVersion: 2,
        attemptId: "local-attempt-1",
        generation: 1,
        sequence: 1,
        trigger: "manual",
        targetVersion: "2.0.0",
        phase: "failed",
        execution: "terminal",
        continuation: null,
        progress: null,
        startedAt: "2026-01-01T00:00:00.000Z",
        updatedAt: overrides.updatedAt,
        completedAt: overrides.completedAt,
        error: null,
      }),
    );
  }

  it("suppresses a terminal `failed` record older than the 7-day retention bound", async () => {
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    removePidMetadata("production");
    const eightDaysAgo = new Date(
      Date.now() - 8 * 24 * 60 * 60 * 1000,
    ).toISOString();
    writeTerminalAttemptRecord({
      updatedAt: eightDaysAgo,
      completedAt: null,
    });

    const status = await newController("production").getStatus();

    expect(status.localAttempt).toBeNull();
  });

  it("still surfaces a terminal `failed` record stamped recently", async () => {
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    removePidMetadata("production");
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    writeTerminalAttemptRecord({ updatedAt: oneHourAgo, completedAt: null });

    const status = await newController("production").getStatus();

    expect(status.localAttempt).toEqual({
      attemptId: "local-attempt-1",
      generation: 1,
      sequence: 1,
      targetVersion: "2.0.0",
      phase: "failed",
      continuation: null,
      updatedAt: oneHourAgo,
      // The fixture's raw JSON write above hardcodes `error: null` (it takes
      // no override for it), so the published fact must round-trip that
      // exactly — never a fabricated cause for a record that carries none.
      error: null,
      // A terminal record is never probed (D13), so there is no observation
      // to timestamp and nothing that could make it `live`.
      liveness: "unknown",
      livenessObservedAtMs: null,
    });
  });

  const HOUR_MS = 60 * 60 * 1000;

  function isoAgo(ageMs: number): string {
    return new Date(Date.now() - ageMs).toISOString();
  }

  /** An installed 1.7.0 with a 1.8.0 stage whose apply is latched parked. */
  async function writeParkedStage(latchedAtMs: number): Promise<void> {
    writeStagedRecord("production", "1.8.0", "1.8.0");
    await writeHostUpdateParkLatch(getHostFsLayout("production"), {
      stageFingerprint: encodeStageFingerprint("stage-1.8.0"),
      reason: "disabled",
      latchedAtMs,
    });
  }

  it.each([
    { stamp: "completedAt", completedAgeMs: 2 * HOUR_MS },
    { stamp: "updatedAt when it never completed", completedAgeMs: null },
  ])(
    "names the first instant past a terminal record's retention, counted from $stamp",
    async ({ completedAgeMs }) => {
      const updatedAt = isoAgo(HOUR_MS);
      const completedAt =
        completedAgeMs === null ? null : isoAgo(completedAgeMs);
      writeTerminalAttemptRecord({ updatedAt, completedAt });

      const read = await newController("production").readTimedStatus();

      const countedFrom = Date.parse(completedAt ?? updatedAt);
      expect(read.expiresAtMs).toBe(
        countedFrom + TERMINAL_ATTEMPT_RETENTION_MS + 1,
      );
    },
  );

  it("names no instant for a terminal record already past its retention", async () => {
    writeTerminalAttemptRecord({
      updatedAt: isoAgo(TERMINAL_ATTEMPT_RETENTION_MS + HOUR_MS),
      completedAt: null,
    });

    const read = await newController("production").readTimedStatus();

    expect(read.expiresAtMs).toBeNull();
  });

  // The endpoint the status broadcaster probes for a host Desktop does not
  // track: the one this read did not refute, answered or not.
  describe("the endpoint a read leaves for the broadcaster's liveness check", () => {
    const PID_ENDPOINT = "ws://127.0.0.1:55555/rpc";

    // The `none` policy is the one that verifies a silent endpoint's identity.
    beforeEach(() => {
      setAppliedLocalHostCapability("none");
    });

    afterEach(() => {
      setAppliedLocalHostCapability("managed");
    });

    function writeRunningHost(): void {
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      writePidMetadata("production", {
        version: "1.7.0",
        pid: process.pid,
        websocketUrl: PID_ENDPOINT,
      });
    }

    it("names pid.json's endpoint for an answering host", async () => {
      writeRunningHost();

      const read = await newControllerWithReachability(
        "production",
        async () => true,
      ).readTimedStatus();

      expect(read.status.reachable).toBe(true);
      expect(read.hostEndpoint).toBe(PID_ENDPOINT);
    });

    it("still names it for a host that does not answer, so its return is noticed", async () => {
      writeRunningHost();

      const read = await newControllerWithReachability(
        "production",
        async () => false,
      ).readTimedStatus();

      expect(read.status.reachable).toBe(false);
      expect(read.hostEndpoint).toBe(PID_ENDPOINT);
    });

    it("names none for a silent host under the managed policy, which verifies nothing", async () => {
      setAppliedLocalHostCapability("managed");
      writeRunningHost();

      const read = await newControllerWithReachability(
        "production",
        async () => false,
      ).readTimedStatus();

      expect(read.status.reachable).toBe(false);
      expect(read.hostEndpoint).toBeNull();
    });

    it("names none when pid.json is absent", async () => {
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });

      const read = await newControllerWithReachability(
        "production",
        async () => true,
      ).readTimedStatus();

      expect(read.hostEndpoint).toBeNull();
    });

    it("names none for an answer from a recycled pid", async () => {
      const restore = __setAsyncProcessStartIdentityReaderForTest(
        async () => "linux:boot-a 1",
      );
      try {
        writeInstallRecord("production", {
          version: "1.7.0",
          runtimeVersion: "1.7.0",
        });
        writePidMetadata("production", {
          version: "1.7.0",
          pid: process.pid,
          websocketUrl: PID_ENDPOINT,
          processStartIdentity: "linux:boot-a 2",
        });

        const read = await newControllerWithReachability(
          "production",
          async () => true,
        ).readTimedStatus();

        expect(read.status.reachable).toBe(false);
        expect(read.hostEndpoint).toBeNull();
      } finally {
        __setAsyncProcessStartIdentityReaderForTest(restore);
      }
    });
  });

  it("names the park latch's TTL end for a parked stage", async () => {
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    const latchedAtMs = Date.now() - HOUR_MS;
    await writeParkedStage(latchedAtMs);

    const read = await newController("production").readTimedStatus();

    expect(read.status.updateDeferral).not.toBeNull();
    expect(read.expiresAtMs).toBe(latchedAtMs + HOST_UPDATE_PARK_LATCH_TTL_MS);
  });

  it("names a matching future park latch start, then its expiry as the clock advances", async () => {
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    const beforeStartMs = Date.now();
    const latchedAtMs = beforeStartMs + 60_000;
    await writeParkedStage(latchedAtMs);
    vi.useFakeTimers();
    try {
      vi.setSystemTime(beforeStartMs);

      const controller = newController("production");
      const beforeStart = await controller.readTimedStatus();
      expect(beforeStart.status.updateDeferral).toBeNull();
      expect(beforeStart.expiresAtMs).toBe(latchedAtMs);

      vi.setSystemTime(latchedAtMs);
      const whileStanding = await controller.readTimedStatus();
      expect(whileStanding.status.updateDeferral).not.toBeNull();
      expect(whileStanding.expiresAtMs).toBe(
        latchedAtMs + HOST_UPDATE_PARK_LATCH_TTL_MS,
      );

      vi.setSystemTime(latchedAtMs + HOST_UPDATE_PARK_LATCH_TTL_MS);
      const afterExpiry = await controller.readTimedStatus();
      expect(afterExpiry.status.updateDeferral).toBeNull();
      expect(afterExpiry.expiresAtMs).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    {
      first: "the terminal record",
      recordLeftMs: 2 * HOUR_MS,
      latchLeftMs: 3 * HOUR_MS,
    },
    {
      first: "the park latch",
      recordLeftMs: 3 * HOUR_MS,
      latchLeftMs: 2 * HOUR_MS,
    },
  ])(
    "names the earlier of two deadlines when $first runs out first",
    async ({ recordLeftMs, latchLeftMs }) => {
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      const updatedAt = isoAgo(TERMINAL_ATTEMPT_RETENTION_MS - recordLeftMs);
      writeTerminalAttemptRecord({ updatedAt, completedAt: null });
      const latchedAtMs =
        Date.now() - (HOST_UPDATE_PARK_LATCH_TTL_MS - latchLeftMs);
      await writeParkedStage(latchedAtMs);

      const read = await newController("production").readTimedStatus();

      expect(read.expiresAtMs).toBe(
        Math.min(
          Date.parse(updatedAt) + TERMINAL_ATTEMPT_RETENTION_MS + 1,
          latchedAtMs + HOST_UPDATE_PARK_LATCH_TTL_MS,
        ),
      );
    },
  );
});

// Write JSON directly because readLocalAttemptFacts reads the record shape
// independently of the claim and commit path. For active records it checks
// identity across the holder probe, regardless of timestamps.
describe("readLocalAttemptFacts: probed liveness (D13, Ticket 05)", () => {
  const ATTEMPT_ID = "local-attempt-d13";
  // A replacement must never inherit the previous attempt's holder evidence.
  const REPLACEMENT_ATTEMPT_ID = "local-attempt-d13-replacement";

  function writeActiveAttemptRecord(overrides: {
    readonly attemptId: string;
    readonly generation: number;
    readonly sequence: number;
    readonly updatedAt: string;
  }): void {
    const layout = getHostFsLayout("production");
    mkdirSync(layout.rootDir, { recursive: true });
    writeFileSync(
      updateAttemptRecordPath(layout.rootDir),
      JSON.stringify({
        schemaVersion: 2,
        attemptId: overrides.attemptId,
        generation: overrides.generation,
        sequence: overrides.sequence,
        trigger: "manual",
        targetVersion: "2.0.0",
        phase: "restarting",
        execution: "active",
        continuation: null,
        progress: null,
        startedAt: "2026-01-01T00:00:00.000Z",
        updatedAt: overrides.updatedAt,
        completedAt: null,
        error: null,
      }),
    );
  }

  function writeParkedAttemptRecord(): void {
    const layout = getHostFsLayout("production");
    mkdirSync(layout.rootDir, { recursive: true });
    writeFileSync(
      updateAttemptRecordPath(layout.rootDir),
      JSON.stringify({
        schemaVersion: 2,
        attemptId: ATTEMPT_ID,
        generation: 1,
        sequence: 1,
        trigger: "manual",
        targetVersion: "2.0.0",
        phase: "waiting-for-work",
        execution: "parked",
        continuation: "resume-apply",
        progress: null,
        startedAt: "2026-01-01T00:00:00.000Z",
        updatedAt: new Date().toISOString(),
        completedAt: null,
        error: null,
      }),
    );
  }

  const FAKE_HOLDER: LockMetadata = {
    pid: 4242,
    reason: "update",
    startedAt: "2026-01-01T00:00:00.000Z",
    hostname: "test-host",
    token: "tok-1",
    processStartedAtMs: null,
    processStartIdentity: null,
  };

  function holderLive(): AttemptHolderEvidence {
    return { kind: "holder-live", holder: FAKE_HOLDER };
  }

  function noHolder(): AttemptHolderEvidence {
    return { kind: "no-holder" };
  }

  async function getLocalAttempt(): Promise<LocalAttemptFacts | null> {
    const status = await newController("production").getStatus();
    return status.localAttempt;
  }

  interface AttemptIdentity {
    readonly attemptId: string;
    readonly generation: number;
    readonly sequence: number;
  }

  /**
   * Drive one record identity into another ACROSS the probe.
   *
   * The three bracket pins below each move exactly ONE of the join's three
   * fields and hold everything else - `updatedAt` included - constant. That
   * is the point of the shared driver: with only one field ever differing,
   * dropping any single comparison from the real join has exactly one pin
   * that can catch it, and a pin cannot pass for the wrong reason (a moving
   * timestamp, say, which the join does not read at all).
   */
  async function attemptMovedAcrossTheBracket(
    before: AttemptIdentity,
    after: AttemptIdentity,
  ): Promise<LocalAttemptFacts | null> {
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    removePidMetadata("production");
    const updatedAt = new Date().toISOString();
    writeActiveAttemptRecord({ ...before, updatedAt });
    probeAttemptHolderMock.probe.mockImplementationOnce(async () => {
      // The probe runs between the two reads - rewrite the record from
      // INSIDE it, exactly where a genuinely advancing (or replaced) attempt
      // would land. The holder evidence is deliberately `holder-live`: it is
      // the verdict a broken join would publish, so each pin fails as `live`
      // rather than merely reporting the wrong facts.
      writeActiveAttemptRecord({ ...after, updatedAt });
      return holderLive();
    });
    return getLocalAttempt();
  }

  // A1: `live` is minted ONLY from `holder-live` joined to an identity that
  // held still across the bracket. Ablation (a) - mapping the derivation's
  // grace-period `active` to `live` - does not touch this pin (the holder
  // genuinely is live here); it is A3 below that catches that ablation.
  it("publishes `live` from `holder-live` with an unchanged identity across the bracket", async () => {
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    removePidMetadata("production");
    writeActiveAttemptRecord({
      attemptId: ATTEMPT_ID,
      generation: 1,
      sequence: 1,
      updatedAt: new Date().toISOString(),
    });
    probeAttemptHolderMock.probe.mockResolvedValueOnce(holderLive());

    const localAttempt = await getLocalAttempt();

    expect(localAttempt?.liveness).toBe("live");
    expect(localAttempt?.attemptId).toBe(ATTEMPT_ID);
    expect(localAttempt?.generation).toBe(1);
    expect(localAttempt?.sequence).toBe(1);
    expect(localAttempt?.livenessObservedAtMs).toEqual(expect.any(Number));
  });

  // Vary attemptId, generation and sequence separately so a missing
  // comparison cannot hide behind the others. If a field changes during
  // the probe, publish the new active record with unknown liveness.

  it("publishes the FRESHER record with `unknown` when a REPLACEMENT attempt appears across the bracket (id only)", async () => {
    const localAttempt = await attemptMovedAcrossTheBracket(
      { attemptId: ATTEMPT_ID, generation: 1, sequence: 1 },
      { attemptId: REPLACEMENT_ATTEMPT_ID, generation: 1, sequence: 1 },
    );

    expect(localAttempt?.liveness).toBe("unknown");
    expect(localAttempt?.attemptId).toBe(REPLACEMENT_ATTEMPT_ID);
    expect(localAttempt?.generation).toBe(1);
    expect(localAttempt?.sequence).toBe(1);
    expect(localAttempt?.livenessObservedAtMs).toEqual(expect.any(Number));
  });

  // A2b: a recovery bumps `generation` and resets `sequence`, so generation
  // is an independent leg of the key - the same attempt id at a new
  // generation is not the record this probe was paired with.
  it("publishes the FRESHER record with `unknown` when the generation moves across the bracket", async () => {
    const localAttempt = await attemptMovedAcrossTheBracket(
      { attemptId: ATTEMPT_ID, generation: 1, sequence: 1 },
      { attemptId: ATTEMPT_ID, generation: 2, sequence: 1 },
    );

    expect(localAttempt?.liveness).toBe("unknown");
    expect(localAttempt?.attemptId).toBe(ATTEMPT_ID);
    expect(localAttempt?.generation).toBe(2);
    expect(localAttempt?.sequence).toBe(1);
    expect(localAttempt?.livenessObservedAtMs).toEqual(expect.any(Number));
  });

  // A2c: the ordinary case - an executor advancing its own record while the
  // probe is in flight bumps `sequence` alone.
  it("publishes the FRESHER record with `unknown` when the sequence advances across the bracket", async () => {
    const localAttempt = await attemptMovedAcrossTheBracket(
      { attemptId: ATTEMPT_ID, generation: 1, sequence: 1 },
      { attemptId: ATTEMPT_ID, generation: 1, sequence: 2 },
    );

    expect(localAttempt?.liveness).toBe("unknown");
    expect(localAttempt?.attemptId).toBe(ATTEMPT_ID);
    expect(localAttempt?.generation).toBe(1);
    expect(localAttempt?.sequence).toBe(2);
    expect(localAttempt?.livenessObservedAtMs).toEqual(expect.any(Number));
  });

  // A3: the shared derivation's grace-period `active` arm (a recent record
  // with a dead/absent holder) is NOT liveness - it exists to keep a young
  // attempt from reading as interrupted, not to prove anything is running.
  // Ablation (a) - mapping that grace-period `active` to `live` - reddens
  // this exact pin.
  it("publishes `unknown` for a recent record with a dead/absent holder (grace period, not liveness)", async () => {
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    removePidMetadata("production");
    writeActiveAttemptRecord({
      attemptId: ATTEMPT_ID,
      generation: 1,
      sequence: 1,
      updatedAt: new Date().toISOString(),
    });
    probeAttemptHolderMock.probe.mockResolvedValueOnce(noHolder());

    const localAttempt = await getLocalAttempt();

    expect(localAttempt?.liveness).toBe("unknown");
    expect(localAttempt?.livenessObservedAtMs).toEqual(expect.any(Number));
  });

  // A4: the derivation fails TOWARD `active` for a future-dated `updatedAt`
  // (a clock step or skewed writer, not staleness) - still a grace period,
  // never proof of liveness, with no holder to back it.
  it("publishes `unknown` for a future-dated record with no holder", async () => {
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    removePidMetadata("production");
    const futureUpdatedAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    writeActiveAttemptRecord({
      attemptId: ATTEMPT_ID,
      generation: 1,
      sequence: 1,
      updatedAt: futureUpdatedAt,
    });
    probeAttemptHolderMock.probe.mockResolvedValueOnce(noHolder());

    const localAttempt = await getLocalAttempt();

    expect(localAttempt?.liveness).toBe("unknown");
    expect(localAttempt?.livenessObservedAtMs).toEqual(expect.any(Number));
  });

  // A5: once the record is stale past `RECOMMENDED_ATTEMPT_STALENESS_MS`
  // (120s) AND positively unheld, the derivation's `interrupted` verdict is
  // carried through as itself - the one non-`unknown`, non-`live` outcome
  // this method publishes.
  it("publishes `interrupted` when the derivation says so (stale, active, unheld)", async () => {
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    removePidMetadata("production");
    const staleUpdatedAt = new Date(Date.now() - 130_000).toISOString();
    writeActiveAttemptRecord({
      attemptId: ATTEMPT_ID,
      generation: 1,
      sequence: 1,
      updatedAt: staleUpdatedAt,
    });
    probeAttemptHolderMock.probe.mockResolvedValueOnce(noHolder());

    const localAttempt = await getLocalAttempt();

    expect(localAttempt?.liveness).toBe("interrupted");
    expect(localAttempt?.livenessObservedAtMs).toEqual(expect.any(Number));
  });

  it("publishes `interrupted` for a record written a second ago in another boot", async () => {
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    removePidMetadata("production");
    writeActiveAttemptRecord({
      attemptId: ATTEMPT_ID,
      generation: 1,
      sequence: 1,
      updatedAt: new Date(Date.now() - 1_000).toISOString(),
    });
    const path = updateAttemptRecordPath(getHostFsLayout("production").rootDir);
    writeFileSync(
      path,
      JSON.stringify({
        ...JSON.parse(readFileSync(path, "utf8")),
        bootId: "boot-a",
      }),
    );
    probeAttemptHolderMock.probe.mockResolvedValueOnce(noHolder());
    __setBootIdForTest("boot-b");

    try {
      expect((await getLocalAttempt())?.liveness).toBe("interrupted");
    } finally {
      __setBootIdForTest(undefined);
    }
  });

  // A6: parked records are never probed at all - a park is DEFINED by the
  // absence of a holder, so a probe cannot change the answer. Skipping it
  // keeps the steady state (an idle park) at zero probes per poll.
  // `livenessObservedAtMs` stays `null` here specifically because no
  // observation happened - this is the un-probed arm of that contract, the
  // dual of every probed arm's finite stamp above.
  it("does not probe a parked record and publishes `unknown`", async () => {
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    removePidMetadata("production");
    writeParkedAttemptRecord();

    const localAttempt = await getLocalAttempt();

    expect(probeAttemptHolderMock.probe).not.toHaveBeenCalled();
    expect(localAttempt?.liveness).toBe("unknown");
    expect(localAttempt?.livenessObservedAtMs).toBeNull();
  });

  // The deadline `readTimedStatus` names: only a holder-free record inside its
  // staleness grace changes by the clock alone.
  it("names the end of the staleness grace for a recent unheld record", async () => {
    const updatedAt = new Date(Date.now() - 30_000).toISOString();
    writeActiveAttemptRecord({
      attemptId: ATTEMPT_ID,
      generation: 1,
      sequence: 1,
      updatedAt,
    });
    probeAttemptHolderMock.probe.mockResolvedValueOnce(noHolder());

    const read = await newController("production").readTimedStatus();

    expect(read.expiresAtMs).toBe(
      Date.parse(updatedAt) + RECOMMENDED_ATTEMPT_STALENESS_MS,
    );
  });

  it.each([
    {
      record: "an unheld record already past its grace",
      ageMs: 130_000,
      holder: noHolder(),
    },
    { record: "a held record", ageMs: 30_000, holder: holderLive() },
  ])("names no instant for $record", async ({ ageMs, holder }) => {
    writeActiveAttemptRecord({
      attemptId: ATTEMPT_ID,
      generation: 1,
      sequence: 1,
      updatedAt: new Date(Date.now() - ageMs).toISOString(),
    });
    probeAttemptHolderMock.probe.mockResolvedValueOnce(holder);

    const read = await newController("production").readTimedStatus();

    expect(read.expiresAtMs).toBeNull();
  });

  it("names no instant for a parked record", async () => {
    writeParkedAttemptRecord();

    const read = await newController("production").readTimedStatus();

    expect(read.expiresAtMs).toBeNull();
  });
});

// The status broadcast `stat`s these files and listens to these notifications
// instead of polling `getStatus`.
describe("status change signals", () => {
  function countStatusInputChanges(controller: HostController): {
    count(): number;
    unsubscribe(): void;
  } {
    let changes = 0;
    const unsubscribe = controller.onStatusInputsChanged(() => {
      changes += 1;
    });
    return { count: () => changes, unsubscribe };
  }

  it("lists every file the status is read from, and the attempt lock", () => {
    const layout = getHostFsLayout("production");

    expect(newController("production").statusInputFiles()).toEqual([
      layout.installRecordFile,
      layout.stagedRecordFile,
      updateAttemptRecordPath(layout.rootDir),
      updateAttemptLockPath(layout.rootDir),
      join(layout.rootDir, "desktop-update-park-latch.json"),
      layout.pidMetadataFile,
    ]);
  });

  it("notifies when the registry's latest version changes, not when it repeats", async () => {
    const controller = newController("production");
    // Newer than every listed version, so nothing is ever downloaded.
    writeInstallRecord("production", {
      version: "1.9.0",
      runtimeVersion: "1.9.0",
    });
    let latest = "1.8.0";
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) =>
      args.includes("available")
        ? availableSnapshotFixture(latest, [latest])
        : {},
    );
    const changes = countStatusInputChanges(controller);

    await controller.stageLatest();
    expect(changes.count()).toBe(1);
    await controller.stageLatest();
    expect(changes.count()).toBe(1);

    latest = "1.8.5";
    await controller.stageLatest();
    expect(changes.count()).toBe(2);
  });

  it("notifies when a background download starts and again when it settles", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) =>
      args.includes("available")
        ? availableSnapshotFixture("1.8.0", ["1.8.0"])
        : {},
    );
    const started = deferred<void>();
    const download = deferred<{ data: unknown }>();
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (!opts.args.includes("download")) return { data: {} };
      started.resolve();
      return download.promise;
    });
    const changes = countStatusInputChanges(controller);

    const staging = controller.stageLatest();
    await started.promise;
    // The new latest version, then the download starting.
    expect(changes.count()).toBe(2);

    download.resolve({ data: {} });
    await staging;
    expect(changes.count()).toBe(3);
  });

  it("notifies once when a reachable read clears a recorded ensure failure", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new Error("ECONNRESET"),
    );
    await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    const changes = countStatusInputChanges(controller);

    expect((await controller.getStatus()).lastEnsureFailure).toBeNull();
    expect(changes.count()).toBe(1);
    // Nothing left to clear.
    await controller.getStatus();
    expect(changes.count()).toBe(1);
  });

  it("notifies when the removed-by-user mark really changes, until unsubscribed", async () => {
    const controller = newController("production");
    // Loads the sentinel, as the app's first status read does.
    await controller.getStatus();
    const changes = countStatusInputChanges(controller);

    await clearHostRemovedByUser();
    expect(changes.count()).toBe(0);
    await markHostRemovedByUser();
    await markHostRemovedByUser();
    expect(changes.count()).toBe(1);
    await clearHostRemovedByUser();
    expect(changes.count()).toBe(2);

    changes.unsubscribe();
    await markHostRemovedByUser();
    expect(changes.count()).toBe(2);
  });
});

describe("controller status broadcast recovery", () => {
  it("recovers a ready staged update after a transient staged.json EIO with no changed input", async () => {
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    const controller = newController("production");
    const stagedPath = controller
      .statusInputFiles()
      .find((path) => path.endsWith("staged.json"));
    if (stagedPath === undefined)
      throw new Error("staged.json path is missing");
    expect(statSync(stagedPath).isFile()).toBe(true);
    stagedReadEio.path = stagedPath;
    stagedReadEio.remaining = 1;

    const host = {
      getSnapshot: () => null,
      on: vi.fn(),
      off: vi.fn(),
      onLifecycleRecordsChanged: () => () => undefined,
    };
    const readGeneration = vi.fn(() => null);
    const publications: unknown[] = [];
    const bridge: HostControllerStatusBroadcastBridge = {
      options: { hostController: controller, host },
      readActivationPollGeneration: readGeneration,
      disposeFns: [],
      fanOut: (_channel, payload) => publications.push(payload),
    };
    vi.useFakeTimers();
    registerHostControllerStatusBroadcast(bridge);
    try {
      await vi.advanceTimersByTimeAsync(4_000);
      // Advancing the clock starts the check. Its real file I/O settles later.
      await vi.waitFor(() => expect(publications).toHaveLength(1));
      expect(stagedReadEio.remaining).toBe(0);
      expect(publications[0]).toMatchObject({
        stagedVersion: null,
        updateReady: false,
      });

      // No watcher edge, controller signal or file fingerprint change follows
      // the one-shot read error. The next bounded change check must retry it.
      await vi.advanceTimersByTimeAsync(4_000);
      await vi.waitFor(() => expect(publications).toHaveLength(2));
      expect(publications[1]).toMatchObject({
        stagedVersion: "1.8.0",
        updateReady: true,
      });

      // Wait for the next unchanged check to reach its generation comparison.
      readGeneration.mockClear();
      await vi.advanceTimersByTimeAsync(4_000);
      await vi.waitFor(() => expect(readGeneration).toHaveBeenCalled());
      expect(publications).toHaveLength(2);
    } finally {
      for (const dispose of bridge.disposeFns) dispose();
      vi.useRealTimers();
    }
  });

  it("notifies the broadcaster after a partial direct getStatus so a stale second-window cache recovers without an input change", async () => {
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    const controller = newController("production");
    const stagedPath = controller
      .statusInputFiles()
      .find((path) => path.endsWith("staged.json"));
    if (stagedPath === undefined)
      throw new Error("staged.json path is missing");

    const host = {
      getSnapshot: () => null,
      on: vi.fn(),
      off: vi.fn(),
      onLifecycleRecordsChanged: () => () => undefined,
    };
    const readGeneration = vi.fn(() => null);
    const publications: unknown[] = [];
    const bridge: HostControllerStatusBroadcastBridge = {
      options: { hostController: controller, host },
      readActivationPollGeneration: readGeneration,
      disposeFns: [],
      fanOut: (_channel, payload) => publications.push(payload),
    };
    vi.useFakeTimers();
    registerHostControllerStatusBroadcast(bridge);
    try {
      await vi.advanceTimersByTimeAsync(4_000);
      await vi.waitFor(() => expect(publications).toHaveLength(1));
      expect(publications[0]).toMatchObject({
        stagedVersion: "1.8.0",
        updateReady: true,
      });

      stagedReadEio.path = stagedPath;
      stagedReadEio.remaining = 1;
      const direct = await controller.getStatus();
      expect(direct.updateReady).toBe(false);
      stagedReadEio.path = null;

      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() =>
        expect(publications.length).toBeGreaterThanOrEqual(2),
      );
      expect(publications.at(-1)).toMatchObject({
        stagedVersion: "1.8.0",
        updateReady: true,
      });

      readGeneration.mockClear();
      await vi.advanceTimersByTimeAsync(4_000);
      await vi.waitFor(() => expect(readGeneration).toHaveBeenCalled());
      expect(publications).toHaveLength(2);
    } finally {
      for (const dispose of bridge.disposeFns) dispose();
      vi.useRealTimers();
    }
  });

  it("delivers a persistent indeterminate direct getStatus once over an existing complete publication, then rests", async () => {
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    const controller = newController("production");
    const stagedPath = controller
      .statusInputFiles()
      .find((path) => path.endsWith("staged.json"));
    if (stagedPath === undefined)
      throw new Error("staged.json path is missing");

    const host = {
      getSnapshot: () => null,
      on: vi.fn(),
      off: vi.fn(),
      onLifecycleRecordsChanged: () => () => undefined,
    };
    const publications: unknown[] = [];
    const bridge: HostControllerStatusBroadcastBridge = {
      options: { hostController: controller, host },
      readActivationPollGeneration: () => null,
      disposeFns: [],
      fanOut: (_channel, payload) => publications.push(payload),
    };
    vi.useFakeTimers();
    registerHostControllerStatusBroadcast(bridge);
    try {
      await vi.advanceTimersByTimeAsync(4_000);
      await vi.waitFor(() => expect(publications).toHaveLength(1));

      stagedReadEio.path = stagedPath;
      stagedReadEio.remaining = 99;
      await controller.getStatus();
      await vi.advanceTimersByTimeAsync(0);
      // The direct caller holds a partial answer, so the retained publication
      // is delivered to it once, even though it equals the last one...
      await vi.waitFor(() => expect(publications).toHaveLength(2));
      expect(publications[1]).toMatchObject({
        stagedVersion: "1.8.0",
        updateReady: true,
      });
      // ...and the unchanged retries that follow stay quiet.
      await vi.advanceTimersByTimeAsync(4 * 4_000);
      expect(publications).toHaveLength(2);
    } finally {
      stagedReadEio.path = null;
      stagedReadEio.remaining = 0;
      for (const dispose of bridge.disposeFns) dispose();
      vi.useRealTimers();
    }
  });
});

describe("controller status broadcast recovery: alternating partial reads", () => {
  const ACTIVE_POLL_MS = 750;
  const CHANGE_CHECK_MS = 3_250;

  it("re-publishes a live restart on the next change check after unrelated install read failures", async () => {
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    removePidMetadata("production");
    const layout = getHostFsLayout("production");
    mkdirSync(layout.rootDir, { recursive: true });
    writeFileSync(
      updateAttemptRecordPath(layout.rootDir),
      JSON.stringify({
        schemaVersion: 2,
        attemptId: "recovery-alternating-io",
        generation: 1,
        sequence: 1,
        trigger: "manual",
        targetVersion: "1.8.0",
        phase: "restarting",
        execution: "active",
        continuation: null,
        progress: null,
        startedAt: "2026-01-01T00:00:00.000Z",
        updatedAt: new Date().toISOString(),
        completedAt: null,
        error: null,
      }),
    );
    probeAttemptHolderMock.probe.mockResolvedValue({
      kind: "holder-live",
      holder: {
        pid: 4242,
        reason: "update",
        startedAt: "2026-01-01T00:00:00.000Z",
        hostname: "test-host",
        token: "tok-1",
        processStartedAtMs: null,
        processStartIdentity: null,
      },
    });

    const controller = newController("production");
    const installPath = controller
      .statusInputFiles()
      .find((path) => path.endsWith("install.json"));
    if (installPath === undefined)
      throw new Error("install.json path is missing");

    const host = {
      getSnapshot: () => null,
      on: vi.fn(),
      off: vi.fn(),
      onLifecycleRecordsChanged: () => () => undefined,
    };
    const publications: HostControllerStatus[] = [];
    const bridge: HostControllerStatusBroadcastBridge = {
      options: { hostController: controller, host },
      readActivationPollGeneration: () => null,
      disposeFns: [],
      fanOut: (_channel, payload) =>
        publications.push(payload as HostControllerStatus),
    };

    vi.useFakeTimers();
    registerHostControllerStatusBroadcast(bridge);
    try {
      await vi.advanceTimersByTimeAsync(CHANGE_CHECK_MS + 500);
      await vi.waitFor(() =>
        expect(publications.length).toBeGreaterThanOrEqual(1),
      );
      expect(publications.at(-1)?.localAttempt?.liveness).toBe("live");

      installReadEio.path = installPath;
      installReadEio.remaining = 4;
      const pubsBeforeInstallFault = publications.length;
      for (let tick = 0; tick < 4; tick += 1) {
        const prev = installReadEio.remaining;
        await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS);
        await vi.waitFor(() =>
          expect(installReadEio.remaining).toBeLessThan(prev),
        );
      }
      await vi.waitFor(() =>
        expect(publications.length).toBeGreaterThan(pubsBeforeInstallFault),
      );
      for (const pub of publications.slice(pubsBeforeInstallFault)) {
        expect(pub).toMatchObject({
          installedVersion: "1.7.0",
          localAttempt: expect.objectContaining({ liveness: "live" }),
        });
      }
      installReadEio.path = null;
      installReadEio.remaining = 0;

      const pubsBeforeAttemptFault = publications.length;
      attemptRecordUnreadable.remaining = 1;
      await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS + 50);
      await vi.waitFor(() => expect(attemptRecordUnreadable.remaining).toBe(0));
      expect(publications).toHaveLength(pubsBeforeAttemptFault);

      await vi.advanceTimersByTimeAsync(CHANGE_CHECK_MS + 500);
      await vi.waitFor(() =>
        expect(publications.length).toBeGreaterThan(pubsBeforeAttemptFault),
      );
      expect(publications.at(-1)?.localAttempt?.liveness).toBe("live");

      const afterRecovery = publications.length;
      await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS + 50);
      await vi.waitFor(() =>
        expect(publications.length).toBeGreaterThan(afterRecovery),
      );
    } finally {
      for (const dispose of bridge.disposeFns) dispose();
      vi.useRealTimers();
    }
  });
});

describe("host controller status: consumer-boundary gaps", () => {
  const CHANGE_CHECK_MS = 3_250;

  interface ConsumerHarness {
    readonly bridge: HostControllerStatusBroadcastBridge;
    readonly consumerDeliveries: HostControllerStatus[];
    readonly publications: HostControllerStatus[];
    readonly nextPublishAttempt: () => Promise<HostControllerStatus>;
    readonly nextConsumerDelivery: () => Promise<HostControllerStatus>;
    readonly dispose: () => void;
  }

  interface MacosParkedAttemptSession {
    readonly target: BoundIdleTarget;
    readonly controller: HostController;
    readonly monitor: PendingActivationIdleMonitor;
    readonly consumerDeliveries: HostControllerStatus[];
    readonly publications: HostControllerStatus[];
    readonly nextPublishAttempt: () => Promise<HostControllerStatus>;
    readonly nextConsumerDelivery: () => Promise<HostControllerStatus>;
    readonly initialDelivery: HostControllerStatus;
    readonly cleanup: () => Promise<void>;
  }

  function captureNextIdleParkPromise(controller: HostController): {
    readonly waitForRealPromise: () => Promise<BoundIdlePark>;
  } {
    const entered = Promise.withResolvers<void>();
    let realParkPromise: Promise<BoundIdlePark> | null = null;
    const spy = vi.spyOn(controller, "readIdleActivationPark");
    spy.mockImplementationOnce((target) => {
      spy.mockRestore();
      realParkPromise = controller.readIdleActivationPark(target);
      entered.resolve();
      return realParkPromise;
    });
    return {
      waitForRealPromise: async () => {
        await entered.promise;
        if (realParkPromise === null) {
          throw new Error("expected real idle-park promise");
        }
        return realParkPromise;
      },
    };
  }

  function consumerHarnessWithPollGeneration(
    controller: HostController,
    websocketUrl: string | null,
    readActivationPollGeneration: (
      status: HostControllerStatus,
    ) => number | null,
  ): ConsumerHarness {
    const host = {
      getSnapshot: () =>
        websocketUrl === null
          ? null
          : {
              hostId: "host-1",
              websocketUrl,
              version: "1.7.0",
              pid: process.pid,
              systemHostName: "fake-host",
              displayName: "Fake Host",
              availability: "available" as const,
            },
      on: vi.fn(),
      off: vi.fn(),
      onLifecycleRecordsChanged: () => () => undefined,
    };
    const publications: HostControllerStatus[] = [];
    const seenPublishSources = new WeakSet<HostControllerStatus>();
    let pendingPublish = Promise.withResolvers<HostControllerStatus>();
    const bridge: HostControllerStatusBroadcastBridge = {
      options: { hostController: controller, host },
      readActivationPollGeneration: (status) => {
        const generation = readActivationPollGeneration(status);
        // `checkForChanges()` passes the already-seen `lastPublished.source`;
        // only `publish()` passes a newly assembled `source` object after the
        // read completes (even when delivery is suppressed by `unchangedIndeterminate`).
        if (!seenPublishSources.has(status)) {
          seenPublishSources.add(status);
          const current = pendingPublish;
          pendingPublish = Promise.withResolvers<HostControllerStatus>();
          current.resolve(status);
        }
        return generation;
      },
      disposeFns: [],
      fanOut: (_channel, payload) =>
        publications.push(payload as HostControllerStatus),
    };
    const consumerDeliveries: HostControllerStatus[] = [];
    let pendingDelivery = Promise.withResolvers<HostControllerStatus>();
    const stopListening = onHostControllerStatusBroadcast(bridge, (status) => {
      consumerDeliveries.push(status);
      const current = pendingDelivery;
      pendingDelivery = Promise.withResolvers<HostControllerStatus>();
      current.resolve(status);
    });
    return {
      bridge,
      consumerDeliveries,
      publications,
      nextPublishAttempt: () => pendingPublish.promise,
      nextConsumerDelivery: () => pendingDelivery.promise,
      dispose: () => {
        stopListening();
        for (const dispose of bridge.disposeFns) dispose();
      },
    };
  }

  /** A bridge double whose host publishes `websocketUrl`, plus one consumer. */
  function consumerHarness(
    controller: HostController,
    websocketUrl: string | null,
  ): ConsumerHarness {
    return consumerHarnessWithPollGeneration(
      controller,
      websocketUrl,
      () => null,
    );
  }

  async function startMacosParkedAttemptSession(
    attemptId: string,
  ): Promise<MacosParkedAttemptSession> {
    const originalPlatform = Object.getOwnPropertyDescriptor(
      process,
      "platform",
    );
    let monitor: PendingActivationIdleMonitor | null = null;
    let disposeHarness: (() => void) | null = null;
    let usingFakeTimers = false;
    const cleanup = async (): Promise<void> => {
      attemptRecordUnreadable.remaining = 0;
      if (monitor !== null) monitor.dispose();
      if (disposeHarness !== null) disposeHarness();
      if (usingFakeTimers) {
        vi.useRealTimers();
      }
      if (originalPlatform !== undefined) {
        Object.defineProperty(process, "platform", originalPlatform);
      }
      headStub.enabled = false;
    };
    try {
      Object.defineProperty(process, "platform", {
        configurable: true,
        value: "darwin",
      });
      // The host's HEAD answers deterministically: see `headStub`.
      headStub.enabled = true;
      const websocketUrl = "ws://127.0.0.1:4000/rpc";

      const target: BoundIdleTarget = {
        kind: "host",
        attemptId,
        generation: 1,
        sequence: 1,
        installGeneration: activationInstallGeneration,
      };
      writeInstallRecord("production", {
        installId: "install-1",
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      writePidMetadata("production", {
        version: "1.6.0",
        pid: process.pid,
        websocketUrl,
      });
      writeActivationPark({
        attemptId: target.attemptId,
        generation: target.generation,
        sequence: target.sequence,
        installedVersion: "1.7.0",
        installGeneration: activationInstallGeneration,
      });

      const controller = newController("production");
      const activeMonitor = createPendingActivationIdleMonitor({
        hostController: controller,
        probeHostBusy: async () => "busy",
        intervalMs: 30_000,
      });
      monitor = activeMonitor;
      const {
        bridge,
        consumerDeliveries,
        publications,
        nextPublishAttempt,
        nextConsumerDelivery,
        dispose,
      } = consumerHarnessWithPollGeneration(
        controller,
        websocketUrl,
        (status) =>
          process.platform === "darwin"
            ? activeMonitor.armedGenerationForStatus(status)
            : null,
      );
      disposeHarness = dispose;

      vi.useFakeTimers();
      usingFakeTimers = true;
      const initialPublishAttempt = nextPublishAttempt();
      await expect(activeMonitor.armExisting(target)).resolves.toBe(
        IDLE_ACTIVATION_ARMED,
      );
      registerHostControllerStatusBroadcast(bridge);
      await vi.advanceTimersByTimeAsync(CHANGE_CHECK_MS);
      await initialPublishAttempt;
      expect(consumerDeliveries).toHaveLength(1);
      const initialDelivery = consumerDeliveries[0];
      if (initialDelivery === undefined) {
        throw new Error("expected initial consumer delivery");
      }
      expect(initialDelivery).toMatchObject({
        installedVersion: "1.7.0",
        activation: "pendingActivation",
        activationPollGeneration: 1,
        localAttempt: {
          attemptId: target.attemptId,
          phase: "waiting-to-activate",
          activationInstallGeneration,
        },
      });
      expect(activeMonitor.armedGenerationForStatus(initialDelivery)).toBe(1);
      return {
        target,
        controller,
        monitor: activeMonitor,
        consumerDeliveries,
        publications,
        nextPublishAttempt,
        nextConsumerDelivery,
        initialDelivery,
        cleanup,
      };
    } catch (err) {
      await cleanup();
      throw err;
    }
  }

  function expectRetainedAttemptUnbound(
    status: HostControllerStatus | undefined,
    expectedInstalledVersion: string | null,
    attemptId: string,
  ): void {
    if (status === undefined) {
      throw new Error("expected status delivery");
    }
    expect(status.installedVersion).toBe(expectedInstalledVersion);
    expect(status.activationPollGeneration).toBeUndefined();
    if (status.localAttempt === null) {
      throw new Error(
        "expected waiting-to-activate attempt to stay retained rather than vanish",
      );
    }
    expect(status.localAttempt.attemptId).toBe(attemptId);
    expect(status.localAttempt.phase).toBe("waiting-to-activate");
    expect(status.localAttempt.activationInstallGeneration).toBeUndefined();
  }

  it("pushes a reconciled pending-activation status to a late consumer after a one-shot upgrade probe failure", async () => {
    // The host's HEAD liveness endpoint keeps answering, so the change check
    // agrees with the healthy publication and never re-reads on its own. Only
    // the controller's WebSocket upgrade probe fails, once, for a direct read.
    writeInstallRecord("production", {
      version: "1.8.0",
      runtimeVersion: "1.8.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });

    let failNextProbe = false;
    const controller = newControllerWithReachability("production", async () => {
      if (!failNextProbe) return true;
      failNextProbe = false;
      return false;
    });
    const { bridge, consumerDeliveries, dispose } = consumerHarness(
      controller,
      "ws://127.0.0.1:4000/rpc",
    );

    vi.useFakeTimers();
    registerHostControllerStatusBroadcast(bridge);
    try {
      headStub.enabled = true;
      await vi.advanceTimersByTimeAsync(CHANGE_CHECK_MS + 500);
      await vi.waitFor(() => expect(consumerDeliveries).toHaveLength(1));
      expect(consumerDeliveries[0]).toMatchObject({
        reachable: true,
        activation: "pendingActivation",
        installedVersion: "1.8.0",
        runningRuntimeVersion: "1.7.0",
      });
      // Precondition: with nothing wrong, later checks stay quiet.
      await vi.advanceTimersByTimeAsync(CHANGE_CHECK_MS * 2);
      expect(consumerDeliveries).toHaveLength(1);

      failNextProbe = true;
      const deliveriesBeforeDirect = consumerDeliveries.length;
      const direct = await controller.getStatus();
      expect(direct.reachable).toBe(false);
      expect(failNextProbe).toBe(false);

      // A new delivery, not the earlier publication, must carry the healthy
      // status so a consumer that cached the direct answer is corrected.
      await vi.waitFor(() =>
        expect(
          consumerDeliveries
            .slice(deliveriesBeforeDirect)
            .some(
              (status) =>
                status.reachable &&
                status.activation === "pendingActivation" &&
                status.installedVersion === "1.8.0" &&
                status.runningRuntimeVersion === "1.7.0",
            ),
        ).toBe(true),
      );
    } finally {
      dispose();
      vi.useRealTimers();
      headStub.enabled = false;
    }
  });

  it("pushes a recovered staged updateReady to consumers after a partial direct read while attempt facts stay unreadable", async () => {
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    const controller = newController("production");
    const stagedPath = controller
      .statusInputFiles()
      .find((path) => path.endsWith("staged.json"));
    if (stagedPath === undefined)
      throw new Error("staged.json path is missing");
    const { bridge, consumerDeliveries, dispose } = consumerHarness(
      controller,
      null,
    );

    vi.useFakeTimers();
    registerHostControllerStatusBroadcast(bridge);
    try {
      await vi.advanceTimersByTimeAsync(CHANGE_CHECK_MS + 500);
      await vi.waitFor(() => expect(consumerDeliveries).toHaveLength(1));
      expect(consumerDeliveries[0]).toMatchObject({
        stagedVersion: "1.8.0",
        updateReady: true,
        localAttempt: null,
      });

      stagedReadEio.path = stagedPath;
      stagedReadEio.remaining = 1;
      attemptRecordUnreadable.remaining = 99;

      const deliveriesBeforePartial = consumerDeliveries.length;
      const partial = await controller.getStatus();
      expect(partial.updateReady).toBe(false);

      await vi.waitFor(() =>
        expect(
          consumerDeliveries
            .slice(deliveriesBeforePartial)
            .some(
              (status) =>
                status.updateReady && status.stagedVersion === "1.8.0",
            ),
        ).toBe(true),
      );
    } finally {
      stagedReadEio.path = null;
      stagedReadEio.remaining = 0;
      attemptRecordUnreadable.remaining = 0;
      dispose();
      vi.useRealTimers();
    }
  });

  it("does not attach a prior stage deferral to a new ready stage when the latch read is indeterminate", async () => {
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    await writeHostUpdateParkLatch(getHostFsLayout("production"), {
      stageFingerprint: encodeStageFingerprint("stage-1.8.0"),
      reason: "disabled",
      latchedAtMs: Date.now() - 60_000,
    });

    const controller = newController("production");
    const latchPath = hostUpdateParkLatchPath(getHostFsLayout("production"));
    const { bridge, consumerDeliveries, dispose } = consumerHarness(
      controller,
      null,
    );

    vi.useFakeTimers();
    registerHostControllerStatusBroadcast(bridge);
    try {
      // Stage A publishes with its proven deferral.
      await vi.advanceTimersByTimeAsync(CHANGE_CHECK_MS + 500);
      await vi.waitFor(() => expect(consumerDeliveries).toHaveLength(1));
      expect(consumerDeliveries[0]).toMatchObject({
        stagedVersion: "1.8.0",
        updateReady: true,
        updateDeferral: { code: SERVICE_REGISTRATION_DISABLED_CODE },
      });

      // Stage B replaces A (a longer record, so the stat identity moves) while
      // the latch can no longer be read to prove who it belongs to.
      parkLatchReadEio.path = latchPath;
      parkLatchReadEio.remaining = 99;
      const deliveriesBeforeB = consumerDeliveries.length;
      writeStagedRecord("production", "1.10.0", "1.10.0");
      await vi.advanceTimersByTimeAsync(CHANGE_CHECK_MS + 500);

      await vi.waitFor(() =>
        expect(
          consumerDeliveries
            .slice(deliveriesBeforeB)
            .some((status) => status.stagedVersion === "1.10.0"),
        ).toBe(true),
      );
      const forB = consumerDeliveries
        .slice(deliveriesBeforeB)
        .filter((status) => status.stagedVersion === "1.10.0");
      expect(forB.every((status) => status.updateReady)).toBe(true);
      expect(forB.map((status) => status.updateDeferral)).toEqual(
        forB.map(() => null),
      );
    } finally {
      parkLatchReadEio.path = null;
      parkLatchReadEio.remaining = 0;
      dispose();
      vi.useRealTimers();
    }
  });

  describe.each([
    { readable: false, label: "unreadable reads" },
    { readable: true, label: "control: readable reads" },
  ])("retained record deadlines with $label", ({ readable }) => {
    it("drops an expired terminal attempt from consumer delivery at the deadline", async () => {
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      removePidMetadata("production");
      const layout = getHostFsLayout("production");
      const updatedAt = new Date(
        Date.now() - TERMINAL_ATTEMPT_RETENTION_MS + 5_000,
      ).toISOString();
      mkdirSync(layout.rootDir, { recursive: true });
      writeFileSync(
        updateAttemptRecordPath(layout.rootDir),
        JSON.stringify({
          schemaVersion: 2,
          attemptId: "local-attempt-expiry-consumer",
          generation: 1,
          sequence: 1,
          trigger: "manual",
          targetVersion: "2.0.0",
          phase: "failed",
          execution: "terminal",
          continuation: null,
          progress: null,
          startedAt: "2026-01-01T00:00:00.000Z",
          updatedAt,
          completedAt: null,
          error: { code: "EIO", phase: "failed", message: "stale failure" },
        }),
      );

      const controller = newController("production");
      const { bridge, consumerDeliveries, dispose } = consumerHarness(
        controller,
        null,
      );

      vi.useFakeTimers();
      registerHostControllerStatusBroadcast(bridge);
      try {
        const initial = await controller.readTimedStatus();
        expect(initial.status.localAttempt).not.toBeNull();
        expect(initial.expiresAtMs).not.toBeNull();

        await vi.advanceTimersByTimeAsync(CHANGE_CHECK_MS + 500);
        await vi.waitFor(() => expect(consumerDeliveries).toHaveLength(1));
        expect(consumerDeliveries[0]?.localAttempt).not.toBeNull();

        if (!readable) attemptRecordUnreadable.remaining = 99;
        const untilExpiry = (initial.expiresAtMs ?? 0) - Date.now() + 1;
        await vi.advanceTimersByTimeAsync(untilExpiry);
        await vi.waitFor(() =>
          expect(consumerDeliveries.at(-1)?.localAttempt).toBeNull(),
        );
      } finally {
        attemptRecordUnreadable.remaining = 0;
        dispose();
        vi.useRealTimers();
      }
    });

    it("drops an expired park-latch deferral from consumer delivery at the deadline", async () => {
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      writePidMetadata("production", { version: "1.7.0", pid: process.pid });
      writeStagedRecord("production", "1.8.0", "1.8.0");
      await writeHostUpdateParkLatch(getHostFsLayout("production"), {
        stageFingerprint: encodeStageFingerprint("stage-1.8.0"),
        reason: "disabled",
        latchedAtMs: Date.now() - HOST_UPDATE_PARK_LATCH_TTL_MS + 5_000,
      });

      const controller = newController("production");
      const latchPath = hostUpdateParkLatchPath(getHostFsLayout("production"));
      const { bridge, consumerDeliveries, dispose } = consumerHarness(
        controller,
        null,
      );

      vi.useFakeTimers();
      registerHostControllerStatusBroadcast(bridge);
      try {
        const initial = await controller.readTimedStatus();
        expect(initial.status.updateDeferral).not.toBeNull();
        expect(initial.expiresAtMs).not.toBeNull();

        await vi.advanceTimersByTimeAsync(CHANGE_CHECK_MS + 500);
        await vi.waitFor(() => expect(consumerDeliveries).toHaveLength(1));
        expect(consumerDeliveries[0]?.updateDeferral).not.toBeNull();

        if (!readable) {
          parkLatchReadEio.path = latchPath;
          parkLatchReadEio.remaining = 99;
        }
        const untilExpiry = (initial.expiresAtMs ?? 0) - Date.now() + 1;
        await vi.advanceTimersByTimeAsync(untilExpiry);
        await vi.waitFor(() =>
          expect(consumerDeliveries.at(-1)?.updateDeferral).toBeNull(),
        );
      } finally {
        parkLatchReadEio.path = null;
        parkLatchReadEio.remaining = 0;
        dispose();
        vi.useRealTimers();
      }
    });
  });

  it("keeps a proven deferral notice for an unchanged stage while install.json is unreadable", async () => {
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    await writeHostUpdateParkLatch(getHostFsLayout("production"), {
      stageFingerprint: encodeStageFingerprint("stage-1.8.0"),
      reason: "disabled",
      latchedAtMs: Date.now() - 60_000,
    });

    const controller = newController("production");
    const installPath = getHostFsLayout("production").installRecordFile;
    const { bridge, consumerDeliveries, dispose } = consumerHarness(
      controller,
      null,
    );

    vi.useFakeTimers();
    registerHostControllerStatusBroadcast(bridge);
    try {
      await vi.advanceTimersByTimeAsync(CHANGE_CHECK_MS + 500);
      await vi.waitFor(() => expect(consumerDeliveries).toHaveLength(1));
      expect(consumerDeliveries[0]).toMatchObject({
        installedVersion: "1.7.0",
        stagedVersion: "1.8.0",
        updateReady: true,
        updateDeferral: { code: SERVICE_REGISTRATION_DISABLED_CODE },
      });

      // The stage and its latch are unchanged and still readable; only the
      // install record fails. The stage the notice belongs to is proven, so
      // the notice must survive every read that follows.
      installReadEio.path = installPath;
      installReadEio.remaining = 99;
      const deliveriesBeforeFault = consumerDeliveries.length;
      await vi.advanceTimersByTimeAsync(CHANGE_CHECK_MS * 2);

      // Force an independent, observable status transition during the fault:
      // marking the host removed signals the controller's status inputs, so
      // the broadcaster reads again (through the install fault) and the
      // changed field guarantees a consumer delivery to inspect.
      await markHostRemovedByUser();
      await vi.waitFor(() =>
        expect(
          consumerDeliveries
            .slice(deliveriesBeforeFault)
            .some((status) => status.removedByUser),
        ).toBe(true),
      );
      // The delivery above was produced by a read that met the fault.
      expect(installReadEio.remaining).toBeLessThan(99);

      // Every publication since the fault began, including the one for the
      // transition, must still carry the same stage and its valid notice.
      const afterFault = consumerDeliveries.slice(deliveriesBeforeFault);
      expect(afterFault.length).toBeGreaterThan(0);
      expect(
        afterFault.filter(
          (status) =>
            status.stagedVersion !== "1.8.0" ||
            !status.updateReady ||
            status.updateDeferral?.code !== SERVICE_REGISTRATION_DISABLED_CODE,
        ),
      ).toEqual([]);
    } finally {
      installReadEio.path = null;
      installReadEio.remaining = 0;
      await clearHostRemovedByUser();
      dispose();
      vi.useRealTimers();
    }
  });

  it("pushes recovered reachability after a one-shot upgrade failure when an unrelated attempt read fails only on the repair read", async () => {
    writeInstallRecord("production", {
      version: "1.8.0",
      runtimeVersion: "1.8.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });

    let failNextProbe = false;
    const controller = newControllerWithReachability("production", async () => {
      if (!failNextProbe) return true;
      failNextProbe = false;
      return false;
    });
    const { bridge, consumerDeliveries, dispose } = consumerHarness(
      controller,
      "ws://127.0.0.1:4000/rpc",
    );

    vi.useFakeTimers();
    registerHostControllerStatusBroadcast(bridge);
    try {
      headStub.enabled = true;
      await vi.advanceTimersByTimeAsync(CHANGE_CHECK_MS + 500);
      await vi.waitFor(() => expect(consumerDeliveries).toHaveLength(1));
      expect(consumerDeliveries[0]).toMatchObject({
        reachable: true,
        activation: "pendingActivation",
        localAttempt: null,
      });
      await vi.advanceTimersByTimeAsync(CHANGE_CHECK_MS * 2);
      expect(consumerDeliveries).toHaveLength(1);

      failNextProbe = true;
      const deliveriesBeforeDirect = consumerDeliveries.length;
      const direct = await controller.getStatus();
      expect(direct.reachable).toBe(false);
      expect(failNextProbe).toBe(false);
      // The direct read's own attempt read has finished. Only reads made after
      // this point, the repair read, meet the unrelated attempt-record fault.
      attemptRecordUnreadable.remaining = 99;

      await vi.waitFor(() =>
        expect(
          consumerDeliveries
            .slice(deliveriesBeforeDirect)
            .some(
              (status) =>
                status.reachable &&
                status.activation === "pendingActivation" &&
                status.installedVersion === "1.8.0" &&
                status.runningRuntimeVersion === "1.7.0",
            ),
        ).toBe(true),
      );
      expect(attemptRecordUnreadable.remaining).toBeLessThan(99);
    } finally {
      attemptRecordUnreadable.remaining = 0;
      dispose();
      vi.useRealTimers();
      headStub.enabled = false;
    }
  });

  it.each([
    {
      label: "newer version replacement install",
      checkValidControl: true,
      expectedVersion: "1.8.0" as string | null,
      applyInstallChange: () =>
        writeInstallRecord("production", {
          installId: "install-b-replacement",
          version: "1.8.0",
          runtimeVersion: "1.8.0",
        }),
    },
    {
      label: "same-version different-generation replacement install",
      checkValidControl: false,
      expectedVersion: "1.7.0" as string | null,
      applyInstallChange: () =>
        writeInstallRecord("production", {
          installId: "install-b-same-version-replacement",
          version: "1.7.0",
          runtimeVersion: "1.7.0",
        }),
    },
    {
      label: "readable absent install",
      checkValidControl: false,
      expectedVersion: null as string | null,
      applyInstallChange: () =>
        rmSync(getHostFsLayout("production").installRecordFile, {
          force: true,
        }),
    },
  ])(
    "drops bound macOS waiting-to-activate identity for $label under attempt EIO",
    async ({ checkValidControl, expectedVersion, applyInstallChange }) => {
      const session = await startMacosParkedAttemptSession(
        "attempt-macos-park-supersede",
      );
      try {
        if (checkValidControl) {
          attemptRecordUnreadable.remaining = 1_000;
          const controlDelivered = session.nextConsumerDelivery();
          const deliveriesBeforeControl = session.consumerDeliveries.length;
          await session.controller.getStatus();
          const controlDelivery = await controlDelivered;

          expect(attemptRecordUnreadable.remaining).toBeLessThan(1_000);
          expect(session.consumerDeliveries.length).toBeGreaterThan(
            deliveriesBeforeControl,
          );
          expect(session.publications).toHaveLength(
            session.consumerDeliveries.length,
          );
          expect(controlDelivery).toMatchObject({
            installedVersion: "1.7.0",
            activationPollGeneration: 1,
            localAttempt: {
              attemptId: session.target.attemptId,
              phase: "waiting-to-activate",
              activationInstallGeneration,
            },
          });
          expect(session.publications.at(-1)).toMatchObject({
            installedVersion: "1.7.0",
            activationPollGeneration: 1,
            localAttempt: {
              attemptId: session.target.attemptId,
              phase: "waiting-to-activate",
              activationInstallGeneration,
            },
          });
          expect(
            session.monitor.armedGenerationForStatus(controlDelivery),
          ).toBe(1);
        }

        attemptRecordUnreadable.remaining = 1_000;
        const changePublishAttempt = session.nextPublishAttempt();
        const deliveriesBeforeChange = session.consumerDeliveries.length;
        applyInstallChange();
        await vi.advanceTimersByTimeAsync(CHANGE_CHECK_MS);
        await changePublishAttempt;

        expect(attemptRecordUnreadable.remaining).toBeLessThan(1_000);
        expect(session.consumerDeliveries.length).toBeGreaterThan(
          deliveriesBeforeChange,
        );
        expect(session.publications).toHaveLength(
          session.consumerDeliveries.length,
        );
        expectRetainedAttemptUnbound(
          session.publications.at(-1),
          expectedVersion,
          session.target.attemptId,
        );
        const latestDelivery = session.consumerDeliveries.at(-1);
        expectRetainedAttemptUnbound(
          latestDelivery,
          expectedVersion,
          session.target.attemptId,
        );
        if (latestDelivery === undefined) {
          throw new Error("expected consumer delivery");
        }
        expect(
          session.monitor.armedGenerationForStatus(latestDelivery),
        ).toBeNull();

        const parkAfter = captureNextIdleParkPromise(session.controller);
        await vi.advanceTimersByTimeAsync(30_000);
        await expect(parkAfter.waitForRealPromise()).resolves.toEqual({
          kind: "wait",
        });
        expect(
          session.monitor.armedGenerationForStatus(session.initialDelivery),
        ).toBe(1);
      } finally {
        await session.cleanup();
      }
    },
  );

  it("drops retained park-latch deferral when wall clock rolls back earlier than latch under latch EIO", async () => {
    const latchedAtMs = Date.now();
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    await writeHostUpdateParkLatch(getHostFsLayout("production"), {
      stageFingerprint: encodeStageFingerprint("stage-1.8.0"),
      reason: "disabled",
      latchedAtMs,
    });

    const controller = newController("production");
    const latchPath = hostUpdateParkLatchPath(getHostFsLayout("production"));
    const {
      bridge,
      consumerDeliveries,
      publications,
      nextPublishAttempt,
      dispose,
    } = consumerHarness(controller, null);

    vi.useFakeTimers();
    vi.setSystemTime(latchedAtMs + 1_000);
    const initialAttempt = nextPublishAttempt();
    registerHostControllerStatusBroadcast(bridge);
    try {
      await vi.advanceTimersByTimeAsync(CHANGE_CHECK_MS);
      await initialAttempt;
      expect(consumerDeliveries).toHaveLength(1);
      expect(publications).toHaveLength(1);
      expect(consumerDeliveries[0]).toMatchObject({
        stagedVersion: "1.8.0",
        updateReady: true,
        updateDeferral: { code: SERVICE_REGISTRATION_DISABLED_CODE },
      });

      // Valid-clock control inside [latchedAtMs, expiresAtMs) under latch EIO.
      parkLatchReadEio.path = latchPath;
      parkLatchReadEio.remaining = 1_000;
      vi.setSystemTime(latchedAtMs + 60_000);
      const controlAttempt = nextPublishAttempt();
      const deliveriesBeforeControl = consumerDeliveries.length;
      await controller.getStatus();
      await controlAttempt;

      expect(parkLatchReadEio.remaining).toBeLessThan(1_000);
      expect(consumerDeliveries.length).toBeGreaterThan(
        deliveriesBeforeControl,
      );
      expect(publications).toHaveLength(consumerDeliveries.length);
      expect(consumerDeliveries.at(-1)).toMatchObject({
        stagedVersion: "1.8.0",
        updateReady: true,
        updateDeferral: { code: SERVICE_REGISTRATION_DISABLED_CODE },
      });

      // Earlier-than-latch clock rollback under latch EIO drops deferral.
      parkLatchReadEio.remaining = 1_000;
      const rollbackAttempt = nextPublishAttempt();
      const deliveriesBeforeRollback = consumerDeliveries.length;
      vi.setSystemTime(latchedAtMs - 60 * 60 * 1000);
      await vi.advanceTimersByTimeAsync(CHANGE_CHECK_MS);
      await rollbackAttempt;

      expect(parkLatchReadEio.remaining).toBeLessThan(1_000);
      expect(consumerDeliveries.length).toBeGreaterThan(
        deliveriesBeforeRollback,
      );
      expect(publications).toHaveLength(consumerDeliveries.length);
      expect(publications.at(-1)).toMatchObject({
        stagedVersion: "1.8.0",
        updateReady: true,
        updateDeferral: null,
      });
      expect(consumerDeliveries.at(-1)).toMatchObject({
        stagedVersion: "1.8.0",
        updateReady: true,
        updateDeferral: null,
      });
    } finally {
      parkLatchReadEio.path = null;
      parkLatchReadEio.remaining = 0;
      dispose();
      vi.useRealTimers();
    }
  });
});

// ---------------------------------------------------------------------------
// Yank/apply ordering edge: `applyStaged` awaits any in-flight-or-due
// eligibility reconcile for the staged version before re-reading
// `updateReady`, so a yanked stage is never applied post-refresh.
// ---------------------------------------------------------------------------
describe("yank/apply ordering", () => {
  it.each(["linux", "win32", "darwin"] as const)(
    "passes the selected stage version and fingerprint to the CLI apply command on %s",
    async (platform) => {
      const originalPlatform = Object.getOwnPropertyDescriptor(
        process,
        "platform",
      );
      Object.defineProperty(process, "platform", {
        configurable: true,
        value: platform,
      });
      try {
        const controller = newController("production");
        writeInstallRecord("production", {
          version: "1.7.0",
          runtimeVersion: "1.7.0",
        });
        writeStagedRecord("production", "1.8.0", "1.8.0");
        vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
          availableSnapshotFixture("1.8.0", ["1.8.0"]),
        );
        vi.mocked(streamBundledTraycerCliJson).mockImplementation(
          async (opts) => {
            if (opts.args.includes("download")) return { data: {} };
            return {
              data: {
                outcome: "applied",
                record: { version: "1.8.0", runtimeVersion: "1.8.0" },
                runningActivated: true,
                installGeneration: null,
              },
            };
          },
        );
        vi.mocked(waitForHostReady).mockResolvedValue({
          ready: true,
          version: "1.8.0",
          pid: 1,
          startedAt: "2026-01-01T00:00:00.000Z",
          reason: "ready",
        });

        expect((await controller.applyStaged("manual", false)).kind).toBe("ok");
        expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
          expect.objectContaining({
            args: expect.arrayContaining([
              "host",
              "apply",
              "--expected-stage-fingerprint",
              "stage-1.8.0",
              "--desktop-staged-target",
              "1.8.0",
            ]),
          }),
        );
      } finally {
        if (originalPlatform !== undefined) {
          Object.defineProperty(process, "platform", originalPlatform);
        }
      }
    },
  );

  it("migrates a legacy unpinned stage through automatic redownload, then applies its fresh fingerprint", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    const layout = getHostFsLayout("production");
    mkdirSync(layout.stagedDir, { recursive: true });
    writeFileSync(
      layout.stagedRecordFile,
      JSON.stringify({
        stageId: null,
        version: "1.8.0",
        runtimeVersion: "1.8.0",
      }),
    );
    let downloadCalls = 0;
    let applyCalls = 0;
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) {
        downloadCalls += 1;
        writeStagedRecord("production", "1.8.0", "1.8.0");
        return { data: {} };
      }
      if (opts.args.includes("apply")) {
        applyCalls += 1;
        expect(opts.args).toEqual(
          expect.arrayContaining([
            "--expected-stage-fingerprint",
            "stage-1.8.0",
          ]),
        );
        return {
          data: {
            outcome: "applied",
            record: { version: "1.8.0", runtimeVersion: "1.8.0" },
            runningActivated: true,
            installGeneration: null,
          },
        };
      }
      return { data: {} };
    });
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.8.0",
      pid: 1,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });

    await expect(
      controller.applyStaged("manual", false),
    ).resolves.toMatchObject({
      kind: "ok",
      value: { appliedVersion: "1.8.0", runningActivated: true, applied: true },
    });
    expect(downloadCalls).toBe(1);
    expect(applyCalls).toBe(1);
  });

  it("rechecks launch permission after a stage fingerprint mismatch", async () => {
    let allowed = true;
    const controller = newControllerWithLifecycle(
      fakeHostLifecycle(),
      async () => true,
      async () => allowed,
    );
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    const layout = getHostFsLayout("production");
    let applyCalls = 0;
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("apply")) {
        applyCalls++;
        writeFileSync(
          layout.stagedRecordFile,
          JSON.stringify({
            stageId: "stage-replaced",
            version: "1.8.0",
            runtimeVersion: "1.8.0",
          }),
        );
        allowed = false;
        return { data: { outcome: "stage-fingerprint-mismatch" } };
      }
      return { data: {} };
    });

    await expect(
      controller.applyStaged("launch", false),
    ).resolves.toMatchObject({
      kind: "ok",
      value: { applied: false, appliedVersion: "1.7.0" },
    });
    expect(applyCalls).toBe(1);
  });

  it("re-eligibility retries a stage-fingerprint mismatch once and never reports the first stage applied", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    const layout = getHostFsLayout("production");
    const applyFingerprints: string[] = [];
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) return { data: {} };
      if (opts.args.includes("apply")) {
        const fingerprintIndex = opts.args.indexOf(
          "--expected-stage-fingerprint",
        );
        const fingerprint = opts.args[fingerprintIndex + 1];
        if (fingerprint === undefined) throw new Error("missing fingerprint");
        applyFingerprints.push(fingerprint);
        if (applyFingerprints.length === 1) {
          writeFileSync(
            layout.stagedRecordFile,
            JSON.stringify({
              stageId: "stage-replaced",
              version: "1.8.0",
              runtimeVersion: "1.8.0",
            }),
          );
          return { data: { outcome: "stage-fingerprint-mismatch" } };
        }
        return {
          data: {
            outcome: "applied",
            record: { version: "1.8.0", runtimeVersion: "1.8.0" },
            runningActivated: true,
            installGeneration: null,
          },
        };
      }
      return { data: {} };
    });
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.8.0",
      pid: 1,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });

    expect((await controller.applyStaged("manual", false)).kind).toBe("ok");
    expect(applyFingerprints).toEqual(["stage-1.8.0", "stage-replaced"]);
  });

  it("caps re-eligibility at two apply attempts when every staged handoff is replaced", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    const layout = getHostFsLayout("production");
    const applyFingerprints: string[] = [];
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (!opts.args.includes("apply")) return { data: {} };
      const fingerprintIndex = opts.args.indexOf(
        "--expected-stage-fingerprint",
      );
      const fingerprint = opts.args[fingerprintIndex + 1];
      if (fingerprint === undefined) throw new Error("missing fingerprint");
      applyFingerprints.push(fingerprint);
      writeFileSync(
        layout.stagedRecordFile,
        JSON.stringify({
          stageId: `stage-replaced-${applyFingerprints.length}`,
          version: "1.8.0",
          runtimeVersion: "1.8.0",
        }),
      );
      return { data: { outcome: "stage-fingerprint-mismatch" } };
    });

    await expect(controller.applyStaged("manual", false)).resolves.toEqual({
      kind: "deferred",
      message:
        "The staged host changed while the update was being applied. Retry to apply the current stage.",
    });
    expect(applyFingerprints).toEqual(["stage-1.8.0", "stage-replaced-1"]);
  });

  it("F6: activateInstalled re-eligibility retries a stage-fingerprint mismatch exactly once", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    const layout = getHostFsLayout("production");
    const applyFingerprints: string[] = [];
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (!opts.args.includes("apply")) return { data: {} };
      const fingerprintIndex = opts.args.indexOf(
        "--expected-stage-fingerprint",
      );
      const fingerprint = opts.args[fingerprintIndex + 1];
      if (fingerprint === undefined) throw new Error("missing fingerprint");
      applyFingerprints.push(fingerprint);
      if (applyFingerprints.length === 1) {
        writeFileSync(
          layout.stagedRecordFile,
          JSON.stringify({
            stageId: "stage-replaced",
            version: "1.8.0",
            runtimeVersion: "1.8.0",
          }),
        );
        return { data: { outcome: "stage-fingerprint-mismatch" } };
      }
      return {
        data: {
          outcome: "applied",
          record: { version: "1.8.0", runtimeVersion: "1.8.0" },
          runningActivated: true,
          installGeneration: null,
        },
      };
    });
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.8.0",
      pid: 1,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });

    expect((await controller.activateInstalled(false, true)).kind).toBe("ok");
    expect(applyFingerprints).toEqual(["stage-1.8.0", "stage-replaced"]);
  });

  // Launch reconcile relies on the controller's promoteReadyStage: false
  // to prevent a ready update from overriding a version hold.
  it("promoteReadyStage: false activates the installed bytes and never shells `host apply`, even with a ready newer stage", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    const streamedArgs: (readonly string[])[] = [];
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      streamedArgs.push(opts.args);
      if (opts.args.includes("restart")) {
        return { data: { activated: true } };
      }
      return { data: {} };
    });
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.7.0",
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });

    const outcome = await controller.activateInstalled(false, false);

    expect(outcome.kind).toBe("ok");
    expect(streamedArgs).not.toContainEqual(expect.arrayContaining(["apply"]));
    expect(streamedArgs).toContainEqual(
      expect.arrayContaining(["restart", "--if-idle"]),
    );
  });

  it("uses the prerelease registry view when the stage is an RC", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0-rc.1", "1.8.0-rc.1");
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0-rc.1", ["1.8.0-rc.1"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({ data: {} });

    await controller.stageLatest();

    expect(runBundledTraycerCliJson).toHaveBeenCalledWith([
      "host",
      "available",
      "--json",
      "--include-pre-releases",
    ]);
  });

  it("resolve-then-pins the newest RC when release-candidate updates are opted in", async () => {
    vi.mocked(prereleaseUpdatesEnabled).mockReturnValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.8.0",
      runtimeVersion: "1.8.0",
    });
    // Stable `latest` stays 1.8.0 (== installed, so `--automatic` sees "no
    // update"); an RC 1.9.0-rc.1 is newer and must be pinned exactly.
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0", "1.9.0-rc.1"]),
    );
    const downloads: string[] = [];
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) downloads.push(opts.args.join(" "));
      return { data: {} };
    });

    await controller.stageLatest();

    // Opt-in widens the probe to pre-releases even with no RC already staged.
    expect(runBundledTraycerCliJson).toHaveBeenCalledWith([
      "host",
      "available",
      "--json",
      "--include-pre-releases",
    ]);
    // The exact RC is pinned - never `--automatic`, which follows the stable
    // `latest` pointer that RC releases never move.
    expect(downloads).toEqual(["host download 1.9.0-rc.1"]);
  });

  it("never stages an RC at or below the installed host (downgrade guard)", async () => {
    vi.mocked(prereleaseUpdatesEnabled).mockReturnValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "2.0.0",
      runtimeVersion: "2.0.0",
    });
    // The newest available RC (1.9.0-rc.1) is OLDER than the installed 2.0.0.
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0", "1.9.0-rc.1"]),
    );
    const downloads: string[] = [];
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) downloads.push(opts.args.join(" "));
      return { data: {} };
    });

    await controller.stageLatest();

    expect(downloads).toEqual([]);
  });
  it("keeps revalidating a staged non-canonical prerelease after an opt-out", async () => {
    // The listing question is "would this row be hidden by the default view",
    // which covers every prerelease shape - NOT "is this a canonical RC",
    // which is the narrower question implicit following asks. Narrowing this
    // one would drop the staged row from the listing, read it as yanked, and
    // purge a verified artifact.
    vi.mocked(prereleaseUpdatesEnabled).mockReturnValue(false);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0-beta.1", "1.8.0-beta.1");
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.7.0", ["1.7.0", "1.8.0-beta.1"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({ data: {} });

    await controller.stageLatest();

    expect(runBundledTraycerCliJson).toHaveBeenCalledWith([
      "host",
      "available",
      "--json",
      "--include-pre-releases",
    ]);
  });

  it("follows its own RC line with no saved preference", async () => {
    // Implicit following: derived from the installed version, nothing
    // persisted. The listing has to be widened for the line's own RCs to be
    // visible at all, and `2.1.0-rc.1` - newer, but another line - is not a
    // candidate at any distance.
    vi.mocked(prereleaseUpdatesEnabled).mockReturnValue(false);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "2.0.0-rc.1",
      runtimeVersion: "2.0.0-rc.1",
    });
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.9.0", ["1.9.0", "2.0.0-rc.2", "2.1.0-rc.1"]),
    );
    const downloads: string[] = [];
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) downloads.push(opts.args.join(" "));
      return { data: {} };
    });

    await controller.stageLatest();

    expect(runBundledTraycerCliJson).toHaveBeenCalledWith([
      "host",
      "available",
      "--json",
      "--include-pre-releases",
    ]);
    expect(downloads).toEqual(["host download 2.0.0-rc.2"]);
  });

  it("pins the matching stable even while the registry `latest` still lags", async () => {
    // The case `--automatic` cannot reach: `2.0.0` is published but `latest`
    // still points at `1.9.0`, which is a DOWNGRADE for a 2.0.0-line RC.
    // Resolve-then-pin is what makes the line's stable reachable, and taking it
    // is also what ends implicit participation.
    vi.mocked(prereleaseUpdatesEnabled).mockReturnValue(false);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "2.0.0-rc.1",
      runtimeVersion: "2.0.0-rc.1",
    });
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.9.0", ["1.9.0", "2.0.0-rc.2", "2.0.0"]),
    );
    const downloads: string[] = [];
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) downloads.push(opts.args.join(" "));
      return { data: {} };
    });

    await controller.stageLatest();

    expect(downloads).toEqual(["host download 2.0.0"]);
  });

  it("leaves an unpinned legacy stage alone while following, without attempting a purge", async () => {
    // A legacy (fingerprint-less) stage with nothing a follower may take: no
    // newer stable on any line, and only another line's RC. The repair must not
    // run `--automatic` (that would stage whatever `latest` names), and the
    // reconcile must stop there rather than fall into the purge branch - which
    // needs a fingerprint this stage has never had, and would warn about
    // "registry invalidation" that did not happen, on every pass.
    vi.mocked(prereleaseUpdatesEnabled).mockReturnValue(false);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "2.0.0-rc.1",
      runtimeVersion: "2.0.0-rc.1",
    });
    const layout = getHostFsLayout("production");
    mkdirSync(layout.stagedDir, { recursive: true });
    writeFileSync(
      layout.stagedRecordFile,
      JSON.stringify({
        stageId: null,
        version: "2.0.0-rc.1",
        runtimeVersion: "2.0.0-rc.1",
      }),
    );
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.9.0", ["1.9.0", "2.0.0-rc.1", "2.1.0-rc.1"]),
    );
    const cliCommands: string[] = [];
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      cliCommands.push(opts.args.join(" "));
      return { data: {} };
    });

    await controller.stageLatest();

    // No download, no purge-stage - the bytes are left exactly as they were.
    expect(cliCommands).toEqual([]);
    expect(
      vi
        .mocked(runBundledTraycerCliJson)
        .mock.calls.filter((call) => call[0].includes("purge-stage")),
    ).toHaveLength(0);
    expect(readFileSync(layout.stagedRecordFile, "utf8")).toContain(
      "2.0.0-rc.1",
    );
    expect((await controller.getStatus()).updateReady).toBe(false);
  });

  it("still repairs an unpinned legacy stage when a newer stable exists", async () => {
    // The control: the same legacy state, but the line has published its
    // stable while `latest` still lags. The repair runs, pinned to that exact
    // version rather than to `--automatic`.
    vi.mocked(prereleaseUpdatesEnabled).mockReturnValue(false);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "2.0.0-rc.1",
      runtimeVersion: "2.0.0-rc.1",
    });
    const layout = getHostFsLayout("production");
    mkdirSync(layout.stagedDir, { recursive: true });
    writeFileSync(
      layout.stagedRecordFile,
      JSON.stringify({
        stageId: null,
        version: "2.0.0-rc.1",
        runtimeVersion: "2.0.0-rc.1",
      }),
    );
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.9.0", ["1.9.0", "2.0.0-rc.1", "2.0.0"]),
    );
    const downloads: string[] = [];
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) {
        downloads.push(opts.args.join(" "));
        writeStagedRecord("production", "2.0.0", "2.0.0");
      }
      return { data: {} };
    });

    await controller.stageLatest();

    expect(downloads).toEqual(["host download 2.0.0"]);
  });
  it("drives updateReady from the verified stage alone, with no second registry probe", async () => {
    // The landing banner reads `HostControllerStatus.updateReady` and nothing
    // else - no React-side release lookup. Proving that here means: one
    // `host available` call for the whole reconcile, and a canonical status
    // that reports the pinned stage as ready straight afterwards.
    vi.mocked(prereleaseUpdatesEnabled).mockReturnValue(false);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "2.0.0-rc.1",
      runtimeVersion: "2.0.0-rc.1",
    });
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.9.0", ["1.9.0", "2.0.0-rc.2", "2.0.0"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) {
        writeStagedRecord("production", "2.0.0", "2.0.0");
      }
      return { data: {} };
    });

    await controller.stageLatest();
    const status = await controller.getStatus();

    expect(status).toMatchObject({
      installedVersion: "2.0.0-rc.1",
      stagedVersion: "2.0.0",
      updateReady: true,
    });
    // `latestVersion` keeps reporting the manifest pointer verbatim - this
    // flow pins around a lagging `latest`, it never redefines it.
    expect(status.latestVersion).toBe("1.9.0");
    expect(
      vi
        .mocked(runBundledTraycerCliJson)
        .mock.calls.filter((call) => call[0].includes("available")),
    ).toHaveLength(1);
  });

  it("purges only the yanked stage fingerprint on the download lane, never a replacement promoted during the registry probe", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    const layout = getHostFsLayout("production");
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("available")) {
        return availableSnapshotFixture("1.7.0", ["1.7.0"]);
      }
      if (args.includes("purge-stage")) {
        writeStagedRecord("production", "1.9.0", "1.9.0");
        return {
          outcome: "stage-fingerprint-mismatch",
          purged: false,
        };
      }
      return {};
    });

    await controller.stageLatest();

    expect(runBundledTraycerCliJson).toHaveBeenCalledWith([
      "host",
      "purge-stage",
      "--expected-stage-fingerprint",
      "stage-1.8.0",
    ]);
    expect(
      JSON.parse(readFileSync(layout.stagedRecordFile, "utf8")),
    ).toMatchObject({
      version: "1.9.0",
      stageId: "stage-1.9.0",
    });
  });

  it("tries the newer pinned candidate when purging a yanked stage yields to a waiting-for-work park", async () => {
    vi.mocked(prereleaseUpdatesEnabled).mockReturnValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    const downloadArgs: string[][] = [];
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("available")) {
        return availableSnapshotFixture("1.7.0", ["1.7.0", "1.9.0-rc.1"]);
      }
      if (args.includes("purge-stage")) {
        throw Object.assign(
          new TraycerCliError(
            "E_HOST_UPDATE_ATTEMPT_ACTIVE",
            "automatic waiting update is being replaced",
          ),
          { details: { phase: "waiting-for-work" } },
        );
      }
      return {};
    });
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      downloadArgs.push([...opts.args]);
      writeStagedRecord("production", "1.9.0-rc.1", "1.9.0-rc.1");
      return { data: {} };
    });

    await controller.stageLatest();

    expect(downloadArgs).toEqual([["host", "download", "1.9.0-rc.1"]]);
    expect(
      readFileSync(getHostFsLayout("production").stagedRecordFile, "utf8"),
    ).toContain("1.9.0-rc.1");
  });

  it("applyStaged awaits the download lane before AND after reconciling eligibility (ordering edge)", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", null);

    const order: string[] = [];
    const downloadGate = deferred<unknown>();
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("available")) {
        order.push("available-probe");
        return availableSnapshotFixture("1.8.0", ["1.8.0"]);
      }
      return {};
    });
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) {
        order.push("download-start");
        await downloadGate.promise;
        order.push("download-settled");
        return { data: {} };
      }
      if (opts.args.includes("apply")) {
        order.push("apply");
        return {
          data: {
            outcome: "applied",
            record: { version: "1.8.0" },
            runningActivated: true,
            installGeneration: null,
          },
        };
      }
      return { data: {} };
    });

    // Kick a background download lane (mirrors a registry-refresh tick that
    // found `staged.json` already present, the yank-heal reconcile arm).
    const stagePromise = controller.stageLatest();
    await flushMicrotasks();

    const applyPromise = controller.applyStaged("manual", false);
    await flushMicrotasks();
    // The apply must not have reached the CLI yet - it's awaiting the
    // in-flight download/reconcile first.
    expect(order).not.toContain("apply");

    downloadGate.resolve(undefined);
    await stagePromise;
    await applyPromise;

    expect(order.indexOf("download-start")).toBeLessThan(
      order.indexOf("apply"),
    );
    expect(order.indexOf("download-settled")).toBeLessThan(
      order.indexOf("apply"),
    );
  });

  it("P2/V8/V9: apply joins an in-flight yank reconcile, uses automatic staging, and re-reads the stage before consuming it", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    const layout = getHostFsLayout("production");
    const reconcileGate = deferred<void>();
    let applyCalls = 0;
    let availableCalls = 0;
    let firstReconcileReleased = false;
    let downloadCalls = 0;

    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("available")) {
        availableCalls += 1;
        if (availableCalls === 1) {
          await reconcileGate.promise;
          firstReconcileReleased = true;
        }
        return availableSnapshotFixture("1.7.0", ["1.7.0"]);
      }
      if (args.includes("purge-stage")) {
        rmSync(layout.stagedDir, { recursive: true, force: true });
        return { outcome: "purged", purged: true };
      }
      return {};
    });
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) {
        downloadCalls += 1;
        if (firstReconcileReleased) {
          rmSync(layout.stagedRecordFile, { force: true });
        }
        return { data: {} };
      }
      if (opts.args.includes("apply")) {
        applyCalls += 1;
        return {
          data: {
            outcome: "applied",
            record: { version: "1.8.0" },
            runningActivated: true,
            installGeneration: null,
          },
        };
      }
      return { data: {} };
    });

    const inFlightReconcile = controller.stageLatest();
    await vi.waitFor(() => {
      expect(availableCalls).toBe(1);
    });
    const apply = controller.applyStaged("manual", false);
    // The yanked stage is still present while the asynchronous eligibility
    // probe is blocked. Apply must not consume that stale snapshot.
    expect(applyCalls).toBe(0);
    reconcileGate.resolve(undefined);
    const outcome = await apply;
    await inFlightReconcile;

    expect(outcome.kind).toBe("ok");
    expect(applyCalls).toBe(0);
    expect(downloadCalls).toBe(0);
  });

  it("a queued launch apply drops permission before dispatch behind a restart", async () => {
    let allowed = true;
    let permissionChecks = 0;
    const controller = newControllerWithLifecycle(
      fakeHostLifecycle(),
      async () => true,
      async () => {
        permissionChecks++;
        return allowed;
      },
    );
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    const restartGate = deferred<void>();
    const preflightDone = deferred<void>();
    const preflightReturn = deferred<void>();
    let applyCalls = 0;
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("restart")) {
        await restartGate.promise;
        return { data: { activated: true } };
      }
      if (opts.args.includes("apply")) applyCalls++;
      return { data: {} };
    });

    const runPreflight = controller.stageLatest.bind(controller);
    vi.spyOn(controller, "stageLatest").mockImplementation(async () => {
      await runPreflight();
      preflightDone.resolve(undefined);
      await preflightReturn.promise;
    });
    const launchApply = controller.applyStaged("launch", false);
    await preflightDone.promise;
    const restart = controller.respawn({ kind: "background" }, "force");
    await vi.waitFor(() =>
      expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
        expect.objectContaining({
          args: expect.arrayContaining(["restart", "--force"]),
        }),
      ),
    );
    preflightReturn.resolve(undefined);
    await vi.waitFor(() =>
      expect(controller["inFlightMutations"].has("apply:launch:false")).toBe(
        true,
      ),
    );
    expect(permissionChecks).toBe(0);
    await duringHostPolicyWrite("local-host", async () => {
      allowed = false;
    });
    restartGate.resolve(undefined);
    await Promise.all([restart, launchApply]);
    expect(permissionChecks).toBe(1);
    expect(applyCalls).toBe(0);
  });

  it("F1: a queued apply rechecks staged eligibility under its own mutation without starting a second download", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    const layout = getHostFsLayout("production");
    const restartGate = deferred<void>();
    let availableCalls = 0;
    let downloadCalls = 0;
    let applyCalls = 0;

    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("purge-stage")) {
        rmSync(layout.stagedDir, { recursive: true, force: true });
        return { outcome: "purged", purged: true };
      }
      if (!args.includes("available")) return {};
      availableCalls += 1;
      return availableSnapshotFixture(
        availableCalls === 1 ? "1.8.0" : "1.7.0",
        availableCalls === 1 ? ["1.8.0"] : ["1.7.0"],
      );
    });
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("restart")) {
        await restartGate.promise;
        return { data: { activated: true } };
      }
      if (opts.args.includes("download")) {
        downloadCalls += 1;
        return { data: {} };
      }
      if (opts.args.includes("apply")) {
        applyCalls += 1;
        return {
          data: {
            outcome: "applied",
            record: { version: "1.8.0", runtimeVersion: "1.8.0" },
            runningActivated: true,
            installGeneration: null,
          },
        };
      }
      return { data: {} };
    });

    const restart = controller.respawn({ kind: "background" }, "force");
    await vi.waitFor(() => {
      // `--force` distinguishes respawn (the explicit force path - the
      // Settings Force-restart offer, tray restart) from the cooperative
      // `["host", "restart", "--lifecycle-origin", "desktop"]` that `activateInstalledCliOwned`/`recoverIfDown`
      // send: respawn must skip the shutdown claim the busy host would deny.
      expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
        expect.objectContaining({
          args: [
            "host",
            "restart",
            "--force",
            "--defer-if-parked",
            "--lifecycle-origin",
            "desktop",
          ],
        }),
      );
    });
    const pendingReconcile = controller.stageLatest();
    const apply = controller.applyStaged("manual", false);

    restartGate.resolve(undefined);
    await Promise.all([restart, pendingReconcile, apply]);

    expect(availableCalls).toBe(1);
    // Eligibility is owned by the download lane; apply receives only the
    // fingerprint and never performs an in-lane registry read.
    expect(downloadCalls).toBe(1);
    expect(applyCalls).toBe(1);
  });

  // Fixup B13: `activateInstalled`'s "a ready update supersedes activation
  // debt" branch must re-derive `updateReady` AFTER its preflight reconcile
  // settles, not decide it from the pre-reconcile disk state. Simulates the
  // yank-heal arm discovering the staged version was pulled from the
  // registry (`host download --automatic` discards `staged.json`) - the
  // pre-existing activation debt (installed but null-runtime) must still
  // get its own real activation cycle, never an `applied`/`activated:true`
  // outcome papered over the discarded stage.
  it("activateInstalled re-derives updateReady after the reconcile yanks the staged version - falls through to activation, never apply", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: null,
    });
    writeStagedRecord("production", "1.8.0", null);
    const layout = getHostFsLayout("production");
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });

    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("available")) {
        return availableSnapshotFixture("1.7.0", ["1.7.0"]);
      }
      if (args.includes("purge-stage")) {
        rmSync(layout.stagedDir, { recursive: true, force: true });
        return { outcome: "purged", purged: true };
      }
      return { outcome: "stamped" };
    });
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) {
        // The yank-heal reconcile discovers the staged version was pulled
        // from the registry and discards the stage - mirrors what the real
        // CLI does on disk (out of scope here to drive for real).
        rmSync(layout.stagedRecordFile, { force: true });
        return { data: {} };
      }
      if (opts.args.includes("apply")) {
        throw new Error("must not apply a yanked stage");
      }
      if (opts.args.includes("restart")) {
        return { data: { activated: true } };
      }
      return { data: {} };
    });

    const outcome = await controller.activateInstalled(false, true);

    expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.arrayContaining(["restart", "--if-idle"]),
      }),
    );
    expect(streamBundledTraycerCliJson).not.toHaveBeenCalledWith(
      expect.objectContaining({ args: expect.arrayContaining(["apply"]) }),
    );
  });
});

describe("idle activation Defer handoff", () => {
  it("passes the exact process observed for automatic activation and leaves the park on refusal", async () => {
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: null,
    });
    const target = {
      kind: "host",
      attemptId: "activation-origin",
      generation: 4,
      sequence: 9,
      installGeneration: activationInstallGeneration,
    } as const;
    writeActivationPark(target);
    const pid = 30_415;
    const startIdentity = "linux:boot-a 4242";
    writePidMetadata("production", {
      pid,
      version: "1.6.0",
      processStartIdentity: startIdentity,
    });
    const priorLiveness = __setAsyncProcessLivenessReaderForTest((observed) =>
      observed === pid ? Promise.resolve("alive") : priorLiveness(observed),
    );
    const priorIdentity = __setAsyncProcessStartIdentityReaderForTest(
      (observed) =>
        observed === pid
          ? Promise.resolve(startIdentity)
          : priorIdentity(observed),
    );
    const controller = newController("production");

    try {
      const park = await controller.readIdleActivationPark(target);
      expect(park).toEqual({
        kind: "parked",
        target,
        origin: { pid, startIdentity },
      });
      if (park.kind !== "parked" || park.origin === null) return;
      vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
        Object.assign(
          new TraycerCliError(
            "E_HOST_NOT_RUNNING",
            "The originating host changed.",
          ),
          { details: { reason: "refused-origin-changed" } },
        ),
      );
      await expect(
        controller.activateIdleHandoffWhenIdle(park.target, park.origin),
      ).resolves.toEqual({ kind: "ok", value: { activated: false } });
      expect(streamBundledTraycerCliJson).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          args: [
            "host",
            "update",
            "--intent",
            "activate",
            "--expect-attempt",
            target.attemptId,
            "--expect-generation",
            "4",
            "--expect-sequence",
            "9",
            "--release",
            "1.7.0",
            "--require-cooperative-stop",
            "--expect-origin-pid",
            String(pid),
            "--expect-origin-start-identity",
            startIdentity,
          ],
        }),
      );
      expect(await controller.readIdleActivationPark(target)).toEqual(park);
    } finally {
      __setAsyncProcessLivenessReaderForTest(priorLiveness);
      __setAsyncProcessStartIdentityReaderForTest(priorIdentity);
    }
  });

  it.each(["published", "unavailable"] as const)(
    "checks the new host snapshot after a known-runtime idle restart (%s)",
    async (publication) => {
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      const target = {
        kind: "host" as const,
        attemptId: "activation-origin",
        generation: 4,
        sequence: 9,
        installGeneration: activationInstallGeneration,
      };
      writeActivationPark(target);
      const origin = { pid: process.pid, startIdentity: "linux:boot-a 4242" };
      const lifecycle = fakeHostLifecycle();
      const entered = Promise.withResolvers<void>();
      const reload = Promise.withResolvers<unknown>();
      vi.mocked(lifecycle.reloadSnapshotFromDisk).mockImplementation(
        async () => {
          entered.resolve();
          return reload.promise;
        },
      );
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: { serviceLifecycle: { postSwapAction: "restart" } },
      });
      const controller = newControllerWithLifecycle(
        lifecycle,
        async () => true,
        undefined,
      );
      const activation = controller.activateIdleHandoffWhenIdle(target, origin);
      await expect(
        Promise.race([entered.promise, activation]),
      ).resolves.toBeUndefined();
      expect(lifecycle.ensureWatcherInstalled).toHaveBeenCalled();
      reload.resolve(publication === "published" ? { hostId: "host-1" } : null);
      const outcome = await activation;
      if (publication === "published") {
        expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
        expect(lifecycle.reloadSnapshotFromDisk).toHaveBeenCalledOnce();
      } else {
        expect(outcome).toMatchObject({ kind: "installed-not-converged" });
      }
      expect(waitForHostReady).not.toHaveBeenCalled();
      expect(runBundledTraycerCliJson).not.toHaveBeenCalledWith(
        expect.arrayContaining(["host", "stamp-runtime"]),
      );
    },
  );

  it("defers the Desktop click when the private CLI handoff sees removal and passes its sentinel path", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: null,
    });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValueOnce({
      data: { outcome: "removed-by-user" },
    });
    const controller = newController("production");

    await expect(controller.armIdleActivation()).resolves.toEqual({
      kind: "deferred",
      message: HOST_REMOVED_BY_USER_MESSAGE,
    });

    expect(streamBundledTraycerCliJson).toHaveBeenCalledTimes(1);
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: [
          "host",
          "activation-handoff",
          "--target-version",
          "1.7.0",
          "--expected-install-generation",
          activationInstallGeneration,
        ],
        env: {
          TRAYCER_DESKTOP_HOST_REMOVAL_STATE_PATH: hostRemovalStatePath(),
        },
      }),
    );
  });

  it("falls back to the app monitor when the bundled CLI does not know the handoff command", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    const installed = {
      installId: "install-1",
      version: "1.7.0",
      runtimeVersion: null,
      installedAt: "2026-01-01T00:00:00.000Z",
      archiveSha256: "a".repeat(64),
    };
    writeInstallRecord("production", { version: installed.version });
    const unknownCommand = Object.assign(
      new TraycerCliError("unused", "unknown command"),
      { details: { commanderCode: "commander.unknownCommand" } },
    );
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      unknownCommand,
    );

    await expect(controller.armIdleActivation()).resolves.toBeNull();

    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: [
          "host",
          "activation-handoff",
          "--target-version",
          "1.7.0",
          "--expected-install-generation",
          encodeInstallGeneration(installed),
        ],
      }),
    );
  });

  it("withdraws only this computer's automatic apply and leaves manual requests alone", async () => {
    const controller = newController("production");
    const position = { attemptId: "waiting-1", generation: 2, sequence: 3 };
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    writeActivationPark({ ...position, waitingApply: "manual" });
    await controller.withdrawAutomaticApply("host-1");
    writeActivationPark({ ...position, waitingApply: "automatic" });
    await controller.withdrawAutomaticApply("elsewhere");
    expect(runBundledTraycerCliJson).not.toHaveBeenCalled();
    vi.mocked(runBundledTraycerCliJson).mockResolvedValueOnce({
      outcome: "cancelled",
    });
    await controller.withdrawAutomaticApply("host-1");
    expect(runBundledTraycerCliJson).toHaveBeenCalledExactlyOnceWith([
      "host",
      "activation-defer",
      "--attempt",
      position.attemptId,
      "--generation",
      "2",
      "--sequence",
      "3",
      "--expected-install-generation",
      activationInstallGeneration,
      "--automatic-apply",
    ]);
  });

  it("binds the CLI cancellation to the exact host park snapshot and reports a moved claim as not cancelled", async () => {
    const controller = newController("production");
    const target = {
      kind: "host",
      attemptId: "activation-attempt-7",
      generation: 4,
      sequence: 9,
      installGeneration: "install-generation-7",
    } as const;
    vi.mocked(runBundledTraycerCliJson).mockResolvedValueOnce({
      outcome: "moved",
    });

    await expect(controller.deferIdleActivation(target)).resolves.toBe(false);

    expect(runBundledTraycerCliJson).toHaveBeenCalledWith([
      "host",
      "activation-defer",
      "--attempt",
      "activation-attempt-7",
      "--generation",
      "4",
      "--sequence",
      "9",
      "--expected-install-generation",
      "install-generation-7",
    ]);
  });
});

describe("idle activation monitor attempt-record absence gap", () => {
  const target = {
    kind: "host",
    attemptId: "activation-gap-attempt",
    generation: 4,
    sequence: 9,
    installGeneration: activationInstallGeneration,
  } as const;

  function createMonitor(controller: HostController) {
    return createPendingActivationIdleMonitor({
      hostController: controller,
      probeHostBusy: async () => "busy",
      intervalMs: 60_000,
    });
  }

  // Windows has no open gap: without O_NOFOLLOW the reader looks first and
  // answers absent before it opens.
  it.skipIf(process.platform === "win32")(
    "keeps the bound retry armed when the parked record lands after ENOENT",
    async () => {
      writeInstallRecord("production", { version: "1.7.0" });
      const controller = newController("production");
      const monitor = createMonitor(controller);
      const recordPath = updateAttemptRecordPath(
        getHostFsLayout("production").rootDir,
      );
      attemptOpenGap.path = recordPath;
      attemptOpenGap.step = () =>
        writeActivationPark({
          attemptId: target.attemptId,
          generation: target.generation,
          sequence: target.sequence,
        });

      try {
        const outcome = await monitor.armExisting(target);

        expect(attemptOpenGap.path).toBeNull();
        expect(outcome).toBe(IDLE_ACTIVATION_ARMED);
      } finally {
        monitor.dispose();
      }
    },
  );

  it("ends the bound retry when the attempt record is absent at both looks", async () => {
    const controller = newController("production");
    const monitor = createMonitor(controller);
    monitor.armBound(target);

    try {
      await expect(monitor.armExisting(target)).resolves.toEqual({
        kind: "ok",
        value: { activated: false },
      });
      expect(
        monitor.armedGenerationForStatus(await controller.getStatus()),
      ).toBeNull();
    } finally {
      monitor.dispose();
    }
  });
});

// ---------------------------------------------------------------------------
// Platform matrix: packaged-macOS (SMAppService/login-item) vs CLI-owned.
// ---------------------------------------------------------------------------
describe("platform matrix", () => {
  it("installVersion on a CLI-owned platform passes --if-idle unless force", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { version: "1.8.0", installGeneration: null },
    });

    await controller.installVersion("1.8.0", false);
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: [
          "host",
          "install",
          "--release",
          "1.8.0",
          "--if-idle",
          "--lifecycle-origin",
          "desktop",
        ],
      }),
    );

    await controller.installVersion("1.8.0", true);
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: [
          "host",
          "install",
          "--release",
          "1.8.0",
          "--lifecycle-origin",
          "desktop",
        ],
      }),
    );
  });

  it("applyStaged on packaged macOS records the update complete once its own restart brought the host up", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("apply")) {
        expect(opts.args).toEqual([
          "host",
          "apply",
          "--no-service",
          "--expected-stage-fingerprint",
          "stage-1.8.0",
          "--desktop-staged-target",
          "1.8.0",
          "--lifecycle-origin",
          "desktop",
        ]);
        writeInstallRecord("production", {
          version: "1.8.0",
          runtimeVersion: "1.8.0",
        });
        return {
          data: {
            outcome: "applied",
            record: { version: "1.8.0", runtimeVersion: "1.8.0" },
            runningActivated: false,
            installGeneration: null,
          },
        };
      }
      return { data: {} };
    });
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.8.0",
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });

    const outcome = await controller.applyStaged("manual", false);

    expect(outcome.kind).toBe("ok");
    expect(
      await readHostUpdateLastAttempt(getHostFsLayout("production").rootDir),
    ).toMatchObject({
      command: "host apply",
      initiator: "desktop",
      outcome: "complete",
      targetVersion: "1.8.0",
    });
  });

  type ApplyHandoff =
    | {
        readonly desktopActivationHandoff: "armed";
        readonly desktopActivationTarget?: BoundIdleTarget;
      }
    | {
        readonly desktopActivationHandoff: "activated";
        readonly desktopActivationPreviousPid?: number;
      }
    | { readonly desktopActivationHandoff: "not-activated" | "start-installed" }
    | { readonly desktopActivationHandoff: "unsupported" }
    | {
        readonly desktopActivationHandoff: "failed";
        readonly desktopActivationHandoffError: string;
        readonly desktopActivationHandoffCode?: string;
        readonly desktopActivationHandoffDetails?: { readonly phase: string };
      };

  const appliedMacInstall = {
    installId: "mac-update",
    version: "1.8.0",
    installedAt: "2026-02-01T00:00:00.000Z",
    archiveSha256: "b".repeat(64),
  };

  function stagePackagedMacApply(
    trigger: "launch" | "manual",
    handoff: ApplyHandoff,
    runtimeVersion: string | null,
  ): void {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    writeStagedRecord("production", "1.8.0", runtimeVersion);
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (!opts.args.includes("apply")) return { data: {} };
      expect(opts.args.includes("--respect-hold")).toBe(trigger === "launch");
      expect(opts.env).toEqual({
        TRAYCER_DESKTOP_HOST_REMOVAL_STATE_PATH: hostRemovalStatePath(),
      });
      expect(opts.args).toEqual(
        expect.arrayContaining([
          "--no-service",
          "--expected-stage-fingerprint",
          "stage-1.8.0",
          "--desktop-staged-target",
          "1.8.0",
        ]),
      );
      writeInstallRecord("production", {
        ...appliedMacInstall,
        runtimeVersion,
      });
      if (handoff.desktopActivationHandoff === "activated") {
        writePidMetadata("production", {
          version: "1.8.0",
          pid: process.pid,
        });
      }
      return {
        data: {
          outcome: "applied",
          record: { version: "1.8.0", runtimeVersion },
          runningActivated: false,
          installGeneration: encodeInstallGeneration(appliedMacInstall),
          ...handoff,
        },
      };
    });
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.8.0",
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });
  }

  type RecordingLifecycle = HostControllerHostLifecycle & {
    readonly notifyRespawningCalls: number[];
  };

  function stagePackagedMacBytesOnlyApply(
    installGeneration: string | null,
    handoffResponse: () => Promise<StreamTraycerCliResult<unknown>>,
  ): {
    readonly controller: HostController;
    readonly lifecycle: RecordingLifecycle;
  } {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args[1] === "activation-handoff") return handoffResponse();
      if (opts.args[1] !== "apply") return { data: {} };
      writeInstallRecord("production", {
        version: "1.8.0",
        runtimeVersion: "1.8.0",
      });
      return {
        data: {
          outcome: "applied",
          record: { version: "1.8.0", runtimeVersion: "1.8.0" },
          runningActivated: false,
          installGeneration,
        },
      };
    });
    const lifecycle = fakeHostLifecycle();
    return {
      controller: newControllerWithLifecycle(
        lifecycle,
        async () => true,
        undefined,
      ),
      lifecycle,
    };
  }

  function expectNoNativeActivation(lifecycle: RecordingLifecycle): void {
    expect(registerHostLoginItem).not.toHaveBeenCalled();
    expect(unregisterHostLoginItemGuarded).not.toHaveBeenCalled();
    expect(waitForHostReady).not.toHaveBeenCalled();
    expect(lifecycle.notifyRespawningCalls).toEqual([]);
  }

  it.each([
    { apply: "applied", handoffOutcome: "unsupported" },
    { apply: "applied", handoffOutcome: "activated" },
    { apply: "no-op", handoffOutcome: "unsupported" },
    { apply: "no-op", handoffOutcome: "activated" },
  ])(
    "uses the strict macOS handoff from 1.5.4 after apply returns $apply and the handoff returns $handoffOutcome",
    async ({ apply, handoffOutcome }) => {
      compatibilityFloor.useReleaseFloor = true;
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      writeInstallRecord("production", {
        version: "1.5.4",
        runtimeVersion: "1.5.4",
      });
      writePidMetadata("production", { version: "1.5.4", pid: process.pid });
      writeStagedRecord("production", "2.0.0", "2.0.0");
      vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
        availableSnapshotFixture("2.0.0", ["2.0.0"]),
      );
      const generation = encodeInstallGeneration({
        installId: "install-1",
        version: "2.0.0",
        installedAt: "2026-01-01T00:00:00.000Z",
        archiveSha256: "a".repeat(64),
      });
      const activate = vi.fn(() => {
        writePidMetadata("production", { version: "2.0.0", pid: process.pid });
        return { data: { outcome: "activated" } };
      });
      const handoff = vi.fn(() =>
        handoffOutcome === "activated"
          ? activate()
          : { data: { outcome: handoffOutcome } },
      );
      vi.mocked(streamBundledTraycerCliJson).mockImplementation(
        async (opts) => {
          if (opts.args[1] === "activation-handoff") return handoff();
          if (opts.args[1] !== "apply") return { data: {} };
          rmSync(getHostFsLayout("production").stagedRecordFile);
          writeInstallRecord("production", {
            version: "2.0.0",
            runtimeVersion: "2.0.0",
          });
          if (apply === "no-op") {
            return { data: { outcome: "no-op", installedVersion: "2.0.0" } };
          }
          return {
            data: {
              outcome: "applied",
              record: { version: "2.0.0", runtimeVersion: "2.0.0" },
              runningActivated: false,
              installGeneration: generation,
            },
          };
        },
      );
      const lifecycle = fakeHostLifecycle();
      const controller = newControllerWithLifecycle(
        lifecycle,
        async () => true,
        undefined,
      );

      const result = await controller.applyStaged("manual", false);

      expect(result).toMatchObject(
        handoffOutcome === "activated"
          ? {
              kind: "ok",
              value: { applied: apply === "applied", runningActivated: true },
            }
          : { kind: "deferred" },
      );
      expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
        expect.objectContaining({
          args: expect.arrayContaining([
            "host",
            "activation-handoff",
            "--target-version",
            "2.0.0",
            "--expected-install-generation",
            generation,
            "--require-cooperative-stop",
          ]),
        }),
      );
      if (apply === "applied" && handoffOutcome === "unsupported") {
        await expect(
          controller.applyStaged("manual", false),
        ).resolves.toMatchObject({
          kind: "deferred",
        });
        handoff.mockImplementationOnce(activate);
        await expect(
          controller.applyStaged("manual", false),
        ).resolves.toMatchObject({
          kind: "ok",
          value: { applied: false, runningActivated: true },
        });
        expect(handoff).toHaveBeenCalledTimes(3);
      }
      expectNoNativeActivation(lifecycle);
    },
  );

  it("does not apply a staged release on launch when automatic updates are off", async () => {
    const handoffResponse = vi.fn(async () => ({
      data: { outcome: "activated" },
    }));
    const { lifecycle } = stagePackagedMacBytesOnlyApply(
      "installed-generation-1.8.0",
      handoffResponse,
    );
    const controller = newControllerWithLifecycle(
      lifecycle,
      async () => true,
      async () => false,
    );

    await expect(
      controller.applyStaged("launch", false),
    ).resolves.toMatchObject({
      kind: "ok",
      value: {
        applied: false,
        appliedVersion: "1.7.0",
        runningActivated: true,
      },
    });
    expect(streamBundledTraycerCliJson).not.toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.arrayContaining(["host", "apply"]),
      }),
    );
    expect(handoffResponse).not.toHaveBeenCalled();
    expect(lifecycle.notifyRespawningCalls).toEqual([]);
  });

  it("uses one strict activation handoff after an automatic apply with an attested generation", async () => {
    const handoffResponse = vi.fn(async () => ({
      data: { outcome: "activated" },
    }));
    const { controller, lifecycle } = stagePackagedMacBytesOnlyApply(
      "installed-generation-1.8.0",
      handoffResponse,
    );

    await expect(
      controller.applyStaged("launch", false),
    ).resolves.toMatchObject({
      kind: "ok",
      value: {
        applied: true,
        appliedVersion: "1.8.0",
        runningActivated: true,
      },
    });

    expect(handoffResponse).toHaveBeenCalledOnce();
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.arrayContaining([
          "host",
          "activation-handoff",
          "--target-version",
          "1.8.0",
          "--expected-install-generation",
          "installed-generation-1.8.0",
          "--require-cooperative-stop",
        ]),
      }),
    );
    expectNoNativeActivation(lifecycle);
  });

  it("leaves an automatic apply inactive when its result lacks a committed install generation", async () => {
    const handoffResponse = vi.fn(async () => ({
      data: { outcome: "nothing-to-do" },
    }));
    const { controller, lifecycle } = stagePackagedMacBytesOnlyApply(
      null,
      handoffResponse,
    );

    await expect(
      controller.applyStaged("launch", false),
    ).resolves.toMatchObject({
      kind: "ok",
      value: {
        applied: true,
        appliedVersion: "1.8.0",
        runningActivated: false,
      },
    });

    expect(handoffResponse).not.toHaveBeenCalled();
    expectNoNativeActivation(lifecycle);
  });

  it("keeps automatic apply safe when the strict handoff is unsupported by the CLI", async () => {
    const handoffResponse = vi.fn(async () => ({
      data: { outcome: "unsupported" },
    }));
    const { controller, lifecycle } = stagePackagedMacBytesOnlyApply(
      "installed-generation-1.8.0",
      handoffResponse,
    );

    await expect(
      controller.applyStaged("launch", false),
    ).resolves.toMatchObject({
      kind: "ok",
      value: { applied: true, runningActivated: false },
    });
    expect(handoffResponse).toHaveBeenCalledOnce();
    expectNoNativeActivation(lifecycle);
  });

  it("treats an old CLI that rejects the strict flag as a safe decline", async () => {
    const unsupportedFlag = Object.assign(
      new TraycerCliError(
        "E_INVALID_ARGUMENT",
        "unknown option '--require-cooperative-stop'",
      ),
      { details: { commanderCode: "commander.unknownOption" } },
    );
    const handoffResponse = vi.fn(async () => {
      throw unsupportedFlag;
    });
    const { controller, lifecycle } = stagePackagedMacBytesOnlyApply(
      "installed-generation-1.8.0",
      handoffResponse,
    );

    await expect(
      controller.applyStaged("launch", false),
    ).resolves.toMatchObject({
      kind: "ok",
      value: { applied: true, runningActivated: false },
    });
    expect(handoffResponse).toHaveBeenCalledOnce();
    expectNoNativeActivation(lifecycle);
  });

  it("does not act while the strict CLI handoff is pending, then preserves the applied bytes when it declines", async () => {
    const handoffStarted = Promise.withResolvers<void>();
    const handoffResult = deferred<{ data: unknown }>();
    const handoffResponse = vi.fn(() => {
      handoffStarted.resolve();
      return handoffResult.promise;
    });
    const { controller, lifecycle } = stagePackagedMacBytesOnlyApply(
      "installed-generation-1.8.0",
      handoffResponse,
    );
    let settled = false;
    const apply = controller.applyStaged("launch", false).then((outcome) => {
      settled = true;
      return outcome;
    });

    await handoffStarted.promise;
    expect(settled).toBe(false);
    expectNoNativeActivation(lifecycle);
    handoffResult.resolve({ data: { outcome: "unsupported" } });

    await expect(apply).resolves.toMatchObject({
      kind: "ok",
      value: { applied: true, runningActivated: false },
    });
    expectNoNativeActivation(lifecycle);
  });

  it("ends launch after a strict activation child exits without reporting and the host is unavailable", async () => {
    const layout = getHostFsLayout("production");
    const recorded = {
      command: "host apply",
      initiator: "desktop",
      outcome: "applied",
      targetVersion: "1.8.0",
      attemptId: null,
      code: null,
      message: null,
    } as const;
    const handoffFailure = "traycer-cli was killed by SIGKILL";
    const handoffResponse = vi.fn(async () => {
      await writeHostUpdateLastAttempt(layout.rootDir, recorded, {
        info: vi.fn(),
      });
      removePidMetadata("production");
      throw Object.assign(new TraycerCliError("unused", handoffFailure), {
        code: null,
      });
    });
    const { controller, lifecycle } = stagePackagedMacBytesOnlyApply(
      "installed-generation-1.8.0",
      handoffResponse,
    );
    const applyStaged = vi.spyOn(controller, "applyStaged");
    const convergeReady = vi.spyOn(controller, "convergeReady");

    await runLaunchHostConvergeReconcile(controller, {
      setHostUpdateAvailableVersion: vi.fn(),
    });

    expect(handoffResponse).toHaveBeenCalledOnce();
    await expect(applyStaged.mock.results[0]?.value).resolves.toMatchObject({
      kind: "failed",
      message: handoffFailure,
    });
    await expect(controller.getStatus()).resolves.toMatchObject({
      installedVersion: "1.8.0",
      activation: "unavailable",
    });
    expect(convergeReady).not.toHaveBeenCalled();
    expectNoNativeActivation(lifecycle);
    expect(await readHostUpdateLastAttempt(layout.rootDir)).toMatchObject(
      recorded,
    );
  });

  it("routes implicit activateInstalled(false, false) through the strict handoff", async () => {
    const handoffResponse = vi.fn(async () => ({
      data: { outcome: "nothing-to-do" },
    }));
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.7.0", ["1.7.0"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) =>
      opts.args[1] === "activation-handoff" ? handoffResponse() : { data: {} },
    );
    const lifecycle = fakeHostLifecycle();
    const controller = newControllerWithLifecycle(
      lifecycle,
      async () => true,
      undefined,
    );

    await expect(controller.activateInstalled(false, false)).resolves.toEqual({
      kind: "ok",
      value: { activated: false },
    });

    expect(handoffResponse).toHaveBeenCalledOnce();
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.arrayContaining([
          "host",
          "activation-handoff",
          "--target-version",
          "1.7.0",
          "--expected-install-generation",
          activationInstallGeneration,
          "--require-cooperative-stop",
        ]),
      }),
    );
    expectNoNativeActivation(lifecycle);
  });

  it.each(["launch", "manual"] as const)(
    "asks the login item to start after an unpublished host repair on %s",
    async (trigger) => {
      stagePackagedMacApply(
        trigger,
        { desktopActivationHandoff: "start-installed" },
        "1.8.0",
      );
      removePidMetadata("production");
      await newController("production").applyStaged(trigger, false);
      expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
      expect(waitForHostReady).toHaveBeenCalled();
    },
  );

  it("launch with automatic updates off can only resume the selected manual wait", async () => {
    stagePackagedMacApply(
      "launch",
      { desktopActivationHandoff: "not-activated" },
      "1.8.0",
    );
    writeActivationPark({
      attemptId: "manual-choice",
      generation: 1,
      sequence: 2,
      waitingApply: "manual",
    });
    const controller = newControllerWithLifecycle(
      fakeHostLifecycle(),
      async () => true,
      async () => false,
    );
    await controller.applyStaged("launch", false);
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.arrayContaining([
          "apply",
          "--respect-hold",
          "--resume-manual-attempt",
          "manual-choice",
        ]),
      }),
    );
  });

  it("refuses a Mac swap before invoking apply when the login item needs approval", async () => {
    stagePackagedMacApply(
      "manual",
      { desktopActivationHandoff: "unsupported" },
      "1.8.0",
    );
    vi.mocked(readHostLoginItemStatus).mockReturnValue("requires-approval");
    const outcome = await newController("production").applyStaged(
      "manual",
      false,
    );
    expect(outcome).toMatchObject({
      kind: "failed",
      message: expect.stringContaining("disabled by macOS"),
    });
    expect(streamBundledTraycerCliJson).not.toHaveBeenCalledWith(
      expect.objectContaining({ args: expect.arrayContaining(["apply"]) }),
    );
    expect(registerHostLoginItem).not.toHaveBeenCalled();
  });

  it.each(["launch", "manual"] as const)(
    "confirms the CLI restart at %s without a second registration",
    async (trigger) => {
      stagePackagedMacApply(
        trigger,
        { desktopActivationHandoff: "unsupported" },
        "1.8.0",
      );
      vi.mocked(streamBundledTraycerCliJson).mockImplementation(
        async ({ args }) => {
          if (!args.includes("apply")) return { data: {} };
          writeInstallRecord("production", {
            ...appliedMacInstall,
            runtimeVersion: "1.8.0",
          });
          writePidMetadata("production", {
            version: "1.8.0",
            pid: process.pid,
          });
          return {
            data: {
              outcome: "applied",
              record: { version: "1.8.0", runtimeVersion: "1.8.0" },
              serviceLifecycle: {
                stoppedBeforeSwap: true,
                postSwapAction: "start",
              },
            },
          };
        },
      );
      const result = await newController("production").applyStaged(
        trigger,
        false,
      );
      expect(result).toMatchObject({
        kind: "ok",
        value: { runningActivated: true },
      });
      expect(waitForHostReady).toHaveBeenCalledTimes(1);
      expect(registerHostLoginItem).not.toHaveBeenCalled();
    },
  );

  it("registers again if the CLI restart after an install never becomes ready", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    writeInstallRecord("production", {
      version: "1.8.0",
      runtimeVersion: "1.8.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: {
        version: "1.8.0",
        runtimeVersion: "1.8.0",
        serviceLifecycle: { stoppedBeforeSwap: true, postSwapAction: "start" },
      },
    });
    vi.mocked(waitForHostReady)
      .mockResolvedValueOnce({
        ready: false,
        version: null,
        pid: null,
        startedAt: null,
        reason: "pid metadata never appeared",
      })
      .mockResolvedValue({
        ready: true,
        version: "1.8.0",
        pid: process.pid,
        startedAt: "2026-01-01T00:00:00.000Z",
        reason: "ready",
      });
    const result = await newController("production").installVersion(
      "1.8.0",
      false,
    );
    expect(result.kind).toBe("ok");
    expect(waitForHostReady).toHaveBeenCalledTimes(2);
    expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
  });

  it("does not start a second packaged-macOS cycle when launch apply reports the host armed its idle activation", async () => {
    stagePackagedMacApply(
      "launch",
      { desktopActivationHandoff: "armed" },
      "1.8.0",
    );
    const controller = newController("production");

    const outcome = await controller.applyStaged("launch", false);

    expect(outcome).toMatchObject({
      kind: "busy",
      continuation: "activate",
    });
    expect(registerHostLoginItem).not.toHaveBeenCalled();
    expect(waitForHostReady).not.toHaveBeenCalled();
    expect(
      vi
        .mocked(streamBundledTraycerCliJson)
        .mock.calls.map(([request]) => request.args[1]),
    ).toEqual(["download", "apply"]);
  });

  it("delivers the committed generation's armed handoff after Update now without a restart dialog", async () => {
    const target = {
      kind: "host" as const,
      attemptId: "attempt-1",
      generation: 1,
      sequence: 1,
      installGeneration: encodeInstallGeneration(appliedMacInstall),
    };
    stagePackagedMacApply(
      "manual",
      {
        desktopActivationHandoff: "armed",
        desktopActivationTarget: target,
      },
      "1.8.0",
    );
    const controller = newController("production");
    const listener = vi.fn();
    controller.onIdleActivationHandoff(listener);

    expect(await controller.applyStaged("manual", false)).toEqual({
      kind: "deferred",
      message: HOST_UPDATE_NOTICES.restartWhenIdle,
    });
    expect(listener).toHaveBeenCalledExactlyOnceWith(target);
    expect(registerHostLoginItem).not.toHaveBeenCalled();
    expect(unregisterHostLoginItemGuarded).not.toHaveBeenCalled();
    expect(waitForHostReady).not.toHaveBeenCalled();
  });

  it.each(["automatic", "restart now", "force"] as const)(
    "clears the update menu after restarting a host with no runtime stamp (%s handoff)",
    async (mode) => {
      const target = {
        kind: "host" as const,
        attemptId: "activation-after-apply",
        generation: 4,
        sequence: 9,
        installGeneration: encodeInstallGeneration(appliedMacInstall),
      };
      stagePackagedMacApply(
        "manual",
        { desktopActivationHandoff: "armed", desktopActivationTarget: target },
        null,
      );
      const origin = {
        pid: process.pid + 1,
        startIdentity: "linux:boot-a 4242",
      };
      writePidMetadata("production", {
        pid: origin.pid,
        version: "1.7.0",
        processStartIdentity: origin.startIdentity,
      });
      const controller = newController("production");
      const listener = vi.fn();
      controller.onIdleActivationHandoff(listener);
      expect(await controller.applyStaged("manual", false)).toMatchObject({
        kind: "deferred",
        message: HOST_UPDATE_NOTICES.restartWhenIdle,
      });
      expect(listener).toHaveBeenCalledExactlyOnceWith(target);
      expect(waitForHostReady).not.toHaveBeenCalled();

      writeActivationPark({
        ...target,
        installedVersion: appliedMacInstall.version,
      });
      const startedAt = "2026-02-01T00:00:01.000Z";
      vi.mocked(waitForHostReady).mockResolvedValue({
        ready: true,
        version: appliedMacInstall.version,
        pid: process.pid,
        startedAt,
        reason: "ready",
      });
      vi.mocked(streamBundledTraycerCliJson).mockImplementationOnce(
        async () => {
          writePidMetadata("production", {
            version: appliedMacInstall.version,
            pid: process.pid,
            startedAt,
          });
          return { data: { serviceLifecycle: { postSwapAction: "restart" } } };
        },
      );
      vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
        if (!args.includes("stamp-runtime"))
          return availableSnapshotFixture("1.8.0", ["1.8.0"]);
        writeInstallRecord("production", {
          ...appliedMacInstall,
          runtimeVersion: "1.8.0",
        });
        return { outcome: "stamped" };
      });

      const outcome =
        mode === "automatic"
          ? await controller.activateIdleHandoffWhenIdle(target, origin)
          : await controller.activateIdleHandoff(target, mode === "force");
      expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
      expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
        expect.objectContaining({
          args: [
            "host",
            "update",
            "--intent",
            "activate",
            "--expect-attempt",
            target.attemptId,
            "--expect-generation",
            String(target.generation),
            "--expect-sequence",
            String(target.sequence),
            "--release",
            appliedMacInstall.version,
            ...(mode === "force" ? ["--force"] : []),
            ...(mode === "automatic"
              ? [
                  "--require-cooperative-stop",
                  "--expect-origin-pid",
                  String(origin.pid),
                  "--expect-origin-start-identity",
                  origin.startIdentity,
                ]
              : []),
          ],
        }),
      );
      expect(waitForHostReady).toHaveBeenCalledExactlyOnceWith(
        expect.any(Number),
        expect.any(String),
        expect.any(Number),
        origin.pid,
      );
      expect(runBundledTraycerCliJson).toHaveBeenCalledWith(
        expect.arrayContaining([
          "host",
          "stamp-runtime",
          "--expected-install-generation",
          target.installGeneration,
          "--observed-pid",
          String(process.pid),
          "--observed-started-at",
          startedAt,
          "--observed-runtime-version",
          "1.8.0",
        ]),
      );
      const status = await controller.getStatus();
      expect(status.activation).toBe("activated");
      expect(deriveHostUpdateMenuVersion(status)).toBeNull();
      expect(registerHostLoginItem).not.toHaveBeenCalled();
    },
  );

  it("accepts the activation completed by the capable launch apply without another cycle", async () => {
    stagePackagedMacApply(
      "launch",
      { desktopActivationHandoff: "activated" },
      "1.8.0",
    );
    const controller = newController("production");

    const outcome = await controller.applyStaged("launch", false);

    expect(outcome).toMatchObject({
      kind: "ok",
      value: {
        applied: true,
        appliedVersion: "1.8.0",
        runningActivated: true,
      },
    });
    expect(registerHostLoginItem).not.toHaveBeenCalled();
    expect(waitForHostReady).not.toHaveBeenCalled();
    expect(
      vi
        .mocked(streamBundledTraycerCliJson)
        .mock.calls.map(([request]) => request.args[1]),
    ).toEqual(["download", "apply"]);
  });

  it("stamps a null-runtime apply after a handoff restarted the host", async () => {
    const previousPid = process.pid;
    const freshPid = process.pid + 1;
    stagePackagedMacApply(
      "manual",
      {
        desktopActivationHandoff: "activated",
        desktopActivationPreviousPid: previousPid,
      },
      null,
    );
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.8.0",
      pid: freshPid,
      startedAt: "2026-02-01T00:00:00.000Z",
      reason: "ready",
    });
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) =>
      args.includes("stamp-runtime")
        ? { outcome: "stamped" }
        : availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    const controller = newController("production");

    expect(await controller.applyStaged("manual", false)).toMatchObject({
      kind: "ok",
      value: { applied: true, runningActivated: true },
    });
    expect(waitForHostReady).toHaveBeenCalledTimes(1);
    expect(waitForHostReady).toHaveBeenCalledWith(
      expect.any(Number),
      expect.any(String),
      expect.any(Number),
      previousPid,
    );
    expect(runBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.arrayContaining([
        "host",
        "stamp-runtime",
        "--expected-install-generation",
        encodeInstallGeneration(appliedMacInstall),
        "--observed-pid",
        String(freshPid),
        "--observed-started-at",
        "2026-02-01T00:00:00.000Z",
        "--observed-runtime-version",
        "1.8.0",
      ]),
    );
    expect(registerHostLoginItem).not.toHaveBeenCalled();
    expect(unregisterHostLoginItemGuarded).not.toHaveBeenCalled();
  });

  it("does not stamp a null-runtime handoff with no evidence of a restart", async () => {
    stagePackagedMacApply(
      "launch",
      {
        desktopActivationHandoff: "activated",
      },
      null,
    );
    const controller = newController("production");

    expect(await controller.applyStaged("launch", false)).toMatchObject({
      kind: "deferred",
      message: HOST_UPDATE_NOTICES.waitingToActivate,
    });
    expect(waitForHostReady).not.toHaveBeenCalled();
    expect(runBundledTraycerCliJson).not.toHaveBeenCalledWith(
      expect.arrayContaining(["host", "stamp-runtime"]),
    );
  });

  it("defers a manual handoff lock refusal without exposing CLI recovery", async () => {
    stagePackagedMacApply(
      "manual",
      {
        desktopActivationHandoff: "failed",
        desktopActivationHandoffCode: "E_CLI_LOCK_BUSY",
        desktopActivationHandoffError: "run traycer host doctor to recover",
      },
      "1.8.0",
    );
    const controller = newController("production");

    expect(await controller.applyStaged("manual", false)).toMatchObject({
      kind: "deferred",
      message: HOST_UPDATE_NOTICES.lockBusy,
    });
    expect(registerHostLoginItem).not.toHaveBeenCalled();
    expect(unregisterHostLoginItemGuarded).not.toHaveBeenCalled();
  });

  it.each(["unsupported", "not-activated"] as const)(
    "does not retry an explicit launch-apply handoff that settled as %s",
    async (handoff) => {
      stagePackagedMacApply(
        "launch",
        { desktopActivationHandoff: handoff },
        "1.8.0",
      );
      const controller = newController("production");

      const outcome = await controller.applyStaged("launch", false);

      expect(outcome).toMatchObject({
        kind: "ok",
        value: {
          applied: true,
          appliedVersion: "1.8.0",
          runningActivated: false,
        },
      });
      expect(registerHostLoginItem).not.toHaveBeenCalled();
      expect(unregisterHostLoginItemGuarded).not.toHaveBeenCalled();
      expect(waitForHostReady).not.toHaveBeenCalled();
      expect(
        vi
          .mocked(streamBundledTraycerCliJson)
          .mock.calls.map(([request]) => request.args[1]),
      ).toEqual(["download", "apply"]);
    },
  );

  it("does not launch another activation cycle after the launch apply reports a handoff failure", async () => {
    stagePackagedMacApply(
      "launch",
      {
        desktopActivationHandoff: "failed",
        desktopActivationHandoffError: "stop authority changed",
      },
      "1.8.0",
    );
    const controller = newController("production");

    const outcome = await controller.applyStaged("launch", false);

    expect(outcome).toMatchObject({
      kind: "installed-not-converged",
      message: "stop authority changed",
    });
    expect(registerHostLoginItem).not.toHaveBeenCalled();
    expect(waitForHostReady).not.toHaveBeenCalled();
    expect(
      vi
        .mocked(streamBundledTraycerCliJson)
        .mock.calls.map(([request]) => request.args[1]),
    ).toEqual(["download", "apply"]);
  });

  it("handles a CLI-owned post-swap deferral through the generation-bound handoff", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    const target = {
      kind: "host" as const,
      attemptId: "attempt-1",
      generation: 1,
      sequence: 1,
      installGeneration: "installed-generation-1.8.0",
    };
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (!opts.args.includes("apply")) return { data: {} };
      expect(opts.args).not.toContain("--no-service");
      return {
        data: {
          outcome: "applied",
          record: { version: "1.8.0", runtimeVersion: "1.8.0" },
          installGeneration: target.installGeneration,
          runningActivated: false,
          postSwapDeferred: true,
          postSwapError: "raw late busy diagnostic",
          desktopActivationHandoff: "armed",
          desktopActivationTarget: target,
        },
      };
    });
    const listener = vi.fn();
    controller.onIdleActivationHandoff(listener);

    expect(await controller.applyStaged("manual", false)).toMatchObject({
      kind: "deferred",
      message: HOST_UPDATE_NOTICES.restartWhenIdle,
    });
    expect(listener).toHaveBeenCalledExactlyOnceWith(target);
    expect(registerHostLoginItem).not.toHaveBeenCalled();
    expect(waitForHostReady).not.toHaveBeenCalled();
  });

  it("defers a typed activation handoff refusal without exposing its diagnostic", async () => {
    stagePackagedMacApply(
      "launch",
      {
        desktopActivationHandoff: "failed",
        desktopActivationHandoffError: "raw handoff diagnostic",
        desktopActivationHandoffCode: "E_HOST_UPDATE_ATTEMPT_ACTIVE",
        desktopActivationHandoffDetails: { phase: "waiting-to-activate" },
      },
      "1.8.0",
    );
    const controller = newController("production");

    expect(await controller.applyStaged("launch", false)).toMatchObject({
      kind: "deferred",
      message: "The host update is waiting for a restart.",
    });
    expect(registerHostLoginItem).not.toHaveBeenCalled();
  });

  describe("the record an apply leaves", () => {
    // What the stream wrapper rejects with when the child left no terminal line.
    const silentDeath = (): Error =>
      Object.assign(
        new TraycerCliError("unused", "traycer-cli was killed by SIGKILL"),
        { code: null },
      );
    const lastAttempt = () =>
      readHostUpdateLastAttempt(getHostFsLayout("production").rootDir);
    const recordApply = (outcome: "applied"): Promise<void> =>
      writeHostUpdateLastAttempt(
        getHostFsLayout("production").rootDir,
        {
          command: "host apply",
          initiator: "desktop",
          outcome,
          targetVersion: "1.8.0",
          attemptId: null,
          code: null,
          message: null,
        },
        { info: vi.fn() },
      );

    function stagedUpdate(): HostController {
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      writePidMetadata("production", {
        version: "1.7.0",
        pid: process.pid,
        websocketUrl: "ws://127.0.0.1:55555/rpc",
      });
      writeStagedRecord("production", "1.8.0", "1.8.0");
      vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
        availableSnapshotFixture("1.8.0", ["1.8.0"]),
      );
      return controller;
    }

    function appliesTheBytes(): void {
      vi.mocked(streamBundledTraycerCliJson).mockImplementation(
        async (opts) => {
          if (opts.args.includes("apply")) {
            writeInstallRecord("production", {
              version: "1.8.0",
              runtimeVersion: "1.8.0",
            });
            await recordApply("applied");
            return {
              data: {
                outcome: "applied",
                record: { version: "1.8.0", runtimeVersion: "1.8.0" },
                runningActivated: false,
                installGeneration: null,
              },
            };
          }
          return { data: {} };
        },
      );
    }

    it("a packaged-macOS activation that finds the host busy is waiting, and a later one completes it", async () => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      const controller = stagedUpdate();
      appliesTheBytes();
      vi.mocked(probeHostActivityBusy).mockResolvedValue(true);

      const outcome = await controller.applyStaged("manual", false);

      expect(outcome.kind).toBe("busy");
      expect(await lastAttempt()).toMatchObject({
        outcome: "parked",
        targetVersion: "1.8.0",
      });

      vi.mocked(probeHostActivityBusy).mockResolvedValue(false);
      vi.mocked(waitForHostReady).mockResolvedValue({
        ready: true,
        version: "1.8.0",
        pid: process.pid,
        startedAt: "2026-01-01T00:00:00.000Z",
        reason: "ready",
      });
      const retried = await controller.activateInstalled(false, true);

      expect(retried.kind).toBe("ok");
      expect(await lastAttempt()).toMatchObject({
        outcome: "complete",
        targetVersion: "1.8.0",
        message: null,
      });
    });

    it("a packaged-macOS activation that fails records the failure", async () => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      const controller = stagedUpdate();
      appliesTheBytes();
      vi.mocked(registerHostLoginItem).mockRejectedValue(
        new Error("login item refused"),
      );

      const outcome = await controller.applyStaged("manual", false);

      expect(outcome.kind).toBe("failed");
      expect(await lastAttempt()).toMatchObject({
        outcome: "failed",
        targetVersion: "1.8.0",
      });
    });

    it("an activation with no apply waiting on it writes nothing", async () => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      const controller = stagedUpdate();
      rmSync(getHostFsLayout("production").stagedRecordFile);
      vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
        availableSnapshotFixture("1.7.0", ["1.7.0"]),
      );
      vi.mocked(waitForHostReady).mockResolvedValue({
        ready: true,
        version: "1.7.0",
        pid: process.pid,
        startedAt: "2026-01-01T00:00:00.000Z",
        reason: "ready",
      });

      await expect(controller.activateInstalled(false, true)).resolves.toEqual({
        kind: "ok",
        value: { activated: true },
      });

      expect(await lastAttempt()).toBeNull();
    });

    it("a host that never came up fails the apply that was waiting on it", async () => {
      const controller = stagedUpdate();
      appliesTheBytes();

      const outcome = await controller.applyStaged("manual", false);

      expect(outcome.kind).toBe("installed-not-converged");
      expect(await lastAttempt()).toMatchObject({
        command: "host apply",
        initiator: "desktop",
        outcome: "failed",
        targetVersion: "1.8.0",
        message: expect.stringContaining("Doctor"),
      });
    });

    it("ends a CLI-owned launch apply after the bytes commit without a service start", async () => {
      const controller = stagedUpdate();
      removePidMetadata("production");
      appliesTheBytes();
      const convergeReady = vi.spyOn(controller, "convergeReady");

      await runLaunchHostConvergeReconcile(controller, {
        setHostUpdateAvailableVersion: vi.fn(),
      });

      expect(readInstallRecordVersion("production")).toBe("1.8.0");
      expect(convergeReady).not.toHaveBeenCalled();
      expect(await lastAttempt()).toMatchObject({
        outcome: "failed",
        targetVersion: "1.8.0",
        message: expect.stringContaining(
          "the background service was not started",
        ),
      });
    });

    it("an apply that changed nothing stays a no-op over an unreachable host", async () => {
      const controller = stagedUpdate();
      vi.mocked(streamBundledTraycerCliJson).mockImplementation(
        async (opts) => {
          if (opts.args.includes("apply")) {
            removePidMetadata("production");
            await writeHostUpdateLastAttempt(
              getHostFsLayout("production").rootDir,
              {
                command: "host apply",
                initiator: "desktop",
                outcome: "no-op",
                targetVersion: null,
                attemptId: null,
                code: null,
                message: null,
              },
              { info: vi.fn() },
            );
            return { data: { outcome: "no-op", installedVersion: "1.7.0" } };
          }
          return { data: {} };
        },
      );

      const outcome = await controller.applyStaged("launch", false);

      expect(outcome.kind).toBe("installed-not-converged");
      expect(await lastAttempt()).toMatchObject({ outcome: "no-op" });
    });

    it("a refusal the command recorded stays what it said", async () => {
      const controller = stagedUpdate();
      vi.mocked(streamBundledTraycerCliJson).mockImplementation(
        async (opts) => {
          if (opts.args.includes("apply")) {
            await writeHostUpdateLastAttempt(
              getHostFsLayout("production").rootDir,
              {
                command: "host apply",
                initiator: "desktop",
                outcome: "refused",
                targetVersion: null,
                attemptId: null,
                code: "E_HOST_NOT_INSTALLED",
                message: "not installed",
              },
              { info: vi.fn() },
            );
            throw new TraycerCliError("E_HOST_NOT_INSTALLED", "not installed");
          }
          return { data: {} };
        },
      );

      await controller.applyStaged("manual", false);

      expect(await lastAttempt()).toMatchObject({
        outcome: "refused",
        code: "E_HOST_NOT_INSTALLED",
      });
    });

    it("an apply whose child died before reporting is recorded here", async () => {
      const controller = stagedUpdate();
      vi.mocked(streamBundledTraycerCliJson).mockImplementation(
        async (opts) => {
          if (opts.args.includes("apply")) throw silentDeath();
          return { data: {} };
        },
      );

      await controller.applyStaged("manual", false);

      expect(await lastAttempt()).toMatchObject({
        command: "host apply",
        initiator: "desktop",
        outcome: "failed",
        targetVersion: "1.8.0",
        message: "traycer-cli was killed by SIGKILL",
      });
    });

    it.each([
      ["packaged Mac", true],
      ["CLI-owned", false],
    ] as const)(
      "ends a %s launch when the apply commits but exits without reporting",
      async (_label, packagedMac) => {
        vi.mocked(hostManagesHostLoginItem).mockResolvedValue(packagedMac);
        const controller = stagedUpdate();
        const failure = silentDeath();
        vi.mocked(streamBundledTraycerCliJson).mockImplementation(
          async (opts) => {
            if (opts.args[1] !== "apply") return { data: {} };
            writeInstallRecord("production", {
              version: "1.8.0",
              runtimeVersion: "1.8.0",
            });
            await recordApply("applied");
            removePidMetadata("production");
            throw failure;
          },
        );
        const applyStaged = vi.spyOn(controller, "applyStaged");
        const convergeReady = vi.spyOn(controller, "convergeReady");

        await runLaunchHostConvergeReconcile(controller, {
          setHostUpdateAvailableVersion: vi.fn(),
        });

        await expect(applyStaged.mock.results[0]?.value).resolves.toMatchObject(
          {
            kind: "failed",
            message: failure.message,
          },
        );
        await expect(controller.getStatus()).resolves.toMatchObject({
          installedVersion: "1.8.0",
          activation: "unavailable",
        });
        expect(convergeReady).not.toHaveBeenCalled();
        expect(await lastAttempt()).toMatchObject({
          command: "host apply",
          outcome: "applied",
          targetVersion: "1.8.0",
          code: null,
          message: null,
        });
      },
    );

    it("an apply that changed nothing stays a no-op over a host it can reach", async () => {
      const controller = stagedUpdate();
      vi.mocked(streamBundledTraycerCliJson).mockImplementation(
        async (opts) => {
          if (opts.args.includes("apply")) {
            await writeHostUpdateLastAttempt(
              getHostFsLayout("production").rootDir,
              {
                command: "host apply",
                initiator: "desktop",
                outcome: "no-op",
                targetVersion: null,
                attemptId: null,
                code: null,
                message: null,
              },
              { info: vi.fn() },
            );
            return { data: { outcome: "no-op", installedVersion: "1.7.0" } };
          }
          return { data: {} };
        },
      );

      const outcome = await controller.applyStaged("launch", false);

      expect(outcome.kind).toBe("ok");
      expect(await lastAttempt()).toMatchObject({ outcome: "no-op" });
    });

    it("a strict activation handoff with nothing to do leaves the waiting apply waiting", async () => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      const controller = stagedUpdate();
      await writeHostUpdateLastAttempt(
        getHostFsLayout("production").rootDir,
        {
          command: "host apply",
          initiator: "desktop",
          outcome: "parked",
          targetVersion: "1.7.0",
          attemptId: null,
          code: null,
          message: null,
        },
        { info: vi.fn() },
      );
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: { outcome: "nothing-to-do" },
      });

      await expect(controller.activateInstalled(false, false)).resolves.toEqual(
        { kind: "ok", value: { activated: false } },
      );

      expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
        expect.objectContaining({
          args: expect.arrayContaining(["--require-cooperative-stop"]),
        }),
      );

      expect(await lastAttempt()).toMatchObject({ outcome: "parked" });
    });

    it("an apply of bytes this app activates, whose child died, is recorded here", async () => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      const controller = stagedUpdate();
      vi.mocked(streamBundledTraycerCliJson).mockImplementation(
        async (opts) => {
          if (opts.args.includes("apply")) throw silentDeath();
          return { data: {} };
        },
      );

      await controller.applyStaged("manual", false);

      expect(await lastAttempt()).toMatchObject({
        command: "host apply",
        initiator: "desktop",
        outcome: "failed",
        targetVersion: "1.8.0",
        message: "traycer-cli was killed by SIGKILL",
      });
    });

    it("a download whose child died before reporting is recorded here", async () => {
      const controller = stagedUpdate();
      vi.mocked(streamBundledTraycerCliJson).mockImplementation(
        async (opts) => {
          if (opts.args.includes("download")) throw silentDeath();
          return { data: {} };
        },
      );

      await controller.stageLatest();

      expect(
        await readHostDownloadFailure(getHostFsLayout("production").rootDir),
      ).toMatchObject({
        command: "host download",
        initiator: "desktop",
        outcome: "failed",
        targetVersion: "1.8.0",
      });
    });

    it("a failed download leaves a waiting apply for its activation to conclude", async () => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      const controller = stagedUpdate();
      appliesTheBytes();
      vi.mocked(probeHostActivityBusy).mockResolvedValue(true);
      await controller.applyStaged("manual", false);

      vi.mocked(probeHostActivityBusy).mockResolvedValue(false);
      vi.mocked(waitForHostReady).mockResolvedValue({
        ready: true,
        version: "1.8.0",
        pid: process.pid,
        startedAt: "2026-01-01T00:00:00.000Z",
        reason: "ready",
      });
      vi.mocked(streamBundledTraycerCliJson).mockImplementation(
        async (opts) => {
          if (opts.args.includes("download")) throw silentDeath();
          return { data: {} };
        },
      );
      await controller.activateInstalled(false, true);

      expect(await lastAttempt()).toMatchObject({
        command: "host apply",
        outcome: "complete",
        targetVersion: "1.8.0",
      });
    });

    it.each([
      ["seen running", "complete"],
      ["refused", "failed"],
    ] as const)(
      "an activation %s keeps who asked for the apply it concludes",
      async (activation, outcome) => {
        vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
        const controller = stagedUpdate();
        appliesTheBytes();
        vi.mocked(probeHostActivityBusy).mockResolvedValue(true);
        await controller.applyStaged("manual", false);
        await writeHostUpdateLastAttempt(
          getHostFsLayout("production").rootDir,
          {
            command: "host apply",
            initiator: "manual",
            outcome: "applied",
            targetVersion: "1.8.0",
            attemptId: null,
            code: null,
            message: null,
          },
          { info: vi.fn() },
        );

        vi.mocked(probeHostActivityBusy).mockResolvedValue(false);
        if (activation === "refused") {
          vi.mocked(registerHostLoginItem).mockRejectedValue(
            new Error("login item refused"),
          );
        } else {
          vi.mocked(waitForHostReady).mockResolvedValue({
            ready: true,
            version: "1.8.0",
            pid: process.pid,
            startedAt: "2026-01-01T00:00:00.000Z",
            reason: "ready",
          });
        }
        await controller.activateInstalled(false, true);

        expect(await lastAttempt()).toMatchObject({
          initiator: "manual",
          outcome,
          targetVersion: "1.8.0",
        });
      },
    );

    it("a person's apply keeps its initiator through a busy activation to the one that completes it", async () => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      const controller = stagedUpdate();
      appliesTheBytes();
      vi.mocked(probeHostActivityBusy).mockResolvedValue(true);
      await controller.applyStaged("manual", false);
      await writeHostUpdateLastAttempt(
        getHostFsLayout("production").rootDir,
        {
          command: "host apply",
          initiator: "manual",
          outcome: "applied",
          targetVersion: "1.8.0",
          attemptId: null,
          code: null,
          message: null,
        },
        { info: vi.fn() },
      );

      await controller.activateInstalled(false, true);
      expect(await lastAttempt()).toMatchObject({
        initiator: "manual",
        outcome: "parked",
      });

      vi.mocked(probeHostActivityBusy).mockResolvedValue(false);
      vi.mocked(waitForHostReady).mockResolvedValue({
        ready: true,
        version: "1.8.0",
        pid: process.pid,
        startedAt: "2026-01-01T00:00:00.000Z",
        reason: "ready",
      });
      await controller.activateInstalled(false, true);
      expect(await lastAttempt()).toMatchObject({
        initiator: "manual",
        outcome: "complete",
      });
    });

    it("a complete over a record that was not waiting names the app", async () => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      const controller = stagedUpdate();
      await writeHostUpdateLastAttempt(
        getHostFsLayout("production").rootDir,
        {
          command: "host apply",
          initiator: "manual",
          outcome: "failed",
          targetVersion: "1.8.0",
          attemptId: null,
          code: null,
          message: null,
        },
        { info: vi.fn() },
      );
      vi.mocked(streamBundledTraycerCliJson).mockImplementation(
        async (opts) => {
          if (opts.args.includes("apply")) {
            writeInstallRecord("production", {
              version: "1.8.0",
              runtimeVersion: "1.8.0",
            });
            return {
              data: {
                outcome: "applied",
                record: { version: "1.8.0", runtimeVersion: "1.8.0" },
                runningActivated: false,
                installGeneration: null,
              },
            };
          }
          return { data: {} };
        },
      );
      vi.mocked(waitForHostReady).mockResolvedValue({
        ready: true,
        version: "1.8.0",
        pid: process.pid,
        startedAt: "2026-01-01T00:00:00.000Z",
        reason: "ready",
      });

      await controller.applyStaged("manual", false);

      expect(await lastAttempt()).toMatchObject({
        initiator: "desktop",
        outcome: "complete",
      });
    });

    it("a later activation that also fails ends the waiting apply failed", async () => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      const controller = stagedUpdate();
      appliesTheBytes();
      vi.mocked(probeHostActivityBusy).mockResolvedValue(true);
      await controller.applyStaged("manual", false);
      expect(await lastAttempt()).toMatchObject({ outcome: "parked" });

      vi.mocked(probeHostActivityBusy).mockResolvedValue(false);
      vi.mocked(registerHostLoginItem).mockRejectedValue(
        new Error("login item refused"),
      );
      const retried = await controller.activateInstalled(false, true);

      expect(retried.kind).toBe("failed");
      expect(await lastAttempt()).toMatchObject({
        outcome: "failed",
        targetVersion: "1.8.0",
      });
    });

    it.each([
      ["a host update of its own", { command: "host update" }],
      ["an apply of another version", { targetVersion: "1.7.0" }],
      ["a failed apply it healed", { outcome: "failed" }],
    ] as const)("an activation leaves %s standing", async (_name, recorded) => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      const controller = stagedUpdate();
      appliesTheBytes();
      vi.mocked(probeHostActivityBusy).mockResolvedValue(true);
      await controller.applyStaged("manual", false);
      const standing = {
        command: "host apply",
        initiator: "manual",
        outcome: "parked",
        targetVersion: "1.8.0",
        attemptId: null,
        code: null,
        message: null,
        ...recorded,
      } as const;
      await writeHostUpdateLastAttempt(
        getHostFsLayout("production").rootDir,
        standing,
        { info: vi.fn() },
      );

      vi.mocked(probeHostActivityBusy).mockResolvedValue(false);
      vi.mocked(waitForHostReady).mockResolvedValue({
        ready: true,
        version: "1.8.0",
        pid: process.pid,
        startedAt: "2026-01-01T00:00:00.000Z",
        reason: "ready",
      });
      await controller.activateInstalled(false, true);

      expect(await lastAttempt()).toMatchObject(standing);
    });

    it("bytes installed over a service its owner disabled are waiting on it", async () => {
      const controller = stagedUpdate();
      vi.mocked(streamBundledTraycerCliJson).mockImplementation(
        async (opts) => {
          if (opts.args.includes("apply")) {
            await recordApply("applied");
            return {
              data: {
                outcome: "applied",
                record: { version: "1.8.0", runtimeVersion: "1.8.0" },
                runningActivated: false,
                installGeneration: null,
                postSwapWarning: {
                  code: SERVICE_REGISTRATION_DISABLED_CODE,
                  message: "disabled",
                  details: null,
                },
              },
            };
          }
          return { data: {} };
        },
      );

      const outcome = await controller.applyStaged("manual", false);

      expect(outcome.kind).toBe("deferred");
      expect(await lastAttempt()).toMatchObject({
        outcome: "parked",
        targetVersion: "1.8.0",
      });
    });

    it("a download that reported its failure wrote its own record", async () => {
      const controller = stagedUpdate();
      vi.mocked(streamBundledTraycerCliJson).mockImplementation(
        async (opts) => {
          if (opts.args.includes("download")) {
            throw new TraycerCliError("E_REGISTRY_UNAVAILABLE", "offline");
          }
          return { data: {} };
        },
      );

      await controller.stageLatest();

      expect(
        await readHostDownloadFailure(getHostFsLayout("production").rootDir),
      ).toBeNull();
    });
  });

  it("installVersion on packaged macOS installs bytes with --no-service-register, then runs the locked activation cycle", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { version: "1.8.0", installGeneration: null },
    });
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.7.0",
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });

    const outcome = await controller.installVersion("1.8.0", false);

    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: [
          "host",
          "install",
          "--release",
          "1.8.0",
          "--no-service-register",
          "--lifecycle-origin",
          "desktop",
        ],
      }),
    );
    expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
    expect(outcome.kind).toBe("ok");
  });

  // Settings' Force retry on a pin must reach activation on packaged macOS
  // or it commits the bytes and reports busy again.
  it("threads force through to the post-commit activation cycle, activating past a busy host", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", {
      version: "1.7.0",
      pid: process.pid,
      websocketUrl: "ws://127.0.0.1:55555/rpc",
    });
    vi.mocked(probeHostActivityBusy).mockResolvedValue(true);
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { version: "1.8.0", installGeneration: null },
    });
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.7.0",
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });

    const outcome = await controller.installVersion("1.8.0", true);

    expect(outcome.kind).toBe("ok");
    expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.arrayContaining(["--force"]),
      }),
    );
  });

  // Approval can change during the wait. Diagnose timeouts with a fresh
  // status read so the user gets approval instructions instead of Doctor.
  it("substitutes the approval message on a readiness timeout when the user toggled login-item approval off mid-wait", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { version: "1.8.0", installGeneration: null },
    });
    vi.mocked(registerHostLoginItem).mockResolvedValue("enabled");
    vi.mocked(waitForHostReady).mockResolvedValueOnce({
      ready: false,
      version: null,
      pid: null,
      startedAt: null,
      reason: "pid metadata never appeared",
    });
    // Reporting requires-approval before the wait would hit the early exit,
    // pass on the wrong branch and leak the queued timeout to the next test.
    vi.mocked(readHostLoginItemStatus).mockImplementation(() =>
      vi.mocked(waitForHostReady).mock.calls.length > 0
        ? "requires-approval"
        : "enabled",
    );

    const outcome = await controller.installVersion("1.8.0", false);

    expect(outcome.kind).toBe("failed");
    if (outcome.kind === "failed") {
      expect(outcome.message).toContain("disabled by macOS");
    }
  });

  // `activateAroundParkedRegistration` - the cooperative-restart fallback for
  // a `registerHostLoginItem` cycle that parked (production: `parked` is a
  // dedicated arm rather than the prior primary status, and this cycle asks
  // the RUNNING host to restart through the CLI instead of reporting a
  // registration failure for bytes that already committed).
  describe("activateAroundParkedRegistration - the parked SMAppService register fallback", () => {
    it("restarts the running host through the CLI (--if-idle) and confirms readiness AFTER that spawn, never before it", async () => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      writePidMetadata("production", { version: "1.7.0", pid: process.pid });
      vi.mocked(registerHostLoginItem).mockResolvedValue("parked");
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({ data: {} });
      vi.mocked(waitForHostReady).mockResolvedValue({
        ready: true,
        version: "1.7.0",
        pid: process.pid,
        startedAt: "2026-01-01T00:00:00.000Z",
        reason: "ready",
      });

      const outcome = await controller.installVersion("1.8.0", false);

      expect(outcome.kind).toBe("ok");
      const restartCallIndex = vi
        .mocked(streamBundledTraycerCliJson)
        .mock.calls.findIndex(
          ([opts]) =>
            Array.isArray(opts.args) &&
            opts.args[0] === "host" &&
            opts.args[1] === "restart",
        );
      expect(restartCallIndex).toBeGreaterThanOrEqual(0);
      expect(
        vi.mocked(streamBundledTraycerCliJson).mock.calls[restartCallIndex][0]
          .args,
      ).toEqual([
        "host",
        "restart",
        "--if-idle",
        "--defer-if-parked",
        "--lifecycle-origin",
        "desktop",
      ]);

      // Readiness polling belongs to completeServiceStart after dispatch.
      const restartOrder = vi.mocked(streamBundledTraycerCliJson).mock
        .invocationCallOrder[restartCallIndex];
      const readyOrder =
        vi.mocked(waitForHostReady).mock.invocationCallOrder[0];
      expect(readyOrder).toBeGreaterThan(restartOrder);
    });

    // The message is the whole point of this case. `doctor` re-runs the very
    // register cycle that parks, and the entry guard refuses the same legacy
    // registration every time, so routing a person there leaves them running a
    // command that cannot work on a machine with no host. Only removing the
    // stale row in System Settings hands the label back.
    it("with no running host and a legacy BTM record holding the label, names the System Settings remedy instead of host doctor", async () => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      // No `writePidMetadata` call: no running host, so `prePid` resolves
      // `null` and there is nothing to restart onto.
      vi.mocked(registerHostLoginItem).mockResolvedValue("parked");
      vi.mocked(readHostLoginItemStatus).mockReturnValue("not-found");
      // The legacy label holds a BTM record, so a raw LaunchAgent may not be
      // installed beside it - `readParkedRegistrationTakeover` reports
      // `no-takeover` (reason `legacy-registered`) even though the primary
      // status alone looks takeover-eligible.
      vi.mocked(readParkedRegistrationTakeover).mockResolvedValue({
        kind: "no-takeover",
        reason: "legacy-registered",
      });
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({ data: {} });

      const outcome = await controller.installVersion("1.8.0", false);

      expect(outcome.kind).toBe("failed");
      if (outcome.kind === "failed") {
        expect(outcome.message).toContain("Login Items & Extensions");
        expect(outcome.message).toContain("older Traycer login item");
        // The remedy REPLACES the doctor routing rather than joining it: two
        // instructions, one of which cannot work, is what sent this machine
        // round the same command.
        expect(outcome.message).not.toContain("host doctor");
        expect(outcome.message).not.toContain("no host is running to restart");
        // Never the machine-wide reset - it clears every app's login items.
        expect(outcome.message).not.toContain("resetbtm");
      }
      expect(readParkedRegistrationTakeover).toHaveBeenCalled();
      const restartCallIndex = vi
        .mocked(streamBundledTraycerCliJson)
        .mock.calls.findIndex(
          ([opts]) => Array.isArray(opts.args) && opts.args[1] === "restart",
        );
      expect(restartCallIndex).toBe(-1);
      const serviceInstallCallIndex = vi
        .mocked(streamBundledTraycerCliJson)
        .mock.calls.findIndex(
          ([opts]) =>
            Array.isArray(opts.args) &&
            opts.args[0] === "host" &&
            opts.args[1] === "service" &&
            opts.args[2] === "install",
        );
      expect(serviceInstallCallIndex).toBe(-1);
      expect(waitForHostReady).not.toHaveBeenCalled();
    });

    // The control for the message above: `legacy-registered` is the ONE
    // refusal a person can act on and the one doctor cannot clear. Every other
    // refusal is transient or genuinely doctor's, and must keep the doctor
    // routing - otherwise the new copy is just an unconditional rewrite that
    // would send someone to System Settings over a launchd job that happened
    // to be running.
    it("keeps the host-doctor routing for a refusal that is not the legacy-label record", async () => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      vi.mocked(registerHostLoginItem).mockResolvedValue("parked");
      vi.mocked(readHostLoginItemStatus).mockReturnValue("not-found");
      // launchd reported a live process under one of the labels, so the
      // takeover is refused for a reason that has nothing to do with a stale
      // BTM row and may well be gone by the next attempt.
      vi.mocked(readParkedRegistrationTakeover).mockResolvedValue({
        kind: "no-takeover",
        reason: "job-running",
      });
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({ data: {} });

      const outcome = await controller.installVersion("1.8.0", false);

      expect(outcome.kind).toBe("failed");
      if (outcome.kind === "failed") {
        expect(outcome.message).toContain("no host is running to restart");
        expect(outcome.message).toContain("host doctor");
        expect(outcome.message).not.toContain("Login Items & Extensions");
      }
    });

    // Contrasts with the immediately-preceding test: when the legacy label
    // ALSO carries no registration, `readParkedRegistrationTakeover` reports
    // `takeover` and the down-host park is finished through the CLI-owned
    // LaunchAgent instead of failing outright (2026-09-06 field RCA: this is
    // the exact state `host uninstall` followed by a reinstall leaves an
    // ad-hoc-signed build in).
    it("with no running host and no registration SMAppService can ever manage, finishes the park through the CLI-owned LaunchAgent takeover", async () => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      // No `writePidMetadata` call: no running host, so `prePid` resolves
      // `null`.
      vi.mocked(registerHostLoginItem).mockResolvedValue("parked");
      vi.mocked(readHostLoginItemStatus).mockReturnValue("not-found");
      vi.mocked(readParkedRegistrationTakeover).mockResolvedValue({
        kind: "takeover",
        status: "not-found",
      });
      // The recovered host must publish the runtime the committed install
      // expects - the beforeEach default (1.0.0) would rightly be rejected.
      vi.mocked(waitForHostReady).mockResolvedValue({
        ready: true,
        version: "1.7.0",
        pid: 1,
        startedAt: "2026-01-01T00:00:00.000Z",
        reason: "ready",
      });

      const outcome = await controller.installVersion("1.8.0", false);

      expect(outcome.kind).toBe("ok");
      const takeoverCalls = vi
        .mocked(streamBundledTraycerCliJson)
        .mock.calls.filter(
          ([opts]) =>
            Array.isArray(opts.args) && opts.args.includes("--takeover"),
        );
      expect(takeoverCalls).toHaveLength(1);
      expect(takeoverCalls[0][0].args).toEqual([
        "host",
        "service",
        "install",
        "--takeover",
        "--lifecycle-origin",
        "desktop",
      ]);
      const restartCallIndex = vi
        .mocked(streamBundledTraycerCliJson)
        .mock.calls.findIndex(
          ([opts]) => Array.isArray(opts.args) && opts.args[1] === "restart",
        );
      expect(restartCallIndex).toBe(-1);

      // Dispatch takeover before polling for the host it starts.
      const takeoverCallIndex = vi
        .mocked(streamBundledTraycerCliJson)
        .mock.calls.findIndex(
          ([opts]) =>
            Array.isArray(opts.args) && opts.args.includes("--takeover"),
        );
      const takeoverOrder = vi.mocked(streamBundledTraycerCliJson).mock
        .invocationCallOrder[takeoverCallIndex];
      const readyOrder =
        vi.mocked(waitForHostReady).mock.invocationCallOrder[0];
      expect(readyOrder).toBeGreaterThan(takeoverOrder);
    });

    // The takeover fallback is down-host-only: with a host RUNNING under the
    // CLI label, the cooperative `host restart` is the right route even when
    // no registration SMAppService can ever manage - restarting makes the
    // shutdown claim a busy host can deny, whereas the takeover's install
    // boots the label out with no claim at all.
    it("with a RUNNING host, never takes over even when no registration SMAppService can manage - restarts through the CLI instead", async () => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      writePidMetadata("production", { version: "1.7.0", pid: process.pid });
      vi.mocked(registerHostLoginItem).mockResolvedValue("parked");
      vi.mocked(readHostLoginItemStatus).mockReturnValue("not-found");
      vi.mocked(readParkedRegistrationTakeover).mockResolvedValue({
        kind: "takeover",
        status: "not-found",
      });
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({ data: {} });
      vi.mocked(waitForHostReady).mockResolvedValue({
        ready: true,
        version: "1.7.0",
        pid: process.pid,
        startedAt: "2026-01-01T00:00:00.000Z",
        reason: "ready",
      });

      const outcome = await controller.installVersion("1.8.0", false);

      expect(outcome.kind).toBe("ok");
      const restartCallIndex = vi
        .mocked(streamBundledTraycerCliJson)
        .mock.calls.findIndex(
          ([opts]) =>
            Array.isArray(opts.args) &&
            opts.args[0] === "host" &&
            opts.args[1] === "restart",
        );
      expect(restartCallIndex).toBeGreaterThanOrEqual(0);
      expect(
        vi.mocked(streamBundledTraycerCliJson).mock.calls[restartCallIndex][0]
          .args,
      ).toEqual([
        "host",
        "restart",
        "--if-idle",
        "--defer-if-parked",
        "--lifecycle-origin",
        "desktop",
      ]);
      const takeoverCallIndex = vi
        .mocked(streamBundledTraycerCliJson)
        .mock.calls.findIndex(
          ([opts]) =>
            Array.isArray(opts.args) && opts.args.includes("--takeover"),
        );
      expect(takeoverCallIndex).toBe(-1);
    });

    // The takeover call itself can fail (e.g. the fallback CLI install
    // throws) - that must surface as the takeover's own failure, never as
    // the generic "no host is running to restart" message the down-host
    // no-takeover case reports.
    it("with no running host and a takeover verdict, a failing CLI takeover surfaces its own failure rather than the generic no-restart message", async () => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      // No `writePidMetadata` call: no running host.
      vi.mocked(registerHostLoginItem).mockResolvedValue("parked");
      vi.mocked(readHostLoginItemStatus).mockReturnValue("not-found");
      vi.mocked(readParkedRegistrationTakeover).mockResolvedValue({
        kind: "takeover",
        status: "not-found",
      });
      vi.mocked(streamBundledTraycerCliJson).mockRejectedValue(
        new Error("takeover exploded"),
      );

      const outcome = await controller.installVersion("1.8.0", false);

      expect(outcome.kind).not.toBe("ok");
      if (outcome.kind === "failed" || outcome.kind === "deferred") {
        expect(outcome.message).not.toContain("no host is running to restart");
      }
    });

    // `takeOverParkedRegistrationIfDown` deliberately does not thread
    // `force`: `host service install` has no force flag and the takeover is
    // cooperative by construction, so a `busy` refusal from the CLI (a host
    // appeared between the verdict and the CLI's own probe) must not be
    // reported as `busy` - that outcome advertises a Force affordance, and
    // Force would just re-run the same forceless command against the same
    // host. It is remapped to `deferred` instead, with no continuation.
    it("with no running host and a takeover verdict, an E_HOST_BUSY from the CLI takeover is reported deferred, never busy", async () => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      // No `writePidMetadata` call: no running host.
      vi.mocked(registerHostLoginItem).mockResolvedValue("parked");
      vi.mocked(readHostLoginItemStatus).mockReturnValue("not-found");
      vi.mocked(readParkedRegistrationTakeover).mockResolvedValue({
        kind: "takeover",
        status: "not-found",
      });
      // Only the TAKEOVER spawn (`--takeover`) must reject with the busy
      // error - the preceding bytes-only `host install` call (packaged-macOS
      // installVersion's first streamed command) must still succeed, or the
      // takeover/park cycle is never reached at all.
      vi.mocked(streamBundledTraycerCliJson).mockImplementation(
        async (options) =>
          options.args.includes("--takeover")
            ? Promise.reject(new TraycerCliError("E_HOST_BUSY", "host busy"))
            : { data: {} },
      );

      const outcome = await controller.installVersion("1.8.0", false);

      expect(outcome.kind).toBe("deferred");
      expect(outcome.kind).not.toBe("busy");
      if (outcome.kind === "deferred") {
        expect(outcome.message).toContain("work in progress");
      }
    });

    // An enabled login item is not "down" in the way the failure branch
    // above is - launchd can restart an enabled agent without a live pid to
    // distinguish readiness from, so this falls through to the same CLI
    // restart cycle a running host uses instead of failing immediately.
    it("with no running host but an ENABLED login item, kickstarts it through the CLI restart and reports activated", async () => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      // No `writePidMetadata` call: no running host, so `prePid` resolves
      // `null` - but the login item still reads `enabled`.
      vi.mocked(registerHostLoginItem).mockResolvedValue("parked");
      vi.mocked(readHostLoginItemStatus).mockReturnValue("enabled");
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: { restarted: true },
      });
      vi.mocked(waitForHostReady).mockResolvedValue({
        ready: true,
        version: "1.7.0",
        pid: process.pid,
        startedAt: "2026-01-01T00:00:00.000Z",
        reason: "ready",
      });

      const outcome = await controller.installVersion("1.8.0", false);

      expect(outcome.kind).toBe("ok");
      if (outcome.kind === "ok") {
        expect(outcome.value.runningActivated).toBe(true);
      }
      const restartCallIndex = vi
        .mocked(streamBundledTraycerCliJson)
        .mock.calls.findIndex(
          ([opts]) => Array.isArray(opts.args) && opts.args[1] === "restart",
        );
      expect(restartCallIndex).toBeGreaterThanOrEqual(0);
      expect(
        vi.mocked(streamBundledTraycerCliJson).mock.calls[restartCallIndex][0]
          .args,
      ).toEqual([
        "host",
        "restart",
        "--if-idle",
        "--defer-if-parked",
        "--lifecycle-origin",
        "desktop",
      ]);
      expect(waitForHostReady).toHaveBeenCalled();
    });

    it("with no running host but an ENABLED login item, force:true restarts with --force instead of --if-idle", async () => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      // No `writePidMetadata` call: no running host, so `prePid` resolves
      // `null` - but the login item still reads `enabled`.
      vi.mocked(registerHostLoginItem).mockResolvedValue("parked");
      vi.mocked(readHostLoginItemStatus).mockReturnValue("enabled");
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: { restarted: true },
      });
      vi.mocked(waitForHostReady).mockResolvedValue({
        ready: true,
        version: "1.7.0",
        pid: process.pid,
        startedAt: "2026-01-01T00:00:00.000Z",
        reason: "ready",
      });

      const outcome = await controller.installVersion("1.8.0", true);

      expect(outcome.kind).toBe("ok");
      const restartCallIndex = vi
        .mocked(streamBundledTraycerCliJson)
        .mock.calls.findIndex(
          ([opts]) => Array.isArray(opts.args) && opts.args[1] === "restart",
        );
      expect(restartCallIndex).toBeGreaterThanOrEqual(0);
      expect(
        vi.mocked(streamBundledTraycerCliJson).mock.calls[restartCallIndex][0]
          .args,
      ).toEqual([
        "host",
        "restart",
        "--force",
        "--defer-if-parked",
        "--lifecycle-origin",
        "desktop",
      ]);
    });

    // A host that is DOWN because its login item is toggled off is a
    // DIFFERENT failure from "no host is running to restart": `host doctor`
    // cannot fix a login item macOS is refusing to run, only re-enabling it
    // in System Settings can. The park guard names that condition directly
    // instead of pointing at the wrong remedy.
    it("with no running host and a login item that requires approval, fails with the System Settings approval guidance instead of pointing at host doctor", async () => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      // No `writePidMetadata` call: no running host, so `prePid` resolves
      // `null` and there is nothing to restart onto.
      vi.mocked(registerHostLoginItem).mockResolvedValue("parked");
      vi.mocked(readHostLoginItemStatus).mockReturnValue("requires-approval");
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({ data: {} });

      const outcome = await controller.installVersion("1.8.0", false);

      expect(outcome.kind).toBe("failed");
      if (outcome.kind === "failed") {
        // `approvalRequiredMessage()` (host-controller.ts) is the sole
        // canonical copy for this state and is not exported, so this is the
        // exact literal it returns - asserted in full so the "no host is
        // running" message text (a substring match would let through) is
        // provably absent, not merely unmatched.
        expect(outcome.message).toBe(
          "Traycer's background host is registered but disabled by macOS. " +
            "Open System Settings → General → Login Items & Extensions and turn on " +
            'Traycer under "Allow in the Background", then click Retry.',
        );
        expect(outcome.message).not.toContain("host doctor");
      }
      const restartCallIndex = vi
        .mocked(streamBundledTraycerCliJson)
        .mock.calls.findIndex(
          ([opts]) => Array.isArray(opts.args) && opts.args[1] === "restart",
        );
      expect(restartCallIndex).toBe(-1);
      expect(waitForHostReady).not.toHaveBeenCalled();
    });

    it("force:true restarts with the CLI's --force (skips the cooperative shutdown claim a busy host would deny), never merely without --if-idle", async () => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      writePidMetadata("production", { version: "1.7.0", pid: process.pid });
      vi.mocked(registerHostLoginItem).mockResolvedValue("parked");
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({ data: {} });
      vi.mocked(waitForHostReady).mockResolvedValue({
        ready: true,
        version: "1.7.0",
        pid: process.pid,
        startedAt: "2026-01-01T00:00:00.000Z",
        reason: "ready",
      });

      const outcome = await controller.installVersion("1.8.0", true);

      expect(outcome.kind).toBe("ok");
      const restartCallIndex = vi
        .mocked(streamBundledTraycerCliJson)
        .mock.calls.findIndex(
          ([opts]) => Array.isArray(opts.args) && opts.args[1] === "restart",
        );
      expect(restartCallIndex).toBeGreaterThanOrEqual(0);
      expect(
        vi.mocked(streamBundledTraycerCliJson).mock.calls[restartCallIndex][0]
          .args,
      ).toEqual([
        "host",
        "restart",
        "--force",
        "--defer-if-parked",
        "--lifecycle-origin",
        "desktop",
      ]);
    });

    it("the CLI defers for a concurrently parked activation: reports deferred and never waits for readiness of a host it did not relaunch", async () => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      writePidMetadata("production", { version: "1.7.0", pid: process.pid });
      vi.mocked(registerHostLoginItem).mockResolvedValue("parked");
      vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) =>
        Array.isArray(opts.args) && opts.args[1] === "restart"
          ? {
              data: {
                restarted: false,
                deferredForParkedActivation: true,
              },
            }
          : { data: {} },
      );

      const outcome = await controller.installVersion("1.8.0", false);

      expect(outcome.kind).toBe("deferred");
      expect(waitForHostReady).not.toHaveBeenCalled();
    });

    // `registerService` promises a REGISTERED login item, which is a different
    // promise from the activation cycle's "the committed bytes are running".
    // A park attempted nothing, so the item is whatever it was before; only
    // an item that already reads `enabled` can honestly be reported as
    // registered, and nothing else may be restarted on the way to a failure.
    it("registerService: a park over an ENABLED login item restarts the running host and reports registered", async () => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      writePidMetadata("production", { version: "1.7.0", pid: process.pid });
      vi.mocked(registerHostLoginItem).mockResolvedValue("parked");
      vi.mocked(readHostLoginItemStatus).mockReturnValue("enabled");
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({ data: {} });
      vi.mocked(waitForHostReady).mockResolvedValue({
        ready: true,
        version: "1.7.0",
        pid: process.pid,
        startedAt: "2026-01-01T00:00:00.000Z",
        reason: "ready",
      });

      const outcome = await controller.registerService({ kind: "background" });

      expect(outcome).toEqual({ kind: "ok", value: { registered: true } });
      expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
        expect.objectContaining({
          args: [
            "host",
            "restart",
            "--if-idle",
            "--defer-if-parked",
            "--lifecycle-origin",
            "desktop",
          ],
        }),
      );
    });

    it("registerService: a park over a REQUIRES-APPROVAL login item fails with the approval message and restarts nothing", async () => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      writePidMetadata("production", { version: "1.7.0", pid: process.pid });
      vi.mocked(registerHostLoginItem).mockResolvedValue("parked");
      vi.mocked(readHostLoginItemStatus).mockReturnValue("requires-approval");
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({ data: {} });

      const outcome = await controller.registerService({ kind: "background" });

      expect(outcome.kind).toBe("failed");
      if (outcome.kind === "failed") {
        expect(outcome.message).toMatch(/System Settings|approv/i);
      }
      expect(streamBundledTraycerCliJson).not.toHaveBeenCalled();
      expect(waitForHostReady).not.toHaveBeenCalled();
    });

    it("registerService: a park over a NOT-FOUND login item fails naming the status and restarts nothing", async () => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      writePidMetadata("production", { version: "1.7.0", pid: process.pid });
      vi.mocked(registerHostLoginItem).mockResolvedValue("parked");
      vi.mocked(readHostLoginItemStatus).mockReturnValue("not-found");
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({ data: {} });

      const outcome = await controller.registerService({ kind: "background" });

      expect(outcome.kind).toBe("failed");
      if (outcome.kind === "failed") {
        expect(outcome.message).toContain("status=not-found");
      }
      expect(streamBundledTraycerCliJson).not.toHaveBeenCalled();
    });

    // Contrasts with the test immediately above: with NO running host and a
    // takeover verdict, `registerService`'s promise ("registered") can still
    // be kept - the CLI-owned LaunchAgent becomes the only registration this
    // machine can have, which is exactly what installing it accomplishes.
    it("registerService: a park over a NOT-FOUND login item with NO running host and a takeover verdict succeeds via the CLI takeover", async () => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      // No `writePidMetadata` call: no running host.
      vi.mocked(registerHostLoginItem).mockResolvedValue("parked");
      vi.mocked(readHostLoginItemStatus).mockReturnValue("not-found");
      vi.mocked(readParkedRegistrationTakeover).mockResolvedValue({
        kind: "takeover",
        status: "not-found",
      });
      // The recovered host must publish the runtime the committed install
      // expects - the beforeEach default (1.0.0) would rightly be rejected.
      vi.mocked(waitForHostReady).mockResolvedValue({
        ready: true,
        version: "1.7.0",
        pid: 1,
        startedAt: "2026-01-01T00:00:00.000Z",
        reason: "ready",
      });

      const outcome = await controller.registerService({ kind: "background" });

      expect(outcome).toEqual({ kind: "ok", value: { registered: true } });
      const takeoverCalls = vi
        .mocked(streamBundledTraycerCliJson)
        .mock.calls.filter(
          ([opts]) =>
            Array.isArray(opts.args) && opts.args.includes("--takeover"),
        );
      expect(takeoverCalls).toHaveLength(1);
      expect(takeoverCalls[0][0].args).toEqual([
        "host",
        "service",
        "install",
        "--takeover",
        "--desktop-register-over-park",
        "--lifecycle-origin",
        "desktop",
      ]);
    });
  });

  // An old process can still answer pings after ensure installs new bytes.
  it("activates when ensure reports a non-noop action even though a stale old process is still reachable", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    // Bytes for 1.8.0 were just installed (unactivated), but the OLD 1.7.0
    // process is still genuinely alive and reachable - this is exactly the
    // state that used to mask the just-installed bytes from activation.
    writeInstallRecord("production", {
      version: "1.8.0",
      runtimeVersion: null,
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { action: "installed", version: "1.8.0", runtimeVersion: null },
    });

    await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );

    expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
  });

  it("activates when force is set even though ensure reports noop and the host is already reachable", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { action: "noop", version: "1.7.0", runtimeVersion: "1.7.0" },
    });

    await controller.convergeReady(
      true,
      { kind: "background" },
      "keep-installed",
    );

    expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
  });

  // The force-kill repair: a host killed outright leaves its pid.json behind
  // naming a pid the kernel has reaped. The bytes are intact, so the
  // bytes-only `ensure` is a `noop` and this activation cycle is the only
  // thing that can start a host again - but nothing answers the recorded
  // endpoint, and `probeHostActivityBusy` folds a refused connection into
  // `busy` by design. Treating that as activity would prevent registration
  // and leave the host down.
  it("registers the login item when the only pid.json names a process that has exited", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    // What the real probe answers for a loopback endpoint nothing serves.
    vi.mocked(probeHostActivityBusy).mockResolvedValue(true);
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.7.0",
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });
    // What registering the agent does on a real machine: launchd starts the
    // host, which publishes its own live record over the dead one. Until
    // then every "is a host running" read sees only the stale pid.
    let registered = false;
    vi.mocked(registerHostLoginItem).mockImplementation(async () => {
      writePidMetadata("production", { version: "1.7.0", pid: process.pid });
      registered = true;
      return "enabled";
    });
    const controller = newControllerWithReachability(
      "production",
      async () => registered,
    );
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", {
      version: "1.7.0",
      pid: await exitedChildPid(),
    });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { action: "noop", version: "1.7.0", runtimeVersion: "1.7.0" },
    });

    const outcome = await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );

    expect(outcome).toEqual({
      kind: "ok",
      value: { running: true, version: "1.7.0" },
    });
    expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
  });

  it("registerService uses the CLI on non-macOS and the login-item helper on packaged macOS", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(false);
    const cliController = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    await cliController.registerService({ kind: "background" });
    expect(runBundledTraycerCliJson).not.toHaveBeenCalled();
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.arrayContaining([
          "host",
          "service",
          "install",
          "--lifecycle-origin",
          "desktop",
        ]),
      }),
    );
    expect(waitForHostReady).toHaveBeenCalledTimes(1);
    expect(registerHostLoginItem).not.toHaveBeenCalled();

    vi.clearAllMocks();
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    vi.mocked(registerHostLoginItem).mockResolvedValue("enabled");
    const macController = newController("production");
    await macController.registerService({ kind: "background" });
    expect(runBundledTraycerCliJson).not.toHaveBeenCalled();
    expect(streamBundledTraycerCliJson).not.toHaveBeenCalled();
    expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
    expect(waitForHostReady).toHaveBeenCalledTimes(1);
  });

  it("deregisterService streams `host service uninstall` on non-macOS rather than running it under the flat JSON timeout", async () => {
    // On Windows the uninstall stops the host through the bounded
    // scan-then-kill loop, whose worst case is several 30 s scans and kill
    // scripts plus `schtasks /End` before `/Delete`. The run path's flat
    // 45 s budget would SIGKILL the CLI mid-loop and leave the host
    // half-stopped with its task still registered; the streaming path's idle
    // timeout (re-armed by output, ten minutes) is what `host restart`
    // already relies on for the same loop.
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(false);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });

    const outcome = await controller.deregisterService();

    expect(outcome).toEqual({ kind: "ok", value: { registered: false } });
    expect(runBundledTraycerCliJson).not.toHaveBeenCalled();
    expect(streamBundledTraycerCliJson).toHaveBeenCalledTimes(1);
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({ args: ["host", "service", "uninstall"] }),
    );
  });

  // ---------------------------------------------------------------------------
  // `refreshServiceDefinition` - `host service refresh` on the exclusive
  // mutation lane, flat (never streamed: the verb emits no progress). Brings
  // the registered service definition to the bundled CLI's current launcher
  // WITHOUT starting, stopping or restarting anything.
  // ---------------------------------------------------------------------------
  describe("refreshServiceDefinition", () => {
    it("runs `host service refresh` exactly once, flat (not streamed), on the mutation lane", async () => {
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      const gate = deferred<unknown>();
      vi.mocked(runBundledTraycerCliJson).mockReturnValueOnce(gate.promise);

      const outcomePromise = controller.refreshServiceDefinition();
      await vi.waitFor(() => {
        expect(runBundledTraycerCliJson).toHaveBeenCalledTimes(1);
      });
      expect(controller.lifecycleAdmissionBlock).toEqual({
        kind: "mutation",
        lane: {
          kind: "refreshService",
          progress: null,
          startedAt: expect.any(String),
        },
      });
      expect(runBundledTraycerCliJson).toHaveBeenCalledWith([
        "host",
        "service",
        "refresh",
      ]);
      expect(streamBundledTraycerCliJson).not.toHaveBeenCalled();

      gate.resolve({
        label: "traycer",
        environment: "production",
        result: { kind: "current" },
      });
      const outcome = await outcomePromise;
      expect(outcome).toEqual({
        kind: "ok",
        value: { result: "current", appliesAt: null },
      });
      expect(controller.lifecycleAdmissionBlock).toBeNull();
    });

    it('parses a refreshed/next-login payload to {result: "refreshed", appliesAt: "next-login"}', async () => {
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      vi.mocked(runBundledTraycerCliJson).mockResolvedValueOnce({
        label: "traycer",
        environment: "production",
        result: {
          kind: "refreshed",
          form: "launcher-file",
          appliesAt: "next-login",
        },
      });

      const outcome = await controller.refreshServiceDefinition();

      expect(outcome).toEqual({
        kind: "ok",
        value: { result: "refreshed", appliesAt: "next-login" },
      });
    });

    it("resolves failed (never rejects) on a result shape outside the three recognized arms", async () => {
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      vi.mocked(runBundledTraycerCliJson).mockResolvedValueOnce({
        label: "traycer",
        environment: "production",
        result: { kind: "unexpected-future-kind" },
      });

      const outcome = await controller.refreshServiceDefinition();

      expect(outcome).toEqual({
        kind: "failed",
        message: expect.stringContaining("unrecognized"),
        errorCode: null,
      });
    });

    it("classifies a subprocess error (E_HOST_BUSY -> busy/retry-with-force)", async () => {
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      vi.mocked(runBundledTraycerCliJson).mockRejectedValueOnce(
        new TraycerCliError("E_HOST_BUSY", "host busy"),
      );

      const outcome = await controller.refreshServiceDefinition();

      expect(outcome).toEqual({
        kind: "busy",
        continuation: "retry-with-force",
        message: expect.stringContaining("work in progress"),
      });
    });
  });

  // ---- user-repair reprovision intent -------------------------------------
  //
  // These pin the half of a Doctor lifecycle repair that the IPC handler
  // deliberately does NOT do. Both repair routes hand the controller a
  // `user-repair` intent instead of clearing the sentinel and checking
  // identity themselves — the queued one because its wait is unbounded, the
  // watched one because an await between its lane test and its submit would
  // reopen the window the test exists to close.

  it("does not dispatch launch apply when a save turns permission off during invocation resolution", async () => {
    let allowed = true;
    const controller = newControllerWithLifecycle(
      fakeHostLifecycle(),
      async () => true,
      async () => allowed,
    );
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    const invocation = deferred<{ command: string; args: string[] }>();
    vi.mocked(resolveBundledTraycerCliInvocation).mockReturnValueOnce(
      invocation.promise,
    );
    const observed: Array<string | null> = [];
    controller.onMutationStatus((status) =>
      observed.push(status?.kind ?? null),
    );
    const apply = controller.applyStaged("launch", false);
    await vi.waitFor(() =>
      expect(resolveBundledTraycerCliInvocation).toHaveBeenCalled(),
    );
    await duringHostPolicyWrite("local-host", async () => {
      allowed = false;
    });
    invocation.resolve({ command: "fixture", args: [] });
    await apply;
    expect(streamBundledTraycerCliJson).not.toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.arrayContaining(["host", "apply"]),
      }),
    );
    expect((await controller.getStatus()).mutation).toBeNull();
    expect(observed).not.toContain("apply");
  });

  it("keeps apply status private while permission is pending and publishes before a granted spawn", async () => {
    let decide: ((value: boolean) => void) | undefined;
    const controller = newControllerWithLifecycle(
      fakeHostLifecycle(),
      async () => true,
      () =>
        new Promise<boolean>((resolve) => {
          decide = resolve;
        }),
    );
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    const observed: Array<string | null> = [];
    controller.onMutationStatus((status) =>
      observed.push(status?.kind ?? null),
    );
    vi.mocked(resolveBundledTraycerCliInvocation).mockResolvedValue({
      command: "fixture",
      args: [],
    });
    let spawnSawPublishedApply = false;
    let spawnUsedResolvedInvocation = false;
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("apply")) {
        spawnSawPublishedApply = observed.includes("apply");
        spawnUsedResolvedInvocation = opts.invocation?.command === "fixture";
      }
      return { data: {} };
    });
    const pending = controller.applyStaged("launch", false);
    await vi.waitFor(() => expect(decide).toBeDefined());
    expect((await controller.getStatus()).mutation).toBeNull();
    expect(observed).not.toContain("apply");
    decide?.(true);
    await pending;
    expect(spawnSawPublishedApply).toBe(true);
    expect(spawnUsedResolvedInvocation).toBe(true);
  });

  it("background ensure uses preserve-installed when a save turns permission off during invocation resolution", async () => {
    let allowed = true;
    const controller = newControllerWithLifecycle(
      fakeHostLifecycle(),
      async () => true,
      async () => allowed,
    );
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    const invocation = deferred<{ command: string; args: string[] }>();
    vi.mocked(resolveBundledTraycerCliInvocation).mockReturnValueOnce(
      invocation.promise,
    );
    const ensure = controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );
    await vi.waitFor(() =>
      expect(resolveBundledTraycerCliInvocation).toHaveBeenCalled(),
    );
    await duringHostPolicyWrite("local-host", async () => {
      allowed = false;
    });
    invocation.resolve({ command: "fixture", args: [] });
    await ensure;
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.arrayContaining(["--desktop-preserve-installed"]),
      }),
    );
  });

  it("background converge preserves installed bytes when automatic updates are off, while Doctor keeps explicit keep-installed", async () => {
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    const background = newControllerWithLifecycle(
      fakeHostLifecycle(),
      async () => true,
      async () => false,
    );
    await background.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.arrayContaining([
          "--keep-installed",
          "--desktop-preserve-installed",
        ]),
      }),
    );

    expect(streamBundledTraycerCliJson).not.toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.arrayContaining(["--desktop-retry-repair"]),
      }),
    );
    vi.mocked(streamBundledTraycerCliJson).mockClear();
    await background.convergeReady(
      false,
      { kind: "background", retry: true },
      "keep-installed",
    );
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.arrayContaining([
          "--desktop-retry-repair",
          "--desktop-preserve-installed",
        ]),
      }),
    );

    vi.mocked(streamBundledTraycerCliJson).mockClear();
    const doctor = newControllerWithLifecycle(
      fakeHostLifecycle(),
      async () => true,
      async () => false,
    );
    await doctor.convergeReady(
      false,
      {
        kind: "user-repair",
        targetHostId: "local-host",
        guard: () => Promise.resolve({ kind: "proceed" }),
      },
      "keep-installed",
    );
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.arrayContaining([
          "--keep-installed",
          "--desktop-retry-repair",
        ]),
      }),
    );
    expect(streamBundledTraycerCliJson).not.toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.arrayContaining(["--desktop-preserve-installed"]),
      }),
    );
  });

  it("a user-repair converge clears the removal sentinel at the head of the lane", async () => {
    // The bug this closes: `convergeReady` short-circuits to
    // ok/{running:false} while the sentinel is set, so "Install host" on a
    // removed host reported "Fix applied" having installed nothing.
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(false);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    await markHostRemovedByUser();
    expect(await isHostRemovedByUser()).toBe(true);

    const outcome = await controller.convergeReady(
      false,
      {
        kind: "user-repair",
        targetHostId: "local-host",
        guard: () => Promise.resolve({ kind: "proceed" }),
      },
      "keep-installed",
    );

    // Not merely "the sentinel is gone afterwards" — the converge must have
    // actually RUN. A short-circuit would also leave kind "ok".
    expect(await isHostRemovedByUser()).toBe(false);
    expect(streamBundledTraycerCliJson).toHaveBeenCalled();
    expect(outcome.kind).toBe("ok");
  });

  it("holds the incomplete mark against an Install from another window while removal is pending", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    const removalStarted = Promise.withResolvers<void>();
    const finishRemoval =
      Promise.withResolvers<StreamTraycerCliResult<unknown>>();
    vi.mocked(streamBundledTraycerCliJson).mockImplementation((opts) => {
      if (opts.args.includes("--prepare-removal")) {
        return Promise.resolve({ data: { stopped: true } });
      }
      removalStarted.resolve();
      return finishRemoval.promise;
    });

    const removing = controller.removeTraycer();
    await removalStarted.promise;
    expect(await isHostRemovedByUser()).toBe(true);

    const install = await controller.installVersion("1.8.0", false);

    expect(install).toMatchObject({ kind: "deferred" });
    expect(streamBundledTraycerCliJson).toHaveBeenCalledTimes(2);
    await expect(controller.clearRemoval()).rejects.toThrow("Work in progress");
    expect(await readHostRemovalState()).toEqual({
      removedByUser: true,
      removalIncomplete: true,
    });
    finishRemoval.resolve({
      data: {
        removedInstallDir: false,
        serviceUninstalled: false,
        serviceRegistrationRetained: null,
        serviceWarning: null,
      },
    });
    await expect(removing).resolves.toMatchObject({
      kind: "ok",
      value: {
        removedHost: false,
        deregisteredService: false,
        serviceRegistrationRetained: null,
      },
    });
    __resetHostRemovalStateForTest();
    expect(await readHostRemovalState()).toEqual({
      removedByUser: true,
      removalIncomplete: true,
    });
  });
  // With keep-installed, user repair restores liveness. The CLI checks
  // holds under its mutation lock for apply --respect-hold. A pinned
  // minimum can request a different version.
  it("a user-repair converge always passes --keep-installed (liveness-only, unconditionally)", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(false);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });

    await controller.convergeReady(
      false,
      {
        kind: "user-repair",
        targetHostId: "local-host",
        guard: () => Promise.resolve({ kind: "proceed" }),
      },
      "keep-installed",
    );

    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.arrayContaining(["--keep-installed"]),
      }),
    );
  });

  it("a user-repair converge on packaged macOS also passes --keep-installed", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.2.0",
      runtimeVersion: "1.2.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { running: true, version: "1.2.0", action: "noop" },
    });

    await controller.convergeReady(
      false,
      {
        kind: "user-repair",
        targetHostId: "local-host",
        guard: () => Promise.resolve({ kind: "proceed" }),
      },
      "keep-installed",
    );

    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.arrayContaining(["--keep-installed"]),
      }),
    );
  });

  // Doctor's "Install host" repair (`converge-latest`) is the ONE explicit,
  // version-seeking converge - it must NOT keep a too-old host installed, so
  // it requests `pinned-minimum` and the CLI-owned route omits
  // `--keep-installed` entirely (unlike every `keep-installed` case above).
  it("a user-repair with pinned-minimum omits --keep-installed (CLI-owned route)", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(false);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.2.0",
      runtimeVersion: "1.2.0",
    });

    await controller.convergeReady(
      false,
      {
        kind: "user-repair",
        targetHostId: "local-host",
        guard: () => Promise.resolve({ kind: "proceed" }),
      },
      "pinned-minimum",
    );

    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.not.arrayContaining(["--keep-installed"]),
      }),
    );
  });

  it("a user-repair with pinned-minimum omits --keep-installed (packaged-mac route)", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.2.0",
      runtimeVersion: "1.2.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { running: true, version: "1.4.0", action: "installed" },
    });

    await controller.convergeReady(
      false,
      {
        kind: "user-repair",
        targetHostId: "local-host",
        guard: () => Promise.resolve({ kind: "proceed" }),
      },
      "pinned-minimum",
    );

    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.not.arrayContaining(["--keep-installed"]),
      }),
    );
  });

  it("a user-repair whose guard abandons mutates nothing", async () => {
    // The host was replaced while the repair waited in the lane. Nothing may
    // run — and critically the sentinel must NOT be cleared, since clearing
    // it is itself a write against whichever host is now current.
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    await markHostRemovedByUser();

    const outcome = await controller.convergeReady(
      false,
      {
        kind: "user-repair",
        targetHostId: "local-host",
        guard: () =>
          Promise.resolve({ kind: "abandon", message: "host changed" }),
      },
      "keep-installed",
    );

    // `abandoned`, not `failed`: the refusal classification travels in the
    // settled outcome so every coalesced waiter reads the same verdict, and
    // so the Doctor console can render it as "declined" instead of counting
    // it toward its recurrence lock.
    expect(outcome).toEqual({ kind: "abandoned", message: "host changed" });
    expect(streamBundledTraycerCliJson).not.toHaveBeenCalled();
    expect(await isHostRemovedByUser()).toBe(true);
  });

  it("the guard is asked at the head of the lane, not when the repair is submitted", async () => {
    // The whole point of moving the check into the controller. The repair is
    // submitted while an install holds the lane; the guard must not run until
    // that install has finished and this job reaches the head.
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    const installGate = deferred<void>();
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async () => {
      await installGate.promise;
      return { data: { action: "noop", version: "1.7.0" } };
    });
    const occupy = controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );

    let guardAsked = false;
    const repair = controller.registerService({
      kind: "user-repair",
      targetHostId: "local-host",
      guard: () => {
        guardAsked = true;
        return Promise.resolve({ kind: "proceed" });
      },
    });

    await vi.waitFor(() => {
      expect(streamBundledTraycerCliJson).toHaveBeenCalled();
    });
    expect(guardAsked).toBe(false);

    installGate.resolve();
    await occupy;
    await repair;
    expect(guardAsked).toBe(true);
  });

  it("a user-repair does not coalesce onto a background job of the same shape", async () => {
    // Coalescing is keyed on the intent for this reason: a repair that joined
    // a background converge would inherit its policy and silently skip both
    // the guard and the sentinel clear — the same shape as the pending-login-
    // item bug where the joiner's policy was discarded.
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    await markHostRemovedByUser();

    const background = controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );
    let guardAsked = false;
    const repair = controller.convergeReady(
      false,
      {
        kind: "user-repair",
        targetHostId: "local-host",
        guard: () => {
          guardAsked = true;
          return Promise.resolve({ kind: "proceed" });
        },
      },
      "keep-installed",
    );

    expect(await background).toEqual({
      kind: "ok",
      value: { running: false, version: null },
    });
    await repair;
    // Had they coalesced, the repair would have resolved the background
    // job's short-circuit and never asked.
    expect(guardAsked).toBe(true);
    expect(await isHostRemovedByUser()).toBe(false);
  });

  // The version policy is in the coalesce key for the same reason the intent
  // is: a version-seeking "Install host" repair (`pinned-minimum`) that
  // joined a queued liveness converge (`keep-installed`) would inherit that
  // job's policy and report "applied" having moved nothing.
  it("two concurrent user-repairs for the same host with DIFFERENT version policies do not coalesce", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    const streamedArgs: (readonly string[])[] = [];
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      streamedArgs.push(opts.args);
      return {
        data: { running: true, version: "1.7.0", action: "noop" },
      };
    });

    const keepInstalled = controller.convergeReady(
      false,
      {
        kind: "user-repair",
        targetHostId: "local-host",
        guard: () => Promise.resolve({ kind: "proceed" }),
      },
      "keep-installed",
    );
    const pinnedMinimum = controller.convergeReady(
      false,
      {
        kind: "user-repair",
        targetHostId: "local-host",
        guard: () => Promise.resolve({ kind: "proceed" }),
      },
      "pinned-minimum",
    );

    await keepInstalled;
    await pinnedMinimum;

    // Two genuinely separate jobs, each honoring its OWN policy - not one
    // job whose CLI call ran once under whichever policy joined first.
    expect(streamedArgs).toHaveLength(2);
    expect(streamedArgs.some((args) => args.includes("--keep-installed"))).toBe(
      true,
    );
    expect(
      streamedArgs.some((args) => !args.includes("--keep-installed")),
    ).toBe(true);
  });

  it("two concurrent user-repairs for the same host with the SAME version policy still coalesce onto one job", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    let cliCalls = 0;
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async () => {
      cliCalls += 1;
      return {
        data: { running: true, version: "1.7.0", action: "noop" },
      };
    });
    let secondGuardAsked = false;

    const first = controller.convergeReady(
      false,
      {
        kind: "user-repair",
        targetHostId: "local-host",
        guard: () => Promise.resolve({ kind: "proceed" }),
      },
      "keep-installed",
    );
    const second = controller.convergeReady(
      false,
      {
        kind: "user-repair",
        targetHostId: "local-host",
        guard: () => {
          secondGuardAsked = true;
          return Promise.resolve({ kind: "proceed" });
        },
      },
      "keep-installed",
    );

    await first;
    await second;

    expect(cliCalls).toBe(1);
    // Proves the two really were ONE job - the joiner's own guard never ran.
    expect(secondGuardAsked).toBe(false);
  });

  it("two coalesced user-repairs for the same host both receive the guard's refusal", async () => {
    // Two windows submit the identical repair for the same host; the second
    // JOINS the first's in-flight job, so only the first intent's guard ever
    // runs. The refusal must ride the SHARED settled outcome — as the
    // `abandoned` arm — because any state parked with one caller is dead for
    // the other, which would then misread the result as a genuine failure
    // and count it toward the Doctor console's recurrence lock.
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    const guardGate = deferred<ReprovisionGuardVerdict>();
    const first = controller.convergeReady(
      false,
      {
        kind: "user-repair",
        targetHostId: "local-host",
        guard: () => guardGate.promise,
      },
      "keep-installed",
    );
    let secondGuardAsked = false;
    const second = controller.convergeReady(
      false,
      {
        kind: "user-repair",
        targetHostId: "local-host",
        guard: () => {
          secondGuardAsked = true;
          return Promise.resolve({ kind: "proceed" });
        },
      },
      "keep-installed",
    );

    guardGate.resolve({ kind: "abandon", message: "host changed" });
    await expect(first).resolves.toEqual({
      kind: "abandoned",
      message: "host changed",
    });
    await expect(second).resolves.toEqual({
      kind: "abandoned",
      message: "host changed",
    });
    // Proves the two really were ONE job — the joiner's own guard never ran.
    expect(secondGuardAsked).toBe(false);
    expect(streamBundledTraycerCliJson).not.toHaveBeenCalled();
  });

  it("a queued user-repair restart asks its guard at the head of the lane and abandons after a host swap", async () => {
    // A restart queues exactly like the reprovisions, so the identity
    // question must be answered when the restart is about to FIRE, not when
    // it was submitted: the host it named can be replaced while it waits
    // behind an install, and a forced restart against the replacement kills
    // sessions nobody asked about.
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    const installGate = deferred<void>();
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async () => {
      await installGate.promise;
      return { data: { action: "noop", version: "1.7.0" } };
    });
    const occupy = controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );

    let guardAsked = false;
    const restart = controller.respawn(
      {
        kind: "user-repair",
        targetHostId: "local-host",
        guard: () => {
          guardAsked = true;
          return Promise.resolve({ kind: "abandon", message: "host changed" });
        },
      },
      "force",
    );

    await vi.waitFor(() => {
      expect(streamBundledTraycerCliJson).toHaveBeenCalled();
    });
    expect(guardAsked).toBe(false);

    installGate.resolve();
    await occupy;
    await expect(restart).resolves.toEqual({
      kind: "abandoned",
      message: "host changed",
    });
    expect(guardAsked).toBe(true);
    // The restart itself never ran — the only CLI traffic was the converge
    // that occupied the lane.
    const restartCalls = vi
      .mocked(streamBundledTraycerCliJson)
      .mock.calls.filter((call) => call[0].args.includes("restart"));
    expect(restartCalls).toEqual([]);
  });

  it("an unresponsive-host restart queued behind a mutation is abandoned, with no restart, when the host answers again before the job owns the lane (traycer#1563 D3a)", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    const installGate = deferred<void>();
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async () => {
      await installGate.promise;
      return { data: { action: "noop", version: "1.7.0" } };
    });
    const occupy = controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );

    // The verdict names offer 3 for pid 4242 when the restart is submitted;
    // the monitor's fresh look is asked only once the job owns the lane.
    const asked: Array<{ pid: number; offerId: number }> = [];
    let answers = false;
    setLocalHostStillUnresponsiveCheck(async (offer) => {
      asked.push(offer);
      return answers ? null : { pid: 4242, startIdentity: "linux:boot-a 4242" };
    });
    publishLocalHostUnresponsive({
      pid: 4242,
      offerId: 3,
      unreachableForMs: 600_000,
    });
    try {
      const restart = controller.respawn(
        unresponsiveHostRestartIntent({ pid: 4242, offerId: 3 }),
        "force",
      );
      await vi.waitFor(() => {
        expect(streamBundledTraycerCliJson).toHaveBeenCalled();
      });
      expect(asked).toEqual([]);

      // The host answers again while the restart waits behind the install.
      answers = true;
      installGate.resolve();
      await occupy;

      await expect(restart).resolves.toEqual({
        kind: "abandoned",
        message:
          "The host started responding again or was replaced, so it was not restarted.",
      });
      expect(asked).toEqual([{ pid: 4242, offerId: 3 }]);
      const restartCalls = vi
        .mocked(streamBundledTraycerCliJson)
        .mock.calls.filter((call) => call[0].args.includes("restart"));
      expect(restartCalls).toEqual([]);
    } finally {
      setLocalHostStillUnresponsiveCheck(null);
      publishLocalHostUnresponsive(null);
    }
  });

  // The guard above runs at the head of the lane, but the host is stopped a
  // few steps later: past the continuation lookup and, for the CLI route,
  // past the command's wait for its lifecycle lock (up to 30s). A restart
  // confirmed for one host process carries that process to the CLI, which
  // checks it again once it holds the lock.
  describe("a restart confirmed for one host process", () => {
    const CONFIRMED_HOST = { pid: 4242, startIdentity: "linux:boot-a 4242" };
    const BOUND_ARGS = [
      "--expect-host-pid",
      "4242",
      "--expect-host-start-identity",
      "linux:boot-a 4242",
      "--lifecycle-origin",
      "desktop",
    ];

    function confirmedFor(
      host: typeof CONFIRMED_HOST,
    ): LocalHostMutationIntent {
      return {
        kind: "user-repair",
        targetHostId: "local-host",
        guard: async () => ({ kind: "proceed-for-host", host }),
      };
    }

    function stageInstalledHost(): HostController {
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      return controller;
    }

    it("passes the confirmed host to the forced CLI restart", async () => {
      const controller = stageInstalledHost();
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: { activated: true },
      });

      const outcome = await controller.respawn(
        confirmedFor(CONFIRMED_HOST),
        "force",
      );

      expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
      expect(streamBundledTraycerCliJson).toHaveBeenCalledTimes(1);
      expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
        expect.objectContaining({
          args: [
            "host",
            "restart",
            "--force",
            "--defer-if-parked",
            ...BOUND_ARGS,
          ],
        }),
      );
    });

    it("passes the confirmed host to the idle-only CLI restart", async () => {
      const controller = stageInstalledHost();
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: { activated: true },
      });

      await controller.respawn(confirmedFor(CONFIRMED_HOST), "if-idle");

      expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
        expect.objectContaining({
          args: [
            "host",
            "restart",
            "--if-idle",
            "--defer-if-parked",
            ...BOUND_ARGS,
          ],
        }),
      );
    });

    it("carries the host an unresponsive-host offer was confirmed for, from the monitor's check to the CLI", async () => {
      const controller = stageInstalledHost();
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: { activated: true },
      });
      setLocalHostStillUnresponsiveCheck(async () => CONFIRMED_HOST);
      publishLocalHostUnresponsive({
        pid: 4242,
        offerId: 3,
        unreachableForMs: 600_000,
      });
      try {
        await controller.respawn(
          unresponsiveHostRestartIntent({ pid: 4242, offerId: 3 }),
          "force",
        );
      } finally {
        setLocalHostStillUnresponsiveCheck(null);
        publishLocalHostUnresponsive(null);
      }

      expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
        expect.objectContaining({
          args: [
            "host",
            "restart",
            "--force",
            "--defer-if-parked",
            ...BOUND_ARGS,
          ],
        }),
      );
    });

    it("defers, with the host-changed message, when the CLI found another host published once it held the lock", async () => {
      const controller = stageInstalledHost();
      vi.mocked(streamBundledTraycerCliJson).mockRejectedValue(
        new TraycerCliError(
          "E_HOST_RESTART_TARGET_CHANGED",
          "the confirmed host is no longer the published one",
        ),
      );

      const outcome = await controller.respawn(
        confirmedFor(CONFIRMED_HOST),
        "force",
      );

      expect(outcome).toEqual({
        kind: "deferred",
        message: HOST_RESTART_TARGET_CHANGED_MESSAGE,
      });
    });

    it("adds no host to a restart whose guard confirmed none", async () => {
      const controller = stageInstalledHost();
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: { activated: true },
      });

      await controller.respawn(
        {
          kind: "user-repair",
          targetHostId: "local-host",
          guard: async () => ({ kind: "proceed" }),
        },
        "force",
      );

      expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
        expect.objectContaining({
          args: [
            "host",
            "restart",
            "--force",
            "--defer-if-parked",
            "--lifecycle-origin",
            "desktop",
          ],
        }),
      );
    });
  });

  it("a respawn admitted after another respawn already restarted answers restarted without a second cycle", async () => {
    // The coalesce key is intent-discriminated, so a watched user repair and
    // a menu/tray background restart for the same slot are DIFFERENT lane
    // jobs — the seam `respawnGeneration` closes. Without it the second
    // forced cycle fires immediately after the first and kills the sessions
    // that just reconnected to the fresh host.
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    const restartGate = deferred<void>();
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async () => {
      await restartGate.promise;
      return { data: { activated: true } };
    });
    const watched = controller.respawn(
      {
        kind: "user-repair",
        targetHostId: "local-host",
        guard: () => Promise.resolve({ kind: "proceed" }),
      },
      "force",
    );
    const background = controller.respawn({ kind: "background" }, "force");

    restartGate.resolve();
    await expect(watched).resolves.toEqual({
      kind: "ok",
      value: { activated: true },
    });
    await expect(background).resolves.toEqual({
      kind: "ok",
      value: { activated: true },
    });
    // ONE actual restart: the second job reported the first's completed
    // cycle as its own fulfilment instead of running another.
    expect(streamBundledTraycerCliJson).toHaveBeenCalledTimes(1);
  });

  it("a FAILED respawn does not satisfy its queued twin — the twin still runs as the retry", async () => {
    // Only a COMPLETED restart bumps the generation. A busy/failed cycle
    // never touched the host, so the queued twin must run rather than
    // report a restart that never happened.
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson)
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({ data: { activated: true } });
    const first = controller.respawn(
      {
        kind: "user-repair",
        targetHostId: "local-host",
        guard: () => Promise.resolve({ kind: "proceed" }),
      },
      "force",
    );
    const second = controller.respawn({ kind: "background" }, "force");

    await expect(first).resolves.toEqual({
      kind: "failed",
      message: expect.stringContaining("boom"),
      errorCode: null,
    });
    await expect(second).resolves.toEqual({
      kind: "ok",
      value: { activated: true },
    });
    expect(streamBundledTraycerCliJson).toHaveBeenCalledTimes(2);
  });

  it("F8b: CLI registerService treats a readiness timeout as non-converged and never reports registration success", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: false,
      version: null,
      pid: null,
      startedAt: null,
      reason: "timeout",
    });

    const outcome = await controller.registerService({ kind: "background" });

    expect(outcome.kind).toBe("failed");
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.arrayContaining([
          "host",
          "service",
          "install",
          "--lifecycle-origin",
          "desktop",
        ]),
      }),
    );
  });

  it("F8b: CLI registerService stamps a committed null-runtime record only after readiness", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: null,
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: {
        installGeneration: "service-install-command-generation",
        runtimeVersion: null,
        runtimeWasNull: true,
      },
    });
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("stamp-runtime")) return { outcome: "stamped" };
      return {};
    });

    const outcome = await controller.registerService({ kind: "background" });

    expect(outcome.kind).toBe("ok");
    expect(waitForHostReady).toHaveBeenCalledTimes(1);
    expect(runBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.arrayContaining(["host", "stamp-runtime"]),
    );
  });

  it("F8b: packaged-macOS registerService routes requires-approval to Doctor instead of reporting success", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    vi.mocked(registerHostLoginItem).mockResolvedValue("requires-approval");
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });

    const outcome = await controller.registerService({ kind: "background" });

    expect(outcome).toMatchObject({
      kind: "failed",
      message: expect.stringContaining("System Settings"),
    });
    expect(waitForHostReady).not.toHaveBeenCalled();
  });

  it("F8b: packaged-macOS registerService stamps a committed null-runtime record after readiness", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    vi.mocked(registerHostLoginItem).mockResolvedValue("enabled");
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: null,
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("stamp-runtime")) return { outcome: "stamped" };
      return {};
    });

    const outcome = await controller.registerService({ kind: "background" });

    expect(outcome.kind).toBe("ok");
    expect(waitForHostReady).toHaveBeenCalledTimes(1);
    expect(runBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.arrayContaining(["host", "stamp-runtime"]),
    );
  });

  // Fixup B12 (lock rule 3): re-read install state after acquisition - a
  // terminal `host uninstall --all` may have won the lock, removed the
  // install, and released it while this call waited its turn. Registering
  // SMAppService against an absent install used to report success for a
  // host that no longer exists.
  it("registerService on packaged macOS fails without registering when the install is absent after lock acquisition", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    // Deliberately no `writeInstallRecord` - simulates a concurrent
    // terminal uninstall winning the lock first.

    const outcome = await controller.registerService({ kind: "background" });

    expect(outcome).toEqual({
      kind: "failed",
      message: "No host installed.",
      errorCode: null,
    });
    expect(registerHostLoginItem).not.toHaveBeenCalled();
  });

  it("dev environment threads --allow-self-invocation into the CLI-owned service install", async () => {
    const controller = newController("dev");
    writeInstallRecord("dev", { version: "1.7.0", runtimeVersion: "1.7.0" });
    await controller.registerService({ kind: "background" });
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: [
          "host",
          "service",
          "install",
          "--allow-self-invocation",
          "--lifecycle-origin",
          "desktop",
        ],
      }),
    );
  });

  it("removeTraycer on packaged macOS marks the removal, stops the host, unregisters the login item, then removes the stopped host", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });

    const steps: { readonly step: string; readonly marked: boolean }[] = [];
    vi.mocked(unregisterHostLoginItemGuarded).mockImplementation(
      async (revalidateBeforeBootout) => {
        steps.push({
          step: "unregister",
          marked: await isHostRemovedByUser(),
        });
        return revalidateBeforeBootout();
      },
    );
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      steps.push({
        step: opts.args.join(" "),
        marked: await isHostRemovedByUser(),
      });
      return opts.args.includes("--prepare-removal")
        ? { data: { stopped: true } }
        : REMOVED;
    });

    expect(await isHostRemovedByUser()).toBe(false);
    const outcome = await controller.removeTraycer();

    expect(outcome.kind).toBe("ok");
    expect(steps).toEqual([
      { step: PREPARE_REMOVAL, marked: false },
      { step: "unregister", marked: true },
      { step: REMOVE_STOPPED, marked: true },
    ]);
    expect(await isHostRemovedByUser()).toBe(true);
    // Every removal step streams: a stop can outlive the run path's flat
    // timeout.
    expect(runBundledTraycerCliJson).not.toHaveBeenCalledWith(
      expect.arrayContaining(["uninstall"]),
    );
  });

  it.each([
    "Couldn't confirm that Traycer stopped. Try removing it again.",
    "Traycer keeps crashing. Save your work and warn everyone first. In a terminal outside Traycer, run 'traycer host service uninstall'. This can end running work. Then try removing Traycer again.",
    "Traycer didn't stop within 10 seconds. Save your work, restart this computer, then try removing Traycer again.",
  ])(
    "shows the preparation refusal without marking removal: %s",
    async (message) => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      vi.mocked(streamBundledTraycerCliJson).mockRejectedValue(
        Object.assign(
          new TraycerCliError("E_HOST_UNINSTALL_HOST_RUNNING", "host running"),
          { details: { removalAdvice: message } },
        ),
      );
      await expect(
        newController("production").removeTraycer(),
      ).resolves.toMatchObject({ kind: "deferred", message });
      expect(await isHostRemovedByUser()).toBe(false);
      expect(uninstallCalls()).toEqual([PREPARE_REMOVAL]);
    },
  );

  it.each([PREPARE_REMOVAL, REMOVE_STOPPED])(
    "a new removal checks again after interruption during %s",
    async (interrupted) => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(false);
      const cli = vi.mocked(streamBundledTraycerCliJson);
      cli.mockImplementation(async (opts) => {
        if (opts.args.join(" ") === interrupted)
          throw interrupted === PREPARE_REMOVAL
            ? new TraycerCliError(
                "E_CLI_LOCK_BUSY",
                "interrupted before receiving the reply",
              )
            : keptAfterDeregistering();
        return { data: { stopped: true } };
      });
      await newController("production").removeTraycer();
      const partial = interrupted === REMOVE_STOPPED;
      expect(await readHostRemovalState()).toEqual({
        removedByUser: partial,
        ...(partial ? { removalIncomplete: true } : {}),
      });
      cli
        .mockClear()
        .mockImplementation(async (opts) =>
          opts.args.includes("--prepare-removal")
            ? { data: { stopped: true } }
            : REMOVED,
        );
      await expect(
        newController("production").removeTraycer(),
      ).resolves.toMatchObject({ kind: "ok", value: { removedHost: true } });
      expect(uninstallCalls()).toEqual([PREPARE_REMOVAL, REMOVE_STOPPED]);
      expect(await readHostRemovalState()).toEqual({
        removedByUser: true,
      });
    },
  );

  it("shares one removal between concurrent requests and refuses uninstallHost until it settles", async () => {
    const controller = newController("production");
    const uninstallStarted = deferred<void>();
    const uninstall = deferred<StreamTraycerCliResult<unknown>>();
    vi.mocked(streamBundledTraycerCliJson).mockImplementation((opts) => {
      if (opts.args.includes("--prepare-removal")) {
        return Promise.resolve({ data: { stopped: true } });
      }
      uninstallStarted.resolve(undefined);
      return uninstall.promise;
    });

    const first = controller.removeTraycer();
    const second = controller.removeTraycer();
    await uninstallStarted.promise;

    const refused = controller.uninstallHost(true);
    expect(controller.automaticIntentsSuspended).toBe(true);

    uninstall.resolve(REMOVED);
    const outcome = await first;
    await expect(refused).resolves.toEqual({
      kind: "deferred",
      message: "Work in progress",
    });
    expect(outcome.kind).toBe("ok");
    expect(await second).toBe(outcome);
    expect(uninstallCalls()).toEqual([PREPARE_REMOVAL, REMOVE_STOPPED]);
    expect(controller.automaticIntentsSuspended).toBe(false);
  });

  it("refuses removeTraycer while uninstallHost runs, and writes no removal mark", async () => {
    const controller = newController("production");
    const uninstall = deferred<StreamTraycerCliResult<unknown>>();
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(
      () => uninstall.promise,
    );

    const uninstalling = controller.uninstallHost(false);
    const refused = controller.removeTraycer();

    uninstall.resolve(REMOVED);
    await expect(uninstalling).resolves.toMatchObject({ kind: "ok" });
    await expect(refused).resolves.toEqual({
      kind: "deferred",
      message: "Work in progress",
    });
    expect(await isHostRemovedByUser()).toBe(false);
  });

  it("refuses a second uninstallHost while one runs, and holds automatic work until that one settles", async () => {
    const controller = newController("production");
    const uninstall = deferred<StreamTraycerCliResult<unknown>>();
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(
      () => uninstall.promise,
    );

    const uninstalling = controller.uninstallHost(false);
    const refused = controller.uninstallHost(false);
    expect(controller.automaticIntentsSuspended).toBe(true);

    uninstall.resolve(REMOVED);
    await expect(uninstalling).resolves.toMatchObject({ kind: "ok" });
    await expect(refused).resolves.toEqual({
      kind: "deferred",
      message: "Work in progress",
    });
    expect(controller.automaticIntentsSuspended).toBe(false);
  });

  // P3: the signal must reach the real download child, and removal must wait
  // for that child to close before it begins the uninstall. A signal-only
  // check is insufficient: it would still allow a late promote to race the
  // removal path.
  it("P3: removeTraycer aborts an in-flight download and waits for its child to settle before uninstalling", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    const downloadGate = deferred<unknown>();
    let observedAbort = false;
    let uninstallCalls = 0;
    let unmarkedDuringPreparation = false;
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("available")) {
        return availableSnapshotFixture("1.8.0", ["1.8.0"]);
      }
      return {};
    });
    // stageLatest crosses real filesystem reads before spawning. Wait for
    // the abort listener before removing or there may be no child to abort.
    // A longer timeout cannot recover a missed abort.
    const downloadStarted = deferred<void>();
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("--prepare-removal")) {
        unmarkedDuringPreparation = !(await isHostRemovedByUser());
        return { data: { stopped: true } };
      }
      if (opts.args.includes("download")) {
        const aborted = new Promise<void>((resolve) => {
          if (opts.signal === null) {
            downloadStarted.resolve(undefined);
            return;
          }
          if (opts.signal.aborted) {
            observedAbort = true;
            downloadStarted.resolve(undefined);
            resolve();
            return;
          }
          opts.signal.addEventListener(
            "abort",
            () => {
              observedAbort = true;
              resolve();
            },
            { once: true },
          );
          // Resolved only after the listener is attached, so an abort that
          // arrives next tick is guaranteed to be observed.
          downloadStarted.resolve(undefined);
        });
        await aborted;
        await downloadGate.promise;
        return { data: {} };
      }
      if (opts.args.includes("uninstall")) {
        // `host uninstall --all` is streamed too (the Windows kill loop can
        // outlive the run path's flat timeout), so the removal's uninstall
        // is counted here, on the same mock the download lane uses.
        uninstallCalls += 1;
        return { data: { removedInstallDir: true, serviceUninstalled: true } };
      }
      return { data: {} };
    });

    const stagePromise = controller.stageLatest();
    await downloadStarted.promise;

    const removal = controller.removeTraycer();
    await vi.waitFor(() => {
      expect(observedAbort).toBe(true);
    });
    // Abort was observed, but the mocked child has not closed. The real
    // uninstall must remain blocked until that close-equivalent settles.
    expect(uninstallCalls).toBe(0);

    downloadGate.resolve(undefined);
    await removal;
    await stagePromise;
    expect(uninstallCalls).toBe(1);
    expect(unmarkedDuringPreparation).toBe(true);
    expect(await isHostRemovedByUser()).toBe(true);

    // A subsequent registry-refresh tick's `stageLatest` is a hard no-op
    // once removed - this is the actual "no resurrection" guarantee (the
    // in-flight download's bytes landing late doesn't get picked up by
    // anything, because every entry point re-checks `isHostRemovedByUser`).
    const runCallsBefore = vi.mocked(runBundledTraycerCliJson).mock.calls
      .length;
    await controller.stageLatest();
    expect(vi.mocked(runBundledTraycerCliJson).mock.calls.length).toBe(
      runCallsBefore,
    );
  });

  it("uninstallHost never touches the removed-by-user sentinel", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { removedInstallDir: true, serviceUninstalled: true },
    });

    await controller.uninstallHost(true);
    expect(await isHostRemovedByUser()).toBe(false);
    // Route pin: `uninstallHost` streams `host uninstall --all` for the same
    // reason `deregisterService` and `removeTraycer` do.
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: ["host", "uninstall", "--all", "--lifecycle-origin", "desktop"],
      }),
    );
    expect(runBundledTraycerCliJson).not.toHaveBeenCalledWith(
      expect.arrayContaining(["uninstall"]),
    );
  });

  it.each(["force", "restart now"] as const)(
    "%s submits the exact host park acknowledged by the private handoff without a prior host",
    async (mode) => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: null,
      });
      const target = {
        kind: "host",
        attemptId: "activation-attempt-1",
        generation: 4,
        sequence: 9,
        installGeneration: activationInstallGeneration,
      } as const;
      writeActivationPark(target);
      const startedAt = "2026-02-01T00:00:00.000Z";
      vi.mocked(streamBundledTraycerCliJson).mockImplementation(
        async (opts) => {
          if (opts.args[1] === "activation-handoff") {
            return { data: { outcome: "armed", target } };
          }
          writePidMetadata("production", {
            version: "1.7.0",
            pid: process.pid,
            startedAt,
          });
          return { data: { serviceLifecycle: { postSwapAction: "restart" } } };
        },
      );
      vi.mocked(waitForHostReady).mockResolvedValue({
        ready: true,
        version: "1.7.0",
        pid: process.pid,
        startedAt,
        reason: "ready",
      });
      vi.mocked(runBundledTraycerCliJson).mockResolvedValue({
        outcome: "stamped",
      });
      const controller = newController("production");

      const armed = controller.armIdleActivation();
      const forced =
        mode === "force" ? controller.activateInstalled(true, false) : null;

      expect(await armed).toMatchObject({
        kind: "busy",
        continuation: "activate",
        activationTarget: target,
      });
      const activation =
        forced ?? controller.activateIdleHandoff(target, false);
      await expect(activation).resolves.toEqual({
        kind: "ok",
        value: { activated: true },
      });
      expect(waitForHostReady).toHaveBeenCalledExactlyOnceWith(
        expect.any(Number),
        expect.any(String),
        expect.any(Number),
        null,
      );
      expect(runBundledTraycerCliJson).toHaveBeenCalledWith(
        expect.arrayContaining([
          "host",
          "stamp-runtime",
          "--expected-install-generation",
          target.installGeneration,
          "--observed-pid",
          String(process.pid),
          "--observed-started-at",
          startedAt,
          "--observed-runtime-version",
          "1.7.0",
        ]),
      );
      expect(
        await readUpdateAttemptRecord(getHostFsLayout("production").rootDir),
      ).toMatchObject({
        kind: "valid",
        value: {
          attemptId: target.attemptId,
          generation: target.generation,
          sequence: target.sequence,
          phase: "waiting-to-activate",
        },
      });
      expect(streamBundledTraycerCliJson).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          args: [
            "host",
            "update",
            "--intent",
            "activate",
            "--expect-attempt",
            target.attemptId,
            "--expect-generation",
            String(target.generation),
            "--expect-sequence",
            String(target.sequence),
            "--release",
            "1.7.0",
            ...(mode === "force" ? ["--force"] : []),
          ],
        }),
      );
    },
  );

  it("Force does not adopt a different same-target park present before the handoff returns", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: null,
    });
    const target = {
      kind: "host",
      attemptId: "activation-attempt-1",
      generation: 4,
      sequence: 9,
      installGeneration: activationInstallGeneration,
    } as const;
    writeActivationPark({
      attemptId: "different-activation-attempt",
      generation: target.generation,
      sequence: target.sequence,
    });
    const handoffStarted = Promise.withResolvers<void>();
    const handoffResult = Promise.withResolvers<{ data: unknown }>();
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args[1] !== "activation-handoff") return { data: {} };
      handoffStarted.resolve();
      return handoffResult.promise;
    });
    const controller = newController("production");

    const armed = controller.armIdleActivation();
    await handoffStarted.promise;
    const forced = controller.activateInstalled(true, false);
    handoffResult.resolve({ data: { outcome: "armed", target } });

    await expect(armed).resolves.toMatchObject({
      kind: "busy",
      continuation: "activate",
    });
    await expect(forced).resolves.toEqual({
      kind: "ok",
      value: { activated: false },
    });
    expect(streamBundledTraycerCliJson).toHaveBeenCalledTimes(1);
    expect(
      await readUpdateAttemptRecord(getHostFsLayout("production").rootDir),
    ).toMatchObject({
      kind: "valid",
      value: {
        attemptId: "different-activation-attempt",
        targetVersion: "1.7.0",
        claim: { installGeneration: activationInstallGeneration },
        phase: "waiting-to-activate",
      },
    });
  });

  it("keeps a Force continuation bound to the captured position if the same park reparks after that read", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: null,
    });
    const target = {
      kind: "host",
      attemptId: "activation-attempt-1",
      generation: 4,
      sequence: 9,
      installGeneration: activationInstallGeneration,
    } as const;
    type HandoffResponse = {
      readonly data: {
        readonly outcome: "armed";
        readonly target: typeof target;
      };
    };
    writeActivationPark(target);
    const handoffResult = deferred<HandoffResponse>();
    const handoffStarted = deferred<void>();
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args[1] === "activation-handoff") {
        handoffStarted.resolve();
        return handoffResult.promise;
      }
      return { data: { serviceLifecycle: { postSwapAction: "none" } } };
    });
    const controller = newController("production");

    const armed = controller.armIdleActivation();
    const forced = controller.activateInstalled(true, false);
    await handoffStarted.promise;
    attemptReadHook.afterRead = async (hostHome) => {
      if (hostHome !== getHostFsLayout("production").rootDir) {
        throw new Error("the controller read another host's attempt record");
      }
      writeActivationPark({
        attemptId: target.attemptId,
        generation: target.generation + 1,
        sequence: 1,
      });
    };
    handoffResult.resolve({ data: { outcome: "armed", target } });

    await expect(armed).resolves.toMatchObject({
      kind: "busy",
      continuation: "activate",
    });
    await expect(forced).resolves.toEqual({
      kind: "ok",
      value: { activated: false },
    });
    expect(
      await readUpdateAttemptRecord(getHostFsLayout("production").rootDir),
    ).toMatchObject({
      kind: "valid",
      value: {
        attemptId: target.attemptId,
        generation: target.generation + 1,
        sequence: 1,
        phase: "waiting-to-activate",
      },
    });
    expect(streamBundledTraycerCliJson).toHaveBeenCalledTimes(2);
    expect(streamBundledTraycerCliJson).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        args: [
          "host",
          "update",
          "--intent",
          "activate",
          "--expect-attempt",
          target.attemptId,
          "--expect-generation",
          String(target.generation),
          "--expect-sequence",
          String(target.sequence),
          "--release",
          "1.7.0",
          "--force",
        ],
      }),
    );
  });
});

describe("parked update teardown fences", () => {
  const addressedPid = 30_415;

  async function parkedSequence(): Promise<number> {
    const read = await readUpdateAttemptRecord(
      getHostFsLayout("production").rootDir,
    );
    if (read.kind !== "valid") {
      throw new Error(`parked attempt unreadable: ${read.kind}`);
    }
    return read.value.sequence;
  }

  function seedParkAndHost(): void {
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeActivationPark({
      attemptId: "teardown-park",
      generation: 4,
      sequence: 9,
    });
    writePidMetadata("production", {
      version: "1.7.0",
      pid: addressedPid,
      processStartIdentity: "linux:boot-a 4242",
    });
  }

  it("refuses Remove before native bootout when a retained teardown receipt cannot be read", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    seedParkAndHost();
    const receiptPath = join(
      getHostFsLayout("production").rootDir,
      "teardown-processes.json",
    );
    const unsupported = '{"v":2,"processes":[]}';
    writeFileSync(receiptPath, unsupported);
    answerMacRemoval(async () => REMOVED);

    await expect(newController("production").removeTraycer()).resolves.toEqual({
      kind: "deferred",
      message:
        "Traycer couldn't confirm an earlier host stop finished. Restart the host, then try again.",
    });
    expect(unregisterHostLoginItemGuarded).not.toHaveBeenCalled();
    expect(uninstallCalls()).toEqual([PREPARE_REMOVAL]);
    expect(await isHostRemovedByUser()).toBe(false);
    expect(readFileSync(receiptPath, "utf8")).toBe(unsupported);
    expect(await parkedSequence()).toBe(9);
  });

  it("keeps the released native Disable result without a waiting update", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    vi.mocked(unregisterHostLoginItemGuarded).mockImplementation((guard) =>
      guard(),
    );
    const { rootDir } = getHostFsLayout("production");
    mkdirSync(rootDir, { recursive: true });
    const receiptPath = join(rootDir, "teardown-processes.json");
    const retained =
      '{"v":1,"processes":[{"pid":12345,"startIdentity":"linux:boot-a 4242"}]}';
    writeFileSync(receiptPath, retained);

    await expect(
      newController("production").deregisterService(),
    ).resolves.toEqual({
      kind: "ok",
      value: { registered: false },
    });
    expect(unregisterHostLoginItemGuarded).toHaveBeenCalledExactlyOnceWith(
      expect.any(Function),
      false,
    );
    expect(readFileSync(receiptPath, "utf8")).toBe(retained);
  });

  it("Disable waits for the exact published host to exit, then advances the park before success", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    seedParkAndHost();
    const bootout = Promise.withResolvers<void>();
    const finishBootout = Promise.withResolvers<void>();
    const exitProbeStarted = Promise.withResolvers<void>();
    const exitProof = Promise.withResolvers<
      "alive" | "dead" | "indeterminate"
    >();
    const priorLivenessReader = __setAsyncProcessLivenessReaderForTest(
      async (pid) => {
        if (pid !== addressedPid) return priorLivenessReader(pid);
        exitProbeStarted.resolve();
        return exitProof.promise;
      },
    );
    vi.mocked(unregisterHostLoginItemGuarded).mockImplementation(
      async (revalidateBeforeBootout) => {
        expect(await revalidateBeforeBootout()).toBe(true);
        bootout.resolve();
        await finishBootout.promise;
        return true;
      },
    );
    const controller = newController("production");

    try {
      const operation = controller.deregisterService();
      await bootout.promise;
      const layout = getHostFsLayout("production");
      expect(
        JSON.parse(readFileSync(hostStopIntentPath(layout.rootDir), "utf8")),
      ).toMatchObject({ reason: "uninstall", requestedByPid: process.pid });
      const canonicalDuringBootout = await acquireUpdateAttemptLock({
        hostHomeDir: layout.rootDir,
        reason: "deregister-bootout-lock-probe",
        waitMs: 0,
        pollIntervalMs: 10,
      });
      if (canonicalDuringBootout.kind === "acquired") {
        await canonicalDuringBootout.handle.release();
      }
      expect(canonicalDuringBootout).toMatchObject({
        kind: "held-in-process",
        holder: { pid: process.pid, reason: "host-controller-deregister" },
      });
      const innerDuringBootout = await acquireDesktopCliLock({
        lockPath: cliLockPath("production"),
        reason: "deregister-bootout-inner-lock-probe",
        waitMs: 0,
        pollIntervalMs: 10,
      });
      if (innerDuringBootout.kind === "acquired") {
        await innerDuringBootout.handle.release();
      }
      if (canonicalDuringBootout.kind !== "held-in-process") {
        throw new Error("expected the canonical lock at native bootout");
      }
      expect(canonicalDuringBootout.holder.processStartIdentity).not.toBeNull();
      expect(innerDuringBootout).toMatchObject({
        kind: "busy",
        holder: {
          pid: process.pid,
          reason: canonicalDuringBootout.holder.reason,
          processStartIdentity:
            canonicalDuringBootout.holder.processStartIdentity,
        },
      });
      removePidMetadata("production");
      finishBootout.resolve();
      await exitProbeStarted.promise;
      expect(await parkedSequence()).toBe(9);
      const lockDuringExit = await acquireDesktopCliLock({
        lockPath: cliLockPath("production"),
        reason: "deregister-exit-lock-probe",
        waitMs: 0,
        pollIntervalMs: 10,
      });
      expect(lockDuringExit.kind).toBe("busy");
      exitProof.resolve("dead");

      await expect(operation).resolves.toEqual({
        kind: "ok",
        value: { registered: false },
      });
      expect(await parkedSequence()).toBe(10);
    } finally {
      finishBootout.resolve();
      exitProof.resolve("dead");
      __setAsyncProcessLivenessReaderForTest(priorLivenessReader);
    }
  });

  it.each([
    { race: "a replacement publication", outcome: "deferred", sequence: 9 },
    { race: "a moved park", outcome: "failed", sequence: 10 },
  ])(
    "keeps exit evidence when $race arrives during the kernel probe",
    async ({ race, outcome, sequence }) => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      vi.mocked(unregisterHostLoginItemGuarded).mockImplementation((guard) =>
        guard(),
      );
      seedParkAndHost();
      const replacementPid = 30_416;
      const replacementIdentity = "linux:boot-a 4243";
      const entered = Promise.withResolvers<void>();
      const releaseExit = Promise.withResolvers<"dead">();
      let replacementExited = false;
      const priorLiveness = __setAsyncProcessLivenessReaderForTest(
        async (pid) => {
          if (pid === replacementPid)
            return replacementExited ? "dead" : "alive";
          if (pid !== addressedPid) return priorLiveness(pid);
          entered.resolve();
          return releaseExit.promise;
        },
      );
      // The number can belong to a real process on the machine running this.
      const priorIdentity = __setAsyncProcessStartIdentityReaderForTest(
        async (pid) =>
          pid === replacementPid ? replacementIdentity : priorIdentity(pid),
      );
      const controller = newController("production");
      const hostHomeDir = getHostFsLayout("production").rootDir;
      try {
        const disabling = controller.deregisterService();
        await Promise.race([
          entered.promise,
          disabling.then(() => {
            throw new Error("Disable finished before its kernel probe");
          }),
        ]);
        if (race === "a replacement publication") {
          writePidMetadata("production", {
            version: "1.7.0",
            pid: replacementPid,
            processStartIdentity: replacementIdentity,
          });
        } else {
          writeActivationPark({
            attemptId: "teardown-park",
            generation: 4,
            sequence,
          });
        }
        releaseExit.resolve("dead");
        await expect(disabling).resolves.toMatchObject({ kind: outcome });
        expect(await parkedSequence()).toBe(sequence);
        const successorEvidence =
          race === "a replacement publication"
            ? [{ pid: replacementPid, startIdentity: replacementIdentity }]
            : [];
        expect(await readHostTeardownProcesses(hostHomeDir)).toEqual([
          { pid: addressedPid, startIdentity: "linux:boot-a 4242" },
          ...successorEvidence,
        ]);

        if (race === "a replacement publication") {
          removePidMetadata("production");
          await expect(controller.deregisterService()).resolves.toMatchObject({
            kind: "deferred",
          });
          expect(await parkedSequence()).toBe(sequence);
        }
        replacementExited = true;
        await expect(controller.deregisterService()).resolves.toEqual({
          kind: "ok",
          value: { registered: false },
        });
        expect(await parkedSequence()).toBe(sequence + 1);
        expect(await readHostTeardownProcesses(hostHomeDir)).toEqual([]);
      } finally {
        releaseExit.resolve("dead");
        __setAsyncProcessStartIdentityReaderForTest(priorIdentity);
        __setAsyncProcessLivenessReaderForTest(priorLiveness);
      }
    },
  );

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "refuses Disable and logs only the slot and class when the successor receipt cannot be saved",
    async () => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      vi.mocked(unregisterHostLoginItemGuarded).mockImplementation((guard) =>
        guard(),
      );
      seedParkAndHost();
      const { rootDir } = getHostFsLayout("production");
      const entered = Promise.withResolvers<void>();
      const releaseExit = Promise.withResolvers<"dead">();
      const priorLiveness = __setAsyncProcessLivenessReaderForTest(
        async (pid) => {
          if (pid !== addressedPid) return priorLiveness(pid);
          entered.resolve();
          return releaseExit.promise;
        },
      );
      const warn = vi.mocked(electronLog.warn);
      warn.mockClear();

      try {
        const disabling = newController("production").deregisterService();
        await Promise.race([
          entered.promise,
          disabling.then(() => {
            throw new Error("Disable finished before its kernel probe");
          }),
        ]);
        writePidMetadata("production", {
          version: "1.7.0",
          pid: 30_416,
          processStartIdentity: "linux:boot-a 4243",
        });
        // Reads still work, but the real atomic writer cannot open its temp file.
        chmodSync(rootDir, 0o500);
        warn.mockImplementationOnce(() => chmodSync(rootDir, 0o700));
        releaseExit.resolve("dead");

        await expect(disabling).resolves.toEqual({
          kind: "deferred",
          message:
            "Traycer couldn't confirm an earlier host stop finished. Restart the host, then try again.",
        });
        expect(warn.mock.calls).toEqual([
          [
            "[host-controller] could not save host teardown evidence",
            {
              slot: "production",
              errorClass: "HostTeardownProcessEvidenceError",
            },
          ],
        ]);
        expect(await parkedSequence()).toBe(9);
        expect(await readHostTeardownProcesses(rootDir)).toEqual([
          { pid: addressedPid, startIdentity: "linux:boot-a 4242" },
        ]);
      } finally {
        chmodSync(rootDir, 0o700);
        releaseExit.resolve("dead");
        __setAsyncProcessLivenessReaderForTest(priorLiveness);
      }
    },
  );

  it("Remove turns off the login item only once the exact published host has exited, then fences its park before uninstalling", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    readSupervisorRunMock.mockResolvedValue({
      state: "enforcing",
      supervisorPid: 9001,
      admittedAs: "service",
      cliVersion: null,
    });
    seedParkAndHost();
    let loginItemRemoved = false;
    const exitProbeStarted = Promise.withResolvers<void>();
    const exitProof = Promise.withResolvers<
      "alive" | "dead" | "indeterminate"
    >();
    const priorLivenessReader = __setAsyncProcessLivenessReaderForTest(
      async (pid) => {
        if (pid !== addressedPid) return priorLivenessReader(pid);
        exitProbeStarted.resolve();
        return exitProof.promise;
      },
    );
    let sequenceAtUninstall: number | null = null;
    vi.mocked(unregisterHostLoginItemGuarded).mockImplementation(
      async (revalidateBeforeBootout) => {
        loginItemRemoved = await revalidateBeforeBootout();
        return loginItemRemoved;
      },
    );
    answerMacRemoval(async () => {
      sequenceAtUninstall = await parkedSequence();
      return REMOVED;
    });
    const controller = newController("production");

    try {
      const operation = controller.removeTraycer();
      await exitProbeStarted.promise;
      expect(loginItemRemoved).toBe(false);
      expect(sequenceAtUninstall).toBeNull();
      expect(await isHostRemovedByUser()).toBe(true);
      const lockDuringExit = await acquireDesktopCliLock({
        lockPath: cliLockPath("production"),
        reason: "remove-exit-lock-probe",
        waitMs: 0,
        pollIntervalMs: 10,
      });
      expect(lockDuringExit.kind).toBe("busy");
      exitProof.resolve("dead");

      await expect(operation).resolves.toMatchObject({ kind: "ok" });
      expect(loginItemRemoved).toBe(true);
      expect(sequenceAtUninstall).toBe(10);
      expect(await parkedSequence()).toBe(10);
    } finally {
      exitProof.resolve("dead");
      __setAsyncProcessLivenessReaderForTest(priorLivenessReader);
    }
  });

  it("Remove still verifies the exact host after a failed Disable unlinked its PID record", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    readSupervisorRunMock.mockResolvedValue({
      state: "enforcing",
      supervisorPid: 9001,
      admittedAs: "service",
      cliVersion: null,
    });
    seedParkAndHost();
    const hostHomeDir = getHostFsLayout("production").rootDir;
    const priorPid = 30_414;
    writeFileSync(
      join(hostHomeDir, "teardown-processes.json"),
      JSON.stringify({
        v: 1,
        processes: [{ pid: priorPid, startIdentity: "linux:boot-a 4241" }],
      }),
    );
    const startIdentityObserved = Promise.withResolvers<void>();
    const identityProof = Promise.withResolvers<string | null>();
    const startIdentity = "linux:boot-a 4242";
    let holdIdentityProbe = false;
    let exited = false;
    const priorLivenessReader = __setAsyncProcessLivenessReaderForTest(
      async (pid) => {
        if (pid === priorPid) return "dead";
        if (pid !== addressedPid) return priorLivenessReader(pid);
        return exited ? "dead" : "alive";
      },
    );
    const priorStartReader = __setAsyncProcessStartIdentityReaderForTest(
      async (pid) => {
        if (pid !== addressedPid) return priorStartReader(pid);
        if (!holdIdentityProbe) return startIdentity;
        startIdentityObserved.resolve();
        return identityProof.promise;
      },
    );
    vi.mocked(unregisterHostLoginItemGuarded)
      .mockImplementationOnce(async (guard) => {
        expect(await guard()).toBe(true);
        removePidMetadata("production");
        return false;
      })
      .mockImplementation((guard) => guard());

    try {
      await expect(
        newController("production").deregisterService(),
      ).resolves.toMatchObject({
        kind: "failed",
      });
      expect(await readHostTeardownProcesses(hostHomeDir)).toEqual([
        { pid: priorPid, startIdentity: "linux:boot-a 4241" },
        { pid: addressedPid, startIdentity },
      ]);
      expect(await parkedSequence()).toBe(9);

      holdIdentityProbe = true;
      answerMacRemoval(async () => REMOVED);
      const operation = newController("production").removeTraycer();
      await Promise.race([
        startIdentityObserved.promise,
        operation.then(() => {
          throw new Error(
            "Remove finished before it checked the original host",
          );
        }),
      ]);
      identityProof.resolve(startIdentity);
      await expect(operation).resolves.toMatchObject({
        kind: "ok",
        value: { removedHost: false },
      });
      expect(uninstallCalls()).toEqual([PREPARE_REMOVAL]);
      expect(await isHostRemovedByUser()).toBe(true);
      expect(await readHostRemovalState()).toEqual({
        removedByUser: true,
        removalIncomplete: true,
      });
      expect(await parkedSequence()).toBe(9);

      exited = true;
      await expect(
        newController("production").removeTraycer(),
      ).resolves.toMatchObject({
        kind: "ok",
        value: { removedHost: true },
      });
      expect(await parkedSequence()).toBe(10);
      expect(await readHostTeardownProcesses(hostHomeDir)).toEqual([]);
    } finally {
      identityProof.resolve(startIdentity);
      __setAsyncProcessLivenessReaderForTest(priorLivenessReader);
      __setAsyncProcessStartIdentityReaderForTest(priorStartReader);
    }
  });

  // The primary login item is gone by the second guard, so the removal is half
  // done and automatic work must stay away from it.
  it.each([{ parked: false }, { parked: true }])(
    "Remove keeps its mark when a host appears between the two login item removals (parked: $parked)",
    async ({ parked }) => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      if (parked) seedParkAndHost();
      const priorLivenessReader = __setAsyncProcessLivenessReaderForTest(
        async (pid) =>
          pid === addressedPid ? "dead" : priorLivenessReader(pid),
      );
      const guardAnswers: boolean[] = [];
      vi.mocked(unregisterHostLoginItemGuarded).mockImplementation(
        async (guard) => {
          guardAnswers.push(await guard());
          vi.mocked(readHostLaunchdJobTarget).mockResolvedValue({
            kind: "published",
            pid: 30_418,
            startIdentity: "linux:boot-a 4243",
          });
          guardAnswers.push(await guard());
          return false;
        },
      );
      answerMacRemoval(async () => REMOVED);

      try {
        await expect(
          newController("production").removeTraycer(),
        ).resolves.toMatchObject({
          kind: "ok",
          value: { removedHost: false },
        });
      } finally {
        __setAsyncProcessLivenessReaderForTest(priorLivenessReader);
      }

      expect(guardAnswers).toEqual([true, false]);
      expect(uninstallCalls()).toEqual([PREPARE_REMOVAL]);
      expect(await isHostRemovedByUser()).toBe(true);
      expect(await readHostRemovalState()).toEqual({
        removedByUser: true,
        removalIncomplete: true,
      });
    },
  );

  it.each([
    { begun: true, mark: "keeps" },
    { begun: false, mark: "takes back" },
  ])(
    "Remove $mark its mark when the login item removal fails (a step begun: $begun)",
    async ({ begun }) => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      vi.mocked(unregisterHostLoginItemGuarded).mockImplementation(
        async (guard) => {
          if (begun) await guard();
          return false;
        },
      );
      answerMacRemoval(async () => REMOVED);

      const outcome = await newController("production").removeTraycer();

      if (begun) {
        expect(outcome).toMatchObject({
          kind: "ok",
          value: { removedHost: false },
        });
        expect(await readHostRemovalState()).toEqual({
          removedByUser: true,
          removalIncomplete: true,
        });
      } else {
        expect(outcome).toMatchObject({ kind: "failed" });
        expect(await readHostRemovalState()).toEqual({
          removedByUser: false,
        });
      }

      expect(uninstallCalls()).toEqual([PREPARE_REMOVAL]);
      expect(await isHostRemovedByUser()).toBe(begun);
    },
  );

  it("Remove leaves the login item when another host publishes while the stopped one's exit is checked", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    writePidMetadata("production", {
      version: "1.7.0",
      pid: addressedPid,
      processStartIdentity: "linux:boot-a 4242",
    });
    const priorLivenessReader = __setAsyncProcessLivenessReaderForTest(
      async (pid) => {
        if (pid !== addressedPid) return priorLivenessReader(pid);
        writePidMetadata("production", {
          version: "1.7.0",
          pid: process.pid,
          processStartIdentity: ownProcessStartIdentity() ?? undefined,
        });
        return "dead";
      },
    );
    const guardAnswers: boolean[] = [];
    vi.mocked(unregisterHostLoginItemGuarded).mockImplementation(
      async (guard) => {
        const allowed = await guard();
        guardAnswers.push(allowed);
        return allowed;
      },
    );
    answerMacRemoval(async () => REMOVED);

    try {
      await expect(
        newController("production").removeTraycer(),
      ).resolves.toMatchObject({ kind: "deferred" });
    } finally {
      __setAsyncProcessLivenessReaderForTest(priorLivenessReader);
    }

    expect(guardAnswers).toEqual([false]);
    expect(uninstallCalls()).toEqual([PREPARE_REMOVAL]);
  });

  async function seedReadableTerminalSupervisor(): Promise<HostLifecyclePolicyStore> {
    const layout = getHostFsLayout("production");
    mkdirSync(layout.rootDir, { recursive: true });
    const store = new HostLifecyclePolicyStore({
      hostHomeDir: layout.rootDir,
      pidMetadataFile: layout.pidMetadataFile,
      ownPid: process.pid,
      readOwnStartIdentity: () => Promise.resolve(ownProcessStartIdentity()),
      now: () => new Date(),
    });
    readSupervisorRunProvingAbsenceMock.mockImplementation(() =>
      store.readSupervisorRunProvingAbsence(),
    );
    writeFileSync(
      supervisorRecordPath(layout.rootDir),
      serializeSupervisorRecord({
        v: 1,
        pid: process.pid,
        cliVersion: "0.0.0-test",
        capabilities: [SUPERVISOR_CAPABILITY_LIFECYCLE_POLICY_V1],
        startedAt: "2026-09-24T00:00:00.000Z",
        startIdentity: ownProcessStartIdentity(),
        admittedAs: "foreground",
      }),
    );
    return store;
  }

  it("Disable records the launchd job identity before unregistering under a park, without publishing stop intent", async () => {
    const { rootDir } = getHostFsLayout("production");
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    vi.mocked(unregisterHostLoginItemGuarded).mockImplementation(
      async (guard) => {
        const allowed = await guard();
        expect(await readHostTeardownProcesses(rootDir)).toEqual([
          { pid: 30_418, startIdentity: "linux:boot-a 4243" },
        ]);
        expect(existsSync(hostStopIntentPath(rootDir))).toBe(false);
        return allowed;
      },
    );
    seedParkAndHost();
    const store = await seedReadableTerminalSupervisor();
    expect(await store.readSupervisorRunProvingAbsence()).toMatchObject({
      state: "enforcing",
      admittedAs: "foreground",
    });
    vi.mocked(readHostLaunchdJobTarget).mockResolvedValue({
      kind: "published",
      pid: 30_418,
      startIdentity: "linux:boot-a 4243",
    });

    await expect(
      newController("production").deregisterService(),
    ).resolves.toEqual({
      kind: "ok",
      value: { registered: false },
    });
    expect(observedTeardownTargets.values.at(-1)).toMatchObject({
      kind: "launchd-job",
      read: expect.any(Function),
    });
    expect(await parkedSequence()).toBe(10);
  });

  it("Disable continues under a park when the launchd job has no process to retain", async () => {
    const { rootDir } = getHostFsLayout("production");
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    vi.mocked(unregisterHostLoginItemGuarded).mockImplementation(
      async (guard) => {
        const allowed = await guard();
        expect(await readHostTeardownProcesses(rootDir)).toEqual([]);
        return allowed;
      },
    );
    seedParkAndHost();
    const store = await seedReadableTerminalSupervisor();
    expect(await store.readSupervisorRunProvingAbsence()).toMatchObject({
      state: "enforcing",
      admittedAs: "foreground",
    });
    vi.mocked(readHostLaunchdJobTarget).mockResolvedValue({ kind: "absent" });

    await expect(
      newController("production").deregisterService(),
    ).resolves.toEqual({
      kind: "ok",
      value: { registered: false },
    });
    expect(await parkedSequence()).toBe(10);
  });

  it("Disable refuses under a park before unregistering when the launchd job cannot be read", async () => {
    const { rootDir } = getHostFsLayout("production");
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const guardAnswers: boolean[] = [];
    vi.mocked(unregisterHostLoginItemGuarded).mockImplementation(
      async (guard) => {
        const allowed = await guard();
        guardAnswers.push(allowed);
        return allowed;
      },
    );
    seedParkAndHost();
    await seedReadableTerminalSupervisor();
    vi.mocked(readHostLaunchdJobTarget).mockResolvedValue({
      kind: "unreadable",
    });

    await expect(
      newController("production").deregisterService(),
    ).resolves.toMatchObject({ kind: "deferred" });
    expect(guardAnswers).toEqual([false]);
    expect(await readHostTeardownProcesses(rootDir)).toEqual([]);
    expect(existsSync(hostStopIntentPath(rootDir))).toBe(false);
    expect(await parkedSequence()).toBe(9);
  });

  it("Disable under a park is not confirmed when the launchd job cannot be read after the unregister", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    vi.mocked(unregisterHostLoginItemGuarded).mockImplementation((guard) =>
      guard(),
    );
    seedParkAndHost();
    await seedReadableTerminalSupervisor();
    vi.mocked(readHostLaunchdJobTarget)
      .mockResolvedValueOnce({
        kind: "published",
        pid: 30_418,
        startIdentity: "linux:boot-a 4243",
      })
      .mockResolvedValueOnce({ kind: "unreadable" });

    await expect(
      newController("production").deregisterService(),
    ).resolves.toMatchObject({ kind: "deferred" });
  });

  it("Disable without a park still unregisters a readable terminal run", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    vi.mocked(unregisterHostLoginItemGuarded).mockImplementation((guard) =>
      guard(),
    );
    const { rootDir } = getHostFsLayout("production");
    await seedReadableTerminalSupervisor();
    vi.mocked(readHostLaunchdJobTarget).mockResolvedValue({ kind: "absent" });

    await expect(
      newController("production").deregisterService(),
    ).resolves.toEqual({
      kind: "ok",
      value: { registered: false },
    });
    expect(unregisterHostLoginItemGuarded).toHaveBeenCalled();
    expect(await readHostTeardownProcesses(rootDir)).toEqual([]);
  });
});

describe("RM: Remove Traycer and uninstall --all refuse first over a terminal-started host", () => {
  const LASTING_SUPERVISOR_KINDS = [
    "symlink",
    "directory",
    ...(process.platform === "win32" ? [] : ["fifo"]),
    ...(typeof process.getuid === "function" && process.getuid() === 0
      ? []
      : ["mode-000"]),
  ] as const;

  it("removeTraycer refuses first over a non-packaged terminal-started host - no sentinel, no CLI spawn", async () => {
    readSupervisorRunMock.mockResolvedValue({
      state: "enforcing",
      supervisorPid: 4242,
      admittedAs: "foreground",
      cliVersion: null,
    });
    const controller = newController("production");

    const outcome = await controller.removeTraycer();

    expect(outcome).toEqual({
      kind: "deferred",
      message: HOST_NOT_SERVICE_RUN_MESSAGE,
    });
    expect(await isHostRemovedByUser()).toBe(false);
    expect(uninstallCalls()).toEqual([]);
  });

  it("removeTraycer refuses first over a packaged-macOS terminal-started host - no login-item unregister, no CLI spawn", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    readSupervisorRunMock.mockResolvedValue({
      state: "enforcing",
      supervisorPid: 4242,
      admittedAs: "foreground",
      cliVersion: null,
    });
    const controller = newController("production");

    const outcome = await controller.removeTraycer();

    expect(outcome).toEqual({
      kind: "deferred",
      message: HOST_NOT_SERVICE_RUN_MESSAGE,
    });
    expect(await isHostRemovedByUser()).toBe(false);
    expect(unregisterHostLoginItemGuarded).not.toHaveBeenCalled();
    expect(uninstallCalls()).toEqual([]);
  });

  it("refuses before native removal when the supervisor run record is unreadable", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    answerMacRemoval(async () => REMOVED);
    readSupervisorRunMock.mockResolvedValue({
      state: "not-running",
      supervisorPid: null,
      admittedAs: null,
      cliVersion: null,
    });
    const hostHome = getHostFsLayout("production").rootDir;
    mkdirSync(hostHome, { recursive: true });
    writeFileSync(join(hostHome, "supervisor-run.json"), "{");
    vi.mocked(unregisterHostLoginItemGuarded).mockImplementationOnce(
      async (revalidate) => {
        expect(await revalidate()).toBe(false);
        return false;
      },
    );

    await expect(newController("production").removeTraycer()).resolves.toEqual({
      kind: "deferred",
      message: "Couldn't check running sessions",
    });

    expect(unregisterHostLoginItemGuarded).toHaveBeenCalledOnce();
    expect(uninstallCalls()).toEqual([PREPARE_REMOVAL]);
    expect(await isHostRemovedByUser()).toBe(false);
  });

  it("refuses a live legacy-only macOS job without pid metadata before unregistering it", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    answerMacRemoval(async () => REMOVED);
    const legacyPid = 30_419;
    const priorLivenessReader = __setAsyncProcessLivenessReaderForTest(
      async (pid) => (pid === legacyPid ? "alive" : priorLivenessReader(pid)),
    );
    vi.mocked(readLegacyHostLaunchdJobTarget).mockResolvedValue({
      kind: "published",
      pid: legacyPid,
      startIdentity: "linux:boot-a 4244",
    });
    vi.mocked(unregisterHostLoginItemGuarded).mockImplementationOnce(
      async (revalidate) => {
        expect(await revalidate()).toBe(false);
        return false;
      },
    );

    try {
      await expect(
        newController("production").removeTraycer(),
      ).resolves.toEqual({
        kind: "deferred",
        message: "Couldn't check running sessions",
      });
    } finally {
      __setAsyncProcessLivenessReaderForTest(priorLivenessReader);
    }

    expect(uninstallCalls()).toEqual([PREPARE_REMOVAL]);
    expect(unregisterHostLoginItemGuarded).toHaveBeenCalledOnce();
    expect(await isHostRemovedByUser()).toBe(false);
  });

  it("removeTraycer's packaged-macOS race - a foreground supervisor appears between the pre-lane check and the contender - still refuses, and the sentinel backstop clears", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    readSupervisorRunMock
      .mockResolvedValueOnce({
        state: "enforcing",
        supervisorPid: 9001,
        admittedAs: "service",
        cliVersion: null,
      })
      .mockResolvedValue({
        state: "enforcing",
        supervisorPid: 4242,
        admittedAs: "foreground",
        cliVersion: null,
      });
    answerMacRemoval(async () => REMOVED);
    const controller = newController("production");
    expect(await isHostRemovedByUser()).toBe(false);

    const outcome = await controller.removeTraycer();

    expect(outcome).toEqual({
      kind: "deferred",
      message: HOST_NOT_SERVICE_RUN_MESSAGE,
    });
    expect(unregisterHostLoginItemGuarded).not.toHaveBeenCalled();
    expect(uninstallCalls()).toEqual([PREPARE_REMOVAL]);
    expect(await isHostRemovedByUser()).toBe(false);
  });

  it("removeTraycer's non-packaged race backstop - the CLI itself refuses not-service-run after the desktop-side checks passed - still resolves deferred, and the sentinel backstop clears", async () => {
    readSupervisorRunMock.mockResolvedValue({
      state: "enforcing",
      supervisorPid: 9001,
      admittedAs: "service",
      cliVersion: null,
    });
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new TraycerCliError("E_HOST_NOT_SERVICE_RUN", "not a service-run host"),
    );
    const controller = newController("production");
    expect(await isHostRemovedByUser()).toBe(false);

    const outcome = await controller.removeTraycer();

    expect(outcome).toEqual({
      kind: "deferred",
      message: HOST_NOT_SERVICE_RUN_MESSAGE,
    });
    expect(await isHostRemovedByUser()).toBe(false);
  });

  it("uninstallHost(true) leaves the login item of a packaged-macOS terminal-started host that began after the CLI's check", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    readSupervisorRunMock.mockResolvedValue({
      state: "enforcing",
      supervisorPid: 4242,
      admittedAs: "foreground",
      cliVersion: null,
    });
    answerMacRemoval(async () => REMOVED);

    const outcome = await newController("production").uninstallHost(true);

    expect(outcome).toEqual({
      kind: "deferred",
      message: HOST_NOT_SERVICE_RUN_MESSAGE,
    });
    expect(unregisterHostLoginItemGuarded).not.toHaveBeenCalled();
    expect(uninstallCalls()).toEqual([PREPARE_REMOVAL]);
  });

  // The login-item teardown classifies the run from one proving read of
  // `supervisor.json`, through a real policy store. `readSupervisorRunMock`
  // stands for any later polling read, which finds no supervisor.
  function readRunThroughRealStore(): void {
    const layout = getHostFsLayout("production");
    mkdirSync(layout.rootDir, { recursive: true });
    const store = new HostLifecyclePolicyStore({
      hostHomeDir: layout.rootDir,
      pidMetadataFile: layout.pidMetadataFile,
      ownPid: process.pid,
      readOwnStartIdentity: () => Promise.resolve(ownProcessStartIdentity()),
      now: () => new Date(),
    });
    readSupervisorRunProvingAbsenceMock.mockImplementation(() =>
      store.readSupervisorRunProvingAbsence(),
    );
  }

  function writeLastingSupervisorRecord(
    kind: (typeof LASTING_SUPERVISOR_KINDS)[number],
  ): void {
    const path = supervisorRecordPath(getHostFsLayout("production").rootDir);
    rmSync(path, { recursive: true, force: true });
    if (kind === "symlink") symlinkSync("missing-target", path);
    if (kind === "directory") mkdirSync(path);
    if (kind === "fifo") execFileSync("mkfifo", [path]);
    if (kind === "mode-000") {
      writeFileSync(path, "record");
      chmodSync(path, 0);
    }
  }

  function readableSupervisorRecord(): string {
    return serializeSupervisorRecord({
      v: 1,
      pid: process.pid,
      cliVersion: "0.0.0-test",
      capabilities: [SUPERVISOR_CAPABILITY_LIFECYCLE_POLICY_V1],
      startedAt: "2026-09-24T00:00:00.000Z",
      startIdentity: ownProcessStartIdentity(),
      admittedAs: "foreground",
    });
  }

  it.each(
    LASTING_SUPERVISOR_KINDS.flatMap((kind) =>
      (
        [
          ["Disable", (c: HostController) => c.deregisterService(), {}],
          [
            "Uninstall",
            (c: HostController) => c.uninstallHost(true),
            {
              removal: {
                readJob: readHostLaunchdJobTarget,
                onBootout: expect.any(Function),
              },
            },
          ],
          [
            "Remove",
            (c: HostController) => c.removeTraycer(),
            {
              removal: {
                readJob: readHostLaunchdJobTarget,
                onBootout: expect.any(Function),
              },
            },
          ],
        ] as const
      ).map(
        ([verb, teardown, stopProof]) =>
          [kind, verb, teardown, stopProof] as const,
      ),
    ),
  )(
    "%s permits %s and passes pid.json as the teardown target",
    async (kind, _verb, teardown, stopProof) => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      answerMacRemoval(async () => REMOVED);
      readRunThroughRealStore();
      mkdirSync(getHostFsLayout("production").rootDir, { recursive: true });
      writeLastingSupervisorRecord(kind);
      const layout = getHostFsLayout("production");
      writePidMetadata("production", {
        version: "1.7.0",
        pid: 4243,
        processStartIdentity: "linux:boot-a 4243",
      });

      await teardown(newController("production"));

      expect(unregisterHostLoginItemGuarded).toHaveBeenCalled();
      expect(observedTeardownTargets.values).toContainEqual({
        kind: "pid-file",
        path: layout.pidMetadataFile,
        ...stopProof,
      });
    },
  );

  const IN_MOTION_CAUSES = [
    "record-claimed-aside",
    process.platform === "win32"
      ? "attempt-record-swapped-at-open"
      : "attempt-record-appeared-at-open",
    "record-moved-during-read",
  ] as const;

  it.each(
    IN_MOTION_CAUSES.flatMap((cause) =>
      (
        [
          ["Disable", (c: HostController) => c.deregisterService(), []],
          [
            "Uninstall",
            (c: HostController) => c.uninstallHost(true),
            [PREPARE_REMOVAL],
          ],
          [
            "Remove",
            (c: HostController) => c.removeTraycer(),
            [PREPARE_REMOVAL],
          ],
        ] as const
      ).map(
        ([verb, teardown, cliCalls]) =>
          [cause, verb, teardown, cliCalls] as const,
      ),
    ),
  )(
    "%s refuses %s on packaged macOS with the login item, pid file, stop intent and removal mark as they were",
    async (cause, _verb, teardown, cliCalls) => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      answerMacRemoval(async () => REMOVED);
      readRunThroughRealStore();
      const rootDir = getHostFsLayout("production").rootDir;
      const recordPath = supervisorRecordPath(rootDir);
      const claimPath = recordClaimPath(recordPath, "release", {
        pid: process.pid,
        fingerprint: await ownPidStartFingerprintAsync(),
      });
      mkdirSync(rootDir, { recursive: true });
      writePidMetadata("production", {
        version: "1.7.0",
        pid: 4243,
        processStartIdentity: "linux:boot-a 4243",
      });
      switch (cause) {
        case "record-claimed-aside":
          writeFileSync(claimPath, "claimed");
          break;
        case "attempt-record-swapped-at-open":
        case "attempt-record-appeared-at-open":
          // Windows checks for a regular file before open. Leave one for
          // that check, then remove it in the open hook to reach ENOENT.
          if (cause === "attempt-record-swapped-at-open") {
            writeFileSync(recordPath, readableSupervisorRecord());
          }
          attemptOpenGap.path = recordPath;
          attemptOpenGap.step = () =>
            writeFileSync(recordPath, readableSupervisorRecord());
          break;
        case "record-moved-during-read":
          supervisorListingRace.path = rootDir;
          supervisorListingRace.before = () =>
            writeFileSync(recordPath, readableSupervisorRecord());
          supervisorListingRace.after = () => renameSync(recordPath, claimPath);
          break;
      }

      const outcome = await teardown(newController("production"));

      expect(attemptOpenGap.path).toBeNull();
      expect(outcome).toEqual({
        kind: "deferred",
        message: HOST_RUN_UNCONFIRMED_MESSAGE,
      });
      expect(unregisterHostLoginItemGuarded).not.toHaveBeenCalled();
      expect(uninstallCalls()).toEqual(cliCalls);
      expect(
        JSON.parse(
          readFileSync(getHostFsLayout("production").pidMetadataFile, "utf8"),
        ),
      ).toMatchObject({ pid: 4243 });
      expect(existsSync(hostStopIntentPath(rootDir))).toBe(false);
      expect(await isHostRemovedByUser()).toBe(false);
    },
  );

  it("uninstallHost(true) on packaged macOS refuses over the terminal run its proving read found, though a later read would find none", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    readRunThroughRealStore();
    writeFileSync(
      supervisorRecordPath(getHostFsLayout("production").rootDir),
      serializeSupervisorRecord({
        v: 1,
        pid: process.pid,
        cliVersion: "0.0.0-test",
        capabilities: [SUPERVISOR_CAPABILITY_LIFECYCLE_POLICY_V1],
        startedAt: "2026-09-24T00:00:00.000Z",
        startIdentity: ownProcessStartIdentity(),
        admittedAs: "foreground",
      }),
    );
    answerMacRemoval(async () => REMOVED);
    const controller = newController("production");

    const outcome = await controller.uninstallHost(true);

    expect(outcome).toEqual({
      kind: "deferred",
      message: HOST_NOT_SERVICE_RUN_MESSAGE,
    });
    expect(unregisterHostLoginItemGuarded).not.toHaveBeenCalled();
    expect(uninstallCalls()).toEqual([PREPARE_REMOVAL]);
  });

  it("removeTraycer proceeds over a non-packaged host with no supervisor running", async () => {
    readSupervisorRunMock.mockResolvedValue({
      state: "not-running",
      supervisorPid: null,
      admittedAs: null,
      cliVersion: null,
    });
    answerMacRemoval(async () => REMOVED);
    const controller = newController("production");

    const outcome = await controller.removeTraycer();

    expect(outcome.kind).toBe("ok");
    expect(await isHostRemovedByUser()).toBe(true);
    expect(uninstallCalls()).toEqual([PREPARE_REMOVAL, REMOVE_STOPPED]);
  });

  it.each([
    {
      name: "the CLI's own answer that the service is gone",
      packagedMac: false,
      cli: { serviceManagerClear: true, serviceRegistrationRetained: false },
      loginItemRemoved: false,
      retained: false,
    },
    {
      name: "a Mac whose jobs and login item are both gone",
      packagedMac: true,
      cli: { serviceManagerClear: true, serviceRegistrationRetained: null },
      loginItemRemoved: true,
      retained: false,
    },
    {
      name: "a Mac that still lists the login item",
      packagedMac: true,
      cli: { serviceManagerClear: true, serviceRegistrationRetained: null },
      loginItemRemoved: false,
      retained: null,
    },
    {
      name: "a Mac whose launchd did not answer",
      packagedMac: true,
      cli: { serviceManagerClear: false, serviceRegistrationRetained: null },
      loginItemRemoved: true,
      retained: null,
    },
  ])(
    "a full removal reports $name as retained=$retained",
    async ({ packagedMac, cli, loginItemRemoved, retained }) => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(packagedMac);
      vi.mocked(hostLoginItemRemoved).mockReturnValue(loginItemRemoved);
      vi.mocked(unregisterHostLoginItemGuarded).mockImplementation(async () => {
        vi.mocked(readHostLoginItemStatus).mockReturnValue("not-found");
        return true;
      });
      answerMacRemoval(async () => ({ data: { ...REMOVED.data, ...cli } }));

      for (const remove of [
        (controller: HostController) => controller.removeTraycer(),
        (controller: HostController) => controller.uninstallHost(true),
      ]) {
        vi.mocked(readHostLoginItemStatus).mockReturnValue("enabled");
        vi.mocked(hostLoginItemRemoved).mockClear();
        await expect(
          remove(newController("production")),
        ).resolves.toMatchObject({
          kind: "ok",
          value: { serviceRegistrationRetained: retained },
        });
        // The status from before the teardown, which changes it.
        expect(vi.mocked(hostLoginItemRemoved).mock.calls).toEqual(
          packagedMac ? [["enabled"]] : [],
        );
      }
    },
  );

  it("takes back no durable mark when preparation refuses before changing anything", async () => {
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new TraycerCliError("E_HOST_UNINSTALL_HOST_RUNNING", "kept"),
    );

    const outcome = await newController("production").removeTraycer();

    expect(outcome).toMatchObject({ kind: "deferred" });
    expect(await isHostRemovedByUser()).toBe(false);
  });

  // Preparation can fail before the host has accepted teardown. The durable
  // mark belongs to the accepted boundary, so this failed call cannot write it.
  it("removeTraycer that fails during preparation does not persist a removal mark", async () => {
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new TraycerCliError("E_UNEXPECTED", "uninstall crashed"),
    );

    await expect(
      newController("production").removeTraycer(),
    ).resolves.toMatchObject({ kind: "failed" });

    expect(await isHostRemovedByUser()).toBe(false);
  });

  // The CLI keeps the install when it could not confirm the host stopped: the
  // stop failed, the host is still running, or its pid record could not be
  // read. None of those shows the host is not responding, so the message says
  // only what happened and gives no force-restart advice. It does not claim
  // nothing changed: the automatic start was already turned off.
  it("words the uninstall-kept-the-install message without a not-responding claim, force-restart advice or a claim that nothing was removed (traycer#1563)", () => {
    expect(HOST_UNINSTALL_HOST_RUNNING_MESSAGE).toBe(
      "Traycer was not fully removed. Its automatic start was turned off, but the host could not be confirmed as stopped, so its files were kept. Try again in a moment.",
    );
    expect(HOST_UNINSTALL_HOST_RUNNING_MESSAGE).not.toContain("not responding");
    expect(HOST_UNINSTALL_HOST_RUNNING_MESSAGE).not.toContain("Force restart");
    expect(HOST_UNINSTALL_HOST_RUNNING_MESSAGE).not.toContain(
      "Nothing was removed",
    );
    expect(HOST_STARTUP_TURNED_OFF_NOTE).toBe(
      "Traycer was not fully removed: its automatic start was turned off.",
    );
    expect(HOST_STARTUP_TURNED_OFF_NOTE).not.toContain("Nothing was removed");
  });

  // No uninstall route offers a Force, so a busy host is a deferral that says
  // what to do, not the busy outcome with a restart refusal.
  it("removeTraycer over a busy host says to finish the work first and takes the mark back", async () => {
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new TraycerCliError("E_HOST_BUSY", "host busy"),
    );

    const outcome = await newController("production").removeTraycer();

    expect(outcome).toEqual({
      kind: "deferred",
      message: "Finish work and close terminals first.",
    });
    expect(await isHostRemovedByUser()).toBe(false);
  });

  // Packaged macOS removes the login item before the full uninstall, so any
  // refusal after that is a partial removal, whatever the CLI's reason.
  it("keeps an incomplete retry after the login item is removed and CLI teardown is lock-busy", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    readSupervisorRunMock.mockResolvedValue({
      state: "enforcing",
      supervisorPid: 9001,
      admittedAs: "service",
      cliVersion: null,
    });
    answerMacRemoval(() =>
      Promise.reject(new TraycerCliError("E_CLI_LOCK_BUSY", "cli lock busy")),
    );
    const controller = newController("production");

    const outcome = await controller.removeTraycer();

    expect(unregisterHostLoginItemGuarded).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({
      kind: "ok",
      value: {
        removedHost: false,
        deregisteredService: false,
        serviceRegistrationRetained: null,
        removedLoginItem: true,
        serviceWarning: null,
      },
    });
    expect(await isHostRemovedByUser()).toBe(true);
    expect(await readHostRemovalState()).toEqual({
      removedByUser: true,
      removalIncomplete: true,
    });
    expect(uninstallCalls()).toEqual([PREPARE_REMOVAL, REMOVE_STOPPED]);
  });

  it("uninstallHost(true) prefixes the note when a packaged-macOS login item was unregistered and the CLI is then lock-busy", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    readSupervisorRunMock.mockResolvedValue({
      state: "enforcing",
      supervisorPid: 9001,
      admittedAs: "service",
      cliVersion: null,
    });
    answerMacRemoval(() =>
      Promise.reject(new TraycerCliError("E_CLI_LOCK_BUSY", "cli lock busy")),
    );
    const controller = newController("production");

    const outcome = await controller.uninstallHost(true);

    expect(unregisterHostLoginItemGuarded).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({
      kind: "deferred",
      message: `${HOST_STARTUP_TURNED_OFF_NOTE} Another Traycer process is managing the host.`,
    });
  });

  it.each([
    ["uninstallHost(true)", (c: HostController) => c.uninstallHost(true)],
    ["removeTraycer", (c: HostController) => c.removeTraycer()],
  ] as const)(
    "%s does not say nothing changed when the login item was unregistered and the CLI then cannot tell the run",
    async (_name, remove) => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      answerMacRemoval(() =>
        Promise.reject(
          new TraycerCliError("E_HOST_RUN_UNCONFIRMED", "unconfirmed"),
        ),
      );

      const outcome = await remove(newController("production"));

      expect(unregisterHostLoginItemGuarded).toHaveBeenCalledTimes(1);
      if (_name === "removeTraycer") {
        expect(outcome).toEqual({
          kind: "ok",
          value: {
            removedHost: false,
            deregisteredService: false,
            serviceRegistrationRetained: null,
            removedLoginItem: true,
            serviceWarning: null,
          },
        });
        expect(await readHostRemovalState()).toEqual({
          removedByUser: true,
          removalIncomplete: true,
        });
      } else {
        expect(outcome).toEqual({
          kind: "deferred",
          message:
            "Traycer was not fully removed: its automatic start was turned off. Traycer couldn't tell whether a host you started in a terminal is running. Try again in a moment.",
        });
      }
    },
  );

  // The control: off packaged macOS nothing precedes the CLI, and a lock-busy
  // refusal changed nothing, so the message is not prefixed and the sentinel
  // this call wrote is taken back (the old behaviour).
  it("removeTraycer leaves a lock-busy refusal off packaged macOS unprefixed and takes the sentinel back", async () => {
    readSupervisorRunMock.mockResolvedValue({
      state: "not-running",
      supervisorPid: null,
      admittedAs: null,
      cliVersion: null,
    });
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new TraycerCliError("E_CLI_LOCK_BUSY", "cli lock busy"),
    );
    const controller = newController("production");
    expect(await isHostRemovedByUser()).toBe(false);

    const outcome = await controller.removeTraycer();

    expect(unregisterHostLoginItemGuarded).not.toHaveBeenCalled();
    expect(outcome).toEqual({
      kind: "deferred",
      message: "Another Traycer process is managing the host.",
    });
    expect(await isHostRemovedByUser()).toBe(false);
  });

  it.each([true, false])(
    "uninstallHost relays only exact recovery instructions (recognized=%s)",
    async (recognized) => {
      const message =
        "Traycer keeps crashing. Save your work and warn everyone first. In a terminal outside Traycer, run 'traycer host stop'. This can end running work. Then run 'traycer host uninstall'.";
      vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
        Object.assign(
          new TraycerCliError("E_HOST_UNINSTALL_HOST_RUNNING", "host running"),
          {
            details: {
              removalAdvice: recognized
                ? message
                : message + " Extra instructions.",
            },
          },
        ),
      );
      await expect(
        newController("production").uninstallHost(false),
      ).resolves.toEqual({
        kind: "deferred",
        message: recognized ? message : "Couldn't check running sessions",
      });
    },
  );

  it("uninstallHost(true) answers the host-did-not-stop refusal with the not-fully-removed message, not prefixed twice", async () => {
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      keptAfterDeregistering(),
    );
    const controller = newController("production");

    const outcome = await controller.uninstallHost(true);

    expect(outcome).toEqual({
      kind: "deferred",
      message: HOST_UNINSTALL_HOST_RUNNING_MESSAGE,
    });
    expect(outcome.kind === "deferred" ? outcome.message : "").not.toContain(
      "Nothing was removed",
    );
  });

  it.each([true, false])(
    "uninstallHost(%s) over a busy host says to finish the work first, not a busy outcome",
    async (all) => {
      vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
        new TraycerCliError("E_HOST_BUSY", "host busy"),
      );

      await expect(
        newController("production").uninstallHost(all),
      ).resolves.toEqual({
        kind: "deferred",
        message: HOST_UNINSTALL_HOST_BUSY_MESSAGE,
      });
    },
  );

  it.each([
    { mark: "takes back the mark this call wrote", markedBefore: false },
    { mark: "leaves a mark that was already there", markedBefore: true },
  ])(
    "removeTraycer over a busy packaged-macOS host keeps the login item and $mark",
    async ({ markedBefore }) => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      if (markedBefore) await markHostRemovedByUser();
      const markedDuringRequest: boolean[] = [];
      vi.mocked(streamBundledTraycerCliJson).mockImplementation(async () => {
        markedDuringRequest.push(await isHostRemovedByUser());
        throw new TraycerCliError("E_HOST_BUSY", "host busy");
      });

      const outcome = await newController("production").removeTraycer();

      expect(outcome).toEqual({
        kind: "deferred",
        message: HOST_UNINSTALL_HOST_BUSY_MESSAGE,
      });
      expect(unregisterHostLoginItemGuarded).not.toHaveBeenCalled();
      expect(uninstallCalls()).toEqual([PREPARE_REMOVAL]);
      expect(markedDuringRequest).toEqual([markedBefore]);
      expect(await isHostRemovedByUser()).toBe(markedBefore);
    },
  );

  it("uninstallHost(true) over a busy packaged-macOS host keeps the login item", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new TraycerCliError("E_HOST_BUSY", "host busy"),
    );

    const outcome = await newController("production").uninstallHost(true);

    expect(outcome).toEqual({
      kind: "deferred",
      message: HOST_UNINSTALL_HOST_BUSY_MESSAGE,
    });
    expect(unregisterHostLoginItemGuarded).not.toHaveBeenCalled();
    expect(uninstallCalls()).toEqual([PREPARE_REMOVAL]);
  });

  it("removeTraycer keeps the packaged-macOS login item when the CLI does not confirm the host stopped", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { stopped: false },
    });

    const outcome = await newController("production").removeTraycer();

    expect(outcome).toEqual({
      kind: "deferred",
      message: "Couldn't check running sessions",
    });
    expect(unregisterHostLoginItemGuarded).not.toHaveBeenCalled();
    expect(uninstallCalls()).toEqual([PREPARE_REMOVAL]);
    expect(await isHostRemovedByUser()).toBe(false);
  });

  it.each([
    [
      "published itself",
      () =>
        writePidMetadata("production", {
          version: "1.7.0",
          pid: process.pid,
          processStartIdentity: ownProcessStartIdentity() ?? undefined,
        }),
    ],
    [
      "was started again by launchd",
      () => {
        vi.mocked(readHostLaunchdJobTarget).mockResolvedValue({
          kind: "published",
          pid: 30_418,
          startIdentity: "linux:boot-a 4243",
        });
      },
    ],
  ] as const)(
    "removeTraycer stops before the login item when a host %s after the stop",
    async (_how, hostAppears) => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      vi.mocked(streamBundledTraycerCliJson).mockImplementation(async () => {
        hostAppears();
        return { data: { stopped: true } };
      });
      const guardAnswers: boolean[] = [];
      vi.mocked(unregisterHostLoginItemGuarded).mockImplementation(
        async (revalidateBeforeBootout) => {
          const allowed = await revalidateBeforeBootout();
          guardAnswers.push(allowed);
          return allowed;
        },
      );

      const outcome = await newController("production").removeTraycer();

      expect(outcome.kind).toBe("deferred");
      expect(guardAnswers).toEqual([false]);
      expect(uninstallCalls()).toEqual([PREPARE_REMOVAL]);
      expect(await isHostRemovedByUser()).toBe(false);
    },
  );

  it("removeTraycer proceeds over a packaged-macOS host running as a service", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    readSupervisorRunMock.mockResolvedValue({
      state: "enforcing",
      supervisorPid: 9001,
      admittedAs: "service",
      cliVersion: null,
    });
    answerMacRemoval(async () => REMOVED);
    const controller = newController("production");

    const outcome = await controller.removeTraycer();

    expect(outcome.kind).toBe("ok");
    expect(unregisterHostLoginItemGuarded).toHaveBeenCalledTimes(1);
    expect(uninstallCalls()).toEqual([PREPARE_REMOVAL, REMOVE_STOPPED]);
    expect(await isHostRemovedByUser()).toBe(true);
  });

  it("uninstallHost(true) proceeds over a packaged-macOS host running as a service", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    readSupervisorRunMock.mockResolvedValue({
      state: "enforcing",
      supervisorPid: 9001,
      admittedAs: "service",
      cliVersion: null,
    });
    answerMacRemoval(async () => REMOVED);
    const controller = newController("production");

    const outcome = await controller.uninstallHost(true);

    expect(outcome.kind).toBe("ok");
    expect(unregisterHostLoginItemGuarded).toHaveBeenCalledTimes(1);
    expect(uninstallCalls()).toEqual([PREPARE_REMOVAL, REMOVE_STOPPED]);
  });

  it("removeTraycer proceeds over a legacy supervisor record with no attested admission - only an attested foreground run is refused desktop-side", async () => {
    readSupervisorRunMock.mockResolvedValue({
      state: "enforcing",
      supervisorPid: 4242,
      admittedAs: null,
      cliVersion: null,
    });
    vi.mocked(streamBundledTraycerCliJson).mockImplementation((opts) =>
      Promise.resolve(
        opts.args.includes("--prepare-removal")
          ? { data: { stopped: true } }
          : REMOVED,
      ),
    );
    const controller = newController("production");

    const outcome = await controller.removeTraycer();

    expect(outcome.kind).toBe("ok");
    expect(uninstallCalls()).toEqual([PREPARE_REMOVAL, REMOVE_STOPPED]);
  });

  it("removeTraycer's non-packaged race backstop leaves an already-set sentinel alone", async () => {
    readSupervisorRunMock.mockResolvedValue({
      state: "enforcing",
      supervisorPid: 9001,
      admittedAs: "service",
      cliVersion: null,
    });
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new TraycerCliError("E_HOST_NOT_SERVICE_RUN", "not a service-run host"),
    );
    const controller = newController("production");
    await markHostRemovedByUser();

    const outcome = await controller.removeTraycer();

    expect(outcome).toEqual({
      kind: "deferred",
      message: HOST_NOT_SERVICE_RUN_MESSAGE,
    });
    expect(await isHostRemovedByUser()).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Use the newly committed runtimeVersion for the CAS decision. Even a
// stamped install can be replaced with a null-runtime archive that needs
// immediate stamping to clear activation debt.
// ---------------------------------------------------------------------------
describe("applyStagedCliOwned stamping decision (fixup B9)", () => {
  it("reports a durable failure when apply reports a post-swap service-start error", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", null);
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: {
        outcome: "applied",
        record: { version: "1.8.0", runtimeVersion: null },
        runningActivated: false,
        installGeneration: "apply-command-generation",
        postSwapError: "service manager rejected the launch",
      },
    });

    const outcome = await controller.applyStaged("manual", false);

    expect(outcome).toMatchObject({
      kind: "installed-not-converged",
      message: expect.stringContaining("Doctor"),
    });
    expect(waitForHostReady).not.toHaveBeenCalled();
  });

  it("reports a failed apply when a null-runtime activation never becomes ready", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", null);
    writePidMetadata("production", { version: "1.8.0", pid: process.pid });
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("stamp-runtime")) return { outcome: "stamped" };
      return availableSnapshotFixture("1.8.0", ["1.8.0"]);
    });
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) return { data: {} };
      if (opts.args.includes("apply")) {
        return {
          data: {
            outcome: "applied",
            record: { version: "1.8.0", runtimeVersion: null },
            runningActivated: true,
            installGeneration: "gen-1.8.0",
          },
        };
      }
      return { data: {} };
    });
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: false,
      version: null,
      pid: null,
      startedAt: null,
      reason: "timeout",
    });

    const outcome = await controller.applyStaged("manual", false);

    expect(outcome).toMatchObject({
      kind: "installed-not-converged",
      message: expect.stringContaining("doctor"),
    });
  });

  it("reports a failed apply when an already-stamped pending activation never becomes ready", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) return { data: {} };
      return {
        data: {
          outcome: "applied",
          record: { version: "1.8.0", runtimeVersion: "1.8.0" },
          runningActivated: true,
          installGeneration: "already-stamped-generation",
        },
      };
    });
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: false,
      version: null,
      pid: null,
      startedAt: null,
      reason: "endpoint never bound",
    });

    const outcome = await controller.applyStaged("manual", false);

    expect(outcome).toMatchObject({
      kind: "installed-not-converged",
      message: expect.stringContaining("doctor"),
    });
    expect(runBundledTraycerCliJson).not.toHaveBeenCalledWith(
      expect.arrayContaining(["host", "stamp-runtime"]),
    );
  });

  it("P9: reports superseded stamping as non-converged after re-deriving the newer generation", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", null);
    writePidMetadata("production", { version: "1.8.0", pid: process.pid });
    let stampCalls = 0;
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) return { data: {} };
      if (opts.args.includes("apply")) {
        return {
          data: {
            outcome: "applied",
            record: { version: "1.8.0", runtimeVersion: null },
            runningActivated: true,
            installGeneration: "gen-1.8.0",
          },
        };
      }
      return { data: {} };
    });
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("stamp-runtime")) {
        stampCalls += 1;
        writeInstallRecord("production", {
          version: "1.9.0",
          runtimeVersion: null,
        });
        return { outcome: "superseded", reason: "generation-mismatch" };
      }
      return availableSnapshotFixture("1.8.0", ["1.8.0"]);
    });

    const outcome = await controller.applyStaged("manual", false);

    expect(outcome).toMatchObject({
      kind: "installed-not-converged",
      message: expect.stringContaining("activationUnknown"),
    });
    if (outcome.kind === "installed-not-converged") {
      expect(outcome.message).not.toContain(
        "activation could not be confirmed:",
      );
    }
    expect(stampCalls).toBe(1);
  });

  it("F2: explicit install of an already-stamped record waits for readiness but skips the CAS", async () => {
    const controller = newController("production");
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: {
        version: "1.8.0",
        runtimeVersion: "1.8.0",
        installGeneration: "already-stamped-generation",
        serviceLifecycle: {
          postSwapAction: "restart",
          postSwapError: null,
        },
      },
    });
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.8.0",
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });

    const outcome = await controller.installVersion("1.8.0", false);

    expect(outcome.kind).toBe("ok");
    expect(waitForHostReady).toHaveBeenCalledTimes(1);
    expect(runBundledTraycerCliJson).not.toHaveBeenCalledWith(
      expect.arrayContaining(["host", "stamp-runtime"]),
    );
  });

  function stageNullRuntimeApply(): HostController {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", null);
    writePidMetadata("production", { version: "1.8.0", pid: process.pid });
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) return { data: {} };
      return {
        data: {
          outcome: "applied",
          record: { version: "1.8.0", runtimeVersion: null },
          runningActivated: true,
          installGeneration: "apply-command-generation",
        },
      };
    });

    return controller;
  }

  it("V4: stamps an applied null-runtime generation using the apply command's attested generation", async () => {
    const controller = stageNullRuntimeApply();
    const stampCalls: (readonly string[])[] = [];
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("stamp-runtime")) {
        stampCalls.push(args);
        return { outcome: "stamped" };
      }
      return availableSnapshotFixture("1.8.0", ["1.8.0"]);
    });
    const outcome = await controller.applyStaged("manual", false);

    expect(outcome.kind).toBe("ok");
    expect(stampCalls).toHaveLength(1);
    const generationIndex = stampCalls[0]?.indexOf(
      "--expected-install-generation",
    );
    if (generationIndex === undefined || generationIndex < 0) {
      throw new Error("stamp-runtime did not receive an expected generation");
    }
    expect(stampCalls[0]?.[generationIndex + 1]).toBe(
      "apply-command-generation",
    );
  });

  it("defers with the activation notice when stamping meets an active update attempt", async () => {
    const controller = stageNullRuntimeApply();
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("stamp-runtime")) {
        throw Object.assign(
          new TraycerCliError(
            "E_HOST_UPDATE_ATTEMPT_ACTIVE",
            "raw stamp diagnostic",
          ),
          { details: { phase: "waiting-to-activate" } },
        );
      }
      return availableSnapshotFixture("1.8.0", ["1.8.0"]);
    });
    expect(await controller.applyStaged("manual", false)).toEqual({
      kind: "deferred",
      message: "The host update is waiting for a restart.",
    });
    expect(runBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.arrayContaining(["host", "stamp-runtime"]),
    );
  });

  it("does not stamp when the newly-applied record already carries its own runtime stamp", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: null,
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    // The committed record carries runtime 1.8.0, so activation readiness is
    // checked against 1.8.0. The suite default publishes 1.0.0, which makes
    // `confirmActivationReadiness` throw and lands this on
    // installed-not-converged before the stamp decision is even observable.
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.8.0",
      pid: 1,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: {
        outcome: "applied",
        record: { version: "1.8.0", runtimeVersion: "1.8.0" },
        runningActivated: true,
        installGeneration: "gen-1.8.0",
      },
    });

    const outcome = await controller.applyStaged("manual", false);

    // `applyStaged` can leave before it ever runs the apply command
    // (`deferred` when the staged record is not eligible), and that path
    // trivially satisfies the no-stamp assertion below. Pin the apply
    // actually succeeding first, so this stays a test about the stamp
    // decision rather than about not reaching it.
    expect(outcome.kind).toBe("ok");
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({ args: expect.arrayContaining(["apply"]) }),
    );
    expect(runBundledTraycerCliJson).not.toHaveBeenCalledWith(
      expect.arrayContaining(["host", "stamp-runtime"]),
    );
  });

  it("reports installed-not-converged when apply commits bytes without starting the service", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) return { data: {} };
      return {
        data: {
          outcome: "applied",
          record: { version: "1.8.0", runtimeVersion: "1.8.0" },
          runningActivated: false,
          installGeneration: "apply-command-generation",
        },
      };
    });

    const outcome = await controller.applyStaged("manual", false);

    expect(outcome).toMatchObject({ kind: "installed-not-converged" });
    expect(waitForHostReady).not.toHaveBeenCalled();
  });

  it("does not skip a still-current pid unless apply actually stopped that old service", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) return { data: {} };
      return {
        data: {
          outcome: "applied",
          record: { version: "1.8.0", runtimeVersion: "1.8.0" },
          runningActivated: true,
          installGeneration: "apply-command-generation",
          serviceLifecycle: { stoppedBeforeSwap: false },
        },
      };
    });
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.8.0",
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });

    expect((await controller.applyStaged("manual", false)).kind).toBe("ok");
    expect(waitForHostReady).toHaveBeenLastCalledWith(
      expect.any(Number),
      expect.any(String),
      expect.any(Number),
      null,
    );
  });

  it("requires a replacement pid when apply stopped the prior service", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) return { data: {} };
      return {
        data: {
          outcome: "applied",
          record: { version: "1.8.0", runtimeVersion: "1.8.0" },
          runningActivated: true,
          installGeneration: "apply-command-generation",
          serviceLifecycle: { stoppedBeforeSwap: true },
        },
      };
    });
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.8.0",
      pid: process.pid + 1,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });

    expect((await controller.applyStaged("manual", false)).kind).toBe("ok");
    expect(waitForHostReady).toHaveBeenLastCalledWith(
      expect.any(Number),
      expect.any(String),
      expect.any(Number),
      process.pid,
    );
  });
});

// ---------------------------------------------------------------------------
// P12: packaged-macOS activation with a null-runtime record must share its
// one readiness observation with stamp-runtime instead of spending one full
// timeout budget in each step.
// ---------------------------------------------------------------------------
describe("packaged-macOS null-runtime readiness budget", () => {
  it("P12: performs one readiness wait before stamping and reporting activation", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: null,
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("stamp-runtime")) return { outcome: "stamped" };
      return availableSnapshotFixture("1.7.0", ["1.7.0"]);
    });
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.7.0",
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });

    const outcome = await controller.activateInstalled(false, true);

    expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
    expect(waitForHostReady).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Surface postSwapError because host selection treats ok with running:false
// as user removal. Even stamped installs must wait for readiness when
// ensure starts the service.
// ---------------------------------------------------------------------------
describe("convergeReadyCliOwned postSwapError + readiness (fixup B7)", () => {
  it("does not converge when ensure reports a post-swap start failure", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: {
        action: "installed",
        installed: true,
        registered: true,
        running: false,
        version: "1.8.0",
        runtimeVersion: "1.8.0",
        installGeneration: "gen-1.8.0",
        postSwapError: "launchctl bootstrap failed: 5: Input/output error",
      },
    });

    const outcome = await controller.convergeReady(
      false,
      {
        kind: "background",
      },
      "keep-installed",
    );

    // The message, not just `kind`: with the postSwapError check gone the
    // outcome is still `failed`, through this fixture's readiness mock
    // answering a version the ensure never installed - a control that fires
    // for the wrong reason. The check also returns before any readiness wait.
    expect(outcome).toEqual({
      kind: "failed",
      message: expect.stringContaining(
        "background service failed to start after the swap: launchctl bootstrap failed: 5: Input/output error",
      ),
      errorCode: null,
    });
    expect(waitForHostReady).not.toHaveBeenCalled();
  });

  it("does not converge when an already-stamped service-starting branch never becomes reachable", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: {
        action: "started",
        installed: true,
        registered: true,
        running: true,
        version: "1.7.0",
        runtimeVersion: "1.7.0",
        installGeneration: null,
        postSwapError: null,
      },
    });
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: false,
      version: null,
      pid: null,
      startedAt: null,
      reason: "timeout",
    });

    const outcome = await controller.convergeReady(
      false,
      {
        kind: "background",
      },
      "keep-installed",
    );

    expect(outcome.kind).toBe("failed");
  });
});

// ---------------------------------------------------------------------------
// Drive E_HOST_BUSY through the real classifier. A stubbed busy outcome
// cannot catch a fatal reconnect error for a healthy host with active work.
// ---------------------------------------------------------------------------
describe("convergeReady E_HOST_BUSY classification (fixup B8)", () => {
  it("classifies a CLI-owned ensure's E_HOST_BUSY as busy/retry-with-force, not a fatal failure", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new TraycerCliError("E_HOST_BUSY", "host busy"),
    );

    const outcome = await controller.convergeReady(
      false,
      {
        kind: "background",
      },
      "keep-installed",
    );

    expect(outcome).toEqual({
      kind: "busy",
      continuation: "retry-with-force",
      message: expect.stringContaining("work in progress"),
    });
  });
});

// ---------------------------------------------------------------------------
// "The desktop leaves a host that a person started in a terminal
// untouched." The CLI refuses a desktop-origin mutation with
// `E_HOST_NOT_SERVICE_RUN` when a terminal-started (foreground) supervisor
// runs the host. Force cannot override the refusal, so classify it as
// deferred across mutation routes. A failure suggests a bug and busy
// would offer an ineffective Force retry.
//
// Activate without a staged update on a CLI-owned platform to reach
// activateInstalledCliOwned.
// ---------------------------------------------------------------------------
describe("E_HOST_NOT_SERVICE_RUN classification", () => {
  function expectDeferredNotServiceRun(outcome: unknown): void {
    expect(outcome).toEqual({
      kind: "deferred",
      message: HOST_NOT_SERVICE_RUN_MESSAGE,
    });
    if (typeof outcome === "object" && outcome !== null && "kind" in outcome) {
      expect((outcome as { kind: unknown }).kind).not.toBe("failed");
      expect((outcome as { kind: unknown }).kind).not.toBe("busy");
    }
    expect(
      vi
        .mocked(electronLog.info)
        .mock.calls.some(
          ([, fields]) =>
            typeof fields === "object" &&
            fields !== null &&
            (fields as Record<string, unknown>).reason === "not-service-run" &&
            (fields as Record<string, unknown>).code ===
              "E_HOST_NOT_SERVICE_RUN",
        ),
    ).toBe(true);
    expect(electronLog.warn).not.toHaveBeenCalled();
  }

  beforeEach(() => {
    vi.mocked(electronLog.info).mockClear();
    vi.mocked(electronLog.warn).mockClear();
  });

  it("ensure: convergeReady's CLI-owned install branch defers on E_HOST_NOT_SERVICE_RUN", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new TraycerCliError("E_HOST_NOT_SERVICE_RUN", "not a service-run host"),
    );

    const outcome = await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );

    expectDeferredNotServiceRun(outcome);
  });

  it("apply: applyStaged('manual', false) defers on E_HOST_NOT_SERVICE_RUN", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) return { data: {} };
      throw new TraycerCliError(
        "E_HOST_NOT_SERVICE_RUN",
        "not a service-run host",
      );
    });

    const outcome = await controller.applyStaged("manual", false);

    expectDeferredNotServiceRun(outcome);
  });

  it("install: installVersion defers on E_HOST_NOT_SERVICE_RUN", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new TraycerCliError("E_HOST_NOT_SERVICE_RUN", "not a service-run host"),
    );

    const outcome = await controller.installVersion("1.8.0", false);

    expectDeferredNotServiceRun(outcome);
  });

  it("activate: activateInstalled(true, true) with no staged update defers on E_HOST_NOT_SERVICE_RUN (CLI-owned only, never the packaged-Mac cycle)", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new TraycerCliError("E_HOST_NOT_SERVICE_RUN", "not a service-run host"),
    );

    const outcome = await controller.activateInstalled(true, true);

    expectDeferredNotServiceRun(outcome);
  });

  it("recover: recoverIfDown defers on E_HOST_NOT_SERVICE_RUN", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    removePidMetadata("production");
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValue(
      new TraycerCliError("E_HOST_NOT_SERVICE_RUN", "not a service-run host"),
    );

    const outcome = await controller.recoverIfDown();

    expectDeferredNotServiceRun(outcome);
  });

  it("respawn: the manual restart's CLI recovery cycle defers on E_HOST_NOT_SERVICE_RUN", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new TraycerCliError("E_HOST_NOT_SERVICE_RUN", "not a service-run host"),
    );

    const outcome = await controller.respawn({ kind: "background" }, "force");

    expectDeferredNotServiceRun(outcome);
  });

  it("free-port: freePortAndRestart defers on E_HOST_NOT_SERVICE_RUN", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new TraycerCliError("E_HOST_NOT_SERVICE_RUN", "not a service-run host"),
    );

    const outcome = await controller.freePortAndRestart(null, null, {
      kind: "background",
    });

    expectDeferredNotServiceRun(outcome);
  });
});

describe("E_HOST_RUN_UNCONFIRMED classification", () => {
  it("defers an ensure lane job with the run-unconfirmed message", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new TraycerCliError(
        "E_HOST_RUN_UNCONFIRMED",
        "host ensure: couldn't tell whether the running host was started in a terminal, so nothing changed. Try again in a moment.",
      ),
    );

    const outcome = await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );

    expect(outcome).toEqual({
      kind: "deferred",
      message: HOST_RUN_UNCONFIRMED_MESSAGE,
    });
  });

  it("fails a stop outcome with the run-unconfirmed message", async () => {
    const controller = newController("production");
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new TraycerCliError(
        "E_HOST_RUN_UNCONFIRMED",
        "host stop: couldn't tell whether the running host was started in a terminal, so nothing changed. Try again in a moment.",
      ),
    );

    const outcome = await controller.stopHost({
      mode: "force",
      spawn: "attached",
      withdrawal: null,
    });

    expect(outcome).toEqual({
      kind: "failed",
      message: HOST_RUN_UNCONFIRMED_MESSAGE,
    });
  });
});

// ---------------------------------------------------------------------------
// The renderer needs the CLI error code to distinguish a store-format
// refusal from other failures. Uncoded errors carry null.
// ---------------------------------------------------------------------------
describe("failed outcomes carry the CLI error code", () => {
  const FLOOR_CODE = "E_HOST_STORE_FORMAT_FLOOR";

  // The CLI's own message names `--accept-store-format-loss`, an instruction
  // to its caller that Desktop never passes; the outcome's `message` is shown
  // by the menu/tray/banner alike, so it must be the safe Settings copy.
  function expectSafeFloorOutcome(outcome: unknown): void {
    expect(outcome).toMatchObject({ kind: "failed", errorCode: FLOOR_CODE });
    const message = (outcome as { message: string }).message;
    expect(message).toContain("Settings › Host");
    expect(message).not.toContain("--accept-store-format-loss");
    expect(message).not.toContain("store format refused by the floor");
  }

  function stageApplyRefusal(error: unknown): void {
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("download")) return { data: {} };
      throw error;
    });
  }

  it.each([
    [
      "waiting-for-work",
      "The host update is waiting for current work to finish.",
    ],
    ["waiting-to-activate", "The host update is waiting for a restart."],
    ["applying", "A host update is already in progress."],
  ])(
    "defers a competing apply with a plain notice for %s",
    async (phase, message) => {
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      writeStagedRecord("production", "1.8.0", "1.8.0");
      stageApplyRefusal(
        Object.assign(
          new TraycerCliError(
            "E_HOST_UPDATE_ATTEMPT_ACTIVE",
            "attempt abc yielded - run 'traycer host update'",
          ),
          { details: { attemptId: "abc", phase } },
        ),
      );
      await expect(controller.applyStaged("manual", false)).resolves.toEqual({
        kind: "deferred",
        message,
      });
    },
  );

  it("apply: a store-format floor refusal is failed with errorCode E_HOST_STORE_FORMAT_FLOOR and safe Settings › Host copy", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    stageApplyRefusal(
      new TraycerCliError(
        FLOOR_CODE,
        "store format refused by the floor; pass --accept-store-format-loss",
      ),
    );

    const outcome = await controller.applyStaged("manual", false);

    expectSafeFloorOutcome(outcome);
  });

  it("install: the same refusal keeps its code through installVersion", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new TraycerCliError(
        FLOOR_CODE,
        "store format refused by the floor; pass --accept-store-format-loss",
      ),
    );

    const outcome = await controller.installVersion("1.8.0", false);

    expectSafeFloorOutcome(outcome);
  });

  it("apply: any other CLI code is failed with THAT code, so the renderer can tell them apart", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    stageApplyRefusal(new TraycerCliError("E_SOMETHING_ELSE", "disk on fire"));

    const outcome = await controller.applyStaged("manual", false);

    expect(outcome).toEqual({
      kind: "failed",
      message: "disk on fire",
      errorCode: "E_SOMETHING_ELSE",
    });
  });

  it("apply: a non-CLI throw is failed with errorCode null", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    stageApplyRefusal(new Error("boom"));

    const outcome = await controller.applyStaged("manual", false);

    expect(outcome).toMatchObject({
      kind: "failed",
      message: "boom",
      errorCode: null,
    });
  });
});

// ---------------------------------------------------------------------------
// `HostControllerStatus.lastEnsureFailure` - the last ensure's CLI
// failure, surfaced for Doctor/Settings to show without another failing
// round-trip.
// ---------------------------------------------------------------------------
const cliMessage = "Run the command from a terminal outside Traycer.";
const reopenMessage =
  "Traycer needs to reopen to update the host on this computer.";

function windowsHandoffRefusal(): TraycerCliError {
  return Object.assign(
    new TraycerCliError("E_SERVICE_CONTROL_FAILED", cliMessage),
    { details: { reason: "windows-host-ancestry" } },
  );
}

it("keeps terminal instructions out of a host stop refusal", async () => {
  const controller = newController("production");
  vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
    windowsHandoffRefusal(),
  );
  expect(
    await controller.stopHost({
      mode: "force",
      spawn: "attached",
      withdrawal: null,
    }),
  ).toEqual({
    kind: "failed",
    message:
      "Choose File → Exit, then open Traycer from the Start menu and try again.",
  });
  expect((await controller.getStatus()).lastEnsureFailure).toBeNull();
});

describe("HostControllerStatus.lastEnsureFailure", () => {
  it("records the typed fallback failure from offline convergeReady during launch", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    vi.mocked(readHostStartLoginItemStatus).mockReturnValue("enabled");
    vi.mocked(readHostLaunchdJobs).mockResolvedValue("neither-loaded");
    vi.mocked(registerHostLoginItem).mockResolvedValue("enabled-without-job");
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(
      async ({ args }) => {
        if (args.includes("--takeover")) {
          throw new TraycerCliError(
            "E_HOST_FALLBACK_DISABLED",
            "launchctl bootstrap is disabled",
          );
        }
        return {
          data: { action: "noop", version: "1.7.0", runtimeVersion: "1.7.0" },
        };
      },
    );

    const outcome = await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );

    expect(outcome).toMatchObject({
      kind: "failed",
      errorCode: "E_HOST_FALLBACK_DISABLED",
    });
    expect((await controller.getStatus()).lastEnsureFailure?.code).toBe(
      "E_HOST_FALLBACK_DISABLED",
    );
  });

  it.each([
    windowsHandoffRefusal(),
    new TraycerCliError(
      "E_SERVICE_CONTROL_FAILED",
      "Traycer could not continue this command outside the terminal. Run the command from a terminal outside Traycer.",
    ),
  ])(
    "keeps a Windows refusal visible and admits a click during the wait (%#)",
    async (error) => {
      const controller = newController("production");
      const cli = vi
        .mocked(streamBundledTraycerCliJson)
        .mockRejectedValue(error);
      const ensure = () =>
        controller.convergeReady(
          false,
          { kind: "background" },
          "keep-installed",
        );
      const failed = {
        kind: "failed",
        errorCode: "E_WINDOWS_HOST_REOPEN_REQUIRED",
        message: reopenMessage,
      };
      expect(await ensure()).toMatchObject(failed);
      expect(await ensure()).toEqual({
        kind: "deferred",
        message: reopenMessage,
      });
      expect(cli).toHaveBeenCalledTimes(1);
      expect((await controller.getStatus()).lastEnsureFailure?.code).toBe(
        failed.errorCode,
      );
      expect(
        await controller.convergeReady(
          false,
          { kind: "background", retry: true },
          "keep-installed",
        ),
      ).toMatchObject(failed);
      expect(cli).toHaveBeenCalledTimes(2);
    },
  );

  it.each(["unreadable enrollment", "indeterminate process"])(
    "caps the Windows wait at a minute with %s",
    async (unknown) => {
      const controller = newControllerWithReachability(
        "production",
        async () => false,
      );
      const cli = vi
        .mocked(streamBundledTraycerCliJson)
        .mockRejectedValue(windowsHandoffRefusal());
      const layout = getHostFsLayout("production");
      if (unknown === "unreadable enrollment") {
        mkdirSync(join(layout.rootDir, "identity"), { recursive: true });
        writeFileSync(layout.identityEnrollmentFile, "{");
      } else {
        writePidMetadata("production", {
          version: "1.7.0",
          pid: process.pid,
          processStartIdentity: "win32:2026-12-01T00:00:00.0000000Z",
        });
      }
      const restore = __setAsyncProcessStartIdentityReaderForTest(
        async () => null,
      );
      const clock = vi.spyOn(performance, "now");
      const ensure = (seconds: number) => {
        clock.mockReturnValue(seconds * 1000);
        return controller.convergeReady(
          false,
          { kind: "background" },
          "keep-installed",
        );
      };
      try {
        for (const start of [0, 30, 90, 390])
          expect((await ensure(start)).kind).toBe("failed");
        cli.mockResolvedValue({
          data: {
            running: true,
            version: "2.0.0",
            runtimeVersion: "2.0.0",
            action: "noop",
          },
        });
        expect((await ensure(450)).kind).toBe("ok");
        expect(cli).toHaveBeenCalledTimes(5);
      } finally {
        clock.mockRestore();
        __setAsyncProcessStartIdentityReaderForTest(restore);
      }
    },
  );

  it.each(["cancelled", "moved", "cancelled during ensure"])(
    "invalidates the Windows wait only on confirmed withdrawal (%s)",
    async (outcome) => {
      const controller = newControllerWithLifecycle(
        fakeHostLifecycle(),
        async () => false,
        async () => false,
      );
      const cli = vi
        .mocked(streamBundledTraycerCliJson)
        .mockRejectedValue(windowsHandoffRefusal());
      const live = "win32:2026-12-01T00:00:00.0000000Z";
      writePidMetadata("production", {
        version: "1.7.0",
        pid: process.pid,
        processStartIdentity: live,
      });
      writeActivationPark({
        attemptId: "waiting-1",
        generation: 2,
        sequence: 3,
        waitingApply: "automatic",
      });
      const restore = __setAsyncProcessStartIdentityReaderForTest(
        async () => live,
      );
      const clock = vi.spyOn(performance, "now");
      const ensure = (seconds: number) => {
        clock.mockReturnValue(seconds * 1000);
        return controller.convergeReady(
          false,
          { kind: "background" },
          "keep-installed",
        );
      };
      try {
        for (const start of [0, 30, 90, 390])
          expect((await ensure(start)).kind).toBe("failed");
        const during = outcome === "cancelled during ensure";
        const entered = deferred<void>();
        const release = deferred<void>();
        if (during)
          cli.mockImplementationOnce(async () => {
            entered.resolve(undefined);
            await release.promise;
            throw windowsHandoffRefusal();
          });
        const pending = during ? ensure(1290) : null;
        if (pending !== null) await entered.promise;
        vi.mocked(runBundledTraycerCliJson).mockResolvedValueOnce({
          outcome: outcome === "moved" ? "moved" : "cancelled",
        });
        await controller.withdrawAutomaticApply("host-1");
        release.resolve(undefined);
        if (pending !== null) expect((await pending).kind).toBe("deferred");
        const next = await ensure(during ? 1291 : 420);
        expect(next.kind).toBe(outcome === "moved" ? "deferred" : "failed");
        expect(cli).toHaveBeenCalledTimes(
          outcome === "moved" ? 4 : during ? 6 : 5,
        );
        expect(cli.mock.calls.at(-1)?.[0].args).toContain(
          "--desktop-preserve-installed",
        );
      } finally {
        clock.mockRestore();
        __setAsyncProcessStartIdentityReaderForTest(restore);
      }
    },
  );

  it.each(["new enrollment", "reused PID"])(
    "drops the long Windows wait after %s",
    async (change) => {
      const controller = newController("production");
      const cli = vi
        .mocked(streamBundledTraycerCliJson)
        .mockRejectedValue(windowsHandoffRefusal());
      const ensure = () =>
        controller.convergeReady(
          false,
          { kind: "background" },
          "keep-installed",
        );
      const layout = getHostFsLayout("production");
      mkdirSync(join(layout.rootDir, "identity"), { recursive: true });
      const enroll = (hostId: string) =>
        writeFileSync(
          layout.identityEnrollmentFile,
          JSON.stringify({ hostId }),
        );
      enroll("host-1");
      let live = "win32:2026-12-01T00:00:00.0000000Z";
      let now = 0;
      const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
      const restore = __setAsyncProcessStartIdentityReaderForTest(
        async () => live,
      );
      try {
        if (change === "reused PID") {
          writePidMetadata("production", {
            version: "1.5.4",
            pid: process.pid,
            processStartIdentity: live,
          });
          expect((await controller.getStatus()).reachable).toBe(true);
        }
        for (const start of [0, 30_000, 90_000, 390_000]) {
          now = start;
          expect(await ensure()).toMatchObject({
            kind: "failed",
            errorCode: "E_WINDOWS_HOST_REOPEN_REQUIRED",
          });
        }
        expect(cli).toHaveBeenCalledTimes(4);
        now = 420_000;
        if (change === "reused PID") {
          live = "win32:2026-12-01T00:06:31.0000000Z";
          expect((await controller.getStatus()).reachable).toBe(false);
        } else enroll("host-2");
        await ensure();
        expect(cli).toHaveBeenCalledTimes(5);
        now += 30_000;
        await ensure();
        expect(cli).toHaveBeenCalledTimes(6);
      } finally {
        clock.mockRestore();
        __setAsyncProcessStartIdentityReaderForTest(restore);
      }
    },
  );

  it("does not delay a different service control failure", async () => {
    const controller = newController("production");
    const cli = vi
      .mocked(streamBundledTraycerCliJson)
      .mockRejectedValue(
        new TraycerCliError(
          "E_SERVICE_CONTROL_FAILED",
          "Run maintenance from a terminal outside Traycer.",
        ),
      );
    for (let poll = 0; poll < 2; poll++) {
      expect(
        await controller.convergeReady(
          false,
          { kind: "background" },
          "keep-installed",
        ),
      ).toMatchObject({
        kind: "failed",
        errorCode: "E_SERVICE_CONTROL_FAILED",
      });
    }
    expect(cli).toHaveBeenCalledTimes(2);
  });

  it("keeps the Windows reopen action while the reachable host is too old", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.5.4",
      runtimeVersion: "1.5.4",
    });
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      windowsHandoffRefusal(),
    );
    const outcome = await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );
    expect(outcome).toMatchObject({
      kind: "failed",
      message: "Traycer needs to reopen to update the host on this computer.",
    });
    writePidMetadata("production", { version: "1.5.4", pid: process.pid });
    expect((await controller.getStatus()).lastEnsureFailure?.code).toBe(
      "E_WINDOWS_HOST_REOPEN_REQUIRED",
    );
    writePidMetadata("production", { version: "2.0.0-rc.1", pid: process.pid });
    expect((await controller.getStatus()).lastEnsureFailure).toBeNull();
  });

  it("a failed convergeReady with a TraycerCliError records {message, code}", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new TraycerCliError(
        "E_SERVICE_REGISTRATION_DISABLED",
        "service registration is disabled",
      ),
    );

    const outcome = await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );
    expect(outcome.kind).toBe("failed");

    const status = await controller.getStatus();
    expect(status.lastEnsureFailure).toEqual({
      message: "service registration is disabled",
      code: "E_SERVICE_REGISTRATION_DISABLED",
    });
  });

  it("a subsequent convergeReady that resolves ok clears lastEnsureFailure", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new TraycerCliError(
        "E_SERVICE_REGISTRATION_DISABLED",
        "service registration is disabled",
      ),
    );
    await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );
    expect((await controller.getStatus()).lastEnsureFailure).not.toBeNull();

    const outcome = await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );
    expect(outcome.kind).toBe("ok");

    expect((await controller.getStatus()).lastEnsureFailure).toBeNull();
  });

  it("a getStatus that finds the host reachable reports lastEnsureFailure null despite an earlier failure", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new TraycerCliError(
        "E_SERVICE_REGISTRATION_DISABLED",
        "service registration is disabled",
      ),
    );
    await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );
    expect((await controller.getStatus()).lastEnsureFailure).not.toBeNull();

    // A supervisor (or a later successful action outside this controller
    // instance) brought the host back up: `getStatus`'s own reachability
    // read now finds it live.
    writePidMetadata("production", {
      version: "1.7.0",
      pid: process.pid,
    });

    const status = await controller.getStatus();
    expect(status.runningRuntimeVersion).not.toBeNull();
    expect(status.lastEnsureFailure).toBeNull();
  });

  it("keeps a failure recorded after the reachability probe answered, while the status is still being read", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    // The endpoint answer precedes the process identity check. Wait for
    // the controller to clear a prior failure after both have completed.
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new Error("earlier failure"),
    );
    await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );
    const cleared = deferred<void>();
    const unsubscribe = controller.onStatusInputsChanged(() =>
      cleared.resolve(),
    );
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    const reading = deferred<void>();
    const release = deferred<void>();
    attemptReadHook.afterRead = async () => {
      reading.resolve();
      await release.promise;
    };

    const status = controller.getStatus();
    try {
      await Promise.all([cleared.promise, reading.promise]);
      vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
        new Error("ECONNRESET"),
      );
      const outcome = await controller.convergeReady(
        false,
        { kind: "background" },
        "keep-installed",
      );
      expect(outcome.kind).toBe("failed");
    } finally {
      unsubscribe();
      release.resolve();
    }

    expect((await status).lastEnsureFailure).toEqual({
      message: "ECONNRESET",
      code: null,
    });
  });

  it("a failed ensure with no CLI code records code: null", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new Error("ECONNRESET"),
    );

    const outcome = await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );
    expect(outcome.kind).toBe("failed");

    const status = await controller.getStatus();
    expect(status.lastEnsureFailure).toEqual({
      message: "ECONNRESET",
      code: null,
    });
  });

  it("a failed convergeReady logs the code and the Last Run Result with private paths and tokens scrubbed", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(electronLog.warn).mockClear();
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new TraycerCliError(
        "E_SERVICE_CONTROL_FAILED",
        "Last Run Result: 0x80070005 reading C:\\Users\\anurag\\secret-host.json with Bearer startuptoken",
      ),
    );

    const outcome = await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );
    expect(outcome.kind).toBe("failed");

    const call = vi
      .mocked(electronLog.warn)
      .mock.calls.find(([message]) =>
        String(message).includes("host ensure failed"),
      );
    expect(call).toBeDefined();
    const fields = call?.[1] as { code: string; message: string };
    expect(fields.code).toBe("E_SERVICE_CONTROL_FAILED");
    expect(fields.message).toContain("Last Run Result: 0x80070005");
    expect(JSON.stringify(fields)).not.toContain("anurag");
    expect(JSON.stringify(fields)).not.toContain("startuptoken");
  });

  it("a successful convergeReady logs no ensure failure", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(electronLog.warn).mockClear();

    const outcome = await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );
    expect(outcome.kind).toBe("ok");
    expect(
      vi
        .mocked(electronLog.warn)
        .mock.calls.some(([message]) =>
          String(message).includes("host ensure failed"),
        ),
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Windows bundled-host `--bundled`: the per-user slot CLI is a copy outside
// the app bundle, so the CLI's sibling-archive resolution cannot see the
// archive. `convergeReadyCliOwned` passes `--bundled <archive>` when one is
// beside the bundled CLI. `--from` would record the install as unsigned.
// ---------------------------------------------------------------------------
describe("Windows bundled-host --bundled", () => {
  const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(
    process,
    "platform",
  );
  const originalArchDescriptor = Object.getOwnPropertyDescriptor(
    process,
    "arch",
  );

  afterEach(() => {
    if (originalPlatformDescriptor !== undefined) {
      Object.defineProperty(process, "platform", originalPlatformDescriptor);
    }
    if (originalArchDescriptor !== undefined) {
      Object.defineProperty(process, "arch", originalArchDescriptor);
    }
  });

  function setPlatform(value: string): void {
    Object.defineProperty(process, "platform", { configurable: true, value });
  }

  function setArch(value: string): void {
    Object.defineProperty(process, "arch", { configurable: true, value });
  }

  it("passes --bundled the host archive on win32 when it exists beside the CLI binary", async () => {
    setPlatform("win32");
    setArch("x64");
    const cliDir = join(workHome, "cli");
    mkdirSync(cliDir, { recursive: true });
    const bundledCli = join(cliDir, "traycer.exe");
    writeFileSync(bundledCli, "");
    const archive = join(cliDir, "host-runtime-win32-x64.tar.gz");
    writeFileSync(archive, "");
    vi.mocked(resolveBundledCliPath).mockResolvedValue(bundledCli);

    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { running: true, version: "1.7.0", action: "noop" },
    });

    await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );

    // A background converge is liveness-only, so `--keep-installed`
    // accompanies `--bundled`. The archive is only the first-install source.
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: [
          "host",
          "ensure",
          "--keep-installed",
          "--bundled",
          archive,
          "--lifecycle-origin",
          "desktop",
        ],
      }),
    );
  });

  it("passes --bundled the zip when that is the only archive beside the CLI", async () => {
    setPlatform("win32");
    setArch("x64");
    const cliDir = join(workHome, "cli");
    mkdirSync(cliDir, { recursive: true });
    const bundledCli = join(cliDir, "traycer.exe");
    writeFileSync(bundledCli, "");
    const archive = join(cliDir, "host-runtime-win32-x64.zip");
    writeFileSync(archive, "");
    vi.mocked(resolveBundledCliPath).mockResolvedValue(bundledCli);

    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { running: true, version: "1.7.0", action: "noop" },
    });

    await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );

    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: [
          "host",
          "ensure",
          "--keep-installed",
          "--bundled",
          archive,
          "--lifecycle-origin",
          "desktop",
        ],
      }),
    );
  });

  it("prefers the tar.gz archive over a zip beside the same CLI", async () => {
    setPlatform("win32");
    setArch("x64");
    const cliDir = join(workHome, "cli");
    mkdirSync(cliDir, { recursive: true });
    const bundledCli = join(cliDir, "traycer.exe");
    writeFileSync(bundledCli, "");
    const archive = join(cliDir, "host-runtime-win32-x64.tar.gz");
    writeFileSync(archive, "");
    writeFileSync(join(cliDir, "host-runtime-win32-x64.zip"), "");
    vi.mocked(resolveBundledCliPath).mockResolvedValue(bundledCli);

    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { running: true, version: "1.7.0", action: "noop" },
    });

    await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );

    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: [
          "host",
          "ensure",
          "--keep-installed",
          "--bundled",
          archive,
          "--lifecycle-origin",
          "desktop",
        ],
      }),
    );
  });

  it("resolves win32-arm64 to the x64 host archive (no native win-arm64 host)", async () => {
    setPlatform("win32");
    setArch("arm64");
    const cliDir = join(workHome, "cli");
    mkdirSync(cliDir, { recursive: true });
    const bundledCli = join(cliDir, "traycer.exe");
    writeFileSync(bundledCli, "");
    const archive = join(cliDir, "host-runtime-win32-x64.tar.gz");
    writeFileSync(archive, "");
    vi.mocked(resolveBundledCliPath).mockResolvedValue(bundledCli);

    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { running: true, version: "1.7.0", action: "noop" },
    });

    await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );

    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: [
          "host",
          "ensure",
          "--keep-installed",
          "--bundled",
          archive,
          "--lifecycle-origin",
          "desktop",
        ],
      }),
    );
  });

  it("omits --bundled on win32 when no bundled archive is present (dev/CLI-only install)", async () => {
    setPlatform("win32");
    setArch("x64");
    vi.mocked(resolveBundledCliPath).mockResolvedValue(null);

    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { running: true, version: "1.7.0", action: "noop" },
    });

    await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );

    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: [
          "host",
          "ensure",
          "--keep-installed",
          "--lifecycle-origin",
          "desktop",
        ],
      }),
    );
  });
  it("omits --bundled on macOS/Linux even when a bundled CLI path resolves (POSIX symlink self-resolution)", async () => {
    setPlatform("darwin");
    const cliDir = join(workHome, "cli");
    mkdirSync(cliDir, { recursive: true });
    const bundledCli = join(cliDir, "traycer");
    writeFileSync(bundledCli, "");
    vi.mocked(resolveBundledCliPath).mockResolvedValue(bundledCli);

    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { running: true, version: "1.7.0", action: "noop" },
    });

    await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );

    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: [
          "host",
          "ensure",
          "--keep-installed",
          "--lifecycle-origin",
          "desktop",
        ],
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// applyPendingLoginItemRevisionIfIdle refreshes a pending LaunchAgent
// revision. Concurrent callers should share one disruptive cycle.
// ---------------------------------------------------------------------------
describe("applyPendingLoginItemRevisionIfIdle", () => {
  it("returns null when there is no pending revision marker", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(false);
    expect(
      await controller.applyPendingLoginItemRevisionIfIdle("outside-lane"),
    ).toBeNull();
    expect(registerHostLoginItem).not.toHaveBeenCalled();
  });

  it("returns null (silent skip) when the host is busy", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writePidMetadata("production", {
      version: "1.7.0",
      pid: process.pid,
      websocketUrl: "ws://127.0.0.1:55555/rpc",
    });
    vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(true);
    vi.mocked(probeHostActivityBusy).mockResolvedValue(true);
    expect(
      await controller.applyPendingLoginItemRevisionIfIdle("outside-lane"),
    ).toBeNull();
    expect(registerHostLoginItem).not.toHaveBeenCalled();
  });

  // `registerHostLoginItem` asks its first callback on both sides of the
  // bootout and its second only before it (`host-login-item.test.ts` holds
  // that order). These stand-ins ask in the same places.
  it("registers the service again in the same pass once the idle host is stopped", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", {
      version: "1.7.0",
      pid: process.pid,
      websocketUrl: "ws://127.0.0.1:55555/rpc",
    });
    vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(true);
    vi.mocked(probeHostActivityBusy).mockResolvedValue(false);
    const exitedPid = await exitedChildPid();
    let stopped = false;
    let registered = false;
    vi.mocked(registerHostLoginItem).mockImplementationOnce(
      async (revalidate, confirmTarget) => {
        if (revalidate === undefined || confirmTarget === null) {
          throw new Error("the refresh cycle must pass both checks");
        }
        if (!(await revalidate()) || !(await confirmTarget())) {
          return "deferred-busy";
        }
        // The stopped host leaves its record behind, naming a dead process.
        writePidMetadata("production", {
          version: "1.7.0",
          pid: exitedPid,
          websocketUrl: "ws://127.0.0.1:55555/rpc",
        });
        vi.mocked(probeHostActivityBusy).mockResolvedValue(true);
        stopped = true;
        if (!(await revalidate())) return "deferred-busy";
        registered = true;
        return "enabled";
      },
    );
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.7.0",
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });

    const outcome =
      await controller.applyPendingLoginItemRevisionIfIdle("outside-lane");

    expect(stopped).toBe(true);
    expect(registered).toBe(true);
    expect(outcome).toEqual({
      kind: "ok",
      value: { running: true, version: "1.7.0" },
    });
    expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
  });

  it("leaves a host running that picked up work before the stop", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", {
      version: "1.7.0",
      pid: process.pid,
      websocketUrl: "ws://127.0.0.1:55555/rpc",
    });
    vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(true);
    vi.mocked(probeHostActivityBusy).mockResolvedValue(false);
    let stopped = false;
    vi.mocked(registerHostLoginItem).mockImplementationOnce(
      async (revalidate, confirmTarget) => {
        if (revalidate === undefined || confirmTarget === null) {
          throw new Error("the refresh cycle must pass both checks");
        }
        // Work arrives while the cycle waits for the registration lock.
        vi.mocked(probeHostActivityBusy).mockResolvedValue(true);
        if (!(await revalidate()) || !(await confirmTarget())) {
          return "deferred-busy";
        }
        stopped = true;
        return "enabled";
      },
    );

    expect(
      await controller.applyPendingLoginItemRevisionIfIdle("outside-lane"),
    ).toBeNull();

    expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
    expect(stopped).toBe(false);
    expect(waitForHostReady).not.toHaveBeenCalled();
  });

  // A host stopped without a restart note announces a final stop, and every
  // client drops it instead of waiting for it to come back.
  describe("restart note", () => {
    function idleHostOwedRefresh(): HostController {
      const controller = packagedMacHost(true);
      vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(true);
      return controller;
    }

    it("is on disk when the idle host is stopped, and stays for the host that comes back", async () => {
      const controller = idleHostOwedRefresh();
      const register = registerAfterConfirm("enabled");

      const outcome =
        await controller.applyPendingLoginItemRevisionIfIdle("outside-lane");

      expect(register.noteAtBootout()).toMatchObject({ reason: "restart" });
      expect(existsSync(restartNotePath())).toBe(true);
      expect(outcome).toEqual({
        kind: "ok",
        value: { running: true, version: "1.7.0" },
      });
    });

    it.each([
      "parked",
      "deferred-busy",
      "removed-by-user",
      "requires-approval",
    ] as const)(
      "is removed when the cycle ends %s and no host comes back from it",
      async (result) => {
        const controller = idleHostOwedRefresh();
        const register = registerAfterConfirm(result);

        await controller.applyPendingLoginItemRevisionIfIdle("outside-lane");

        expect(register.noteAtBootout()).toMatchObject({ reason: "restart" });
        expect(existsSync(restartNotePath())).toBe(false);
      },
    );

    it("is removed when the cycle throws", async () => {
      const controller = idleHostOwedRefresh();
      vi.mocked(registerHostLoginItem).mockImplementationOnce(
        async (_revalidate, confirmTarget) => {
          await confirmTarget?.();
          expect(existsSync(restartNotePath())).toBe(true);
          throw new Error("register exploded");
        },
      );

      await expect(
        controller.applyPendingLoginItemRevisionIfIdle("outside-lane"),
      ).rejects.toThrow("register exploded");

      expect(existsSync(restartNotePath())).toBe(false);
    });

    it("is not written for a host that picked up work", async () => {
      const controller = idleHostOwedRefresh();
      vi.mocked(registerHostLoginItem).mockImplementationOnce(
        async (_revalidate, confirmTarget) => {
          vi.mocked(probeHostActivityBusy).mockResolvedValue(true);
          expect(await confirmTarget?.()).toBe(false);
          expect(existsSync(restartNotePath())).toBe(false);
          return "deferred-busy";
        },
      );

      expect(
        await controller.applyPendingLoginItemRevisionIfIdle("outside-lane"),
      ).toBeNull();
      expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
    });

    it("leaves a host running that picked up work while it was written", async () => {
      const controller = idleHostOwedRefresh();
      vi.mocked(probeHostActivityBusy).mockImplementation(async () =>
        existsSync(restartNotePath()),
      );
      const register = registerAfterConfirm("enabled");

      expect(
        await controller.applyPendingLoginItemRevisionIfIdle("outside-lane"),
      ).toBeNull();

      expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
      expect(register.noteAtBootout()).toBe("no bootout");
      expect(existsSync(restartNotePath())).toBe(false);
    });

    it("is written again at each later point that can stop the host, and the cycle goes on there when that fails", async () => {
      const controller = idleHostOwedRefresh();
      vi.mocked(registerHostLoginItem).mockImplementationOnce(
        async (_revalidate, confirmTarget) => {
          expect(await confirmTarget?.()).toBe(true);
          rmSync(restartNotePath());
          expect(await confirmTarget?.()).toBe(true);
          expect(existsSync(restartNotePath())).toBe(true);
          rmSync(restartNotePath());
          blockRestartNote();
          // The host may already be stopped here: refusing would leave it down.
          expect(await confirmTarget?.()).toBe(true);
          return "enabled";
        },
      );

      expect(
        await controller.applyPendingLoginItemRevisionIfIdle("outside-lane"),
      ).toEqual({ kind: "ok", value: { running: true, version: "1.7.0" } });
      expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
    });

    it("leaves the host running when it cannot be written", async () => {
      const controller = idleHostOwedRefresh();
      blockRestartNote();
      const register = registerAfterConfirm("enabled");

      expect(
        await controller.applyPendingLoginItemRevisionIfIdle("outside-lane"),
      ).toBeNull();

      expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
      expect(register.noteAtBootout()).toBe("no bootout");
      expect(waitForHostReady).not.toHaveBeenCalled();
    });
  });

  it("pre-flights requires-approval, quarantines, and fails without ever bootout-ing the running host", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(true);
    vi.mocked(readHostLoginItemStatus).mockReturnValue("requires-approval");

    const outcome =
      await controller.applyPendingLoginItemRevisionIfIdle("outside-lane");
    expect(outcome).toBeNull();
    expect(registerHostLoginItem).not.toHaveBeenCalled();
    expect(controller.isPendingRevisionRefreshQuarantined()).toBe(true);

    // Quarantined for the rest of the session - a second tick skips even
    // the pre-flight re-read.
    vi.mocked(readHostLoginItemStatus).mockClear();
    expect(
      await controller.applyPendingLoginItemRevisionIfIdle("outside-lane"),
    ).toBeNull();
    expect(readHostLoginItemStatus).not.toHaveBeenCalled();
  });

  // Approval can be revoked between preflight and registration during
  // the bootout and re-registration window.
  it("registerHostLoginItem returning requires-approval post-cycle fails and quarantines the refresh", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(true);
    vi.mocked(registerHostLoginItem).mockResolvedValue("requires-approval");

    const outcome =
      await controller.applyPendingLoginItemRevisionIfIdle("outside-lane");

    expect(outcome).toEqual({
      kind: "failed",
      message: expect.stringContaining("disabled by macOS"),
      errorCode: null,
    });
    expect(controller.isPendingRevisionRefreshQuarantined()).toBe(true);
    expect(waitForHostReady).not.toHaveBeenCalled();
  });

  // Contrasts with the requires-approval post-cycle case above: "parked"
  // is a healthy converge (the host this call already confirmed reachable
  // is untouched, nothing needs restarting) rather than a failure - but the
  // park is not transient, so it still quarantines for the session.
  it("registerHostLoginItem returning parked post-cycle returns null (healthy converge), quarantines the refresh for the session, and a second attempt never re-runs the cycle", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const reachabilityProbe = vi.fn(async () => true);
    const controller = newControllerWithReachability(
      "production",
      reachabilityProbe,
    );
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(true);
    vi.mocked(registerHostLoginItem).mockResolvedValue("parked");

    const outcome =
      await controller.applyPendingLoginItemRevisionIfIdle("outside-lane");

    expect(outcome).toBeNull();
    expect(controller.isPendingRevisionRefreshQuarantined()).toBe(true);
    expect(waitForHostReady).not.toHaveBeenCalled();
    expect(streamBundledTraycerCliJson).not.toHaveBeenCalled();
    expect(registerHostLoginItem).toHaveBeenCalledTimes(1);

    // Quarantined for the rest of the session - a second attempt (e.g. the
    // monitor's next tick) never re-runs the disruptive cycle, including the
    // reachability probe: the quarantine check now runs before
    // `readRunningRuntimeVersion`, so a quarantined tick performs no probe.
    const reachabilityCallsBeforeSecondAttempt =
      reachabilityProbe.mock.calls.length;
    const second =
      await controller.applyPendingLoginItemRevisionIfIdle("outside-lane");
    expect(second).toBeNull();
    expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
    expect(reachabilityProbe.mock.calls.length).toBe(
      reachabilityCallsBeforeSecondAttempt,
    );
  });

  // After bootout, SMAppService can report not-found for the entire
  // session. CLI takeover bypasses SMAppService and BTM to restore service.
  // Quarantine the refresh but keep the marker for the next launch.
  it("registerHostLoginItem returning a non-enabled, non-approval status recovers via the CLI takeover fallback, quarantines, and a second attempt never re-runs the cycle", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(true);
    vi.mocked(registerHostLoginItem).mockResolvedValue("not-registered");
    // The recovered host must publish the runtime the committed install
    // expects - the beforeEach default (1.0.0) would rightly be rejected.
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.7.0",
      pid: 1,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });

    const outcome =
      await controller.applyPendingLoginItemRevisionIfIdle("outside-lane");

    expect(outcome).toEqual({
      kind: "ok",
      value: { running: true, version: "1.7.0" },
    });
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: [
          "host",
          "service",
          "install",
          "--takeover",
          "--lifecycle-origin",
          "desktop",
        ],
      }),
    );
    expect(controller.isPendingRevisionRefreshQuarantined()).toBe(true);
    expect(registerHostLoginItem).toHaveBeenCalledTimes(1);

    // The register cycle's leading step is a bootout - that failed attempt
    // already killed the running host once. A later attempt (e.g. the
    // monitor's next 30s tick) must not run the disruptive cycle again for
    // the same terminal outcome.
    const second =
      await controller.applyPendingLoginItemRevisionIfIdle("outside-lane");
    expect(second).toBeNull();
    expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
  });

  it("defers a typed stamp refusal after a successful login item takeover", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: null,
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(true);
    vi.mocked(registerHostLoginItem).mockResolvedValue("not-registered");
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { runtimeWasNull: true, installGeneration: "takeover-generation" },
    });
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.7.0",
      pid: 1,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("stamp-runtime")) {
        throw Object.assign(
          new TraycerCliError(
            "E_HOST_UPDATE_ATTEMPT_ACTIVE",
            "raw stamp diagnostic",
          ),
          { details: { phase: "waiting-to-activate" } },
        );
      }
      return {};
    });

    expect(
      await controller.applyPendingLoginItemRevisionIfIdle("outside-lane"),
    ).toMatchObject({
      kind: "deferred",
      message: HOST_UPDATE_NOTICES.waitingToActivate,
    });
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.arrayContaining([
          "host",
          "service",
          "install",
          "--takeover",
        ]),
      }),
    );
    expect(runBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.arrayContaining(["host", "stamp-runtime"]),
    );
  });

  it("a failing CLI fallback after refresh offers retry without raw command output", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(true);
    vi.mocked(registerHostLoginItem).mockResolvedValue("not-found");
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValue(
      new Error("takeover exploded"),
    );

    const outcome =
      await controller.applyPendingLoginItemRevisionIfIdle("outside-lane");

    expect(outcome?.kind).toBe("failed");
    if (outcome !== null && outcome.kind === "failed") {
      expect(outcome.message).toBe("Traycer Host couldn't start. Try again.");
    }
    expect(controller.isPendingRevisionRefreshQuarantined()).toBe(true);
  });

  // A host may still come up after the readiness deadline. Quarantining
  // like an approval failure would block a useful retry.
  it("a readiness timeout after a successful register fails WITHOUT quarantining - a later attempt can still retry", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(true);
    vi.mocked(registerHostLoginItem).mockResolvedValue("enabled");
    vi.mocked(waitForHostReady).mockResolvedValueOnce({
      ready: false,
      version: null,
      pid: null,
      startedAt: null,
      reason: "pid metadata never appeared",
    });

    const outcome =
      await controller.applyPendingLoginItemRevisionIfIdle("outside-lane");

    expect(outcome).toEqual({
      kind: "failed",
      message: expect.stringContaining("did not become reachable in time"),
      errorCode: null,
    });
    expect(controller.isPendingRevisionRefreshQuarantined()).toBe(false);

    vi.mocked(waitForHostReady).mockResolvedValueOnce({
      ready: true,
      version: "1.7.0",
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });
    const second =
      await controller.applyPendingLoginItemRevisionIfIdle("outside-lane");
    expect(second?.kind).toBe("ok");
    expect(registerHostLoginItem).toHaveBeenCalledTimes(2);
  });

  // Both desktop lock contention and a host becoming busy while queued
  // on the registration lock are transient. Allow a later retry without
  // quarantining or surfacing an error.
  it("desktop-lock contention returns null (silent, no quarantine); a later attempt succeeds once the lock frees", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newControllerWithLockTiming(
      "production",
      async () => true,
      50,
      10,
    );
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(true);
    vi.mocked(registerHostLoginItem).mockResolvedValue("enabled");
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.7.0",
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });

    const lockPath = cliLockPath("production");
    const held = await acquireDesktopCliLock({
      lockPath,
      reason: "test-held-elsewhere",
      waitMs: 0,
      pollIntervalMs: 25,
    });
    if (held.kind !== "acquired") {
      throw new Error("failed to seed a held lock for this test");
    }

    const outcome =
      await controller.applyPendingLoginItemRevisionIfIdle("outside-lane");
    expect(outcome).toBeNull();
    expect(controller.isPendingRevisionRefreshQuarantined()).toBe(false);
    expect(registerHostLoginItem).not.toHaveBeenCalled();

    await held.handle.release();
    const second =
      await controller.applyPendingLoginItemRevisionIfIdle("outside-lane");
    expect(second?.kind).toBe("ok");
  });
  it("idle + pending revision: runs the locked register cycle and returns ok with the refreshed identity", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(true);
    vi.mocked(registerHostLoginItem).mockResolvedValue("enabled");
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.7.0",
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });

    const outcome =
      await controller.applyPendingLoginItemRevisionIfIdle("outside-lane");
    expect(outcome).toEqual({
      kind: "ok",
      value: { running: true, version: "1.7.0" },
    });
    expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
  });

  // Without a marker, the debt is a service supervisor running from a bundle
  // an auto-update replaced.
  describe("supervisor predating the bundle", () => {
    function arrange(input: {
      bundled: string;
      admittedAs: "service" | "foreground";
      cliVersion: string;
      substrate: "smappservice" | "raw-fallback";
    }): HostController {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      writePidMetadata("production", { version: "1.7.0", pid: process.pid });
      vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(false);
      vi.mocked(registerHostLoginItem).mockResolvedValue("enabled");
      vi.mocked(waitForHostReady).mockResolvedValue({
        ready: true,
        version: "1.7.0",
        pid: process.pid,
        startedAt: "2026-01-01T00:00:00.000Z",
        reason: "ready",
      });
      vi.mocked(readBundledCliVersion).mockResolvedValue(input.bundled);
      readSupervisorRunMock.mockResolvedValue({
        state: "enforcing",
        supervisorPid: process.pid,
        admittedAs: input.admittedAs,
        cliVersion: input.cliVersion,
      });
      const layout = getHostFsLayout("production");
      mkdirSync(layout.rootDir, { recursive: true });
      writeFileSync(
        layout.substrateFile,
        JSON.stringify({
          v: 1,
          active: input.substrate,
          since: "2026-01-01T00:00:00.000Z",
          reason: "stale-bundle-test",
          attestation: null,
        }),
      );
      return controller;
    }

    const stale = {
      bundled: "2.0.0",
      admittedAs: "service",
      cliVersion: "1.0.0",
      substrate: "smappservice",
    } as const;

    afterEach(() => {
      vi.mocked(readBundledCliVersion).mockResolvedValue("0.0.0-local");
    });

    it.each([false, true])(
      "keeps a reachable fallback when launchd cannot confirm the enabled agent (pending marker %s)",
      async (pending) => {
        const controller = arrange(stale);
        vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(
          pending,
        );
        vi.mocked(probeHostLoginItemRefresh).mockResolvedValueOnce(
          "not-refreshable",
        );
        const bootout = vi.fn();
        vi.mocked(registerHostLoginItem).mockImplementationOnce(
          async (_revalidate, confirmTarget) => {
            if (confirmTarget !== null && !(await confirmTarget())) {
              return "deferred-busy";
            }
            bootout();
            return "enabled-without-job";
          },
        );

        await controller.applyPendingLoginItemRevisionIfIdle("outside-lane");
        expect(bootout).not.toHaveBeenCalled();
        expect(controller.isPendingRevisionRefreshQuarantined()).toBe(true);
        expect(streamBundledTraycerCliJson).not.toHaveBeenCalled();
        expect(waitForHostReady).not.toHaveBeenCalled();
        await controller.applyPendingLoginItemRevisionIfIdle("within-lane-job");
        expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
      },
    );

    it.each(["fallback-disabled", "fallback-unknown"] as const)(
      "keeps the running host and reports once when the refresh is refused as %s",
      async (reason) => {
        const capture = vi.fn();
        markSentryEnabled(capture);
        const controller = arrange(stale);
        vi.mocked(probeHostLoginItemRefresh).mockResolvedValueOnce(reason);
        const bootout = vi.fn();
        vi.mocked(registerHostLoginItem).mockImplementationOnce(
          async (_revalidate, confirmTarget) => {
            if (confirmTarget !== null && !(await confirmTarget())) {
              return "deferred-busy";
            }
            bootout();
            return "enabled-without-job";
          },
        );

        expect(
          await controller.applyPendingLoginItemRevisionIfIdle("outside-lane"),
        ).toBeNull();
        await controller.applyPendingLoginItemRevisionIfIdle("outside-lane");

        expect(bootout).not.toHaveBeenCalled();
        expect(streamBundledTraycerCliJson).not.toHaveBeenCalled();
        expect(controller.isPendingRevisionRefreshQuarantined()).toBe(true);
        expect(capture.mock.calls).toEqual([
          [
            "Host login item refresh skipped without a fallback",
            { level: "info", tags: { "host.refresh_skip_reason": reason } },
          ],
        ]);
      },
    );

    it("an idle smappservice supervisor from an older bundle runs the refresh cycle", async () => {
      const controller = arrange(stale);
      expect(
        await controller.applyPendingLoginItemRevisionIfIdle("outside-lane"),
      ).toEqual({
        kind: "ok",
        value: { running: true, version: "1.7.0" },
      });
      expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
    });

    it("a supervisor already on the bundled CLI version owes nothing", async () => {
      const controller = arrange({ ...stale, cliVersion: "2.0.0" });
      expect(
        await controller.applyPendingLoginItemRevisionIfIdle("outside-lane"),
      ).toBeNull();
      expect(registerHostLoginItem).not.toHaveBeenCalled();
    });

    it("a foreground-admitted supervisor is left alone", async () => {
      const controller = arrange({ ...stale, admittedAs: "foreground" });
      expect(
        await controller.applyPendingLoginItemRevisionIfIdle("outside-lane"),
      ).toBeNull();
      expect(registerHostLoginItem).not.toHaveBeenCalled();
    });

    it("a raw-fallback substrate is left alone", async () => {
      const controller = arrange({ ...stale, substrate: "raw-fallback" });
      expect(
        await controller.applyPendingLoginItemRevisionIfIdle("outside-lane"),
      ).toBeNull();
      expect(registerHostLoginItem).not.toHaveBeenCalled();
    });

    it("a bundle without version metadata owes nothing", async () => {
      const controller = arrange({ ...stale, bundled: "0.0.0-local" });
      expect(
        await controller.applyPendingLoginItemRevisionIfIdle("outside-lane"),
      ).toBeNull();
      expect(registerHostLoginItem).not.toHaveBeenCalled();
    });

    it("skips the cycle when the supervisor was restarted from this bundle before the lock was held", async () => {
      const controller = arrange(stale);
      readSupervisorRunMock
        .mockResolvedValueOnce({
          state: "enforcing",
          supervisorPid: process.pid,
          admittedAs: "service",
          cliVersion: "1.0.0",
        })
        .mockResolvedValue({
          state: "enforcing",
          supervisorPid: process.pid,
          admittedAs: "service",
          cliVersion: "2.0.0",
        });
      expect(
        await controller.applyPendingLoginItemRevisionIfIdle("outside-lane"),
      ).toBeNull();
      expect(registerHostLoginItem).not.toHaveBeenCalled();
    });
  });

  it("removed-by-user mid-refresh short-circuits to an ok/not-running result without quarantining", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(true);
    vi.mocked(registerHostLoginItem).mockResolvedValue("removed-by-user");

    const outcome =
      await controller.applyPendingLoginItemRevisionIfIdle("outside-lane");
    expect(outcome).toEqual({
      kind: "ok",
      value: { running: false, version: null },
    });
    expect(controller.isPendingRevisionRefreshQuarantined()).toBe(false);
  });

  // Fixup A4: a terminal bytes-only install (B) landing on disk WHILE this
  // cycle is mid-`registerHostLoginItem` must not have its generation
  // captured and stamped with A's (this cycle's) identity - the record read
  // + generation computation must be pinned to A, captured before the
  // disruptive cycle starts, never re-read from disk after it settles.
  it("stamps the generation captured before the cycle started, not a superseding record that lands mid-cycle", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    writeInstallRecord("production", {
      installId: "install-A",
      version: "1.7.0",
      runtimeVersion: null,
      installedAt: "2026-01-01T00:00:00.000Z",
      archiveSha256: "a".repeat(64),
    });
    const expectedGenerationA = encodeInstallGeneration({
      installId: "install-A",
      installedAt: "2026-01-01T00:00:00.000Z",
      archiveSha256: "a".repeat(64),
      version: "1.7.0",
    });
    vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(true);
    // Simulate a terminal bytes-only install (B) completing WHILE this
    // cycle is mid-registerHostLoginItem (called from inside the desktop
    // lock) - the on-disk install record changes out from under this cycle
    // before it returns.
    vi.mocked(registerHostLoginItem).mockImplementation(async () => {
      writeInstallRecord("production", {
        installId: "install-B",
        version: "1.8.0",
        runtimeVersion: null,
        installedAt: "2026-02-01T00:00:00.000Z",
        archiveSha256: "b".repeat(64),
      });
      return "enabled";
    });
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.7.0",
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });
    const stampCalls: (readonly string[])[] = [];
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("stamp-runtime")) {
        stampCalls.push(args);
        return { outcome: "stamped" };
      }
      return {};
    });

    const outcome =
      await controller.applyPendingLoginItemRevisionIfIdle("outside-lane");
    expect(outcome?.kind).toBe("ok");

    expect(stampCalls).toHaveLength(1);
    const generationIndex = stampCalls[0]?.indexOf(
      "--expected-install-generation",
    );
    expect(generationIndex).toBeGreaterThanOrEqual(0);
    expect(stampCalls[0]?.[(generationIndex as number) + 1]).toBe(
      expectedGenerationA,
    );
  });

  it("awaitMutationLaneIdle waits for a standalone (non-FIFO) revision-refresh cycle", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(true);
    const registerGate = deferred<"enabled">();
    let registerCalled = false;
    vi.mocked(registerHostLoginItem).mockImplementation(async () => {
      registerCalled = true;
      return registerGate.promise;
    });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: {
        action: "noop",
        running: true,
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      },
    });

    const refreshPromise =
      controller.applyPendingLoginItemRevisionIfIdle("outside-lane");
    // Real fs reads precede the disruptive step (readRunningRuntimeVersion,
    // probeHostBusyVerdict, the lock acquisition, readRunningHostIdentity,
    // readDesktopHostInstallRecord) - poll rather than a fixed microtask
    // flush so this doesn't race those.
    await vi.waitFor(() => {
      if (!registerCalled) throw new Error("register not reached yet");
    });

    // Mid-cycle, never having gone through `enqueueMutation` - the drain
    // must still see it as busy rather than idle.
    expect(await controller.awaitMutationLaneIdle(20)).toBe(false);

    registerGate.resolve("enabled");
    await refreshPromise;

    expect(await controller.awaitMutationLaneIdle(20)).toBe(true);
  });

  it("quit drain sees the pending-revision intent during its reachability precheck", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const reachabilityGate = deferred<boolean>();
    const controller = newControllerWithReachability(
      "production",
      async () => reachabilityGate.promise,
    );
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });

    const refresh =
      controller.applyPendingLoginItemRevisionIfIdle("outside-lane");
    await flushMicrotasks();

    expect(await controller.awaitMutationLaneIdle(20)).toBe(false);

    reachabilityGate.resolve(false);
    await refresh;
    expect(await controller.awaitMutationLaneIdle(20)).toBe(true);
  });

  // Concurrent refreshes share the disruptive cycle to avoid booting out
  // and registering the same service twice.
  it("two concurrent callers coalesce onto a single disruptive cycle - registerHostLoginItem runs once, both resolve", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(true);
    vi.mocked(registerHostLoginItem).mockResolvedValue("enabled");
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.7.0",
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });

    const [first, second] = await Promise.all([
      controller.applyPendingLoginItemRevisionIfIdle("outside-lane"),
      controller.applyPendingLoginItemRevisionIfIdle("outside-lane"),
    ]);

    expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
    const expected = {
      kind: "ok",
      value: { running: true, version: "1.7.0" },
    };
    expect(first).toEqual(expected);
    expect(second).toEqual(expected);

    // The slot clears once settled - a later, independent call can still
    // run its own cycle rather than being stuck joined forever.
    vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(true);
    const third =
      await controller.applyPendingLoginItemRevisionIfIdle("outside-lane");
    expect(third).toEqual(expected);
    expect(registerHostLoginItem).toHaveBeenCalledTimes(2);
  });

  it("V3: the monitor caller and convergeReady's reentrant packaged-mac caller share the same failed revision cycle", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newControllerWithReachability(
      "production",
      async () => true,
    );
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(true);
    const registerGate = deferred<"requires-approval">();
    let registerCalled = false;
    vi.mocked(registerHostLoginItem).mockImplementation(async () => {
      registerCalled = true;
      return registerGate.promise;
    });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: {
        action: "noop",
        running: true,
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      },
    });

    // This is the production pair: the monitor's public standalone caller
    // starts the cycle, then convergeReadyPackagedMac reaches its reentrant
    // public caller while that cycle is still in flight.
    const refresh = vi.spyOn(controller, "applyPendingLoginItemRevisionIfIdle");
    const monitorTick =
      controller.applyPendingLoginItemRevisionIfIdle("outside-lane");
    await vi.waitFor(() => {
      if (!registerCalled) throw new Error("revision cycle did not start");
    });
    const convergence = controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );
    await vi.waitFor(() => {
      // A reachability probe is only an earlier asynchronous prerequisite.
      // Wait for the real production join edge: the reentrant caller has
      // invoked the public coalescing method, which synchronously observes
      // the in-flight slot before its first await. Releasing the register
      // gate earlier could turn this into two serial cycles instead.
      expect(refresh).toHaveBeenCalledTimes(2);
    });

    registerGate.resolve("requires-approval");
    const [monitorOutcome, convergenceOutcome] = await Promise.all([
      monitorTick,
      convergence,
    ]);

    expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
    expect(monitorOutcome).toEqual({
      kind: "failed",
      message: expect.stringContaining("disabled by macOS"),
      errorCode: null,
    });
    expect(convergenceOutcome).toEqual({
      kind: "failed",
      message: expect.stringContaining("disabled by macOS"),
      errorCode: null,
    });
  });

  // Mock the marker separately from the install record so the post-lock
  // reread can see a revision resolved since preflight.
  it("skips the bootout and returns null when the pending-revision marker resolves before lock acquisition", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    let hasPendingCallCount = 0;
    vi.mocked(hasUnappliedPendingLoginItemRevision).mockImplementation(
      async () => {
        hasPendingCallCount += 1;
        // First call: the pre-lock check (still pending). Second call: the
        // defense-in-depth reread inside the locked closure (resolved).
        return hasPendingCallCount === 1;
      },
    );

    const outcome =
      await controller.applyPendingLoginItemRevisionIfIdle("outside-lane");

    expect(outcome).toBeNull();
    expect(registerHostLoginItem).not.toHaveBeenCalled();
    expect(hasPendingCallCount).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// An interrupted uninstall can leave bytes behind after setting the
// removed-by-user sentinel. Restart must not resurrect them.
// On the plain Force path, notifyRespawning clears the renderer snapshot
// before the CLI can refuse the lock. Reload on refusal because no PID
// change may arrive to restore the snapshot.
// ---------------------------------------------------------------------------
describe("respawn (fixup B14)", () => {
  it("defers rather than restarting when the host was removed by the user", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    await markHostRemovedByUser();

    const outcome = await controller.respawn({ kind: "background" }, "force");

    expect(outcome).toEqual({
      kind: "deferred",
      message: "Host was removed by the user.",
    });
    expect(streamBundledTraycerCliJson).not.toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.arrayContaining(["restart"]),
      }),
    );
  });

  it("heals the renderer snapshot when a CLI-owned restart never actually ran (lock busy)", async () => {
    const lifecycle = fakeHostLifecycle();
    const controller = new HostController({
      environment: "production",
      hostLifecycle: lifecycle,
      reachabilityProbe: async () => true,
      desktopLockWaitMs: DESKTOP_LOCK_WAIT_MS,
      desktopLockPollIntervalMs: DESKTOP_LOCK_POLL_INTERVAL_MS,
      supervisorRun: SUPERVISOR_RUN_PORT,
    });
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new TraycerCliError("E_CLI_LOCK_BUSY", "cli lock busy"),
    );

    const outcome = await controller.respawn({ kind: "background" }, "force");

    expect(outcome.kind).toBe("deferred");
    expect(lifecycle.reloadSnapshotFromDisk).toHaveBeenCalled();
    expect(lifecycle.notifyRespawningCalls).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Construct the controller directly on each platform to retain the fake
// lifecycle and observe watcher installation and snapshot reloads.
// newControllerWithLockTiming hides that reference.
// ---------------------------------------------------------------------------
describe("hostLifecycle wiring on success (fixup C2)", () => {
  it("convergeReady (CLI-owned) reinstalls the watcher and reloads the snapshot", async () => {
    const lifecycle = fakeHostLifecycle();
    const controller = new HostController({
      environment: "production",
      hostLifecycle: lifecycle,
      reachabilityProbe: async () => true,
      desktopLockWaitMs: DESKTOP_LOCK_WAIT_MS,
      desktopLockPollIntervalMs: DESKTOP_LOCK_POLL_INTERVAL_MS,
      supervisorRun: SUPERVISOR_RUN_PORT,
    });
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { action: "noop", version: "1.7.0", runtimeVersion: "1.7.0" },
    });

    const outcome = await controller.convergeReady(
      false,
      {
        kind: "background",
      },
      "keep-installed",
    );

    expect(outcome.kind).toBe("ok");
    expect(lifecycle.ensureWatcherInstalled).toHaveBeenCalled();
    expect(lifecycle.reloadSnapshotFromDisk).toHaveBeenCalled();
  });

  it("the packaged-macOS locked activation cycle reinstalls the watcher and reloads the snapshot", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const lifecycle = fakeHostLifecycle();
    const controller = new HostController({
      environment: "production",
      hostLifecycle: lifecycle,
      reachabilityProbe: async () => true,
      desktopLockWaitMs: DESKTOP_LOCK_WAIT_MS,
      desktopLockPollIntervalMs: DESKTOP_LOCK_POLL_INTERVAL_MS,
      supervisorRun: SUPERVISOR_RUN_PORT,
    });
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { version: "1.8.0", installGeneration: null },
    });
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.7.0",
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });

    const outcome = await controller.installVersion("1.8.0", false);

    expect(outcome.kind).toBe("ok");
    expect(lifecycle.ensureWatcherInstalled).toHaveBeenCalled();
    expect(lifecycle.reloadSnapshotFromDisk).toHaveBeenCalled();
  });

  it("Class B: a null post-cycle reload prevents the packaged-mac activation cycle from reporting activated", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const lifecycle = fakeHostLifecycle();
    vi.mocked(lifecycle.reloadSnapshotFromDisk).mockResolvedValue(null);
    const controller = new HostController({
      environment: "production",
      hostLifecycle: lifecycle,
      reachabilityProbe: async () => true,
      desktopLockWaitMs: DESKTOP_LOCK_WAIT_MS,
      desktopLockPollIntervalMs: DESKTOP_LOCK_POLL_INTERVAL_MS,
      supervisorRun: SUPERVISOR_RUN_PORT,
    });
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { version: "1.8.0", installGeneration: null },
    });
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.7.0",
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });

    await expect(
      controller.installVersion("1.8.0", false),
    ).resolves.toMatchObject({
      kind: "failed",
      message: expect.stringContaining("became unavailable"),
    });
  });

  it("lifecycleAdmissionBlock is login-item-refresh only after prechecks pass, then null once the cycle settles", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(true);
    const registerGate = deferred<"enabled">();
    let registerCalled = false;
    vi.mocked(registerHostLoginItem).mockImplementation(async () => {
      registerCalled = true;
      return registerGate.promise;
    });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: {
        action: "noop",
        running: true,
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      },
    });

    const refreshPromise =
      controller.applyPendingLoginItemRevisionIfIdle("outside-lane");
    await vi.waitFor(() => {
      if (!registerCalled) throw new Error("register not reached yet");
    });
    expect(controller.lifecycleAdmissionBlock).toEqual({
      kind: "login-item-refresh",
    } satisfies LifecycleAdmissionBlock);

    registerGate.resolve("enabled");
    await refreshPromise;
    expect(controller.lifecycleAdmissionBlock).toBeNull();
  });

  it("lifecycleAdmissionBlock stays null while uncoalesced prechecks are pending", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const reachabilityGate = deferred<boolean>();
    const controller = newControllerWithReachability(
      "production",
      async () => reachabilityGate.promise,
    );
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(true);

    const refresh =
      controller.applyPendingLoginItemRevisionIfIdle("outside-lane");
    await flushMicrotasks();
    expect(controller.lifecycleAdmissionBlock).toBeNull();

    reachabilityGate.resolve(false);
    await refresh;
    expect(controller.lifecycleAdmissionBlock).toBeNull();
  });

  it("a tick that bails on no marker never raises lifecycleAdmissionBlock", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(false);
    expect(controller.lifecycleAdmissionBlock).toBeNull();
    expect(
      await controller.applyPendingLoginItemRevisionIfIdle("outside-lane"),
    ).toBeNull();
    expect(controller.lifecycleAdmissionBlock).toBeNull();
    expect(registerHostLoginItem).not.toHaveBeenCalled();
  });

  it("an outside-lane tick defers when the mutation lane owns an intent, without raising login-item-refresh", async () => {
    // Discriminator: without reverse admission the monitor would commit a
    // bootout behind an already-accepted install. The check and the
    // commitment flag share one synchronous stretch, so the block stays
    // `{kind:"mutation"}` rather than flipping to login-item-refresh.
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(true);
    const installGate = deferred<{ data: unknown }>();
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("install")) return installGate.promise;
      return { data: {} };
    });

    const installPromise = controller.installVersion("1.8.0", false);
    await vi.waitFor(() => {
      const block = controller.lifecycleAdmissionBlock;
      if (block === null || block.kind !== "mutation") {
        throw new Error("expected the mutation lane to be occupied");
      }
    });

    const outcome =
      await controller.applyPendingLoginItemRevisionIfIdle("outside-lane");
    expect(outcome).toBeNull();
    expect(registerHostLoginItem).not.toHaveBeenCalled();
    expect(controller.lifecycleAdmissionBlock).toMatchObject({
      kind: "mutation",
    });

    installGate.resolve({
      data: { version: "1.8.0", installGeneration: null },
    });
    await installPromise;
  });

  it("a within-lane-job caller still runs the cycle while the mutation lane is occupied", async () => {
    // convergeReady reaches the cycle from inside its own lane job; a
    // blanket lane check would refuse the caller of the job itself.
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(true);
    vi.mocked(registerHostLoginItem).mockResolvedValue("enabled");
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.7.0",
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });
    const installGate = deferred<{ data: unknown }>();
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("install")) return installGate.promise;
      return { data: {} };
    });

    const installPromise = controller.installVersion("1.8.0", false);
    await vi.waitFor(() => {
      const block = controller.lifecycleAdmissionBlock;
      if (block === null || block.kind !== "mutation") {
        throw new Error("expected the mutation lane to be occupied");
      }
    });

    const outcome =
      await controller.applyPendingLoginItemRevisionIfIdle("within-lane-job");
    expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({
      kind: "ok",
      value: { running: true, version: "1.7.0" },
    });

    installGate.resolve({
      data: { version: "1.8.0", installGeneration: null },
    });
    await installPromise;
  });

  it("convergeReady's noop path still applies a pending revision via within-lane-job", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(true);
    vi.mocked(registerHostLoginItem).mockResolvedValue("enabled");
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: {
        action: "noop",
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      },
    });
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.7.0",
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });

    const outcome = await controller.convergeReady(
      false,
      {
        kind: "background",
      },
      "keep-installed",
    );
    expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({
      kind: "ok",
      value: { running: true, version: "1.7.0" },
    });
  });

  async function occupyInstallAndParkOutsideRevision(input: {
    readonly joiner: "outside-lane" | "within-lane-job";
  }) {
    // Probe starts resolved so install can occupy the lane; flipped to a
    // pending promise before the outside tick so that tick parks in
    // `readRunningRuntimeVersion` (the first uncoalesced await) with the
    // D1 slot already populated.
    const probeResult: { current: Promise<boolean> } = {
      current: Promise.resolve(true),
    };
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newControllerWithReachability(
      "production",
      async () => probeResult.current,
    );
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(true);
    vi.mocked(registerHostLoginItem).mockResolvedValue("enabled");
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.7.0",
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });
    const installGate = deferred<{ data: unknown }>();
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("install")) return installGate.promise;
      return { data: {} };
    });

    const installPromise = controller.installVersion("1.8.0", false);
    await vi.waitFor(() => {
      const block = controller.lifecycleAdmissionBlock;
      if (block === null || block.kind !== "mutation") {
        throw new Error("expected the mutation lane to be occupied");
      }
    });

    const reachabilityGate = deferred<boolean>();
    probeResult.current = reachabilityGate.promise;
    const outside =
      controller.applyPendingLoginItemRevisionIfIdle("outside-lane");
    await flushMicrotasks();
    expect(registerHostLoginItem).not.toHaveBeenCalled();

    const joined = controller.applyPendingLoginItemRevisionIfIdle(input.joiner);
    reachabilityGate.resolve(true);
    return {
      outside,
      joined,
      installPromise,
      installGate,
      registerCalls: () => vi.mocked(registerHostLoginItem).mock.calls.length,
    };
  }

  it("a within-lane joiner upgrades an in-flight outside tick still in prechecks so the cycle runs", async () => {
    // The joining caller occupies the mutation lane. Keeping the outside
    // policy would refuse the cycle because of its own joiner.
    const parked = await occupyInstallAndParkOutsideRevision({
      joiner: "within-lane-job",
    });
    const expected = {
      kind: "ok" as const,
      value: { running: true, version: "1.7.0" },
    };
    expect(await parked.joined).toEqual(expected);
    expect(await parked.outside).toEqual(expected);
    expect(parked.registerCalls()).toBe(1);

    parked.installGate.resolve({
      data: { version: "1.8.0", installGeneration: null },
    });
    await parked.installPromise;
  });

  it("an outside-lane joiner of a parked outside tick still defers while the mutation lane is occupied", async () => {
    // Pin against applying the upgrade unconditionally: an outside joiner
    // must not widen what the cycle may do. Same interleaving as the
    // within-lane upgrade pin; only the joiner's owner policy changes.
    const parked = await occupyInstallAndParkOutsideRevision({
      joiner: "outside-lane",
    });
    expect(await parked.joined).toBeNull();
    expect(await parked.outside).toBeNull();
    expect(parked.registerCalls()).toBe(0);

    parked.installGate.resolve({
      data: { version: "1.8.0", installGeneration: null },
    });
    await parked.installPromise;
  });
});

describe("Class B no-op liveness", () => {
  it("does not report an empty apply queue as running when no host endpoint is reachable", async () => {
    const controller = newControllerWithReachability(
      "production",
      async () => false,
    );
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.7.0", ["1.7.0"]),
    );

    await expect(
      controller.applyStaged("manual", false),
    ).resolves.toMatchObject({
      kind: "installed-not-converged",
    });
  });

  it("does not trust a CLI no-op apply to imply activation without a live endpoint", async () => {
    const controller = newControllerWithReachability(
      "production",
      async () => false,
    );
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { outcome: "no-op", installedVersion: "1.7.0" },
    });

    await expect(
      controller.applyStaged("manual", false),
    ).resolves.toMatchObject({
      kind: "installed-not-converged",
    });
  });

  it("does not trust a packaged-mac no-op apply to imply activation without a live endpoint", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newControllerWithReachability(
      "production",
      async () => false,
    );
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { outcome: "no-op", installedVersion: "1.7.0" },
    });

    await expect(
      controller.applyStaged("manual", false),
    ).resolves.toMatchObject({
      kind: "installed-not-converged",
    });
  });

  // Final hold model: `host apply --respect-hold`'s no-op
  // outcome (nothing to apply, or the CLI kept a held-and-viable install) is
  // what `applyStaged("launch", ...)` reaches - the CLI-owned route, under
  // the same "trust nothing without a live endpoint" rule as the `manual`
  // no-op tests above.
  it("--respect-hold no-op with a live endpoint reports ok/applied:false, never a real apply", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.2.0",
      runtimeVersion: "1.2.0",
    });
    writePidMetadata("production", { version: "1.2.0", pid: process.pid });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { outcome: "no-op", installedVersion: "1.2.0" },
    });

    await expect(controller.applyStaged("launch", false)).resolves.toEqual({
      kind: "ok",
      value: {
        appliedVersion: "1.2.0",
        runningActivated: true,
        applied: false,
      },
    });
  });

  it("--respect-hold no-op without a live endpoint reports installed-not-converged, naming the install left unchanged", async () => {
    const controller = newControllerWithReachability(
      "production",
      async () => false,
    );
    writeInstallRecord("production", {
      version: "1.2.0",
      runtimeVersion: "1.2.0",
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { outcome: "no-op", installedVersion: "1.2.0" },
    });

    await expect(
      controller.applyStaged("launch", false),
    ).resolves.toMatchObject({
      kind: "installed-not-converged",
      message: expect.stringContaining("The installed host was left unchanged"),
    });
  });

  it("--respect-hold no-op on packaged macOS with a live endpoint also reports ok/applied:false", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.2.0",
      runtimeVersion: "1.2.0",
    });
    writePidMetadata("production", { version: "1.2.0", pid: process.pid });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { outcome: "no-op", installedVersion: "1.2.0" },
    });

    await expect(controller.applyStaged("launch", false)).resolves.toEqual({
      kind: "ok",
      value: {
        appliedVersion: "1.2.0",
        runningActivated: true,
        applied: false,
      },
    });
  });
});

// completeServiceStart owns the post-start publication reload. Check each
// public entry point because a second reload there could ignore a null
// result and report success.
describe("Class B CLI-owned caller publication", () => {
  function configureRestartAndStamp(): void {
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: {
        installGeneration: "restart-command-generation",
        runtimeVersion: null,
        runtimeWasNull: true,
      },
    });
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("available")) {
        return availableSnapshotFixture("1.7.0", ["1.7.0"]);
      }
      return { outcome: "stamped" };
    });
  }

  it("activateInstalledCliOwned performs only completeServiceStart's publication reload", async () => {
    const lifecycle = fakeHostLifecycle();
    const controller = newControllerWithLifecycle(
      lifecycle,
      async () => true,
      undefined,
    );
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: null,
    });
    configureRestartAndStamp();

    await expect(
      controller.activateInstalled(false, true),
    ).resolves.toMatchObject({
      kind: "ok",
      value: { activated: true },
    });
    expect(lifecycle.reloadSnapshotFromDisk).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// `routeForceRestartContinuation()`, reached only through `respawn()` -
// never by calling the private method directly. Returning `null` means "fall
// through to today's byte-identical `host restart --force`"; only a
// completed continuation or a live-executor busy refusal diverge from that.
//
// Mocking boundary for this block specifically: `../update-executor-cohort`
// is forced eligible only where noted (default: real shipped shadow-disabled,
// exactly the production posture). Attempt records are written directly to
// `updateAttemptRecordPath` rather than driven through the transition core -
// `update-executor.test.ts` already exhaustively covers `decideAttemptClaim`
// itself; this suite is testing the ROUTING layer above it.
// ---------------------------------------------------------------------------
describe("F3: routeForceRestartContinuation via respawn", () => {
  const RESTART_FORCE_ARGV = [
    "host",
    "restart",
    "--force",
    "--defer-if-parked",
    "--lifecycle-origin",
    "desktop",
  ];

  function attemptRecordFields(overrides: {
    readonly phase: HostUpdateAttemptPhase;
    readonly execution: HostUpdateAttemptExecution;
    readonly continuation: "resume-apply" | "activate" | null;
    readonly attemptId?: string;
    readonly generation?: number;
    readonly sequence?: number;
    readonly targetVersion?: string;
  }): Record<string, unknown> {
    return {
      schemaVersion: 2,
      attemptId: overrides.attemptId ?? "f3-attempt-1",
      generation: overrides.generation ?? 1,
      sequence: overrides.sequence ?? 1,
      trigger: "manual",
      targetVersion: overrides.targetVersion ?? "2.0.0",
      phase: overrides.phase,
      execution: overrides.execution,
      continuation: overrides.continuation,
      progress: null,
      startedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      completedAt: null,
      error: null,
    };
  }

  function writeAttemptRecord(fields: Record<string, unknown>): void {
    const layout = getHostFsLayout("production");
    mkdirSync(layout.rootDir, { recursive: true });
    writeFileSync(
      updateAttemptRecordPath(layout.rootDir),
      JSON.stringify(fields),
    );
  }

  // `readHostServiceOwner` is REAL (not mocked) - it projects from
  // `substrate.json`/`transition.json` on disk. `{v:1, active:"smappservice"}`
  // is the shape `substrate-backfill-contender.test.ts` already relies on.
  function writeOwnedSmAppServiceSubstrate(): void {
    const layout = getHostFsLayout("production");
    mkdirSync(layout.rootDir, { recursive: true });
    writeFileSync(
      layout.substrateFile,
      JSON.stringify({
        v: 1,
        active: "smappservice",
        since: "2026-01-01T00:00:00.000Z",
        reason: "f3-test",
        attestation: null,
      }),
    );
  }

  // Direct JSON writes suffice for the fall-through cases below (they never
  // reach the commit pipeline), but a record the continuation arm must
  // legally RESUME needs to go through the real claim/commit path -
  // mirrors `update-executor.test.ts`'s `seedParkedAttempt` exactly, against
  // this suite's own real temp layout instead of a bespoke one.
  async function seedParkedActivationAttempt(
    targetVersion: string,
  ): Promise<void> {
    const layout = getHostFsLayout("production");
    const outer = await withUpdateContender(
      {
        hostHomeDir: layout.rootDir,
        reason: "f3-test-seed-parked-attempt",
        waitMs: 0,
        pollIntervalMs: 10,
        admission: "attempt-executor",
      },
      async (capability) => {
        const created = await commitAttemptMutationWithCapability(
          capability,
          layout.rootDir,
          {
            kind: "create",
            request: {
              targetVersion,
              trigger: "manual",
              action: "start",
              expected: null,
              newAttemptId: "f3-attempt-1",
              initialPhase: "applying",
              initialContinuation: null,
              claim: null,
              nowIso: "2025-12-31T00:00:00.000Z",
            },
          },
        );
        if (created.kind !== "committed") {
          throw new Error(`seed create failed: ${JSON.stringify(created)}`);
        }
        const parked = await commitAttemptMutationWithCapability(
          capability,
          layout.rootDir,
          {
            kind: "advance",
            held: created.identity,
            advance: {
              phase: "waiting-to-activate",
              continuation: "activate",
              progress: null,
              error: null,
              claimRefresh: null,
              verification: null,
              nowIso: "2025-12-31T00:01:00.000Z",
            },
          },
        );
        if (parked.kind !== "committed") {
          throw new Error(`seed park failed: ${JSON.stringify(parked)}`);
        }
      },
    );
    if (outer.kind !== "ran") {
      throw new Error(`seed segment failed: ${outer.kind}`);
    }
  }

  /** The phase on disk right now, or the read's failure kind. */
  async function currentAttemptPhase(): Promise<string> {
    const read = await readUpdateAttemptRecord(
      getHostFsLayout("production").rootDir,
    );
    return read.kind === "valid" ? read.value.phase : read.kind;
  }

  /**
   * Direct advance from waiting-to-activate to preparing is illegal.
   * Submit the executor's identity-bound resume to the core so it enforces
   * the phase graph. Verify preparing/activate before using the fixture.
   */
  async function seedPreparingActivateViaResume(
    targetVersion: string,
  ): Promise<void> {
    const layout = getHostFsLayout("production");
    const outer = await withUpdateContender(
      {
        hostHomeDir: layout.rootDir,
        reason: "f2-seed-preparing-activate",
        waitMs: 0,
        pollIntervalMs: 10,
        admission: "attempt-executor",
      },
      async (capability) => {
        const created = await commitAttemptMutationWithCapability(
          capability,
          layout.rootDir,
          {
            kind: "create",
            request: {
              targetVersion,
              trigger: "manual",
              action: "start",
              expected: null,
              newAttemptId: "f2-attempt-1",
              initialPhase: "applying",
              initialContinuation: null,
              claim: null,
              nowIso: "2025-12-31T00:00:00.000Z",
            },
          },
        );
        if (created.kind !== "committed") {
          throw new Error(`seed create failed: ${JSON.stringify(created)}`);
        }
        const parked = await commitAttemptMutationWithCapability(
          capability,
          layout.rootDir,
          {
            kind: "advance",
            held: created.identity,
            advance: {
              phase: "waiting-to-activate",
              continuation: "activate",
              progress: null,
              error: null,
              claimRefresh: null,
              verification: null,
              nowIso: "2025-12-31T00:01:00.000Z",
            },
          },
        );
        if (parked.kind !== "committed") {
          throw new Error(`seed park failed: ${JSON.stringify(parked)}`);
        }
        // The genuine claim. `expected` binds it to the parked identity, which
        // is what makes `decideAttemptClaim` resolve `resume` rather than
        // `create` - the same resolution the real activation segment gets.
        const resumed = await commitAttemptMutationWithCapability(
          capability,
          layout.rootDir,
          {
            kind: "resume",
            request: {
              targetVersion,
              trigger: "manual",
              action: "activate",
              expected: parked.identity,
              // Only consulted if the decision were `create`; an
              // identity-bound request cannot reach that arm.
              newAttemptId: "f2-attempt-unused",
              initialPhase: "applying",
              initialContinuation: null,
              claim: null,
              nowIso: "2025-12-31T00:02:00.000Z",
            },
          },
        );
        if (resumed.kind !== "committed") {
          throw new Error(`seed resume failed: ${JSON.stringify(resumed)}`);
        }
      },
    );
    if (outer.kind !== "ran") {
      throw new Error(`seed segment failed: ${outer.kind}`);
    }
    const seeded = await readUpdateAttemptRecord(layout.rootDir);
    if (
      seeded.kind !== "valid" ||
      seeded.value.phase !== "preparing" ||
      seeded.value.continuation !== "activate"
    ) {
      throw new Error(
        `seed did not land on preparing/activate: ${JSON.stringify(seeded)}`,
      );
    }
  }

  /**
   * Do what the real CLI recovery claimant does to an orphaned
   * `preparing/activate`: re-park it at `waiting-to-activate` and report the
   * identity it parked.
   *
   * The re-park is the already-legal `reparkedActivation` edge, so this drives
   * the same transition production takes rather than writing a record shape.
   */
  async function reparkPreparingActivateAsRecoveryWould(): Promise<HostUpdateAttemptIdentity> {
    const layout = getHostFsLayout("production");
    let parked: HostUpdateAttemptIdentity | null = null;
    const outer = await withUpdateContender(
      {
        hostHomeDir: layout.rootDir,
        reason: "f2-test-recovery-claimant",
        waitMs: 0,
        pollIntervalMs: 10,
        admission: "attempt-executor",
      },
      async (capability) => {
        const current = await readUpdateAttemptRecord(layout.rootDir);
        if (current.kind !== "valid") {
          throw new Error(`recovery mock read failed: ${current.kind}`);
        }
        const advanced = await commitAttemptMutationWithCapability(
          capability,
          layout.rootDir,
          {
            kind: "advance",
            held: {
              attemptId: current.value.attemptId,
              generation: current.value.generation,
              sequence: current.value.sequence,
            },
            advance: {
              phase: "waiting-to-activate",
              continuation: "activate",
              progress: null,
              error: null,
              claimRefresh: null,
              verification: null,
              nowIso: "2025-12-31T00:03:00.000Z",
            },
          },
        );
        if (advanced.kind !== "committed") {
          throw new Error(`recovery mock park failed: ${advanced.kind}`);
        }
        parked = advanced.identity;
      },
    );
    if (outer.kind !== "ran" || parked === null) {
      throw new Error(`recovery mock segment failed: ${outer.kind}`);
    }
    return parked;
  }

  /**
   * An ACTIVE attempt that is NOT an adopted activation continuation: a fresh
   * `create` lands in `applying` carrying `continuation: null`.
   *
   * This is the control's fixture. It reaches the cohort gate through the same
   * route as the trace test - `applying` is in
   * `FORCE_RESTART_CONTINUATION_PHASES`, so the pre-filter admits it - but
   * carries no `activate` continuation, so the gate is consulted and refuses.
   */
  async function seedActiveAttemptWithoutActivationContinuation(
    targetVersion: string,
  ): Promise<void> {
    const layout = getHostFsLayout("production");
    const outer = await withUpdateContender(
      {
        hostHomeDir: layout.rootDir,
        reason: "f2-seed-no-continuation",
        waitMs: 0,
        pollIntervalMs: 10,
        admission: "attempt-executor",
      },
      async (capability) => {
        const created = await commitAttemptMutationWithCapability(
          capability,
          layout.rootDir,
          {
            kind: "create",
            request: {
              targetVersion,
              trigger: "manual",
              action: "start",
              expected: null,
              newAttemptId: "f2-control-1",
              initialPhase: "applying",
              initialContinuation: null,
              claim: null,
              nowIso: "2025-12-31T00:00:00.000Z",
            },
          },
        );
        if (created.kind !== "committed") {
          throw new Error(`control seed failed: ${JSON.stringify(created)}`);
        }
      },
    );
    if (outer.kind !== "ran") {
      throw new Error(`control seed segment failed: ${outer.kind}`);
    }
    const seeded = await readUpdateAttemptRecord(layout.rootDir);
    if (
      seeded.kind !== "valid" ||
      seeded.value.phase !== "applying" ||
      seeded.value.continuation !== null
    ) {
      throw new Error(
        `control seed did not land on applying/null: ${JSON.stringify(seeded)}`,
      );
    }
  }

  /** A restart payload decodes as indeterminate for update-verify. */
  function stageCliWithVerification(report: Record<string, unknown>): void {
    stageCliWithVerificationAndRestart(report, {
      restarted: true,
      version: "2.0.0",
    });
  }

  /**
   * Specify both responses when testing the interaction. An unconditional
   * restart success can mask the effect of a verification verdict.
   */
  function stageCliWithVerificationAndRestart(
    report: Record<string, unknown>,
    restartResponse: Record<string, unknown>,
  ): void {
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (options) =>
      options.args.includes("update-verify")
        ? { data: report }
        : { data: restartResponse },
    );
  }

  function eligibleDesktopCohort(): void {
    desktopExecutorCohortMock.decide.mockReturnValue({
      kind: "eligible",
      substrate: "smappservice",
    });
  }

  function stagePackagedMacRestartWorld(
    lockTiming:
      | { readonly waitMs: number; readonly pollIntervalMs: number }
      | undefined,
  ): HostController {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller =
      lockTiming === undefined
        ? newController("production")
        : newControllerWithLockTiming(
            "production",
            async () => true,
            lockTiming.waitMs,
            lockTiming.pollIntervalMs,
          );
    writeInstallRecord("production", {
      version: "2.0.0",
      runtimeVersion: "2.0.0",
    });
    writePidMetadata("production", { version: "2.0.0", pid: process.pid });
    return controller;
  }

  /**
   * Same world, but with NO running host: the reachability probe answers
   * false and no live pid metadata is written.
   *
   * An old host can keep serving after a refusal at waiting-to-activate.
   * The park survives a crash, stop or reboot but the process does not,
   * so refusing after that can strand the machine.
   */
  function stagePackagedMacRestartWorldHostDown(): HostController {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newControllerWithReachability(
      "production",
      async () => false,
    );
    writeInstallRecord("production", {
      version: "2.0.0",
      runtimeVersion: "2.0.0",
    });
    // Deliberately no `writePidMetadata`: no running host to name.
    return controller;
  }

  describe("byte-identical fall-through (no continuation applies)", () => {
    it("no attempt record at all", async () => {
      const controller = stagePackagedMacRestartWorld(undefined);
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: { restarted: true, version: "2.0.0" },
      });

      const outcome = await controller.respawn({ kind: "background" }, "force");

      expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
      expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
        expect.objectContaining({ args: RESTART_FORCE_ARGV }),
      );
    });

    it("an unreadable (corrupt JSON) attempt record must NOT block Restart", async () => {
      const controller = stagePackagedMacRestartWorld(undefined);
      const layout = getHostFsLayout("production");
      mkdirSync(layout.rootDir, { recursive: true });
      writeFileSync(updateAttemptRecordPath(layout.rootDir), "not json");
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: { restarted: true, version: "2.0.0" },
      });

      const outcome = await controller.respawn({ kind: "background" }, "force");

      expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
      expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
        expect.objectContaining({ args: RESTART_FORCE_ARGV }),
      );
    });

    // Skipped as root: root ignores file mode bits, so the read would
    // succeed and this would assert the wrong branch (see the identical
    // convention in `host-login-item.test.ts`).
    it.skipIf(process.getuid?.() === 0)(
      "an unreadable (permission-denied) attempt record must NOT block Restart",
      async () => {
        const controller = stagePackagedMacRestartWorld(undefined);
        const layout = getHostFsLayout("production");
        mkdirSync(layout.rootDir, { recursive: true });
        const recordPath = updateAttemptRecordPath(layout.rootDir);
        writeFileSync(
          recordPath,
          JSON.stringify(
            attemptRecordFields({
              phase: "verifying",
              execution: "active",
              continuation: null,
            }),
          ),
        );
        chmodSync(recordPath, 0o000);
        vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
          data: { restarted: true, version: "2.0.0" },
        });
        try {
          const outcome = await controller.respawn(
            { kind: "background" },
            "force",
          );
          expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
        } finally {
          chmodSync(recordPath, 0o600);
        }
        expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
          expect.objectContaining({ args: RESTART_FORCE_ARGV }),
        );
      },
    );

    it("`waiting-for-work` (bytes not placed - a plain restart is already correct)", async () => {
      const controller = stagePackagedMacRestartWorld(undefined);
      writeAttemptRecord(
        attemptRecordFields({
          phase: "waiting-for-work",
          execution: "parked",
          continuation: "resume-apply",
        }),
      );
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: { restarted: true, version: "2.0.0" },
      });

      const outcome = await controller.respawn({ kind: "background" }, "force");

      expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
      expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
        expect.objectContaining({ args: RESTART_FORCE_ARGV }),
      );
    });

    it.each(["complete", "failed", "superseded"] as const)(
      "terminal phase %s - nothing left to continue",
      async (phase) => {
        const controller = stagePackagedMacRestartWorld(undefined);
        writeAttemptRecord(
          attemptRecordFields({
            phase,
            execution: "terminal",
            continuation: null,
          }),
        );
        vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
          data: { restarted: true, version: "2.0.0" },
        });

        const outcome = await controller.respawn(
          { kind: "background" },
          "force",
        );

        expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
        expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
          expect.objectContaining({ args: RESTART_FORCE_ARGV }),
        );
      },
    );
  });

  describe("continuation arm (cohort mocked eligible - the seam this surface is exposed to)", () => {
    // An adopted activation bypasses the cohort gate. An applying record
    // with no continuation passes the phase filter and still tests the gate.
    it("SEAM PROOF: under the REAL shipped shadow-disabled cohort, a record with NO adopted activation continuation still falls through to the plain restart", async () => {
      // No `eligibleDesktopCohort()` call here - this uses whatever
      // `../update-executor-cohort` actually resolves to.
      //
      // If a future change silently stopped this test's mock from
      // intercepting, this test would still pass: production's real gate is
      // also shadow-disabled, so "the mock is real and disabled" and "the
      // mock is broken" both reject here before `claim()` ever runs, and both
      // fall through to the same plain restart.
      //
      // What DOES distinguish "real disabled" from "forced eligible" is the
      // CALL SEQUENCE, not the terminal outcome. Forced eligible lets this
      // record past the gate into `claim()`, which refuses an active
      // (non-parked) record with no activation continuation as
      // `requires-recovery` - and `requires-recovery` dispatches the CLI's
      // `update-verify` recovery claimant before ever falling through to the
      // plain restart. Under the real disabled gate, the segment is rejected
      // before `claim()` runs, so that claimant is never dispatched at all.
      // Both paths still converge on `{activated:true}` (the mocked restart
      // answers success either way), so the discriminating assertion below is
      // on whether `update-verify` was called - not on the outcome shape.
      const controller = stagePackagedMacRestartWorld(undefined);
      writeOwnedSmAppServiceSubstrate();
      await seedActiveAttemptWithoutActivationContinuation("2.0.0");
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: { restarted: true, version: "2.0.0" },
      });

      const outcome = await controller.respawn({ kind: "background" }, "force");

      expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
      expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
        expect.objectContaining({ args: RESTART_FORCE_ARGV }),
      );
      expect(streamBundledTraycerCliJson).not.toHaveBeenCalledWith(
        expect.objectContaining({
          args: expect.arrayContaining(["update-verify"]),
        }),
      );
    });

    // ---- Ticket 07 plan §7 Finding 2 --------------------------------------
    //
    // The switch must block new work without abandoning adopted activations.
    // Both controls use the shipped disabled policy restored in the hook.
    // A generic restart with --defer-if-parked refuses a stop-only park and
    // cannot bring a downed host back. The adopted attempt must advance.
    it("a cohort DISABLED mid-attempt does not strand an adopted activation - the parked record still advances", async () => {
      const controller = stagePackagedMacRestartWorld(undefined);
      writeOwnedSmAppServiceSubstrate();
      await seedParkedActivationAttempt("2.0.0");
      stageCliWithVerificationAndRestart(
        { outcome: "resumed", continuation: "activate" },
        // What the CLI really answers for a placed-byte `preparing/activate`
        // once `--defer-if-parked` is honoured: it refuses WITHOUT stopping.
        // With the host already down, this is precisely the arm that used to
        // leave the machine with nothing able to bring it back.
        { restarted: false, deferredForParkedActivation: true },
      );
      expect(await currentAttemptPhase()).toBe("waiting-to-activate");

      await controller.respawn({ kind: "background" }, "force");

      // The INVARIANT, not the mechanism: the adopted attempt was carried
      // forward rather than refused. Asserting "the cohort gate was skipped"
      // would pin the fix's shape and survive a later change that skipped the
      // gate and then failed to act anyway.
      expect(await currentAttemptPhase()).not.toBe("waiting-to-activate");
    });
    // The other side of the sentence. Without this, "skip the gate whenever a
    // record exists" - or deleting the gate outright - would satisfy the test
    // above while silently admitting work the cohort is supposed to stop.
    it("with NO adopted activation continuation, the disabled cohort still refuses - the record does not advance", async () => {
      const controller = stagePackagedMacRestartWorld(undefined);
      writeOwnedSmAppServiceSubstrate();
      // `applying` + `continuation: null`. Reaches the gate through the SAME
      // route (`applying` is in `FORCE_RESTART_CONTINUATION_PHASES`), so this
      // control differs from the trace test in exactly one fact: whether the
      // record names an activation continuation.
      await seedActiveAttemptWithoutActivationContinuation("2.0.0");
      stageCliWithVerificationAndRestart(
        { outcome: "resumed", continuation: "activate" },
        { restarted: false, deferredForParkedActivation: true },
      );

      await controller.respawn({ kind: "background" }, "force");

      expect(await currentAttemptPhase()).toBe("applying");
    });

    // The core refuses to infer a continuation from the phase of an orphaned
    // preparing/activate record. The CLI must recover and re-park it before
    // Desktop can resume it without minting evidence. The mock must change
    // the record and return its identity to test more than decoding.
    it("an ORPHANED preparing/activate is recovered and resumed rather than stranded", async () => {
      const controller = stagePackagedMacRestartWorld(undefined);
      writeOwnedSmAppServiceSubstrate();
      await seedPreparingActivateViaResume("2.0.0");
      const before = await readUpdateAttemptRecord(
        getHostFsLayout("production").rootDir,
      );
      if (before.kind !== "valid") throw new Error("seed did not land");

      vi.mocked(streamBundledTraycerCliJson).mockImplementation(
        async (options) => {
          if (options.args.includes("update-verify")) {
            const parked = await reparkPreparingActivateAsRecoveryWould();
            return {
              data: {
                outcome: "resumed",
                continuation: "activate",
                attemptId: parked.attemptId,
                generation: parked.generation,
                sequence: parked.sequence,
              },
            };
          }
          return {
            data: { restarted: false, deferredForParkedActivation: true },
          };
        },
      );

      await controller.respawn({ kind: "background" }, "force");

      // The INVARIANT: the adopted attempt was carried forward. Asserting a
      // specific phase would be wrong - a resume lands back in `preparing`, so
      // the segment's own progress is not a phase inequality. What cannot
      // happen if the attempt was abandoned is its identity advancing.
      const after = await readUpdateAttemptRecord(
        getHostFsLayout("production").rootDir,
      );
      expect(after.kind).toBe("valid");
      if (after.kind !== "valid") return;
      expect(
        after.value.generation > before.value.generation ||
          after.value.sequence > before.value.sequence,
      ).toBe(true);
      // And the verification claimant was actually dispatched - without this,
      // an unrelated advance would satisfy the assertion above.
      expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
        expect.objectContaining({
          args: expect.arrayContaining(["update-verify"]),
        }),
      );
    });

    // The CONTROL the ruling requires: indeterminate evidence must leave the
    // record UNCHANGED and must not read as success. A recovery route that
    // "resumed" on any answer would satisfy the test above while destroying
    // the one property that makes recovery safe to attempt at all.
    it("recovery that reports indeterminate leaves the record untouched and does not report success", async () => {
      const controller = stagePackagedMacRestartWorld(undefined);
      writeOwnedSmAppServiceSubstrate();
      await seedPreparingActivateViaResume("2.0.0");
      const before = await readUpdateAttemptRecord(
        getHostFsLayout("production").rootDir,
      );
      if (before.kind !== "valid") throw new Error("seed did not land");
      stageCliWithVerificationAndRestart(
        { outcome: "indeterminate", reason: "recovery-evidence-flapped" },
        { restarted: false, deferredForParkedActivation: true },
      );

      const outcome = await controller.respawn({ kind: "background" }, "force");

      const after = await readUpdateAttemptRecord(
        getHostFsLayout("production").rootDir,
      );
      expect(after.kind).toBe("valid");
      if (after.kind !== "valid") return;
      expect(after.value.generation).toBe(before.value.generation);
      expect(after.value.sequence).toBe(before.value.sequence);
      expect(outcome).not.toEqual({ kind: "ok", value: { activated: true } });
    });

    // Reuse the segment's capability for in-process activation. Reacquiring
    // the attempt lock would contend with the same segment before registration.
    // Adoption passes proof to a separate process.
    it("a legal `waiting-to-activate` continuation completes and returns ok/activated WITHOUT ever calling `host restart --force`", async () => {
      eligibleDesktopCohort();
      // The verify child must answer with a real verdict; the F1 fix now
      // reads it, so an unstaged/foreign payload decodes to `indeterminate`.
      stageCliWithVerification({ outcome: "complete" });
      const controller = stagePackagedMacRestartWorld(undefined);
      writeOwnedSmAppServiceSubstrate();
      await seedParkedActivationAttempt("2.0.0");

      const outcome = await controller.respawn({ kind: "background" }, "force");

      expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
      expect(streamBundledTraycerCliJson).not.toHaveBeenCalledWith(
        expect.objectContaining({ args: RESTART_FORCE_ARGV }),
      );
      expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
        expect.objectContaining({
          args: expect.arrayContaining(["host", "update-verify"]),
        }),
      );
      // The record actually advanced past its park - proves this was a
      // real claim/commit, not a stubbed-out shortcut.
      const committed = await readUpdateAttemptRecord(
        getHostFsLayout("production").rootDir,
      );
      expect(committed.kind).toBe("valid");
      if (committed.kind === "valid") {
        expect(committed.value.phase).not.toBe("waiting-to-activate");
      }
    });

    // The macOS continuation sits between the guard and the stop, and its
    // drain and actuator-lock wait are windows in which another host can be
    // published. A restart confirmed for one host process must not boot out a
    // different live one: the record goes back to its park and the plain CLI
    // restart is not tried either, since it would refuse for the same reason.
    it("a continuation confirmed for one host stops nothing when pid.json now names a different live host", async () => {
      eligibleDesktopCohort();
      stageCliWithVerification({ outcome: "complete" });
      const controller = stagePackagedMacRestartWorld(undefined);
      writeOwnedSmAppServiceSubstrate();
      await seedParkedActivationAttempt("2.0.0");
      // The confirmed host was pid 4242; this test process now stands in for
      // the healthy replacement published in its place.
      const replacementIdentity = ownProcessStartIdentity();
      writePidMetadata("production", {
        version: "2.0.0",
        pid: process.pid,
        ...(replacementIdentity === null
          ? {}
          : { processStartIdentity: replacementIdentity }),
      });

      const outcome = await controller.respawn(
        {
          kind: "user-repair",
          targetHostId: "local-host",
          guard: async () => ({
            kind: "proceed-for-host",
            host: { pid: 4242, startIdentity: "linux:boot-a 4242" },
          }),
        },
        "force",
      );

      expect(outcome).toEqual({
        kind: "deferred",
        message: HOST_RESTART_TARGET_CHANGED_MESSAGE,
      });
      expect(await currentAttemptPhase()).toBe("waiting-to-activate");
      expect(registerHostLoginItem).not.toHaveBeenCalled();
      expect(streamBundledTraycerCliJson).not.toHaveBeenCalledWith(
        expect.objectContaining({
          args: expect.arrayContaining(["restart"]),
        }),
      );
    });

    // The span check above is not the last word: the continuation then waits
    // for the actuator lock and registers, and a host admitted before that
    // can publish in the gap. The registration asks again immediately before
    // its bootout, so the check below passes at the span and the bootout is
    // what refuses.
    it("a continuation confirmed for one host that passes its span check stops nothing when pid.json comes to name a different live host before the registration's bootout", async () => {
      eligibleDesktopCohort();
      // The terminalized record does not end the request: the plain CLI
      // restart is tried next, bound to the same host, and it refuses as the
      // real command does against a pid.json naming another live host.
      vi.mocked(streamBundledTraycerCliJson).mockImplementation(
        async (options) => {
          if (options.args.includes("update-verify")) {
            return { data: { outcome: "complete" } };
          }
          throw new TraycerCliError(
            "E_HOST_RESTART_TARGET_CHANGED",
            "the confirmed host is no longer the published one",
          );
        },
      );
      const controller = stagePackagedMacRestartWorld(undefined);
      writeOwnedSmAppServiceSubstrate();
      await seedParkedActivationAttempt("2.0.0");
      const confirmedIdentity = "linux:boot-a 4242";
      writePidMetadata("production", {
        version: "2.0.0",
        pid: process.pid,
        processStartIdentity: confirmedIdentity,
      });
      // The same pid under another start identity is a different process; it
      // is live (this one), so it reads as a replacement.
      const replacementIdentity = ownProcessStartIdentity();
      let bootoutReached = false;
      let bootoutRan = false;
      vi.mocked(registerHostLoginItem).mockImplementationOnce(
        async (_revalidate, confirmTarget) => {
          bootoutReached = true;
          writePidMetadata("production", {
            version: "2.0.0",
            pid: process.pid,
            ...(replacementIdentity === null
              ? {}
              : { processStartIdentity: replacementIdentity }),
          });
          // The real registration asks before its bootout and stops on false.
          if (confirmTarget !== null && !(await confirmTarget())) {
            return "deferred-busy";
          }
          bootoutRan = true;
          return "enabled";
        },
      );

      const outcome = await controller.respawn(
        {
          kind: "user-repair",
          targetHostId: "local-host",
          guard: async () => ({
            kind: "proceed-for-host",
            host: { pid: process.pid, startIdentity: confirmedIdentity },
          }),
        },
        "force",
      );

      expect(bootoutReached).toBe(true);
      expect(bootoutRan).toBe(false);
      expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
      expect(outcome).toEqual({
        kind: "deferred",
        message: HOST_RESTART_TARGET_CHANGED_MESSAGE,
      });
      expect(await currentAttemptPhase()).toBe("failed");
      // The only restart left carries the confirmed host to the CLI, whose
      // own check is the refusal reported above.
      expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
        expect.objectContaining({
          args: expect.arrayContaining([
            "restart",
            "--expect-host-pid",
            String(process.pid),
            "--expect-host-start-identity",
            confirmedIdentity,
          ]),
        }),
      );
    });

    it("a continuation confirmed for one host proceeds while pid.json still names that host", async () => {
      eligibleDesktopCohort();
      stageCliWithVerification({ outcome: "complete" });
      const controller = stagePackagedMacRestartWorld(undefined);
      writeOwnedSmAppServiceSubstrate();
      await seedParkedActivationAttempt("2.0.0");
      writePidMetadata("production", {
        version: "2.0.0",
        pid: process.pid,
        processStartIdentity: "linux:boot-a 4242",
      });

      const outcome = await controller.respawn(
        {
          kind: "user-repair",
          targetHostId: "local-host",
          guard: async () => ({
            kind: "proceed-for-host",
            host: { pid: process.pid, startIdentity: "linux:boot-a 4242" },
          }),
        },
        "force",
      );

      expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
      expect(registerHostLoginItem).toHaveBeenCalled();
    });

    // The CLI decides under the restart lock. A Desktop snapshot can miss a
    // new stop-only park and allow a stop without relaunch. Conversely,
    // restarting/activate and verifying/activate allow restart-current.
    // Desktop must pass --defer-if-parked and surface a refusal as deferred.
    it.each([
      ["failed", { outcome: "failed", reason: "runtime-mismatch" }],
      ["resumed", { outcome: "resumed", continuation: "activate" }],
      ["indeterminate", { outcome: "indeterminate", reason: "unreadable" }],
      ["unrecognized", { outcome: "some-future-arm" }],
      ["foreign payload", { restarted: true, version: "2.0.0" }],
    ])(
      "a %s verdict falls through carrying --defer-if-parked, and the command's refusal is reported as deferred - never as ok",
      async (_label, report) => {
        eligibleDesktopCohort();
        stageCliWithVerificationAndRestart(report, {
          // What the command returns when it classified `stop-only` under its
          // own lock and refused WITHOUT stopping the service. The host is
          // still in whatever state it was in.
          restarted: false,
          deferredForParkedActivation: true,
        });
        const controller = stagePackagedMacRestartWorld(undefined);
        writeOwnedSmAppServiceSubstrate();
        await seedParkedActivationAttempt("2.0.0");

        const outcome = await controller.respawn(
          { kind: "background" },
          "force",
        );

        expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
          expect.objectContaining({
            args: expect.arrayContaining(["update-verify"]),
          }),
        );
        // The generic restart WAS invoked, with the exact argv including
        // `--defer-if-parked`. `RESTART_FORCE_ARGV` is the full array, so a
        // dropped flag fails here by name - and a dropped flag is precisely
        // what would let the command safe-stop the host behind Desktop's back.
        expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
          expect.objectContaining({ args: RESTART_FORCE_ARGV }),
        );
        // Full shape, not `outcome.kind`. `{kind:"ok", value:{activated:false}}`
        // is the STRANDED shape - it reads as "the restart ran and achieved
        // nothing" - and asserting only the kind cannot tell the two apart.
        expect(outcome).toEqual({
          kind: "deferred",
          message: expect.any(String),
        });
      },
    );

    // An indeterminate verification must still permit a relaunch when the
    // command finds restart-current under its lock.
    it("a non-complete verdict over a RECOVERABLE record restarts, and the relaunch is reported as an activation", async () => {
      eligibleDesktopCohort();
      stageCliWithVerificationAndRestart(
        { outcome: "indeterminate", reason: "unreadable" },
        // The command found `restart-current` under its lock and relaunched.
        { restarted: true, version: "2.0.0" },
      );
      const controller = stagePackagedMacRestartWorld(undefined);
      writeOwnedSmAppServiceSubstrate();
      await seedParkedActivationAttempt("2.0.0");

      const outcome = await controller.respawn({ kind: "background" }, "force");

      expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
        expect.objectContaining({ args: RESTART_FORCE_ARGV }),
      );
      // A restart that did nothing can also return ok. Check activated.
      expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
    });

    // The genuine post-verification path: verification owns the terminal
    // states, so by the time it answers, the continuation is gone. Clearing
    // the record INSIDE the verify call - rather than before `respawn` - is
    // what makes this the real sequence rather than a pre-staged world.
    it("a terminalized continuation restarts and reports the relaunch", async () => {
      eligibleDesktopCohort();
      const controller = stagePackagedMacRestartWorld(undefined);
      writeOwnedSmAppServiceSubstrate();
      await seedParkedActivationAttempt("2.0.0");
      vi.mocked(streamBundledTraycerCliJson).mockImplementation(
        async (options) => {
          if (options.args.includes("update-verify")) {
            rmSync(
              updateAttemptRecordPath(getHostFsLayout("production").rootDir),
              { force: true },
            );
            return { data: { outcome: "failed", reason: "terminalized" } };
          }
          return { data: { restarted: true, version: "2.0.0" } };
        },
      );

      const outcome = await controller.respawn({ kind: "background" }, "force");

      expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
        expect.objectContaining({ args: RESTART_FORCE_ARGV }),
      );
      expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
    });
    it("requirement #4: `overrideDrain: true` and `action: activate` - never `force`. Proven by a BUSY drain that does not park", async () => {
      eligibleDesktopCohort();
      // The verify child must answer with a real verdict; the F1 fix now
      // reads it, so an unstaged/foreign payload decodes to `indeterminate`.
      stageCliWithVerification({ outcome: "complete" });
      const controller = stagePackagedMacRestartWorld(undefined);
      writeOwnedSmAppServiceSubstrate();
      await seedParkedActivationAttempt("2.0.0");
      // A genuinely busy drain read. `runDesktopActivationSegment`'s ONLY
      // park branch is `verdict === "busy" && !overrideDrain` - with
      // `overrideDrain: true` hardcoded at this call site, that branch is
      // structurally unreachable from F3. If `action` had instead smuggled
      // in `force` semantics, or `overrideDrain` were `false`, this busy
      // drain would re-park the record as `waiting-to-activate` and this
      // test would fail on the phase assertion below.
      vi.mocked(probeHostActivityBusy).mockResolvedValue(true);

      const outcome = await controller.respawn({ kind: "background" }, "force");

      expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
      // `{ok, activated:true}` alone proves NOTHING here - it is also exactly
      // what a fall-through to the plain restart returns. This assertion is
      // what makes the test discriminate: the continuation ran instead.
      expect(streamBundledTraycerCliJson).not.toHaveBeenCalledWith(
        expect.objectContaining({ args: RESTART_FORCE_ARGV }),
      );
      const committed = await readUpdateAttemptRecord(
        getHostFsLayout("production").rootDir,
      );
      expect(committed.kind).toBe("valid");
      if (committed.kind === "valid") {
        // NOT re-parked. A busy drain under `overrideDrain: true` proceeds
        // straight through instead of writing `waiting-to-activate` again.
        expect(committed.value.phase).not.toBe("waiting-to-activate");
        // A failed activation would also pass the phase check above.
        expect(committed.value.phase).not.toBe("failed");
      }
    });
  });

  describe("live-executor deferral is the ONLY refusal that does not fall through", () => {
    it("a `busy` contender outcome returns `deferred`, NOT a fall-through restart", async () => {
      eligibleDesktopCohort();
      // Small injected wait/poll (fixup A9's pattern) so the real contended
      // lock resolves `busy` within milliseconds instead of exhausting the
      // production 30s wait.
      const controller = stagePackagedMacRestartWorld({
        waitMs: 150,
        pollIntervalMs: 25,
      });
      writeOwnedSmAppServiceSubstrate();
      await seedParkedActivationAttempt("2.0.0");
      // `withDesktopAttemptExecutor`/`withDesktopUpdateExecutionSegment` (the
      // outer wrapper F3's segment goes through) contends ONLY on the outer
      // update-attempt lock via `withUpdateContender` — it takes the cli-lock
      // solely through the short inner `withDesktopAttemptMutation` windows,
      // never around the whole segment (`update-contender.ts` lines ~168-198).
      // Holding `cliLockPath` here would not contend with the segment
      // acquisition at all; `acquireUpdateAttemptLock` is the real outer lock,
      // confirmed against `update-contender-segment.test.ts`'s own reference
      // test ("maps a real outer-attempt holder to a busy/attempt outcome").
      // Acquire it for real and never release it for the duration of this
      // test, so the segment observes a genuinely contended lock rather than a
      // simulated refusal.
      const held = await acquireUpdateAttemptLock({
        hostHomeDir: getHostFsLayout("production").rootDir,
        reason: "f3-test-live-holder",
        waitMs: 0,
        pollIntervalMs: 10,
      });
      expect(held.kind).toBe("acquired");

      try {
        const outcome = await controller.respawn(
          { kind: "background" },
          "force",
        );
        expect(outcome.kind).toBe("deferred");
      } finally {
        if (held.kind === "acquired") await held.handle.release();
      }
      // The refusal did NOT fall through to a plain restart - stopping a
      // live executor's host mid-flight is the one thing worse than not
      // restarting at all.
      expect(streamBundledTraycerCliJson).not.toHaveBeenCalledWith(
        expect.objectContaining({ args: RESTART_FORCE_ARGV }),
      );
    });

    it("a rejection (real shipped cohort-disabled) falls through to the plain restart", async () => {
      const controller = stagePackagedMacRestartWorld(undefined);
      writeOwnedSmAppServiceSubstrate();
      await seedParkedActivationAttempt("2.0.0");
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: { restarted: true, version: "2.0.0" },
      });

      const outcome = await controller.respawn({ kind: "background" }, "force");

      expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
      expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
        expect.objectContaining({ args: RESTART_FORCE_ARGV }),
      );
    });

    it("a rejection past the cohort gate (active phase, no live holder - requires-recovery) also falls through", async () => {
      eligibleDesktopCohort();
      const controller = stagePackagedMacRestartWorld(undefined);
      writeOwnedSmAppServiceSubstrate();
      // An ACTIVE (non-parked) phase with no live lock holder: the record
      // claims a segment is executing, but nothing here actually holds
      // `update-attempt.lock`. `decideAttemptClaim` refuses this as
      // `requires-recovery` - reconciling it is the CLI executor's job,
      // never Desktop's - which is a `rejected` outcome, not `busy`.
      writeAttemptRecord(
        attemptRecordFields({
          phase: "applying",
          execution: "active",
          continuation: null,
        }),
      );
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: { restarted: true, version: "2.0.0" },
      });

      const outcome = await controller.respawn({ kind: "background" }, "force");

      expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
      expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
        expect.objectContaining({ args: RESTART_FORCE_ARGV }),
      );
    });
  });

  // Take the inner cli-lock around registration to exclude older CLIs
  // that do not honor the outer update-attempt.lock.
  describe("F2: the continuation actually takes the inner cli-lock", () => {
    // The wired property, proven positively: with the inner cli-lock
    // genuinely held externally, registration never runs at all. This is
    // what "the continuation actually takes the inner cli-lock" means -
    // `withDesktopAttemptMutation` observes the real contention and refuses
    // to let `runMacActivationStepWithCapability` (and therefore
    // `registerHostLoginItem`) run underneath it.
    it("a genuinely busy cli-lock blocks registration from ever running", async () => {
      eligibleDesktopCohort();
      const controller = stagePackagedMacRestartWorld({
        waitMs: 150,
        pollIntervalMs: 25,
      });
      writeOwnedSmAppServiceSubstrate();
      await seedParkedActivationAttempt("2.0.0");
      // `cliLockPath("production")` is the SAME file
      // `withDesktopAttemptMutation` contends on inside `activate` (this is
      // `this.lockPath`, threaded through as `options.lockPath` -
      // `update-contender.ts`'s `withDesktopAttemptMutation` ->
      // `withDesktopCliLock({lockPath: options.lockPath, ...})`). Distinct
      // from `acquireUpdateAttemptLock` above, which is the OUTER lock.
      const held = await acquireDesktopCliLock({
        lockPath: cliLockPath("production"),
        reason: "f2-test-live-holder",
        waitMs: 0,
        pollIntervalMs: 10,
      });
      expect(held.kind).toBe("acquired");

      try {
        await controller.respawn({ kind: "background" }, "force");
      } finally {
        if (held.kind === "acquired") await held.handle.release();
      }
      expect(registerHostLoginItem).not.toHaveBeenCalled();
    });

    // Take the inner lock while the attempt can still re-park on contention.
    // Committing restarting rules out a return to a park. Flush the tombstone
    // before bootout, with no intervening gate.
    it("a genuinely busy cli-lock defers the continuation rather than failing or falling through", async () => {
      eligibleDesktopCohort();
      const controller = stagePackagedMacRestartWorld({
        waitMs: 150,
        pollIntervalMs: 25,
      });
      writeOwnedSmAppServiceSubstrate();
      await seedParkedActivationAttempt("2.0.0");
      const held = await acquireDesktopCliLock({
        lockPath: cliLockPath("production"),
        reason: "f2-test-live-holder",
        waitMs: 0,
        pollIntervalMs: 10,
      });
      expect(held.kind).toBe("acquired");

      try {
        const outcome = await controller.respawn(
          { kind: "background" },
          "force",
        );
        expect(outcome).toEqual({
          kind: "deferred",
          message: "Another Traycer process is managing the host.",
        });
      } finally {
        if (held.kind === "acquired") await held.handle.release();
      }
      // Not a failure, and not a fall-through - a busy inner lock is
      // ordinary contention with a real mixed-version CLI, not evidence the
      // restart itself should proceed unlocked.
      expect(streamBundledTraycerCliJson).not.toHaveBeenCalledWith(
        expect.objectContaining({ args: RESTART_FORCE_ARGV }),
      );
    });
  });

  // Check the spawned argv. The takeover child needs a minted nonce to
  // validate its parent's attempt lock instead of contending for it.
  describe("F3: the takeover child actually receives a minted nonce", () => {
    const UUID_PATTERN =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

    function takeoverCallArgv(): readonly string[] | undefined {
      return vi
        .mocked(streamBundledTraycerCliJson)
        .mock.calls.map(([options]) => options.args)
        .find((args) => args.includes("--takeover"));
    }

    it("a takeover-recoverable registration failure shells --takeover with --attempt-adoption <nonce>", async () => {
      eligibleDesktopCohort();
      stageCliWithVerification({ outcome: "complete" });
      const controller = stagePackagedMacRestartWorld(undefined);
      writeOwnedSmAppServiceSubstrate();
      await seedParkedActivationAttempt("2.0.0");
      // One of the three `isCliTakeoverRecoverableStatus` values - drives
      // `runMacActivationStepWithCapability` to `phase: "register-failed"`,
      // which is the only path that reaches `withMintedAdoption`.
      vi.mocked(registerHostLoginItem).mockResolvedValueOnce("not-registered");

      const outcome = await controller.respawn({ kind: "background" }, "force");

      expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
      const argv = takeoverCallArgv();
      expect(argv).toBeDefined();
      const flagIndex = argv?.indexOf("--attempt-adoption") ?? -1;
      expect(flagIndex).toBeGreaterThanOrEqual(0);
      expect(argv?.[flagIndex + 1]).toMatch(UUID_PATTERN);
    });

    it("a takeover-recoverable registration failure on a restart confirmed for one host shells --takeover holding it to that host", async () => {
      eligibleDesktopCohort();
      stageCliWithVerification({ outcome: "complete" });
      const controller = stagePackagedMacRestartWorld(undefined);
      writeOwnedSmAppServiceSubstrate();
      await seedParkedActivationAttempt("2.0.0");
      writePidMetadata("production", {
        version: "2.0.0",
        pid: process.pid,
        processStartIdentity: "linux:boot-a 4242",
      });
      vi.mocked(registerHostLoginItem).mockResolvedValueOnce("not-registered");

      const outcome = await controller.respawn(
        {
          kind: "user-repair",
          targetHostId: "local-host",
          guard: async () => ({
            kind: "proceed-for-host",
            host: { pid: process.pid, startIdentity: "linux:boot-a 4242" },
          }),
        },
        "force",
      );

      expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
      const argv = takeoverCallArgv();
      const at = argv?.indexOf("--expect-host-pid") ?? -1;
      expect(at).toBeGreaterThanOrEqual(0);
      expect(argv?.slice(at, at + 4)).toEqual([
        "--expect-host-pid",
        String(process.pid),
        "--expect-host-start-identity",
        "linux:boot-a 4242",
      ]);
    });

    // Sibling of the test above, for the OTHER `needs-takeover` producer:
    // `registerActuator`'s `parked` arm (not `register-failed`). With no
    // running host and `readParkedRegistrationTakeover` reporting `takeover`,
    // the continuation finishes the park through the same minted-adoption CLI
    // takeover rather than reporting the generic "could not be re-registered
    // right now" deferral.
    it("a parked registration with no running host and a takeover verdict shells --takeover with --attempt-adoption <nonce>", async () => {
      eligibleDesktopCohort();
      stageCliWithVerification({ outcome: "complete" });
      const controller = stagePackagedMacRestartWorldHostDown();
      writeOwnedSmAppServiceSubstrate();
      await seedParkedActivationAttempt("2.0.0");
      // Drives `runMacActivationStepWithCapability` to `phase: "parked"`
      // with `prePid === null` (no running host, per
      // `stagePackagedMacRestartWorldHostDown`).
      vi.mocked(registerHostLoginItem).mockResolvedValueOnce("parked");
      vi.mocked(readHostLoginItemStatus).mockReturnValue("not-found");
      vi.mocked(readParkedRegistrationTakeover).mockResolvedValue({
        kind: "takeover",
        status: "not-found",
      });

      const outcome = await controller.respawn({ kind: "background" }, "force");

      expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
      const argv = takeoverCallArgv();
      expect(argv).toBeDefined();
      // Match the first four: adoption args may be appended after them.
      expect(argv?.slice(0, 4)).toEqual([
        "host",
        "service",
        "install",
        "--takeover",
      ]);
      const flagIndex = argv?.indexOf("--attempt-adoption") ?? -1;
      expect(flagIndex).toBeGreaterThanOrEqual(0);
      expect(argv?.[flagIndex + 1]).toMatch(UUID_PATTERN);
    });

    // After the restarting commit there is no path back to a park. On a
    // mint or spawn failure, withdraw the tombstone before committing
    // failure with diagnostics, release the lock and avoid partial activation.
    // Reporting deferral would contradict the durable failure.
    describe("terminal-with-diagnostics contract for a post-tombstone mint/spawn failure", () => {
      async function assertAttemptLockReleased(): Promise<void> {
        const held = await acquireUpdateAttemptLock({
          hostHomeDir: getHostFsLayout("production").rootDir,
          reason: "f3-post-terminalize-retry-probe",
          waitMs: 0,
          pollIntervalMs: 10,
        });
        expect(held.kind).toBe("acquired");
        if (held.kind === "acquired") await held.handle.release();
      }

      async function respawnWithMintFailure(): Promise<void> {
        eligibleDesktopCohort();
        const controller = stagePackagedMacRestartWorld(undefined);
        writeOwnedSmAppServiceSubstrate();
        await seedParkedActivationAttempt("2.0.0");
        vi.mocked(registerHostLoginItem).mockResolvedValueOnce(
          "not-registered",
        );
        writeAdoptionProofMock.write.mockRejectedValueOnce(
          new Error("simulated proof write failure"),
        );
        vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
          data: { restarted: true, version: "2.0.0" },
        });

        const outcome = await controller.respawn(
          { kind: "background" },
          "force",
        );

        // #4: the route does NOT report `deferred` - it falls through to
        // the byte-identical plain restart (the honest close for a segment
        // that already promised one).
        expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
        expect(outcome.kind).not.toBe("deferred");
        expect(takeoverCallArgv()).toBeUndefined();
        expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
          expect.objectContaining({ args: RESTART_FORCE_ARGV }),
        );
      }

      it("a mint failure terminalizes correctly - tombstone withdrawn, lock released, bytes untouched, route does not report deferred", async () => {
        await respawnWithMintFailure();

        const committed = await readUpdateAttemptRecord(
          getHostFsLayout("production").rootDir,
        );
        expect(committed.kind).toBe("valid");
        if (committed.kind !== "valid") return;
        // #1: the tombstone is gone by final state...
        expect(
          existsSync(hostStopIntentPath(getHostFsLayout("production").rootDir)),
        ).toBe(false);
        expect(committed.value.phase).toBe("failed");
        // ...AND withdrawn BEFORE the record's `failed` commit specifically -
        // not merely gone by the time this test happens to look. Both
        // orderings produce the identical final state above, which is why
        // that assertion alone cannot tell them apart; this one can.
        expect(terminalOrderEvents.events).toEqual([
          "clear-tombstone",
          "terminalize-commit",
        ]);
        // #5: bytes stayed put - no partial activation reachable from this
        // arm. The cheap proxy available at this layer: the staged install
        // record is untouched by the failed mint/takeover attempt.
        const installVersion = readInstallRecordVersion("production");
        expect(installVersion).toBe("2.0.0");

        // #2: the attempt lock is genuinely released - not merely that the
        // record reached a terminal phase.
        await assertAttemptLockReleased();
      });
      it("a spawn (takeover CLI) failure terminalizes with the FULL correct contract, diagnostics included", async () => {
        eligibleDesktopCohort();
        const controller = stagePackagedMacRestartWorld(undefined);
        writeOwnedSmAppServiceSubstrate();
        await seedParkedActivationAttempt("2.0.0");
        vi.mocked(registerHostLoginItem).mockResolvedValueOnce("not-found");
        vi.mocked(streamBundledTraycerCliJson).mockImplementation(
          async (options) => {
            if (options.args.includes("--takeover")) {
              throw new Error("takeover exploded");
            }
            return { data: { restarted: true, version: "2.0.0" } };
          },
        );

        const outcome = await controller.respawn(
          { kind: "background" },
          "force",
        );

        expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
        expect(outcome.kind).not.toBe("deferred");
        expect(takeoverCallArgv()).toBeDefined();
        expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
          expect.objectContaining({ args: RESTART_FORCE_ARGV }),
        );

        const committed = await readUpdateAttemptRecord(
          getHostFsLayout("production").rootDir,
        );
        expect(committed.kind).toBe("valid");
        if (committed.kind !== "valid") return;
        // #1: tombstone withdrawn - by final state, and BEFORE the
        // terminalizing commit specifically (see the mint-failure test's
        // comment for why the ordering assertion is the one that matters).
        expect(
          existsSync(hostStopIntentPath(getHostFsLayout("production").rootDir)),
        ).toBe(false);
        expect(committed.value.phase).toBe("failed");
        expect(terminalOrderEvents.events).toEqual([
          "clear-tombstone",
          "terminalize-commit",
        ]);
        const installVersion = readInstallRecordVersion("production");
        expect(installVersion).toBe("2.0.0");
        await assertAttemptLockReleased();
        // The durable attempt keeps the registration status.
        expect(committed.value.error?.message).toContain("not-found");
      });
    });

    it("regression guard: legacy (non-continuation) takeover recovery still passes NO adoption args", async () => {
      // activateInstalled releases the attempt lock before CLI takeover.
      // The child must contend normally because the parent can no longer
      // authorize adoption.
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      writePidMetadata("production", { version: "1.7.0", pid: process.pid });
      vi.mocked(waitForHostReady).mockResolvedValue({
        ready: true,
        version: "1.7.0",
        pid: 1,
        startedAt: "2026-01-01T00:00:00.000Z",
        reason: "ready",
      });
      vi.mocked(registerHostLoginItem).mockResolvedValue("not-found");
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: { restarted: true, version: "1.7.0" },
      });

      const outcome = await controller.activateInstalled(true, true);

      expect(outcome.kind).toBe("ok");
      const argv = takeoverCallArgv();
      expect(argv).toBeDefined();
      expect(argv).not.toContain("--attempt-adoption");
      // The mint mock was never even reached on this path.
      expect(writeAdoptionProofMock.write).not.toHaveBeenCalled();
    });
  });

  // `if-idle` mode never even calls
  // `routeForceRestartContinuation` - it is gated on `mode === "if-idle"`
  // BEFORE that call in `respawn()`'s body. Proven against the richest
  // continuation-route fixture available (an owned SMAppService substrate with a genuinely
  // parked, legally-resumable `waiting-to-activate` attempt) rather than a
  // bare no-record case, so this cannot pass merely because there was
  // nothing to continue.
  it("if-idle never reaches the force-restart continuation route: no notifyRespawning, no update-verify CLI call, and the parked record is untouched", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const lifecycle = fakeHostLifecycle();
    const controller = newControllerWithLifecycle(
      lifecycle,
      async () => true,
      undefined,
    );
    writeInstallRecord("production", {
      version: "2.0.0",
      runtimeVersion: "2.0.0",
    });
    writePidMetadata("production", { version: "2.0.0", pid: process.pid });
    writeOwnedSmAppServiceSubstrate();
    await seedParkedActivationAttempt("2.0.0");
    expect(await currentAttemptPhase()).toBe("waiting-to-activate");
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { activated: true },
    });

    const outcome = await controller.respawn({ kind: "background" }, "if-idle");

    expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
    expect(lifecycle.notifyRespawningCalls).toEqual([]);
    expect(streamBundledTraycerCliJson).toHaveBeenCalledTimes(1);
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: [
          "host",
          "restart",
          "--if-idle",
          "--defer-if-parked",
          "--lifecycle-origin",
          "desktop",
        ],
      }),
    );
    expect(streamBundledTraycerCliJson).not.toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.arrayContaining(["update-verify"]),
      }),
    );
    // The routing layer never touched the parked record - if-idle short-
    // circuits before `routeForceRestartContinuation` reads it at all, so
    // the seeded park is exactly where it started.
    expect(await currentAttemptPhase()).toBe("waiting-to-activate");
  });
});

// ---------------------------------------------------------------------------
// The lifecycle card's idle-gated service cycle
// (`respawn(intent, "if-idle")`), as distinct from the pre-existing forced
// path covered throughout the rest of this file. `--lifecycle-origin
// desktop` is `streamBundled`'s own addition (see the platform-matrix tests
// above), so every expected argv below carries it.
// ---------------------------------------------------------------------------
describe("respawn: if-idle mode", () => {
  const RESTART_IF_IDLE_ARGV = [
    "host",
    "restart",
    "--if-idle",
    "--defer-if-parked",
    "--lifecycle-origin",
    "desktop",
  ];
  const RESTART_FORCE_ARGV = [
    "host",
    "restart",
    "--force",
    "--defer-if-parked",
    "--lifecycle-origin",
    "desktop",
  ];

  it('spawns exactly "host restart --if-idle --defer-if-parked" once', async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { activated: true },
    });

    const outcome = await controller.respawn({ kind: "background" }, "if-idle");

    expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
    expect(streamBundledTraycerCliJson).toHaveBeenCalledTimes(1);
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({ args: RESTART_IF_IDLE_ARGV }),
    );
  });

  it("force mode still runs host restart --force --defer-if-parked", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { activated: true },
    });

    const outcome = await controller.respawn({ kind: "background" }, "force");

    expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
    expect(streamBundledTraycerCliJson).toHaveBeenCalledTimes(1);
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({ args: RESTART_FORCE_ARGV }),
    );
  });

  it("an E_HOST_BUSY CLI error classifies as busy, reloads the snapshot, and does not short-circuit a later force respawn's generation check", async () => {
    const lifecycle = fakeHostLifecycle();
    const controller = newControllerWithLifecycle(
      lifecycle,
      async () => true,
      undefined,
    );
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson)
      .mockRejectedValueOnce(new TraycerCliError("E_HOST_BUSY", "host busy"))
      .mockResolvedValueOnce({ data: { activated: true } });

    const busyOutcome = await controller.respawn(
      { kind: "background" },
      "if-idle",
    );

    expect(busyOutcome).toEqual({
      kind: "busy",
      continuation: "retry-with-force",
      message: expect.stringContaining("work in progress"),
    });
    expect(lifecycle.reloadSnapshotFromDisk).toHaveBeenCalled();

    // The busy cycle never activated, so it never bumped `respawnGeneration`
    // - a later force respawn must still run its OWN CLI restart rather than
    // being told the busy job already satisfied it.
    const forceOutcome = await controller.respawn(
      { kind: "background" },
      "force",
    );

    expect(forceOutcome).toEqual({ kind: "ok", value: { activated: true } });
    expect(streamBundledTraycerCliJson).toHaveBeenCalledTimes(2);
    expect(streamBundledTraycerCliJson).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ args: RESTART_FORCE_ARGV }),
    );
  });

  it("an if-idle respawn submitted while a force respawn for the same intent is in flight is NOT coalesced into it - two CLI runs, the second with the if-idle's own argv", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    const forceGate = deferred<void>();
    const seenArgv: (readonly string[])[] = [];
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      seenArgv.push(opts.args);
      if (opts.args.includes("--force")) {
        await forceGate.promise;
        throw new TraycerCliError("E_HOST_BUSY", "host busy");
      }
      return { data: { activated: true } };
    });

    // Different coalesce keys (`respawn:force:...` vs `respawn:if-idle:...`)
    // - a background force and a background if-idle for the SAME intent must
    // not join one another's promise the way two identical-mode respawns do
    // (see "two simultaneous respawn() calls execute the restart once"
    // above). The lane is still FIFO, so if-idle's body will not run its own
    // CLI call until force's job settles - which is exactly what the second
    // captured argv below proves happened, rather than a silent join.
    const force = controller.respawn({ kind: "background" }, "force");
    const ifIdle = controller.respawn({ kind: "background" }, "if-idle");
    await vi.waitFor(() => {
      expect(seenArgv).toHaveLength(1);
    });
    forceGate.resolve(undefined);

    const [forceOutcome, ifIdleOutcome] = await Promise.all([force, ifIdle]);

    expect(forceOutcome).toEqual({
      kind: "busy",
      continuation: "retry-with-force",
      message: expect.stringContaining("work in progress"),
    });
    expect(ifIdleOutcome).toEqual({ kind: "ok", value: { activated: true } });
    expect(seenArgv).toEqual([RESTART_FORCE_ARGV, RESTART_IF_IDLE_ARGV]);
  });

  it("a force respawn submitted while a same-intent if-idle respawn is still gated on its E_HOST_BUSY outcome is not short-circuited by a wrong generation bump on busy", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    const busyGate = deferred<void>();
    const seenArgv: (readonly string[])[] = [];
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      seenArgv.push(opts.args);
      if (opts.args.includes("--if-idle")) {
        await busyGate.promise;
        throw new TraycerCliError("E_HOST_BUSY", "host busy");
      }
      return { data: { activated: true } };
    });

    // `generationAtSubmit` is sampled synchronously at the TOP of `respawn`
    // (host-controller.ts:5228), before either call's body runs - so
    // submitting force here, WHILE if-idle is still gated on `busyGate`,
    // captures the SAME baseline generation for both. Both calls share the
    // controller's single `mutationTail`, so force's own body cannot start
    // until if-idle's has fully settled - meaning force's generation check
    // (:5256) always runs strictly AFTER if-idle's busy handling
    // (:5283-5285) has had its chance to (wrongly) bump
    // `respawnGeneration`. The sibling test above submits force only after
    // if-idle has already settled, so it cannot tell a correct "no bump on
    // busy" from a buggy "bump regardless of outcome" - this one can: a
    // wrong bump would make force see `respawnGeneration !==
    // generationAtSubmit` and short-circuit to a fabricated `{kind: "ok",
    // value: {activated: true}}` without ever issuing its own CLI restart.
    const ifIdle = controller.respawn({ kind: "background" }, "if-idle");
    await vi.waitFor(() => {
      expect(seenArgv).toHaveLength(1);
    });
    const force = controller.respawn({ kind: "background" }, "force");
    busyGate.resolve(undefined);

    const [ifIdleOutcome, forceOutcome] = await Promise.all([ifIdle, force]);

    expect(ifIdleOutcome).toEqual({
      kind: "busy",
      continuation: "retry-with-force",
      message: expect.stringContaining("work in progress"),
    });
    expect(forceOutcome).toEqual({ kind: "ok", value: { activated: true } });
    expect(seenArgv).toEqual([RESTART_IF_IDLE_ARGV, RESTART_FORCE_ARGV]);
  });
});

// Packaged macOS recovery must use the same attempt-aware CLI restart lane as
// the CLI-owned path. In particular, a parked activation continuation is a
// safe-stop (`restarted: false`), not permission for Desktop to activate the
// bytes currently on disk through SMAppService. The stream wrapper returns the
// command result in `data`; retain coverage for both its direct command shape
// and the nested `data` envelope seen when the runner forwards that envelope.
describe("packaged-mac recovery delegates safe-stop to the CLI", () => {
  it("respawn uses host restart --force and does not activate a direct safe-stop result", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const lifecycle = fakeHostLifecycle();
    const controller = newControllerWithLifecycle(
      lifecycle,
      async () => true,
      undefined,
    );
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { restarted: false },
    });

    await expect(
      controller.respawn({ kind: "background" }, "force"),
    ).resolves.toEqual({
      kind: "ok",
      value: { activated: false },
    });
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: [
          "host",
          "restart",
          "--force",
          "--defer-if-parked",
          "--lifecycle-origin",
          "desktop",
        ],
      }),
    );
    expect(waitForHostReady).not.toHaveBeenCalled();
    expect(registerHostLoginItem).not.toHaveBeenCalled();
    expect(runBundledTraycerCliJson).not.toHaveBeenCalled();
    expect(lifecycle.reloadSnapshotFromDisk).toHaveBeenCalledTimes(1);
  });

  it("recoverIfDown uses host restart and accepts a nested safe-stop envelope", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const lifecycle = fakeHostLifecycle();
    const controller = newControllerWithLifecycle(
      lifecycle,
      async () => false,
      undefined,
    );
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { data: { restarted: false } },
    });

    await expect(controller.recoverIfDown()).resolves.toEqual({
      kind: "ok",
      value: { activated: false },
    });
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: [
          "host",
          "restart",
          "--defer-if-parked",
          "--lifecycle-origin",
          "desktop",
        ],
      }),
    );
    expect(waitForHostReady).not.toHaveBeenCalled();
    expect(registerHostLoginItem).not.toHaveBeenCalled();
    expect(runBundledTraycerCliJson).not.toHaveBeenCalled();
    expect(lifecycle.reloadSnapshotFromDisk).toHaveBeenCalledTimes(1);
  });

  it("freePortAndRestart uses host free-port-and-restart and handles a direct safe-stop", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const lifecycle = fakeHostLifecycle();
    const controller = newControllerWithLifecycle(
      lifecycle,
      async () => true,
      undefined,
    );
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { restartedLabel: null },
    });

    await expect(
      controller.freePortAndRestart(1234, 5678, { kind: "background" }),
    ).resolves.toEqual({ kind: "ok", value: { activated: false } });
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: [
          "host",
          "free-port-and-restart",
          "--defer-if-parked",
          "--pid",
          "1234",
          "--port",
          "5678",
          "--lifecycle-origin",
          "desktop",
        ],
      }),
    );
    expect(waitForHostReady).not.toHaveBeenCalled();
    expect(registerHostLoginItem).not.toHaveBeenCalled();
    expect(runBundledTraycerCliJson).not.toHaveBeenCalled();
    expect(lifecycle.reloadSnapshotFromDisk).toHaveBeenCalledTimes(1);
  });

  // ---- The refusal shape, at every entry point that can produce it --------
  //
  // Check each call site separately. Omitting --defer-if-parked could
  // allow a stop without relaunch. A refusal must reach the user as a
  // deferral instead of a successful restart.
  it.each([
    [
      "respawn",
      [
        "host",
        "restart",
        "--force",
        "--defer-if-parked",
        "--lifecycle-origin",
        "desktop",
      ],
      async (c: HostController) => c.respawn({ kind: "background" }, "force"),
      true,
    ],
    [
      "recoverIfDown",
      ["host", "restart", "--defer-if-parked", "--lifecycle-origin", "desktop"],
      async (c: HostController) => c.recoverIfDown(),
      false,
    ],
    [
      "freePortAndRestart",
      [
        "host",
        "free-port-and-restart",
        "--defer-if-parked",
        "--pid",
        "1234",
        "--port",
        "5678",
        "--lifecycle-origin",
        "desktop",
      ],
      async (c: HostController) =>
        c.freePortAndRestart(1234, 5678, { kind: "background" }),
      true,
    ],
  ])(
    "%s passes --defer-if-parked and reports the command's refusal as deferred, not as a no-op ok",
    async (_label, expectedArgs, invoke, hostReachable) => {
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      const lifecycle = fakeHostLifecycle();
      const controller = newControllerWithLifecycle(
        lifecycle,
        async () => hostReachable,
        undefined,
      );
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: { restarted: false, deferredForParkedActivation: true },
      });

      const outcome = await invoke(controller);

      expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
        expect.objectContaining({ args: expectedArgs }),
      );
      expect(outcome).toEqual({
        kind: "deferred",
        message: expect.any(String),
      });
      // Nothing was activated and nothing was registered - a refusal touched
      // the machine as little as it claims to.
      expect(waitForHostReady).not.toHaveBeenCalled();
      expect(registerHostLoginItem).not.toHaveBeenCalled();
    },
  );

  // The negative control for the pair above: WITHOUT the deferral flag in the
  // response, the same `restarted:false` must still read as the safe-stop it
  // has always been. Without this, mapping every `restarted:false` to
  // `deferred` would satisfy all three tests above and silently reclassify a
  // real stop as "nothing happened".
  it("a safe-stop WITHOUT the deferral flag is still reported as ok/activated:false", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const lifecycle = fakeHostLifecycle();
    const controller = newControllerWithLifecycle(
      lifecycle,
      async () => true,
      undefined,
    );
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { restarted: false, deferredForParkedActivation: false },
    });

    await expect(
      controller.respawn({ kind: "background" }, "force"),
    ).resolves.toEqual({
      kind: "ok",
      value: { activated: false },
    });
  });
});

// ---------------------------------------------------------------------------
// recoverIfDown: head-of-lane suppression (no double-restart), and the busy/
// deferred/failed lock-contention outcome classes.
// ---------------------------------------------------------------------------
describe("recoverIfDown", () => {
  it("suppresses when a mutation already owns the host, checked before submission", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    const gate = deferred<{ data: unknown }>();
    vi.mocked(streamBundledTraycerCliJson).mockReturnValueOnce(gate.promise);

    const respawnPromise = controller.respawn({ kind: "background" }, "force");
    await flushMicrotasks();

    const recovered = await controller.recoverIfDown();
    expect(recovered).toEqual({ kind: "suppressed" });

    gate.resolve({ data: { activated: true } });
    await respawnPromise;
  });

  it("returns ok without restarting when the head-of-lane re-check finds the host already reachable", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });

    const outcome = await controller.recoverIfDown();
    expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
    expect(streamBundledTraycerCliJson).not.toHaveBeenCalled();
  });

  // Valid metadata and a live PID can outlast a responsive host. Check
  // that an unreachable endpoint still triggers recovery here.
  it("actually restarts when pid.json parses and the pid is alive but the endpoint probe reports unreachable", async () => {
    const controller = newControllerWithReachability(
      "production",
      async () => false,
    );
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: {
        installGeneration: "recover-command-generation",
        runtimeVersion: null,
        runtimeWasNull: true,
      },
    });
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue({
      outcome: "stamped",
    });

    const outcome = await controller.recoverIfDown();
    expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: [
          "host",
          "restart",
          "--defer-if-parked",
          "--lifecycle-origin",
          "desktop",
        ],
      }),
    );
  });

  it("deferred when the host was removed by the user", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    removePidMetadata("production");
    answerMacRemoval(async () => REMOVED);
    await expect(controller.removeTraycer()).resolves.toMatchObject({
      kind: "ok",
      value: { removedHost: true },
    });

    const outcome = await controller.recoverIfDown();
    expect(outcome).toEqual({
      kind: "deferred",
      message: "Host was removed by the user.",
    });
  });

  it("maps E_CLI_LOCK_BUSY on a CLI-owned restart to a deferred outcome (recoverIfDown is a manual-invoke-shaped intent, not convergeReady)", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    removePidMetadata("production");
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValue(
      new TraycerCliError("E_CLI_LOCK_BUSY", "lock busy"),
    );

    const outcome = await controller.recoverIfDown();
    expect(outcome).toEqual({
      kind: "deferred",
      message: "Another Traycer process is managing the host.",
    });
  });

  it("an unclassified CLI failure on a CLI-owned restart maps to failed, not busy", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    removePidMetadata("production");
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValue(
      new Error("connection refused"),
    );

    const outcome = await controller.recoverIfDown();
    expect(outcome).toEqual({
      kind: "failed",
      message: "connection refused",
      errorCode: null,
    });
  });

  // If the runtime stamp was missing, clear activation debt after readiness
  // using the generation the CLI attested under its restart lock.
  it("stamps immediately after its own restart when the pre-cycle record is null-runtime", async () => {
    const controller = newControllerWithReachability(
      "production",
      async () => false,
    );
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: null,
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: {
        installGeneration: "free-port-command-generation",
        runtimeVersion: null,
        runtimeWasNull: true,
      },
    });

    await controller.recoverIfDown();

    expect(runBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.arrayContaining(["host", "stamp-runtime"]),
    );
  });
});

// ---------------------------------------------------------------------------
// After a CLI restart, freePortAndRestart must try to stamp a missing
// runtime once ready, using the generation attested under the restart lock.
// ---------------------------------------------------------------------------
describe("freePortAndRestart (CLI-owned)", () => {
  it("stamps immediately after its own restart when the pre-cycle record is null-runtime", async () => {
    const controller = newControllerWithReachability(
      "production",
      async () => false,
    );
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: null,
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: {
        installGeneration: "free-port-command-generation",
        runtimeVersion: null,
        runtimeWasNull: true,
      },
    });
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue({
      outcome: "stamped",
    });

    const outcome = await controller.freePortAndRestart(null, null, {
      kind: "background",
    });

    expect(outcome.kind).toBe("ok");
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: [
          "host",
          "free-port-and-restart",
          "--defer-if-parked",
          "--lifecycle-origin",
          "desktop",
        ],
      }),
    );
    expect(runBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.arrayContaining(["host", "stamp-runtime"]),
    );
  });
});

// ---------------------------------------------------------------------------
// A restart on packaged macOS when launchd has NO host job to restart.
//
// With the SMAppService job ai.traycer.host.agent unloaded, CLI restart
// can target ai.traycer.host even on machines that never had that label.
//
// The login item's status cannot see this: a `launchctl bootout` unloads the
// job while the BTM record still reads `enabled`. So the controller asks
// launchd itself (`readHostLaunchdJobs`), and only when packaged macOS, no host
// serving, and BOTH labels absent does it register the login item again -
// which loads the agent and starts a host - instead of the CLI restart.
// Anything else, an unanswerable probe included, restarts through the CLI
// exactly as before.
// ---------------------------------------------------------------------------
describe("restart with no launchd job to restart (packaged macOS, neither host label loaded)", () => {
  const RESTART_FORCE_ARGV = [
    "host",
    "restart",
    "--force",
    "--defer-if-parked",
    "--lifecycle-origin",
    "desktop",
  ];

  // Every CLI command this controller spawned, through either wrapper. A
  // restart that went through the CLI shows up here whichever one carried it.
  function spawnedCliCommands(): readonly (readonly string[])[] {
    return [
      ...vi
        .mocked(streamBundledTraycerCliJson)
        .mock.calls.map((call) => call[0].args),
      ...vi.mocked(runBundledTraycerCliJson).mock.calls.map((call) => call[0]),
    ];
  }

  function spawnedRestarts(): readonly (readonly string[])[] {
    return spawnedCliCommands().filter((args) => args.includes("restart"));
  }

  // Registration waits for a real host-start lease. The mock acts as the
  // supervisor to consume the lease and acknowledge spawn so these tests
  // can exercise routing. The admission protocol is covered separately in
  // registration-fallback-host-start-grant.test.ts.
  async function acknowledgeRealStartGrant(): Promise<void> {
    const home = getHostFsLayout("production").rootDir;
    const serviceLabel = smAppServiceAgentLabelId(
      labelForEnvironment("production").id,
    );
    // The real nonce, not `null`: a nonce-less labelled consume against a
    // LIVE, non-expired, non-orphaned proof is unconditionally REFUSED
    // (`shared/host-start-adoption/index.ts`'s labelled-consume path), never
    // `absent` and never a `grant` - which is exactly the timeout this
    // helper exists to prevent. The real launcher discovers this same nonce
    // via the CLI's `adoption-nonce` command before calling
    // `host start --adoption-nonce <nonce>`, so this must match.
    const adoptionNonce = await readHostStartAdoptionNonce(home, serviceLabel);
    const consumed = await consumeHostStartAdoption(
      home,
      serviceLabel,
      adoptionNonce,
    );
    if (consumed.kind === "grant") {
      await consumed.grant.acknowledgeSpawn();
    }
  }

  // The world the field report describes: packaged macOS with an install on
  // disk, no host serving (no pid.json, endpoint unreachable), and launchd
  // answering not-found for both labels while the login item still reads
  // `enabled`. Readiness is mocked ready, at the runtime the install record
  // names, so a completed registration reads as an activation.
  function stageNoLaunchdJobWorld(): {
    readonly controller: HostController;
    readonly lifecycle: HostControllerHostLifecycle;
  } {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    vi.mocked(readHostLaunchdJobs).mockResolvedValue("neither-loaded");
    vi.mocked(readHostLoginItemStatus).mockReturnValue("enabled");
    vi.mocked(registerHostLoginItem).mockImplementation(async () => {
      await acknowledgeRealStartGrant();
      return "enabled";
    });
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.7.0",
      pid: 4242,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });
    const lifecycle = fakeHostLifecycle();
    const controller = newControllerWithLifecycle(
      lifecycle,
      async () => false,
      undefined,
    );
    return { controller, lifecycle };
  }

  // Direct JSON write, the shape `F3` seeds for its fall-through rows: a
  // record the restart's own continuation routing leaves alone.
  function writeNonterminalAttemptRecord(fields: {
    readonly phase: HostUpdateAttemptPhase;
    readonly execution: HostUpdateAttemptExecution;
    readonly continuation: "resume-apply" | "activate" | null;
  }): void {
    const layout = getHostFsLayout("production");
    mkdirSync(layout.rootDir, { recursive: true });
    writeFileSync(
      updateAttemptRecordPath(layout.rootDir),
      JSON.stringify({
        schemaVersion: 2,
        attemptId: "no-job-attempt-1",
        generation: 1,
        sequence: 1,
        trigger: "manual",
        targetVersion: "2.0.0",
        phase: fields.phase,
        execution: fields.execution,
        continuation: fields.continuation,
        progress: null,
        startedAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        completedAt: null,
        error: null,
      }),
    );
  }

  describe("stopped host start", () => {
    const intent = {
      kind: "user-repair",
      targetHostId: "local-host",
      guard: async () => ({ kind: "proceed" as const }),
    } as const;

    function generation(status: HostStartStatus | null): string {
      if (!status?.installGeneration)
        throw new Error("Expected an installed host generation");
      return status.installGeneration;
    }

    it("starts through guarded registration without a restart or force", async () => {
      const { controller } = stageNoLaunchdJobWorld();
      const status = await controller.getHostStartStatus();
      expect(status).toMatchObject({
        state: "stopped",
        installedVersion: "1.7.0",
        reason: null,
        fallbackDisabled: false,
      });
      expect(
        await controller.respawn(intent, {
          kind: "start",
          expectedInstallGeneration: generation(status),
        }),
      ).toEqual({
        kind: "ok",
        value: { activated: true },
      });
      expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
      expect(spawnedRestarts()).toEqual([]);
      expect(streamBundledTraycerCliJson).not.toHaveBeenCalled();
    });

    it.each([
      "process",
      "supervisor",
      "job",
      "approval",
      "removed",
      "unreadable",
      "update",
      "unconfirmed repair",
    ] as const)("refuses a stale start on %s evidence", async (condition) => {
      const { controller } = stageNoLaunchdJobWorld();
      switch (condition) {
        case "process":
          writePidMetadata("production", {
            version: "1.5.5",
            pid: process.pid,
          });
          break;
        case "supervisor":
          SUPERVISOR_RUN_PORT.supervisorProvenGone.mockResolvedValue(false);
          break;
        case "job":
          vi.mocked(readHostLaunchdJobs).mockResolvedValue("indeterminate");
          break;
        case "approval":
          vi.mocked(readHostStartLoginItemStatus).mockReturnValue(
            "requires-approval",
          );
          break;
        case "unreadable":
          vi.mocked(readHostStartLoginItemStatus).mockReturnValue(null);
          break;
        case "removed":
          await markHostRemovedByUser();
          break;
        case "update":
          writeNonterminalAttemptRecord({
            phase: "waiting-to-activate",
            execution: "parked",
            continuation: "activate",
          });
          break;
        case "unconfirmed repair":
          break;
      }
      const status = await controller.getHostStartStatus();
      if (condition === "approval")
        expect(status?.reason).toBe("requires-approval");
      if (["process", "supervisor", "job", "unreadable"].includes(condition)) {
        expect(status?.state).toBe("indeterminate");
      }
      const result = await controller.respawn(intent, {
        kind: condition === "unconfirmed repair" ? "enable-fallback" : "start",
        expectedInstallGeneration: generation(status),
      });
      expect(result.kind).toBe("deferred");
      expect(registerHostLoginItem).not.toHaveBeenCalled();
      expect(streamBundledTraycerCliJson).not.toHaveBeenCalled();
      expect(spawnedRestarts()).toEqual([]);
    });

    it("rechecks the empty slot inside the registration lock", async () => {
      const { controller } = stageNoLaunchdJobWorld();
      const status = await controller.getHostStartStatus();
      vi.mocked(readHostLaunchdJobs)
        .mockResolvedValueOnce("neither-loaded")
        .mockResolvedValue("loaded");
      expect(
        (
          await controller.respawn(intent, {
            kind: "start",
            expectedInstallGeneration: generation(status),
          })
        ).kind,
      ).toBe("deferred");
      expect(registerHostLoginItem).not.toHaveBeenCalled();
      expect(streamBundledTraycerCliJson).not.toHaveBeenCalled();
    });

    it.each(["not-registered", "enabled-without-job"] as const)(
      "requires a readable non-approval login item status before %s can take over",
      async (registrationResult) => {
        const { controller } = stageNoLaunchdJobWorld();
        vi.mocked(registerHostLoginItem).mockImplementation(async () => {
          vi.mocked(readHostStartLoginItemStatus).mockReturnValue(null);
          return registrationResult;
        });
        const status = await controller.getHostStartStatus();
        const result = await controller.respawn(intent, {
          kind: "start",
          expectedInstallGeneration: generation(status),
        });
        expect(result.kind).toBe("deferred");
        expect(streamBundledTraycerCliJson).not.toHaveBeenCalled();

        vi.mocked(readHostStartLoginItemStatus).mockReturnValue("enabled");
        vi.mocked(registerHostLoginItem).mockImplementation(async () => {
          vi.mocked(readHostStartLoginItemStatus).mockReturnValue(
            "requires-approval",
          );
          return registrationResult;
        });
        const approval = await controller.respawn(intent, {
          kind: "start",
          expectedInstallGeneration: generation(status),
        });
        expect(approval).toMatchObject({
          kind: "failed",
          errorCode: "E_HOST_LOGIN_ITEM_APPROVAL_REQUIRED",
        });
        expect(streamBundledTraycerCliJson).not.toHaveBeenCalled();
      },
    );

    it("retains the missing job after activation and enables only on a separate down-only repair", async () => {
      const { controller } = stageNoLaunchdJobWorld();
      vi.mocked(registerHostLoginItem).mockResolvedValue("enabled-without-job");
      vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
        new TraycerCliError(
          "E_HOST_FALLBACK_DISABLED",
          "sudo launchctl bootstrap exited 5",
        ),
      );
      const outcome = await controller.activateInstalled(false, true);
      expect(outcome).toMatchObject({
        kind: "failed",
        errorCode: "E_HOST_FALLBACK_DISABLED",
      });
      expect(JSON.stringify(outcome)).not.toContain("sudo");
      const status = await controller.getHostStartStatus();
      expect(status).toMatchObject({
        state: "stopped",
        reason: "enabled-without-job",
        fallbackDisabled: true,
      });
      const confirmed = generation(status);
      expect(
        await controller.respawn(intent, {
          kind: "enable-fallback",
          expectedInstallGeneration: confirmed,
        }),
      ).toEqual({
        kind: "ok",
        value: { activated: true },
      });
      expect(
        vi
          .mocked(streamBundledTraycerCliJson)
          .mock.calls.map(([request]) => request.args),
      ).toEqual([
        [
          "host",
          "service",
          "install",
          "--takeover",
          "--lifecycle-origin",
          "desktop",
        ],
        [
          "host",
          "service",
          "install",
          "--takeover",
          "--only-if-host-down",
          "--enable-disabled-fallback",
          "--expect-install-generation",
          confirmed,
          "--lifecycle-origin",
          "desktop",
        ],
      ]);
      expect(
        vi.mocked(streamBundledTraycerCliJson).mock.calls.at(-1)?.[0].env,
      ).toEqual({
        TRAYCER_DESKTOP_HOST_REMOVAL_STATE_PATH: hostRemovalStatePath(),
      });
      expect((await controller.getHostStartStatus())?.fallbackDisabled).toBe(
        false,
      );
    });

    it("reports a failed fallback once, then the recovery the person started", async () => {
      const capture = vi.fn();
      markSentryEnabled(capture);
      const { controller } = stageNoLaunchdJobWorld();
      vi.mocked(registerHostLoginItem).mockResolvedValue("enabled-without-job");
      const refusal = new TraycerCliError(
        "E_HOST_FALLBACK_DISABLED",
        "sudo launchctl bootstrap exited 5",
      );
      vi.mocked(streamBundledTraycerCliJson)
        .mockRejectedValueOnce(refusal)
        .mockRejectedValueOnce(refusal);
      await controller.activateInstalled(false, true);
      await controller.activateInstalled(false, true);
      const failed = [
        "Host fallback failed",
        {
          level: "warning",
          tags: {
            "host.registration_status": "enabled-without-job",
            "host.fallback_failure": "E_HOST_FALLBACK_DISABLED",
          },
        },
      ];
      expect(capture.mock.calls).toEqual([failed]);

      await controller.respawn(intent, {
        kind: "enable-fallback",
        expectedInstallGeneration: generation(
          await controller.getHostStartStatus(),
        ),
      });
      expect(capture.mock.calls).toEqual([
        failed,
        [
          "Host fallback recovered",
          {
            level: "info",
            tags: {
              "host.registration_status": "enabled-without-job",
              "host.fallback_recovery": "fallback-enabled-by-user",
            },
          },
        ],
      ]);
    });

    it("reports a fallback that starts the host by itself", async () => {
      const capture = vi.fn();
      markSentryEnabled(capture);
      const { controller } = stageNoLaunchdJobWorld();
      vi.mocked(registerHostLoginItem).mockResolvedValue("enabled-without-job");
      expect(await controller.activateInstalled(false, true)).toMatchObject({
        kind: "ok",
      });
      expect(capture.mock.calls).toEqual([
        [
          "Host fallback recovered",
          {
            level: "info",
            tags: {
              "host.registration_status": "enabled-without-job",
              "host.fallback_recovery": "fallback",
            },
          },
        ],
      ]);
    });

    it("reports a fallback without a confirmed host, its late recovery and the next failure", async () => {
      const capture = vi.fn();
      markSentryEnabled(capture);
      stageNoLaunchdJobWorld();
      const controller = newController("production");
      vi.mocked(registerHostLoginItem).mockResolvedValue("enabled-without-job");
      vi.mocked(waitForHostReady).mockResolvedValue({
        ready: false,
        version: null,
        pid: null,
        startedAt: null,
        reason: "pid metadata never appeared",
      });
      const unconfirmed = [
        "Host fallback failed",
        {
          level: "warning",
          tags: {
            "host.registration_status": "enabled-without-job",
            "host.fallback_failure": "host-unconfirmed",
          },
        },
      ];
      expect(await controller.activateInstalled(false, true)).toMatchObject({
        kind: "failed",
      });
      expect((await controller.getHostStartStatus())?.fallbackDisabled).toBe(
        false,
      );
      expect(capture.mock.calls).toEqual([unconfirmed]);

      writePidMetadata("production", { version: "1.7.0", pid: process.pid });
      await controller.getHostStartStatus();
      await controller.getHostStartStatus();
      const recovered = [
        "Host fallback recovered",
        {
          level: "info",
          tags: {
            "host.registration_status": "enabled-without-job",
            "host.fallback_recovery": "reachable-again",
          },
        },
      ];
      expect(capture.mock.calls).toEqual([unconfirmed, recovered]);

      rmSync(getHostFsLayout("production").pidMetadataFile);
      await controller.activateInstalled(false, true);
      expect(capture.mock.calls).toEqual([unconfirmed, recovered, unconfirmed]);
    });

    it("reports one recovery when the host is seen running before the takeover returns", async () => {
      const capture = vi.fn();
      markSentryEnabled(capture);
      stageNoLaunchdJobWorld();
      const controller = newController("production");
      vi.mocked(registerHostLoginItem).mockResolvedValue("enabled-without-job");
      vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
        new TraycerCliError("E_HOST_FALLBACK_DISABLED", "disabled"),
      );
      await controller.activateInstalled(false, true);
      capture.mockClear();

      vi.mocked(streamBundledTraycerCliJson).mockImplementationOnce(
        async () => {
          writePidMetadata("production", {
            version: "1.7.0",
            pid: process.pid,
          });
          expect((await controller.getHostStartStatus())?.state).toBe(
            "running",
          );
          return { data: {} };
        },
      );
      expect(await controller.activateInstalled(false, true)).toMatchObject({
        kind: "ok",
      });
      await controller.getHostStartStatus();
      expect(capture.mock.calls).toEqual([
        [
          "Host fallback recovered",
          {
            level: "info",
            tags: {
              "host.registration_status": "enabled-without-job",
              "host.fallback_recovery": "fallback",
            },
          },
        ],
      ]);
    });

    it("stays silent when a busy host holds the fallback back", async () => {
      const capture = vi.fn();
      markSentryEnabled(capture);
      const { controller } = stageNoLaunchdJobWorld();
      vi.mocked(registerHostLoginItem).mockResolvedValue("enabled-without-job");
      vi.mocked(streamBundledTraycerCliJson).mockRejectedValue(
        new TraycerCliError("E_HOST_BUSY", "busy"),
      );
      expect(await controller.activateInstalled(false, true)).toMatchObject({
        kind: "busy",
      });
      expect(capture).not.toHaveBeenCalled();
    });

    it("reports a host that comes back without the fallback", async () => {
      const capture = vi.fn();
      markSentryEnabled(capture);
      const { controller } = stageNoLaunchdJobWorld();
      vi.mocked(registerHostLoginItem).mockResolvedValue("enabled-without-job");
      vi.mocked(streamBundledTraycerCliJson).mockRejectedValue(
        new TraycerCliError("E_HOST_FALLBACK_DISABLED", "disabled"),
      );
      await controller.activateInstalled(false, true);
      capture.mockClear();
      await controller["publishReachableHostSnapshot"]();
      await controller["publishReachableHostSnapshot"]();
      expect(capture.mock.calls).toEqual([
        [
          "Host fallback recovered",
          {
            level: "info",
            tags: {
              "host.registration_status": "enabled-without-job",
              "host.fallback_recovery": "reachable-again",
            },
          },
        ],
      ]);
    });

    it("keeps the version committed by Update and refuses consent after approval, an update or the install changes", async () => {
      const { controller } = stageNoLaunchdJobWorld();
      const record = { version: "1.8.0", runtimeVersion: "1.8.0" };
      writeStagedRecord("production", record.version, record.runtimeVersion);
      vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
        availableSnapshotFixture(record.version, [record.version]),
      );
      vi.mocked(registerHostLoginItem).mockResolvedValue("enabled-without-job");
      vi.mocked(streamBundledTraycerCliJson).mockImplementation(
        async ({ args }) => {
          if (args.includes("apply")) {
            writeInstallRecord("production", record);
            return {
              data: {
                outcome: "applied",
                record,
                runningActivated: false,
                installGeneration: null,
              },
            };
          }
          if (args.includes("--takeover"))
            throw new TraycerCliError("E_HOST_FALLBACK_DISABLED", "disabled");
          return { data: {} };
        },
      );
      expect(await controller.applyStaged("manual", false)).toMatchObject({
        kind: "failed",
        errorCode: "E_HOST_FALLBACK_DISABLED",
      });
      const status = await controller.getHostStartStatus();
      expect(status).toMatchObject({
        installedVersion: record.version,
        fallbackDisabled: true,
      });
      const consent = {
        kind: "enable-fallback",
        expectedInstallGeneration: generation(status),
      } as const;
      vi.mocked(readHostStartLoginItemStatus).mockReturnValueOnce(
        "requires-approval",
      );
      expect((await controller.respawn(intent, consent)).kind).toBe("deferred");
      writeNonterminalAttemptRecord({
        phase: "applying",
        execution: "active",
        continuation: null,
      });
      expect((await controller.respawn(intent, consent)).kind).toBe("deferred");
      writeInstallRecord("production", {
        ...record,
        installId: "another-install",
      });
      expect((await controller.getHostStartStatus())?.fallbackDisabled).toBe(
        false,
      );
      expect(
        vi
          .mocked(streamBundledTraycerCliJson)
          .mock.calls.some(([request]) =>
            request.args.includes("--enable-disabled-fallback"),
          ),
      ).toBe(false);
    });

    it.each(["status", "publication"] as const)(
      "keeps newer takeover evidence when a stale %s read completes",
      async (read) => {
        const { controller, lifecycle } = stageNoLaunchdJobWorld();
        const blocked = deferred<void>();
        const resume = deferred<void>();
        if (read === "status") {
          statusReadGate.hold = async (source) => {
            if (source === "removed-by-user") {
              statusReadGate.hold = null;
              blocked.resolve();
              await resume.promise;
            }
          };
        } else {
          const snapshot = await lifecycle.reloadSnapshotFromDisk();
          vi.mocked(lifecycle.reloadSnapshotFromDisk).mockImplementationOnce(
            async () => {
              blocked.resolve();
              await resume.promise;
              return snapshot;
            },
          );
        }
        const earlier =
          read === "status"
            ? controller.getHostStartStatus()
            : controller["publishReachableHostSnapshot"]();
        await blocked.promise;
        vi.mocked(registerHostLoginItem).mockResolvedValue(
          "enabled-without-job",
        );
        vi.mocked(streamBundledTraycerCliJson).mockRejectedValue(
          new TraycerCliError("E_HOST_FALLBACK_DISABLED", "disabled"),
        );
        await controller.activateInstalled(false, true);
        expect((await controller.getHostStartStatus())?.fallbackDisabled).toBe(
          true,
        );
        if (read === "status") await markHostRemovedByUser();
        resume.resolve();
        await earlier;
        if (read === "status") await clearHostRemovedByUser();
        expect((await controller.getHostStartStatus())?.fallbackDisabled).toBe(
          true,
        );
      },
    );

    it("rejects consent for generation A after the installed generation changes to B", async () => {
      const { controller } = stageNoLaunchdJobWorld();
      vi.mocked(registerHostLoginItem).mockResolvedValue("enabled-without-job");
      vi.mocked(streamBundledTraycerCliJson).mockRejectedValue(
        new TraycerCliError("E_HOST_FALLBACK_DISABLED", "disabled"),
      );
      await controller.activateInstalled(false, true);
      const offer = await controller.getHostStartStatus();
      expect(offer?.fallbackDisabled).toBe(true);
      const generationA = generation(offer);
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
        installId: "generation-b",
      });
      await controller.activateInstalled(false, true);
      vi.mocked(registerHostLoginItem).mockClear();
      const generationB = await controller.getHostStartStatus();
      expect(generationB?.installGeneration).not.toBe(generationA);
      expect(generationB?.fallbackDisabled).toBe(true);

      const staleConsent = await controller.respawn(intent, {
        kind: "enable-fallback",
        expectedInstallGeneration: generationA,
      });
      expect(staleConsent.kind).toBe("deferred");
      expect(registerHostLoginItem).not.toHaveBeenCalled();
      expect(
        vi
          .mocked(streamBundledTraycerCliJson)
          .mock.calls.filter(([request]) =>
            request.args.includes("--enable-disabled-fallback"),
          ),
      ).toHaveLength(0);
    });

    it("does not deduplicate stale generation A with a fresh generation B Start", async () => {
      const { controller } = stageNoLaunchdJobWorld();
      const statusA = await controller.getHostStartStatus();
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
        installId: "generation-b",
      });
      const statusB = await controller.getHostStartStatus();
      expect(generation(statusB)).not.toBe(generation(statusA));
      const [startA, startB] = await Promise.all([
        controller.respawn(intent, {
          kind: "start",
          expectedInstallGeneration: generation(statusA),
        }),
        controller.respawn(intent, {
          kind: "start",
          expectedInstallGeneration: generation(statusB),
        }),
      ]);
      expect(startA.kind).toBe("deferred");
      expect(startB.kind).toBe("ok");
      expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
    });

    it.each(["enabled-without-job", "parked"] as const)(
      "binds the %s Start takeover to the installation without enabling the fallback",
      async (registration) => {
        const { controller } = stageNoLaunchdJobWorld();
        vi.mocked(registerHostLoginItem).mockResolvedValue(registration);
        if (registration === "parked") {
          vi.mocked(readHostLoginItemStatus).mockReturnValue("not-found");
          vi.mocked(readHostStartLoginItemStatus).mockReturnValue("not-found");
          vi.mocked(readParkedRegistrationTakeover).mockResolvedValue({
            kind: "takeover",
            status: "not-found",
          });
        }
        vi.mocked(streamBundledTraycerCliJson).mockRejectedValue(
          new TraycerCliError("E_SERVICE_CONTROL_FAILED", "bootstrap exited 5"),
        );
        const expectedInstallGeneration = generation(
          await controller.getHostStartStatus(),
        );
        const outcome = await controller.respawn(intent, {
          kind: "start",
          expectedInstallGeneration,
        });
        expect(outcome.kind).toBe("failed");
        expect(await controller.getHostStartStatus()).toMatchObject({
          reason:
            registration === "parked" ? "registration-failed" : registration,
          fallbackDisabled: false,
        });
        expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
          expect.objectContaining({
            args: [
              "host",
              "service",
              "install",
              "--takeover",
              "--only-if-host-down",
              "--expect-install-generation",
              expectedInstallGeneration,
              "--lifecycle-origin",
              "desktop",
            ],
          }),
        );
      },
    );

    it("defers a parked Start when the login item remains enabled", async () => {
      const { controller } = stageNoLaunchdJobWorld();
      vi.mocked(registerHostLoginItem).mockResolvedValue("parked");
      const status = await controller.getHostStartStatus();
      const outcome = await controller.respawn(intent, {
        kind: "start",
        expectedInstallGeneration: generation(status),
      });

      expect(outcome.kind).toBe("deferred");
      expect(streamBundledTraycerCliJson).not.toHaveBeenCalled();
      expect(spawnedRestarts()).toEqual([]);
    });
  });

  describe("respawn", () => {
    it("registers the login item again INSTEAD of the CLI restart, and reports the activation", async () => {
      const { controller } = stageNoLaunchdJobWorld();

      const outcome = await controller.respawn({ kind: "background" }, "force");

      expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
      expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
      // The CLI's relaunch can only kickstart a label launchd has loaded; with
      // neither loaded it can only fail, so it must not be asked.
      expect(spawnedRestarts()).toEqual([]);
      expect(waitForHostReady).toHaveBeenCalledTimes(1);
    });

    it("counts the registration as the completed restart: a respawn queued behind it reports it done and registers nothing more", async () => {
      // `respawnGeneration` bumps on an ok+activated outcome whichever route
      // produced it. The two intents are different lane jobs (the coalesce key
      // is intent-discriminated), so the second is not joined to the first;
      // only the generation stops it from registering - and so booting the
      // host out of - a host the first job just brought up.
      const { controller } = stageNoLaunchdJobWorld();
      const registerGate = deferred<void>();
      vi.mocked(registerHostLoginItem).mockImplementation(async () => {
        await registerGate.promise;
        await acknowledgeRealStartGrant();
        return "enabled";
      });

      const watched = controller.respawn(
        {
          kind: "user-repair",
          targetHostId: "local-host",
          guard: () => Promise.resolve({ kind: "proceed" }),
        },
        "force",
      );
      const background = controller.respawn({ kind: "background" }, "force");
      registerGate.resolve();

      await expect(watched).resolves.toEqual({
        kind: "ok",
        value: { activated: true },
      });
      await expect(background).resolves.toEqual({
        kind: "ok",
        value: { activated: true },
      });
      expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
      expect(spawnedRestarts()).toEqual([]);
    });

    it("does not register a login item the user switched off, and reports the approval guidance instead", async () => {
      // A login item switched off in System Settings reads `requires-approval`
      // and launchd unloads its agent, which is this same neither-loaded state.
      // Turning it back on is the user's to do, so nothing is registered and
      // no restart is attempted.
      const { controller, lifecycle } = stageNoLaunchdJobWorld();
      vi.mocked(readHostLoginItemStatus).mockReturnValue("requires-approval");

      const outcome = await controller.respawn({ kind: "background" }, "force");

      expect(outcome).toEqual({
        kind: "failed",
        errorCode: null,
        message: expect.stringContaining("disabled by macOS"),
      });
      if (outcome.kind === "failed") {
        expect(outcome.message).toContain("Login Items");
      }
      expect(registerHostLoginItem).not.toHaveBeenCalled();
      expect(spawnedRestarts()).toEqual([]);
      // A failure heals the renderer snapshot the restart announcement cleared.
      expect(lifecycle.reloadSnapshotFromDisk).toHaveBeenCalled();
    });

    it.each(["loaded", "indeterminate"] as const)(
      "restarts through the CLI exactly as before when launchd reads %s",
      async (jobs) => {
        const { controller } = stageNoLaunchdJobWorld();
        vi.mocked(readHostLaunchdJobs).mockResolvedValue(jobs);
        vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
          data: { restarted: false },
        });

        const outcome = await controller.respawn(
          { kind: "background" },
          "force",
        );

        // Only `neither-loaded` is acted on: a job launchd has, or a probe that
        // could not answer, is no evidence there is nothing to restart.
        expect(outcome).toEqual({ kind: "ok", value: { activated: false } });
        expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
          expect.objectContaining({ args: RESTART_FORCE_ARGV }),
        );
        expect(readHostLaunchdJobs).toHaveBeenCalledTimes(1);
        expect(registerHostLoginItem).not.toHaveBeenCalled();
      },
    );

    it("restarts through the CLI, without asking launchd, when a host is reachable", async () => {
      // `neither-loaded` is staged so that a controller which asked launchd
      // anyway would take the register route and redden the CLI assertion.
      // A serving host has a job by definition, and the probe is a subprocess
      // per restart: not spent where its answer cannot matter.
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
      vi.mocked(readHostLaunchdJobs).mockResolvedValue("neither-loaded");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      writePidMetadata("production", { version: "1.7.0", pid: process.pid });
      const controller = newControllerWithLifecycle(
        fakeHostLifecycle(),
        async () => true,
        undefined,
      );
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: { restarted: false },
      });

      await controller.respawn({ kind: "background" }, "force");

      expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
        expect.objectContaining({ args: RESTART_FORCE_ARGV }),
      );
      expect(readHostLaunchdJobs).not.toHaveBeenCalled();
      expect(registerHostLoginItem).not.toHaveBeenCalled();
    });

    it("restarts through the CLI, without asking launchd, when the host is not managed through the login item", async () => {
      // Linux and Windows have no launchd, and a CLI-owned macOS host is not
      // Desktop's to register: both restart through the CLI as they always did.
      vi.mocked(hostManagesHostLoginItem).mockResolvedValue(false);
      vi.mocked(readHostLaunchdJobs).mockResolvedValue("neither-loaded");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      const controller = newControllerWithLifecycle(
        fakeHostLifecycle(),
        async () => false,
        undefined,
      );
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: { restarted: false },
      });

      await controller.respawn({ kind: "background" }, "force");

      expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
        expect.objectContaining({ args: RESTART_FORCE_ARGV }),
      );
      expect(readHostLaunchdJobs).not.toHaveBeenCalled();
      expect(registerHostLoginItem).not.toHaveBeenCalled();
    });

    // The register route must keep what `--defer-if-parked` protects: a parked
    // or active update reserves its own activation, and re-registering would
    // activate whichever bytes are on disk. The register cycle's
    // `desktop-activation-maintenance` admission refuses while an attempt is
    // non-terminal, under the lock the CLI's flag reads.
    it.each([
      [
        "a pre-apply park",
        "waiting-for-work",
        "parked",
        "resume-apply",
        HOST_UPDATE_NOTICES.waitingForWork,
      ],
      [
        "a parked activation",
        "waiting-to-activate",
        "parked",
        "activate",
        HOST_UPDATE_NOTICES.waitingToActivate,
      ],
      [
        "an active apply",
        "applying",
        "active",
        null,
        HOST_UPDATE_NOTICES.inProgress,
      ],
    ] as const)(
      "explains the delay and registers nothing over %s",
      async (_name, phase, execution, continuation, message) => {
        const { controller } = stageNoLaunchdJobWorld();
        writeNonterminalAttemptRecord({ phase, execution, continuation });

        const outcome = await controller.respawn(
          { kind: "background" },
          "force",
        );

        expect(outcome).toEqual({ kind: "deferred", message });
        expect(registerHostLoginItem).not.toHaveBeenCalled();
        expect(spawnedRestarts()).toEqual([]);
      },
    );

    it("still defers a parked update under desktop-activation-maintenance when the login-item status is not-found", async () => {
      // A `not-found` leg now admits a real register cycle when activation is
      // otherwise safe (covered in host-login-item.test.ts). It must not
      // weaken the separate update-attempt admission: this parked update owns
      // activation, so respawn cannot re-register whichever bytes happen to
      // be on disk.
      const { controller } = stageNoLaunchdJobWorld();
      vi.mocked(readHostLoginItemStatus).mockReturnValue("not-found");
      writeNonterminalAttemptRecord({
        phase: "waiting-to-activate",
        execution: "parked",
        continuation: "activate",
      });

      const outcome = await controller.respawn({ kind: "background" }, "force");

      expect(outcome).toEqual({
        kind: "deferred",
        message: HOST_UPDATE_NOTICES.waitingToActivate,
      });
      expect(registerHostLoginItem).not.toHaveBeenCalled();
      expect(spawnedRestarts()).toEqual([]);
    });
  });

  // The register cycle waits for the desktop lock before it boots anything
  // out, after the guard that confirmed the restart for one host process. A
  // host another actor starts in that wait is not the one the person chose.
  describe("respawn confirmed for one host process", () => {
    const CONFIRMED_HOST = { pid: 4242, startIdentity: "linux:boot-a 4242" };
    const HOST_FLAGS = [
      "--expect-host-pid",
      "4242",
      "--expect-host-start-identity",
      "linux:boot-a 4242",
    ];

    function confirmedIntent(): LocalHostMutationIntent {
      return {
        kind: "user-repair",
        targetHostId: "local-host",
        guard: async () => ({ kind: "proceed-for-host", host: CONFIRMED_HOST }),
      };
    }

    function flagsOf(argv: readonly string[] | undefined): readonly string[] {
      const at = argv?.indexOf("--expect-host-pid") ?? -1;
      return at < 0 ? [] : (argv?.slice(at, at + 4) ?? []);
    }

    it("defers, registering and booting out nothing, when a different live host is published while the cycle waits for its lock", async () => {
      const { controller } = stageNoLaunchdJobWorld();
      writePidMetadata("production", {
        version: "1.7.0",
        pid: CONFIRMED_HOST.pid,
        processStartIdentity: CONFIRMED_HOST.startIdentity,
      });
      const held = await acquireDesktopCliLock({
        lockPath: cliLockPath("production"),
        reason: "test-held-elsewhere",
        waitMs: 0,
        pollIntervalMs: 25,
      });
      if (held.kind !== "acquired") {
        throw new Error("failed to seed a held lock for this test");
      }

      let released = false;
      try {
        const outcome = controller.respawn(confirmedIntent(), "force");
        // The cycle is about to wait for the lock the test holds.
        await vi.waitFor(() => {
          expect(readHostLoginItemStatus).toHaveBeenCalled();
        });
        await new Promise((resolve) => setTimeout(resolve, 150));
        // A healthy replacement is published while it waits: this test
        // process stands in for it, a live process under its own identity.
        const replacementIdentity = ownProcessStartIdentity();
        writePidMetadata("production", {
          version: "1.7.0",
          pid: process.pid,
          ...(replacementIdentity === null
            ? {}
            : { processStartIdentity: replacementIdentity }),
        });
        released = true;
        await held.handle.release();

        await expect(outcome).resolves.toEqual({
          kind: "deferred",
          message: HOST_RESTART_TARGET_CHANGED_MESSAGE,
        });
      } finally {
        if (!released) await held.handle.release();
      }
      expect(registerHostLoginItem).not.toHaveBeenCalled();
      expect(spawnedRestarts()).toEqual([]);
    });

    it("registers as before when no host is published", async () => {
      const { controller } = stageNoLaunchdJobWorld();

      const outcome = await controller.respawn(confirmedIntent(), "force");

      expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
      expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
    });

    it("registers as before when pid.json still names the confirmed host, whose process is gone", async () => {
      const { controller } = stageNoLaunchdJobWorld();
      writePidMetadata("production", {
        version: "1.7.0",
        pid: CONFIRMED_HOST.pid,
        processStartIdentity: CONFIRMED_HOST.startIdentity,
      });

      const outcome = await controller.respawn(confirmedIntent(), "force");

      expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
      expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
    });

    // The first register cycle starts a host that never becomes ready, and
    // nothing reachable appears afterwards, so the wrapper runs the whole
    // cycle once more. That second cycle boots out first, after waiting for
    // the lock again, so it is held to the confirmed host the same way.
    const NOT_READY = {
      ready: false,
      version: null,
      pid: null,
      startedAt: null,
      reason: "pid metadata never appeared",
    } as const;

    it("refuses the readiness-timeout retry, registering only once, when a different live host is published while the retry waits for its lock", async () => {
      const { controller } = stageNoLaunchdJobWorld();
      writePidMetadata("production", {
        version: "1.7.0",
        pid: CONFIRMED_HOST.pid,
        processStartIdentity: CONFIRMED_HOST.startIdentity,
      });
      vi.mocked(waitForHostReady).mockImplementationOnce(async () => {
        // The first cycle's lock is released by now. Another actor takes the
        // lock the retry will need and publishes a healthy replacement: this
        // test process stands in for it, a live process under its own
        // identity.
        const other = await acquireDesktopCliLock({
          lockPath: cliLockPath("production"),
          reason: "test-held-elsewhere",
          waitMs: 0,
          pollIntervalMs: 25,
        });
        if (other.kind !== "acquired") {
          throw new Error("failed to seed a held lock for this test");
        }
        const replacementIdentity = ownProcessStartIdentity();
        writePidMetadata("production", {
          version: "1.7.0",
          pid: process.pid,
          ...(replacementIdentity === null
            ? {}
            : { processStartIdentity: replacementIdentity }),
        });
        setTimeout(() => {
          void other.handle.release();
        }, 300);
        return NOT_READY;
      });

      const outcome = await controller.respawn(confirmedIntent(), "force");

      expect(outcome).toEqual({
        kind: "deferred",
        message: HOST_RESTART_TARGET_CHANGED_MESSAGE,
      });
      expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
      expect(waitForHostReady).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["no host is published", false],
      ["pid.json still names the confirmed host, whose process is gone", true],
    ] as const)(
      "runs the readiness-timeout retry, registering twice, when %s",
      async (_name, publishConfirmed) => {
        const { controller } = stageNoLaunchdJobWorld();
        if (publishConfirmed) {
          writePidMetadata("production", {
            version: "1.7.0",
            pid: CONFIRMED_HOST.pid,
            processStartIdentity: CONFIRMED_HOST.startIdentity,
          });
        }
        vi.mocked(waitForHostReady).mockResolvedValueOnce(NOT_READY);

        const outcome = await controller.respawn(confirmedIntent(), "force");

        expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
        expect(registerHostLoginItem).toHaveBeenCalledTimes(2);
        expect(waitForHostReady).toHaveBeenCalledTimes(2);
      },
    );

    it("carries the confirmed host to the post-lock CLI restart after a parked registration", async () => {
      const { controller } = stageNoLaunchdJobWorld();
      vi.mocked(registerHostLoginItem).mockResolvedValueOnce("parked");
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: { restarted: true, version: "1.7.0" },
      });

      await controller.respawn(confirmedIntent(), "force");

      expect(spawnedRestarts()).toEqual([
        [
          "host",
          "restart",
          "--force",
          "--defer-if-parked",
          ...HOST_FLAGS,
          "--lifecycle-origin",
          "desktop",
        ],
      ]);
    });

    it("carries the confirmed host to the CLI takeover after a registration failure", async () => {
      const { controller } = stageNoLaunchdJobWorld();
      vi.mocked(registerHostLoginItem).mockResolvedValueOnce("not-registered");
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: { restarted: true, version: "1.7.0" },
      });

      await controller.respawn(confirmedIntent(), "force");

      const takeover = spawnedCliCommands().find((args) =>
        args.includes("--takeover"),
      );
      expect(takeover?.slice(0, 4)).toEqual([
        "host",
        "service",
        "install",
        "--takeover",
      ]);
      expect(flagsOf(takeover)).toEqual(HOST_FLAGS);
    });

    // The takeover reaches the same CLI refusal as the plain restart: it
    // boots out and installs behind the confirmed host. A different host
    // published in its place is a deferral, never a failed registration.
    it("defers, with the host-changed message, when the CLI takeover found another host published in place of the confirmed one", async () => {
      const { controller } = stageNoLaunchdJobWorld();
      vi.mocked(registerHostLoginItem).mockResolvedValueOnce("not-registered");
      vi.mocked(streamBundledTraycerCliJson).mockImplementation(
        async (options) => {
          if (options.args.includes("--takeover")) {
            throw new TraycerCliError(
              "E_HOST_RESTART_TARGET_CHANGED",
              "the confirmed host is no longer the published one",
            );
          }
          return { data: { restarted: true, version: "1.7.0" } };
        },
      );

      const outcome = await controller.respawn(confirmedIntent(), "force");

      expect(outcome.kind).toBe("deferred");
      if (outcome.kind === "deferred") {
        expect(outcome.message).toContain(HOST_RESTART_TARGET_CHANGED_MESSAGE);
      }
    });

    it("carries the confirmed host to the CLI takeover after a parked registration with no host running", async () => {
      const { controller } = stageNoLaunchdJobWorld();
      vi.mocked(registerHostLoginItem).mockResolvedValueOnce("parked");
      vi.mocked(readHostLoginItemStatus).mockReturnValue("not-found");
      vi.mocked(readParkedRegistrationTakeover).mockResolvedValue({
        kind: "takeover",
        status: "not-found",
      });
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: { restarted: true, version: "1.7.0" },
      });

      await controller.respawn(confirmedIntent(), "force");

      const takeover = spawnedCliCommands().find((args) =>
        args.includes("--takeover"),
      );
      expect(flagsOf(takeover)).toEqual(HOST_FLAGS);
    });

    it("adds no host flags to the same fallbacks when the guard confirmed none", async () => {
      const { controller } = stageNoLaunchdJobWorld();
      vi.mocked(registerHostLoginItem).mockResolvedValueOnce("not-registered");
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: { restarted: true, version: "1.7.0" },
      });

      await controller.respawn({ kind: "background" }, "force");

      const takeover = spawnedCliCommands().find((args) =>
        args.includes("--takeover"),
      );
      expect(takeover).toBeDefined();
      expect(flagsOf(takeover)).toEqual([]);
    });
  });

  describe("recoverIfDown", () => {
    it("registers the login item again INSTEAD of the CLI restart", async () => {
      const { controller } = stageNoLaunchdJobWorld();

      const outcome = await controller.recoverIfDown();

      expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
      expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
      expect(spawnedRestarts()).toEqual([]);
    });

    it("does not register a login item the user switched off", async () => {
      const { controller } = stageNoLaunchdJobWorld();
      vi.mocked(readHostLoginItemStatus).mockReturnValue("requires-approval");

      const outcome = await controller.recoverIfDown();

      expect(outcome).toEqual({
        kind: "failed",
        errorCode: null,
        message: expect.stringContaining("disabled by macOS"),
      });
      expect(registerHostLoginItem).not.toHaveBeenCalled();
      expect(spawnedRestarts()).toEqual([]);
    });

    it("restarts through the CLI as before when launchd has a job", async () => {
      const { controller } = stageNoLaunchdJobWorld();
      vi.mocked(readHostLaunchdJobs).mockResolvedValue("loaded");
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: { restarted: false },
      });

      await controller.recoverIfDown();

      expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
        expect.objectContaining({
          args: [
            "host",
            "restart",
            "--defer-if-parked",
            "--lifecycle-origin",
            "desktop",
          ],
        }),
      );
      expect(registerHostLoginItem).not.toHaveBeenCalled();
    });
  });

  describe("freePortAndRestart", () => {
    it("frees the port on its own, then registers the login item again, and never runs the combined command", async () => {
      // `host free-port-and-restart` frees the port and then restarts, and with
      // no job loaded its restart half has nothing to start.
      const { controller } = stageNoLaunchdJobWorld();

      const outcome = await controller.freePortAndRestart(1234, 5678, {
        kind: "background",
      });

      expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
      expect(runBundledTraycerCliJson).toHaveBeenCalledWith([
        "host",
        "free-port",
        "--pid",
        "1234",
        "--port",
        "5678",
      ]);
      expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
      expect(
        spawnedCliCommands().filter((args) =>
          args.includes("free-port-and-restart"),
        ),
      ).toEqual([]);
      // Registering first would boot the agent up beside the process still
      // holding its port.
      const freedAt = vi.mocked(runBundledTraycerCliJson).mock
        .invocationCallOrder[0];
      const registeredAt = vi.mocked(registerHostLoginItem).mock
        .invocationCallOrder[0];
      expect(freedAt).toBeLessThan(registeredAt);
    });

    it("registers without freeing anything when the port repair names no process to free", async () => {
      const { controller } = stageNoLaunchdJobWorld();

      const outcome = await controller.freePortAndRestart(null, null, {
        kind: "background",
      });

      expect(outcome).toEqual({ kind: "ok", value: { activated: true } });
      expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
      expect(spawnedCliCommands()).toEqual([]);
    });

    it("reports a failed port repair and registers nothing", async () => {
      // Registering over a port that was not freed would start a host that
      // cannot bind, and report the repair as done.
      const { controller } = stageNoLaunchdJobWorld();
      vi.mocked(runBundledTraycerCliJson).mockRejectedValue(
        new TraycerCliError("E_FREE_PORT_REFUSED", "refused to stop process"),
      );

      const outcome = await controller.freePortAndRestart(1234, 5678, {
        kind: "background",
      });

      expect(outcome).toEqual({
        kind: "failed",
        errorCode: "E_FREE_PORT_REFUSED",
        message: "refused to stop process",
      });
      expect(registerHostLoginItem).not.toHaveBeenCalled();
      expect(
        spawnedCliCommands().filter((args) =>
          args.includes("free-port-and-restart"),
        ),
      ).toEqual([]);
    });

    it("runs the combined command as before when launchd has a job", async () => {
      const { controller } = stageNoLaunchdJobWorld();
      vi.mocked(readHostLaunchdJobs).mockResolvedValue("loaded");
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: { restartedLabel: null },
      });

      await controller.freePortAndRestart(1234, 5678, { kind: "background" });

      expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
        expect.objectContaining({
          args: [
            "host",
            "free-port-and-restart",
            "--defer-if-parked",
            "--pid",
            "1234",
            "--port",
            "5678",
            "--lifecycle-origin",
            "desktop",
          ],
        }),
      );
      expect(registerHostLoginItem).not.toHaveBeenCalled();
    });
  });
});

// ---------------------------------------------------------------------------
// Closing A2: these are the five Desktop production edges that start or
// cycle a CLI-owned service. The command returns the record it observed
// while holding cli-lock; each caller must feed THAT generation to the CAS,
// never derive one from its pre-lock Desktop disk read.
// ---------------------------------------------------------------------------
describe("CLI-owned service start attestation (closing A2)", () => {
  const commandGeneration = "committed-under-cli-lock";

  function configureStampAndServiceAttestation(): void {
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("stamp-runtime")) return { outcome: "stamped" };
      if (args.includes("available")) {
        return availableSnapshotFixture("1.7.0", ["1.7.0"]);
      }
      return {
        installGeneration: commandGeneration,
        runtimeVersion: null,
        runtimeWasNull: true,
      };
    });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: {
        installGeneration: commandGeneration,
        runtimeVersion: null,
        runtimeWasNull: true,
      },
    });
  }

  function expectCommandGenerationWasStamped(): void {
    expect(runBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.arrayContaining([
        "host",
        "stamp-runtime",
        "--expected-install-generation",
        commandGeneration,
        "--observed-pid",
        "1",
        "--observed-started-at",
        "2026-01-01T00:00:00.000Z",
      ]),
    );
  }

  it("activateInstalled stamps the restart command's attested generation", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: null,
    });
    configureStampAndServiceAttestation();

    expect((await controller.activateInstalled(false, true)).kind).toBe("ok");
    expectCommandGenerationWasStamped();
  });

  it("registerService stamps the service-install command's attested generation", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: null,
    });
    configureStampAndServiceAttestation();

    expect(
      (await controller.registerService({ kind: "background" })).kind,
    ).toBe("ok");
    expectCommandGenerationWasStamped();
  });

  it("Register succeeds when the exact runtime stamp is refused by its preserved activation park", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: null,
    });
    const installGeneration = activationInstallGeneration;
    const layout = getHostFsLayout("production");
    mkdirSync(layout.rootDir, { recursive: true });
    writeFileSync(
      updateAttemptRecordPath(layout.rootDir),
      JSON.stringify({
        schemaVersion: 2,
        attemptId: "parked-activation-for-register",
        generation: 3,
        sequence: 2,
        trigger: "manual",
        targetVersion: "1.7.0",
        phase: "waiting-to-activate",
        execution: "parked",
        continuation: "activate",
        progress: null,
        startedAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        completedAt: null,
        error: null,
        claim: {
          installedVersion: "1.7.0",
          installGeneration,
          stageFingerprint: null,
          allowDowngrade: false,
          acceptStoreFormatLoss: false,
        },
      }),
    );
    vi.mocked(registerHostLoginItem).mockResolvedValue("enabled");
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.7.0",
      pid: 1,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });
    vi.mocked(runBundledTraycerCliJson).mockRejectedValueOnce(
      Object.assign(
        new TraycerCliError(
          "E_HOST_UPDATE_ATTEMPT_ACTIVE",
          "runtime stamping is refused over the parked activation",
        ),
        { details: { phase: "waiting-to-activate" } },
      ),
    );

    await expect(
      controller.registerService({ kind: "background" }),
    ).resolves.toEqual({ kind: "ok", value: { registered: true } });

    expect(runBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.arrayContaining([
        "host",
        "stamp-runtime",
        "--expected-install-generation",
        installGeneration,
      ]),
    );
    expect(await readUpdateAttemptRecord(layout.rootDir)).toMatchObject({
      kind: "valid",
      value: {
        attemptId: "parked-activation-for-register",
        phase: "waiting-to-activate",
        claim: { installGeneration },
      },
    });
  });

  it("F3: registerService accepts the existing PID when service install does not cycle it", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue({
      installGeneration: "already-stamped-generation",
      runtimeVersion: "1.7.0",
      runtimeWasNull: false,
    });
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.7.0",
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });

    expect(
      (await controller.registerService({ kind: "background" })).kind,
    ).toBe("ok");
    expect(waitForHostReady).toHaveBeenCalledWith(
      expect.any(Number),
      getHostFsLayout("production").pidMetadataFile,
      expect.any(Number),
      null,
    );
  });

  it("does not report success when a command-attested stamped install publishes a different runtime", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: {
        installGeneration: "already-stamped-generation",
        runtimeVersion: "1.7.0",
        runtimeWasNull: false,
      },
    });
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.8.0",
      pid: 1,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });

    const outcome = await controller.registerService({ kind: "background" });

    expect(outcome).toMatchObject({
      kind: "failed",
      message: expect.stringContaining("committed installation expects 1.7.0"),
    });
  });

  it("F1: treats a lifecycle reload that demotes post-start readiness as a failed registration", async () => {
    const lifecycle = fakeHostLifecycle();
    vi.mocked(lifecycle.reloadSnapshotFromDisk).mockResolvedValue(null);
    const controller = new HostController({
      environment: "production",
      hostLifecycle: lifecycle,
      reachabilityProbe: async () => true,
      desktopLockWaitMs: DESKTOP_LOCK_WAIT_MS,
      desktopLockPollIntervalMs: DESKTOP_LOCK_POLL_INTERVAL_MS,
      supervisorRun: SUPERVISOR_RUN_PORT,
    });
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue({
      installGeneration: "already-stamped-generation",
      runtimeVersion: "1.7.0",
      runtimeWasNull: false,
    });
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.7.0",
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });

    const outcome = await controller.registerService({ kind: "background" });

    expect(outcome).toMatchObject({
      kind: "failed",
      message: expect.stringContaining("became unavailable"),
    });
    // The direct post-readiness publication demotes, then the failure path
    // makes its required best-effort reload too. Neither may report `ok`.
    expect(lifecycle.reloadSnapshotFromDisk).toHaveBeenCalledTimes(2);
  });

  it("reloads the lifecycle snapshot after a command-started service fails readiness", async () => {
    const lifecycle = fakeHostLifecycle();
    const controller = new HostController({
      environment: "production",
      hostLifecycle: lifecycle,
      reachabilityProbe: async () => false,
      desktopLockWaitMs: DESKTOP_LOCK_WAIT_MS,
      desktopLockPollIntervalMs: DESKTOP_LOCK_POLL_INTERVAL_MS,
      supervisorRun: SUPERVISOR_RUN_PORT,
    });
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue({
      installGeneration: "already-stamped-generation",
      runtimeVersion: "1.7.0",
      runtimeWasNull: false,
    });
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: false,
      version: null,
      pid: null,
      startedAt: null,
      reason: "timeout",
    });

    const outcome = await controller.registerService({ kind: "background" });

    expect(outcome.kind).toBe("failed");
    expect(lifecycle.reloadSnapshotFromDisk).toHaveBeenCalledTimes(1);
  });

  it("F7: reloads lifecycle state after each disruptive CLI command throws", async () => {
    const convergeLifecycle = fakeHostLifecycle();
    const convergeController = new HostController({
      environment: "production",
      hostLifecycle: convergeLifecycle,
      reachabilityProbe: async () => true,
      desktopLockWaitMs: DESKTOP_LOCK_WAIT_MS,
      desktopLockPollIntervalMs: DESKTOP_LOCK_POLL_INTERVAL_MS,
      supervisorRun: SUPERVISOR_RUN_PORT,
    });
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new Error("ensure failed after side effects"),
    );

    expect(
      (
        await convergeController.convergeReady(
          false,
          { kind: "background" },
          "keep-installed",
        )
      ).kind,
    ).toBe("failed");
    expect(convergeLifecycle.reloadSnapshotFromDisk).toHaveBeenCalledTimes(1);

    const applyLifecycle = fakeHostLifecycle();
    const applyController = new HostController({
      environment: "production",
      hostLifecycle: applyLifecycle,
      reachabilityProbe: async () => true,
      desktopLockWaitMs: DESKTOP_LOCK_WAIT_MS,
      desktopLockPollIntervalMs: DESKTOP_LOCK_POLL_INTERVAL_MS,
      supervisorRun: SUPERVISOR_RUN_PORT,
    });
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("apply")) {
        throw new Error("apply failed after side effects");
      }
      return { data: {} };
    });

    expect((await applyController.applyStaged("manual", false)).kind).toBe(
      "failed",
    );
    expect(applyLifecycle.reloadSnapshotFromDisk).toHaveBeenCalledTimes(1);

    const installLifecycle = fakeHostLifecycle();
    const installController = new HostController({
      environment: "production",
      hostLifecycle: installLifecycle,
      reachabilityProbe: async () => true,
      desktopLockWaitMs: DESKTOP_LOCK_WAIT_MS,
      desktopLockPollIntervalMs: DESKTOP_LOCK_POLL_INTERVAL_MS,
      supervisorRun: SUPERVISOR_RUN_PORT,
    });
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("install")) {
        throw new Error("install failed after side effects");
      }
      return { data: {} };
    });

    expect((await installController.installVersion("1.8.0", false)).kind).toBe(
      "failed",
    );
    expect(installLifecycle.reloadSnapshotFromDisk).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Pins (CLI-owned platforms): the ticket's own worked example - a busy pin
// pre-stop maps to `continuation: "retry-with-force"`, and Force re-submits
// `installVersion{force}` and succeeds.
// ---------------------------------------------------------------------------
describe("installVersion busy/force continuation (CLI-owned)", () => {
  it("a busy pin (E_HOST_BUSY, pre-stop) resolves busy/retry-with-force; Force re-submits and succeeds", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });

    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new TraycerCliError("E_HOST_BUSY", "host busy"),
    );
    const busyOutcome = await controller.installVersion("1.8.0", false);
    expect(busyOutcome).toEqual({
      kind: "busy",
      continuation: "retry-with-force",
      message: expect.stringContaining("work in progress"),
    });
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: [
          "host",
          "install",
          "--release",
          "1.8.0",
          "--if-idle",
          "--lifecycle-origin",
          "desktop",
        ],
      }),
    );

    vi.mocked(streamBundledTraycerCliJson).mockResolvedValueOnce({
      data: { version: "1.8.0", installGeneration: null },
    });
    const forcedOutcome = await controller.installVersion("1.8.0", true);
    expect(forcedOutcome.kind).toBe("ok");
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: [
          "host",
          "install",
          "--release",
          "1.8.0",
          "--lifecycle-origin",
          "desktop",
        ],
      }),
    );
  });

  it("Defer abandons the pin - no durable pending-pin state on the controller", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new TraycerCliError("E_HOST_BUSY", "host busy"),
    );
    await controller.installVersion("1.8.0", false);

    // A later, unrelated intent is unaffected - there is no leftover
    // "pending pin" the controller silently retries or blocks behind.
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValueOnce({
      data: { activated: true },
    });
    const respawnOutcome = await controller.respawn(
      { kind: "background" },
      "force",
    );
    expect(respawnOutcome.kind).toBe("ok");

    // An unrelated intent cannot expose stale coalescing for this pin.
    // Retry the same version and require a fresh CLI call.
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValueOnce({
      data: { version: "1.8.0", installGeneration: null },
    });
    const retryOutcome = await controller.installVersion("1.8.0", false);
    expect(retryOutcome.kind).toBe("ok");
    expect(streamBundledTraycerCliJson).toHaveBeenCalledTimes(3);
  });
});

// A host stopped without a restart note announces a final stop, and every
// client drops it instead of waiting for it to come back.
describe("packaged-mac activation: restart note", () => {
  it.each([true, false])(
    "is on disk when an activation stops the running host, and stays for the host that comes back (force: %s)",
    async (force) => {
      const controller = packagedMacHost(true);
      const register = registerAfterConfirm("enabled");

      const outcome = await controller.activateInstalled(force, true);

      expect(register.noteAtBootout()).toMatchObject({ reason: "restart" });
      expect(existsSync(restartNotePath())).toBe(true);
      expect(outcome.kind).toBe("ok");
    },
  );

  it("is on disk when registering the service stops the running host", async () => {
    const controller = packagedMacHost(true);
    const register = registerAfterConfirm("enabled");

    const outcome = await controller.registerService({ kind: "background" });

    expect(register.noteAtBootout()).toMatchObject({ reason: "restart" });
    expect(existsSync(restartNotePath())).toBe(true);
    expect(outcome).toEqual({ kind: "ok", value: { registered: true } });
  });

  it.each(["removed-by-user", "requires-approval"] as const)(
    "is removed when the activation ends %s and no host comes back from it",
    async (result) => {
      const controller = packagedMacHost(true);
      const register = registerAfterConfirm(result);

      await controller.activateInstalled(true, true);

      expect(register.noteAtBootout()).toMatchObject({ reason: "restart" });
      expect(existsSync(restartNotePath())).toBe(false);
    },
  );

  it("is not written when no host is running", async () => {
    const controller = packagedMacHost(false);
    const register = registerAfterConfirm("enabled");

    const outcome = await controller.activateInstalled(true, true);

    expect(register.noteAtBootout()).toBe("no restart note");
    expect(outcome.kind).toBe("ok");
  });

  it("leaves a host running that picked up work while it was written", async () => {
    const controller = packagedMacHost(true);
    vi.mocked(probeHostActivityBusy).mockImplementation(async () =>
      existsSync(restartNotePath()),
    );
    const register = registerAfterConfirm("enabled");

    const outcome = await controller.activateInstalled(false, true);

    expect(register.noteAtBootout()).toBe("no bootout");
    expect(outcome.kind).toBe("busy");
    expect(existsSync(restartNotePath())).toBe(false);
  });

  it("goes on with a forced activation when the host picked up work while it was written", async () => {
    const controller = packagedMacHost(true);
    vi.mocked(probeHostActivityBusy).mockImplementation(async () =>
      existsSync(restartNotePath()),
    );
    const register = registerAfterConfirm("enabled");

    const outcome = await controller.activateInstalled(true, true);

    expect(register.noteAtBootout()).toMatchObject({ reason: "restart" });
    expect(outcome.kind).toBe("ok");
  });

  // Nothing after the bootout could register the host again.
  it.each<[string, (controller: HostController) => Promise<unknown>]>([
    ["a forced activation", (c) => c.activateInstalled(true, true)],
    ["Register service", (c) => c.registerService({ kind: "background" })],
  ])(
    "leaves the host running when %s loses the update lock while it is written",
    async (_name, run) => {
      const controller = packagedMacHost(true);
      loseAuthorityDuringNextNote();
      const register = registerAfterConfirm("enabled");

      await run(controller).catch(() => undefined);

      expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
      expect(register.noteAtBootout()).toBe("no bootout");
    },
  );

  it("stops the cycle at a later point when the update lock is lost while it is written", async () => {
    const controller = packagedMacHost(true);
    const answers: unknown[] = [];
    vi.mocked(registerHostLoginItem).mockImplementationOnce(
      async (_revalidate, confirmTarget) => {
        answers.push(await confirmTarget?.());
        loseAuthorityDuringNextNote();
        answers.push(await confirmTarget?.());
        return "deferred-busy";
      },
    );

    await controller.activateInstalled(true, true).catch(() => undefined);

    expect(answers).toEqual([true, false]);
  });

  it("leaves the host running when it cannot be written, and says the update waits", async () => {
    const controller = packagedMacHost(true);
    blockRestartNote();
    const register = registerAfterConfirm("enabled");

    const outcome = await controller.activateInstalled(false, true);

    expect(register.noteAtBootout()).toBe("no bootout");
    expect(outcome).toEqual({
      kind: "deferred",
      message: "The host isn't ready to restart. The update is still waiting.",
    });
    expect(waitForHostReady).not.toHaveBeenCalled();
  });

  it("goes on without it when a forced activation cannot write it", async () => {
    const controller = packagedMacHost(true);
    blockRestartNote();
    const register = registerAfterConfirm("enabled");

    const outcome = await controller.activateInstalled(true, true);

    expect(register.noteAtBootout()).toBe("no restart note");
    expect(outcome.kind).toBe("ok");
  });

  it("goes on without it when registering the service cannot write it", async () => {
    const controller = packagedMacHost(true);
    blockRestartNote();
    const register = registerAfterConfirm("enabled");

    const outcome = await controller.registerService({ kind: "background" });

    expect(register.noteAtBootout()).toBe("no restart note");
    expect(outcome).toEqual({ kind: "ok", value: { registered: true } });
  });

  // The host may already be stopped there: refusing would leave it down.
  it("does not end the activation at a later point, for work or for a failed rewrite", async () => {
    const controller = packagedMacHost(true);
    vi.mocked(registerHostLoginItem).mockImplementationOnce(
      async (_revalidate, confirmTarget) => {
        expect(await confirmTarget?.()).toBe(true);
        rmSync(restartNotePath());
        vi.mocked(probeHostActivityBusy).mockResolvedValue(true);
        expect(await confirmTarget?.()).toBe(true);
        expect(existsSync(restartNotePath())).toBe(true);
        rmSync(restartNotePath());
        blockRestartNote();
        expect(await confirmTarget?.()).toBe(true);
        return "enabled";
      },
    );

    const outcome = await controller.activateInstalled(false, true);

    expect(outcome.kind).toBe("ok");
  });
});

// ---------------------------------------------------------------------------
// Bounded auto-retry: a readiness timeout after a COMPLETED register cycle
// re-runs the full activation cycle exactly once before surfacing the gate
// card. The register cycle is itself the repair (bootout + re-register), so
// this is the machine clicking its own Retry button - bounded at one so a
// genuinely broken host still surfaces a card instead of churning
// disruptive SMAppService cycles forever. `requires-approval` never
// auto-retries: only the user can act there.
// ---------------------------------------------------------------------------
describe("packaged-mac activation: bounded auto-retry on readiness timeout", () => {
  const NOT_READY = {
    ready: false,
    version: null,
    pid: null,
    startedAt: null,
    reason: "pid metadata never appeared",
  } as const;

  function stagePackagedMacWorld(): HostController {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    return controller;
  }

  it("re-runs the full cycle once (register included) and succeeds when the host comes up on attempt two", async () => {
    const controller = stagePackagedMacWorld();
    vi.mocked(waitForHostReady)
      .mockResolvedValueOnce(NOT_READY)
      .mockResolvedValue({
        ready: true,
        version: "1.7.0",
        pid: process.pid,
        startedAt: "2026-01-01T00:00:00.000Z",
        reason: "ready",
      });

    const outcome = await controller.activateInstalled(true, true);

    expect(outcome.kind).toBe("ok");
    // The retry is a FULL cycle - a second register, not a second wait on
    // the failed cycle's corpse.
    expect(waitForHostReady).toHaveBeenCalledTimes(2);
    expect(registerHostLoginItem).toHaveBeenCalledTimes(2);
  });

  it("stays bounded: a second timeout surfaces the gate card carrying the readiness reason", async () => {
    const controller = stagePackagedMacWorld();
    vi.mocked(waitForHostReady).mockResolvedValue(NOT_READY);

    const outcome = await controller.activateInstalled(true, true);

    expect(outcome.kind).toBe("failed");
    if (outcome.kind === "failed") {
      expect(outcome.message).toContain("pid metadata never appeared");
    }
    expect(waitForHostReady).toHaveBeenCalledTimes(2);
  });

  /*
   * The deadline is not proof of failure. A host that binds its endpoint just
   * after `HOST_READY_TIMEOUT_MS` expires is up and serving, and the retry
   * leads with `registerHostLoginItem`'s bootout - so retrying regardless
   * KILLS the recovery this code was waiting for and holds the caller's
   * mutation lane for another full timeout before anything surfaces.
   *
   * The evidence has to be a DIFFERENT process, though: this cycle just
   * booted a host out, and one that outlived its own eviction is reachable
   * too. Accepting that would report an activation that never happened, which
   * is worse than the wasted cycle because it is silent. Both rows below
   * exist because a guard that only checked reachability would pass the first
   * and fail the second.
   */
  it("accepts a host that came up late instead of cycling it again", async () => {
    const controller = stagePackagedMacWorld();
    // The host binds just AFTER the deadline: the wait reports not-ready, and
    // by the time the retry decision is taken pid.json names a new process.
    // Written as a side effect of the wait because the ordering is the whole
    // point - staging the new pid up front would make it the cycle's `prePid`
    // and the guard would (correctly) reject it.
    //
    // `process.ppid` is a different, genuinely live pid;
    // `isPublishedHostEndpointReachable` probes real liveness, so a synthetic
    // number would read as dead and the row would prove nothing.
    vi.mocked(waitForHostReady).mockImplementation(async () => {
      writePidMetadata("production", { version: "1.7.0", pid: process.ppid });
      return NOT_READY;
    });

    const outcome = await controller.activateInstalled(true, true);

    expect(outcome.kind).toBe("ok");
    expect(waitForHostReady).toHaveBeenCalledTimes(1);
    expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
  });

  it("does NOT accept the outgoing host as proof the cycle succeeded", async () => {
    const controller = stagePackagedMacWorld();
    vi.mocked(waitForHostReady).mockResolvedValue(NOT_READY);
    // pid.json still names the pid that was serving BEFORE the cycle - the
    // host being evicted, still answering because teardown has not finished.
    // Reachable, and worth nothing as evidence.

    const outcome = await controller.activateInstalled(true, true);

    expect(outcome.kind).toBe("failed");
    expect(waitForHostReady).toHaveBeenCalledTimes(2);
  });

  it("never auto-retries when the login item requires approval - only the user can act there", async () => {
    const controller = stagePackagedMacWorld();
    vi.mocked(waitForHostReady).mockResolvedValue(NOT_READY);
    // Flips only after the wait ran: a blanket "requires-approval" would
    // hit the cycle's EARLY approval terminal before register/wait and
    // this test would pin the wrong branch (see the mid-wait toggle test).
    vi.mocked(readHostLoginItemStatus).mockImplementation(() =>
      vi.mocked(waitForHostReady).mock.calls.length > 0
        ? "requires-approval"
        : "enabled",
    );

    const outcome = await controller.respawn({ kind: "background" }, "force");

    expect(outcome.kind).toBe("failed");
    expect(waitForHostReady).toHaveBeenCalledTimes(1);
  });
});

describe("packaged-mac converge: an installed host that is down starts before its bytes check", () => {
  type Ensure = () => Promise<StreamTraycerCliResult<unknown>>;

  const NOT_READY = {
    ready: false,
    version: null,
    pid: null,
    startedAt: null,
    reason: "pid metadata never appeared",
  } as const;
  const noopEnsure: Ensure = async () => ({
    data: { action: "noop", version: "1.7.0", runtimeVersion: "1.7.0" },
  });
  // What the CLI does when the installed version has been withdrawn.
  const replacingEnsure: Ensure = async () => {
    writeInstallRecord("production", {
      version: "1.8.0",
      runtimeVersion: "1.8.0",
    });
    return {
      data: { action: "installed", version: "1.8.0", runtimeVersion: "1.8.0" },
    };
  };
  // One boot, in order, when the check is answered before the host is ready.
  const BOOT_WITH_CHECK_ALONGSIDE = ["register", "ensure", "ready", "publish"];

  // 1.7.0 installed and nothing running. A register starts whatever is
  // installed. `events` is the order of the steps a person waits on; "ready"
  // is the moment a readiness wait succeeds.
  function stageDownHost(ensure: Ensure): {
    readonly controller: HostController;
    readonly events: string[];
    readonly lifecycle: HostControllerHostLifecycle;
    /** Resolves when `host ensure` is spawned. */
    readonly spawned: Promise<void>;
    /** Resolves when a host is first published. */
    readonly published: Promise<void>;
    /** Resolves when the start reads the running version, its last step. */
    readonly startDone: Promise<void>;
    /** Keeps every readiness wait pending until the returned call. */
    readonly holdReadiness: () => () => void;
    /** Makes the published endpoint stop answering. */
    readonly stopAnswering: () => void;
  } {
    const events: string[] = [];
    const spawned = deferred<void>();
    const published = deferred<void>();
    const startDone = deferred<void>();
    let readiness = Promise.resolve();
    let started = "none";
    let answering = true;
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    vi.mocked(registerHostLoginItem).mockImplementation(async () => {
      events.push("register");
      started = readInstallRecordVersion("production") ?? "none";
      writePidMetadata("production", { version: started, pid: process.pid });
      return "enabled";
    });
    vi.mocked(waitForHostReady).mockImplementation(async () => {
      const version = started;
      await readiness;
      events.push("ready");
      return {
        ready: true,
        version,
        pid: process.pid,
        startedAt: "2026-01-01T00:00:00.000Z",
        reason: "ready",
      };
    });
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      expect(opts.args.slice(0, 2)).toEqual(["host", "ensure"]);
      events.push("ensure");
      spawned.resolve();
      return ensure();
    });
    const lifecycle = fakeHostLifecycle();
    const reload = lifecycle.reloadSnapshotFromDisk;
    const controller = newControllerWithLifecycle(
      {
        ...lifecycle,
        reloadSnapshotFromDisk: async () => {
          events.push("publish");
          published.resolve();
          return reload();
        },
      },
      async () => {
        startDone.resolve();
        return answering;
      },
      undefined,
    );
    return {
      controller,
      events,
      lifecycle,
      spawned: spawned.promise,
      published: published.promise,
      startDone: startDone.promise,
      stopAnswering: () => {
        answering = false;
      },
      holdReadiness: () => {
        const held = deferred<void>();
        readiness = held.promise;
        return () => held.resolve();
      },
    };
  }

  function converge(controller: HostController) {
    return controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );
  }

  it("spawns `host ensure` after the register and while the host is still booting, and reports ok once it is ready", async () => {
    const { controller, events, spawned, holdReadiness } =
      stageDownHost(noopEnsure);
    const becomeReady = holdReadiness();

    const outcome = converge(controller);
    await spawned;

    expect(events).toEqual(["register", "ensure"]);
    becomeReady();
    await expect(outcome).resolves.toEqual({
      kind: "ok",
      value: { running: true, version: "1.7.0" },
    });
    expect(events).toEqual(BOOT_WITH_CHECK_ALONGSIDE);
  });

  it("restarts onto the bytes an early check installed only after the start has settled", async () => {
    const { controller, events, spawned, holdReadiness } =
      stageDownHost(replacingEnsure);
    const becomeReady = holdReadiness();

    const outcome = converge(controller);
    await spawned;
    becomeReady();
    await expect(outcome).resolves.toEqual({
      kind: "ok",
      value: { running: true, version: "1.8.0" },
    });
    expect(events).toEqual([
      ...BOOT_WITH_CHECK_ALONGSIDE,
      "register",
      "ready",
      "publish",
    ]);
  });

  it("restarts nothing when a no-op check answers after the host is ready", async () => {
    const stage = stageDownHost(async () => {
      await stage.startDone;
      return noopEnsure();
    });

    await expect(converge(stage.controller)).resolves.toEqual({
      kind: "ok",
      value: { running: true, version: "1.7.0" },
    });
    expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
  });

  it("still runs the check when the start ends before any register, and reports the start's deferral", async () => {
    const { events } = stageDownHost(noopEnsure);
    const controller = newControllerWithLockTiming(
      "production",
      async () => true,
      150,
      25,
    );
    const held = await acquireDesktopCliLock({
      lockPath: cliLockPath("production"),
      reason: "test-held-elsewhere",
      waitMs: 0,
      pollIntervalMs: 25,
    });
    if (held.kind !== "acquired") {
      throw new Error("failed to seed a held lock for this test");
    }

    const outcome = await converge(controller);

    expect(outcome.kind).toBe("deferred");
    expect(events).toEqual(["ensure"]);
    await held.handle.release();
  });

  it("recovers a withdrawn version that cannot start with the activation that follows the failed start", async () => {
    const checked = deferred<void>();
    const { controller, events, spawned } = stageDownHost(async () => {
      const answer = await replacingEnsure();
      checked.resolve();
      return answer;
    });
    // Both of the start's cycles time out with nothing published; the cycle
    // after them comes up.
    let registers = 0;
    vi.mocked(registerHostLoginItem).mockImplementation(async () => {
      events.push("register");
      registers += 1;
      if (registers === 3) {
        writePidMetadata("production", { version: "1.8.0", pid: process.pid });
      }
      return "enabled";
    });
    vi.mocked(waitForHostReady).mockImplementation(async () => {
      await spawned;
      await checked.promise;
      if (registers < 3) {
        events.push("timed out");
        return NOT_READY;
      }
      events.push("ready");
      return {
        ready: true,
        version: "1.8.0",
        pid: process.pid,
        startedAt: "2026-01-01T00:00:00.000Z",
        reason: "ready",
      };
    });

    await expect(converge(controller)).resolves.toEqual({
      kind: "ok",
      value: { running: true, version: "1.8.0" },
    });
    expect(events.filter((event) => event !== "publish")).toEqual([
      "register",
      "ensure",
      "timed out",
      "register",
      "timed out",
      "register",
      "ready",
    ]);
  });

  it("does not restart again when the start's own retry already runs the bytes the check installed", async () => {
    const checked = deferred<void>();
    const { controller } = stageDownHost(async () => {
      const answer = await replacingEnsure();
      checked.resolve();
      return answer;
    });
    // The first cycle times out with nothing published; the retry, which reads
    // the replaced install record, comes up.
    let registers = 0;
    vi.mocked(registerHostLoginItem).mockImplementation(async () => {
      registers += 1;
      if (registers === 2) {
        writePidMetadata("production", { version: "1.8.0", pid: process.pid });
      }
      return "enabled";
    });
    vi.mocked(waitForHostReady).mockImplementation(async () => {
      await checked.promise;
      return registers < 2
        ? NOT_READY
        : {
            ready: true,
            version: "1.8.0",
            pid: process.pid,
            startedAt: "2026-01-01T00:00:00.000Z",
            reason: "ready",
          };
    });

    await expect(converge(controller)).resolves.toEqual({
      kind: "ok",
      value: { running: true, version: "1.8.0" },
    });
    expect(registerHostLoginItem).toHaveBeenCalledTimes(2);
  });

  it("does not restart a replacement the service's relaunch already brought up, though the start failed on its version", async () => {
    const checked = deferred<void>();
    const { controller } = stageDownHost(async () => {
      const answer = await replacingEnsure();
      checked.resolve();
      return answer;
    });
    // The first readiness wait sees the replacement, not the version the
    // start registered.
    vi.mocked(waitForHostReady).mockImplementation(async () => {
      await checked.promise;
      writePidMetadata("production", { version: "1.8.0", pid: process.pid });
      return {
        ready: true,
        version: "1.8.0",
        pid: process.pid,
        startedAt: "2026-01-01T00:00:00.000Z",
        reason: "ready",
      };
    });

    await expect(converge(controller)).resolves.toEqual({
      kind: "ok",
      value: { running: true, version: "1.8.0" },
    });
    expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
  });

  it("does not settle while the check is still running when the start throws", async () => {
    const answer = deferred<void>();
    const threw = deferred<void>();
    const { controller, spawned } = stageDownHost(async () => {
      await answer.promise;
      return noopEnsure();
    });
    vi.mocked(waitForHostReady).mockImplementation(async () => {
      await spawned;
      threw.resolve();
      throw new Error("readiness wait failed");
    });

    const settled = converge(controller).then(
      () => "settled",
      () => "settled",
    );
    await threw.promise;

    // A bounded observation: nothing signals that a job has not ended.
    await expect(
      Promise.race([
        settled,
        new Promise((resolve) => setTimeout(() => resolve("pending"), 100)),
      ]),
    ).resolves.toBe("pending");
    answer.resolve();
    await expect(settled).resolves.toBe("settled");
  });

  it("reports the version serving after a no-op check, not the one the start saw", async () => {
    const stage = stageDownHost(async () => {
      await stage.startDone;
      writePidMetadata("production", { version: "1.8.0", pid: process.pid });
      return noopEnsure();
    });

    await expect(converge(stage.controller)).resolves.toEqual({
      kind: "ok",
      value: { running: true, version: "1.8.0" },
    });
    expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
  });

  it("starts the host again when it went down while a no-op check ran", async () => {
    const stage = stageDownHost(async () => {
      await stage.startDone;
      removePidMetadata("production");
      return noopEnsure();
    });

    await expect(converge(stage.controller)).resolves.toEqual({
      kind: "ok",
      value: { running: true, version: "1.7.0" },
    });
    expect(registerHostLoginItem).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      refusal: "a generic CLI failure",
      code: "E_SOMETHING_ELSE",
      expected: { kind: "failed", errorCode: "E_SOMETHING_ELSE" },
    },
    {
      refusal: "E_HOST_BUSY over a turn in flight",
      code: "E_HOST_BUSY",
      expected: { kind: "busy", continuation: "retry-with-force" },
    },
  ])(
    "reports the check refusing with $refusal and leaves the started host running",
    async ({ code, expected }) => {
      const { controller } = stageDownHost(async () => {
        throw new TraycerCliError(code, "ensure refused");
      });

      const outcome = await converge(controller);

      expect(outcome).toMatchObject(expected);
      expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
      expect(unregisterHostLoginItemGuarded).not.toHaveBeenCalled();
    },
  );

  it("leaves a busy host running when the check installed other bytes, as an update-forced restart does today", async () => {
    vi.mocked(probeHostActivityBusy).mockResolvedValue(true);
    const { controller } = stageDownHost(replacingEnsure);

    const outcome = await converge(controller);

    expect(outcome).toMatchObject({ kind: "busy", continuation: "activate" });
    expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
    expect(unregisterHostLoginItemGuarded).not.toHaveBeenCalled();
  });

  it("has the host published while a check that takes 10s to fail open is still pending", async () => {
    const { controller, spawned, published } = stageDownHost(
      () =>
        new Promise((resolve) => {
          setTimeout(() => resolve(noopEnsure()), 10_000);
        }),
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let settled = false;
      const outcome = converge(controller).finally(() => {
        settled = true;
      });
      await spawned;
      await published;

      await vi.advanceTimersByTimeAsync(9_999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await expect(outcome).resolves.toEqual({
        kind: "ok",
        value: { running: true, version: "1.7.0" },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports the activation failure when both start attempts time out and the check is a no-op", async () => {
    const { controller, events } = stageDownHost(noopEnsure);
    // The host never comes up, so it publishes nothing.
    vi.mocked(registerHostLoginItem).mockImplementation(async () => {
      events.push("register");
      return "enabled";
    });
    vi.mocked(waitForHostReady).mockResolvedValue(NOT_READY);

    const outcome = await converge(controller);

    expect(outcome).toMatchObject({
      kind: "failed",
      message: expect.stringContaining("pid metadata never appeared"),
    });
    expect(registerHostLoginItem).toHaveBeenCalledTimes(2);
    expect(events.filter((event) => event === "ensure")).toHaveLength(1);
  });

  describe("beside another holder of the update lock in this process", () => {
    const START = "host-controller-activate";
    const REPAIR = "desktop-launch-registration-repair";
    const REPAIRED = { kind: "acquired", result: "not-applicable" };
    const SUPERVISOR_DOWN = {
      state: "not-running",
      supervisorPid: null,
      admittedAs: null,
      cliVersion: null,
    } as const;

    /** Resolves once the update-attempt lock is asked for under `reason`. */
    function lockAskedFor(reason: string): Promise<void> {
      const asked = deferred<void>();
      updateLockAsk.onAsk = (askedBy) => {
        if (askedBy === reason) asked.resolve();
      };
      return asked.promise;
    }

    function repair() {
      return retireCompetingCliRegistrationWithContender({
        hostHomeDir: getHostFsLayout("production").rootDir,
        lockPath: cliLockPath("production"),
        waitMs: DESKTOP_LOCK_WAIT_MS,
        pollIntervalMs: DESKTOP_LOCK_POLL_INTERVAL_MS,
      });
    }

    it("starts nothing when the holder it waited for brought the host up", async () => {
      const { controller, events } = stageDownHost(noopEnsure);
      vi.mocked(waitForHostReady).mockResolvedValue({
        ready: true,
        version: "1.7.0",
        pid: process.pid,
        startedAt: "2026-01-01T00:00:00.000Z",
        reason: "ready",
      });
      // The pending-revision monitor's cycle, say.
      const held = await acquireUpdateAttemptLock({
        hostHomeDir: getHostFsLayout("production").rootDir,
        reason: "pending-revision-refresh",
        waitMs: 0,
        pollIntervalMs: 10,
      });
      if (held.kind !== "acquired") {
        throw new Error("failed to seed a held update lock for this test");
      }
      const startAsked = lockAskedFor(START);

      const outcome = converge(controller);
      try {
        await startAsked;
        writePidMetadata("production", { version: "1.7.0", pid: process.pid });
        await held.handle.release();

        await expect(outcome).resolves.toEqual({
          kind: "ok",
          value: { running: true, version: "1.7.0" },
        });
        expect(events).toEqual(["ensure", "publish"]);
        expect(unregisterHostLoginItemGuarded).not.toHaveBeenCalled();
      } finally {
        await held.handle.release();
        await outcome;
      }
    });

    it.each([
      { arrival: "the supervisor, without pid.json", version: null },
      { arrival: "a live below-floor host", version: "1.5.0" },
    ])(
      "vetoes bootout when $arrival appears during the start registration",
      async ({ version }) => {
        const { controller, events } = stageDownHost(noopEnsure);
        readSupervisorRunProvingAbsenceMock
          .mockResolvedValueOnce(SUPERVISOR_DOWN)
          .mockResolvedValueOnce(SUPERVISOR_DOWN);
        let bootoutRan = false;
        vi.mocked(registerHostLoginItem).mockImplementationOnce(
          async (_revalidate, confirmTarget) => {
            events.push("register-attempt");
            const pidMetadataFile =
              getHostFsLayout("production").pidMetadataFile;
            expect(existsSync(pidMetadataFile)).toBe(false);
            if (version === null) {
              readSupervisorRunMock.mockResolvedValue({
                state: "enforcing",
                supervisorPid: process.pid,
                admittedAs: null,
                cliVersion: null,
              });
            } else {
              writePidMetadata("production", { version, pid: process.pid });
              events.push("incoming-published");
              readSupervisorRunMock.mockResolvedValue(SUPERVISOR_DOWN);
            }
            if (confirmTarget === null) {
              throw new Error("the start did not pass its pre-bootout guard");
            }
            if (!(await confirmTarget())) {
              events.push("guard-veto");
              return "deferred-busy";
            }
            bootoutRan = true;
            events.push("bootout");
            return "enabled";
          },
        );
        vi.mocked(waitForHostReady).mockImplementation(async () => {
          events.push("ready");
          const runningVersion = version ?? "1.7.0";
          if (version === null) {
            writePidMetadata("production", {
              version: runningVersion,
              pid: process.pid,
            });
          }
          return {
            ready: true,
            version: runningVersion,
            pid: process.pid,
            startedAt: "2026-01-01T00:00:00.000Z",
            reason: "ready",
          };
        });

        const outcome = await converge(controller);

        expect(outcome).toEqual({
          kind: "ok",
          value: { running: true, version: version ?? "1.7.0" },
        });
        expect(bootoutRan).toBe(false);
        expect(readSupervisorRunProvingAbsenceMock).toHaveBeenCalledTimes(3);
        expect(events).toEqual([
          "register-attempt",
          ...(version === null ? [] : ["incoming-published"]),
          "guard-veto",
          "ensure",
          "ready",
          "publish",
        ]);
      },
    );

    it("waits for an in-motion host to answer before publishing it", async () => {
      const { controller, events } = stageDownHost(noopEnsure);
      readSupervisorRunProvingAbsenceMock
        .mockResolvedValueOnce({
          state: "not-running",
          supervisorPid: null,
          admittedAs: null,
          cliVersion: null,
        })
        .mockResolvedValueOnce("in-motion");
      const held = await acquireUpdateAttemptLock({
        hostHomeDir: getHostFsLayout("production").rootDir,
        reason: "pending-revision-refresh",
        waitMs: 0,
        pollIntervalMs: 10,
      });
      if (held.kind !== "acquired") {
        throw new Error("failed to seed a held update lock for this test");
      }

      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
      });
      const startAsked = lockAskedFor(START);
      const readinessStarted = deferred<void>();
      let polls = 0;
      vi.mocked(waitForHostReady).mockImplementation(
        () =>
          new Promise((resolve) => {
            readinessStarted.resolve();
            const poll = setInterval(() => {
              polls += 1;
              if (polls !== 3) return;
              writePidMetadata("production", {
                version: "1.7.0",
                pid: process.pid,
              });
              clearInterval(poll);
              events.push("ready");
              resolve({
                ready: true,
                version: "1.7.0",
                pid: process.pid,
                startedAt: "2026-01-01T00:00:00.000Z",
                reason: "ready",
              });
            }, 10);
          }),
      );

      const outcome = converge(controller);
      try {
        await startAsked;
        await held.handle.release();
        await readinessStarted.promise;
        await vi.advanceTimersByTimeAsync(30);

        await expect(outcome).resolves.toEqual({
          kind: "ok",
          value: { running: true, version: "1.7.0" },
        });
        expect(polls).toBe(3);
        expect(events).toEqual(["ensure", "ready", "publish"]);
        expect(unregisterHostLoginItemGuarded).not.toHaveBeenCalled();
      } finally {
        await held.handle.release();
        await outcome;
        vi.useRealTimers();
      }
    });

    it("starts once when the host is down again after the readiness wait", async () => {
      const { controller, events } = stageDownHost(noopEnsure);
      readSupervisorRunProvingAbsenceMock
        .mockResolvedValueOnce({
          state: "not-running",
          supervisorPid: null,
          admittedAs: null,
          cliVersion: null,
        })
        .mockResolvedValueOnce("in-motion");
      vi.mocked(waitForHostReady).mockResolvedValueOnce(NOT_READY);
      const held = await acquireUpdateAttemptLock({
        hostHomeDir: getHostFsLayout("production").rootDir,
        reason: "pending-revision-refresh",
        waitMs: 0,
        pollIntervalMs: 10,
      });
      if (held.kind !== "acquired") {
        throw new Error("failed to seed a held update lock for this test");
      }
      const startAsked = lockAskedFor(START);

      const outcome = converge(controller);
      try {
        await startAsked;
        await held.handle.release();

        await expect(outcome).resolves.toEqual({
          kind: "ok",
          value: { running: true, version: "1.7.0" },
        });
        expect(waitForHostReady).toHaveBeenCalledTimes(2);
        expect(events).toEqual(["ensure", "register", "ready", "publish"]);
      } finally {
        await held.handle.release();
        await outcome;
      }
    });

    it("does not recover the start after the host starts before the recovery lock", async () => {
      const { controller, events } = stageDownHost(noopEnsure);
      readSupervisorRunProvingAbsenceMock
        .mockResolvedValueOnce(SUPERVISOR_DOWN)
        .mockResolvedValueOnce("in-motion")
        .mockResolvedValueOnce(SUPERVISOR_DOWN)
        .mockResolvedValueOnce("in-motion");
      vi.mocked(waitForHostReady).mockImplementationOnce(async () => {
        events.push("timed out");
        return NOT_READY;
      });
      const held = await acquireUpdateAttemptLock({
        hostHomeDir: getHostFsLayout("production").rootDir,
        reason: "pending-revision-refresh",
        waitMs: 0,
        pollIntervalMs: 10,
      });
      if (held.kind !== "acquired") {
        throw new Error("failed to seed a held update lock for this test");
      }
      const startAsked = lockAskedFor(START);

      const outcome = converge(controller);
      try {
        await startAsked;
        await held.handle.release();

        const result = await outcome;
        expect(result).toMatchObject({
          kind: "failed",
          message: expect.stringContaining("did not start within"),
        });
        expect(result).not.toMatchObject({
          kind: "deferred",
          message: "The host was started while this start waited for the lock.",
        });
        expect(events).toEqual(["ensure", "timed out"]);
        expect(waitForHostReady).toHaveBeenCalledTimes(1);
        expect(readSupervisorRunProvingAbsenceMock).toHaveBeenCalledTimes(4);
        expect(registerHostLoginItem).not.toHaveBeenCalled();
        expect(unregisterHostLoginItemGuarded).not.toHaveBeenCalled();
        expect(runBundledTraycerCliJson).not.toHaveBeenCalled();
      } finally {
        await held.handle.release();
        await outcome;
      }
    });

    it("publishes a host that became reachable as the readiness timeout was rechecked", async () => {
      const { controller, events } = stageDownHost(noopEnsure);
      readSupervisorRunProvingAbsenceMock
        .mockResolvedValueOnce(SUPERVISOR_DOWN)
        .mockResolvedValueOnce("in-motion");
      vi.mocked(waitForHostReady).mockImplementationOnce(async () => {
        events.push("timed out");
        writePidMetadata("production", { version: "1.7.0", pid: process.pid });
        events.push("reachable");
        return NOT_READY;
      });
      const held = await acquireUpdateAttemptLock({
        hostHomeDir: getHostFsLayout("production").rootDir,
        reason: "pending-revision-refresh",
        waitMs: 0,
        pollIntervalMs: 10,
      });
      if (held.kind !== "acquired") {
        throw new Error("failed to seed a held update lock for this test");
      }
      const startAsked = lockAskedFor(START);

      const outcome = converge(controller);
      try {
        await startAsked;
        await held.handle.release();

        await expect(outcome).resolves.toEqual({
          kind: "ok",
          value: { running: true, version: "1.7.0" },
        });
        expect(events).toEqual(["ensure", "timed out", "reachable", "publish"]);
        expect(readSupervisorRunProvingAbsenceMock).toHaveBeenCalledTimes(3);
        expect(registerHostLoginItem).not.toHaveBeenCalled();
        expect(unregisterHostLoginItemGuarded).not.toHaveBeenCalled();
      } finally {
        await held.handle.release();
        await outcome;
      }
    });

    it("reports a publication failure, not a timeout, when the ready host still answers", async () => {
      const { controller, events, lifecycle } = stageDownHost(noopEnsure);
      readSupervisorRunProvingAbsenceMock
        .mockResolvedValueOnce(SUPERVISOR_DOWN)
        .mockResolvedValueOnce("in-motion");
      vi.mocked(waitForHostReady).mockResolvedValueOnce({
        ready: true,
        version: "1.7.0",
        pid: process.pid,
        startedAt: "2026-01-01T00:00:00.000Z",
        reason: "ready",
      });
      vi.mocked(lifecycle.reloadSnapshotFromDisk).mockResolvedValue(null);
      const held = await acquireUpdateAttemptLock({
        hostHomeDir: getHostFsLayout("production").rootDir,
        reason: "pending-revision-refresh",
        waitMs: 0,
        pollIntervalMs: 10,
      });
      if (held.kind !== "acquired") {
        throw new Error("failed to seed a held update lock for this test");
      }
      const startAsked = lockAskedFor(START);

      const outcome = converge(controller);
      try {
        await startAsked;
        writePidMetadata("production", { version: "1.7.0", pid: process.pid });
        await held.handle.release();

        const result = await outcome;
        expect(result).toEqual({
          kind: "failed",
          message:
            "Traycer Host became unavailable while its startup was being published - run `traycer host doctor` to recover.",
          errorCode: null,
        });
        expect(events).toEqual(["ensure", "publish", "publish"]);
        expect(registerHostLoginItem).not.toHaveBeenCalled();
        expect(unregisterHostLoginItemGuarded).not.toHaveBeenCalled();
      } finally {
        await held.handle.release();
        await outcome;
      }
    });

    it("starts the host once a repair that holds the lock has released it", async () => {
      const { controller, events, spawned, holdReadiness } =
        stageDownHost(noopEnsure);
      const becomeReady = holdReadiness();
      const inRepair = deferred<void>();
      const finishRepair = deferred<void>();
      vi.mocked(
        retireCompetingCliRegistrationAtLaunchGuarded,
      ).mockImplementationOnce(async () => {
        inRepair.resolve();
        await finishRepair.promise;
        return "not-applicable";
      });
      const repaired = repair();
      await inRepair.promise;
      const startAsked = lockAskedFor(START);

      const outcome = converge(controller);
      try {
        await startAsked;

        expect(events).toEqual([]);
        finishRepair.resolve();
        await spawned;
        expect(events).toEqual(["register", "ensure"]);
        becomeReady();
        await expect(outcome).resolves.toEqual({
          kind: "ok",
          value: { running: true, version: "1.7.0" },
        });
        await expect(repaired).resolves.toEqual(REPAIRED);
        expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
      } finally {
        // A job left running would reach the next test's mocks.
        finishRepair.resolve();
        becomeReady();
        await Promise.all([outcome, repaired]);
      }
    });

    it("has a repair that arrives while the start holds the lock wait for it, then run", async () => {
      const { controller, events, spawned, holdReadiness } =
        stageDownHost(noopEnsure);
      const becomeReady = holdReadiness();
      const inRegister = deferred<void>();
      const finishRegister = deferred<void>();
      const register = vi.mocked(registerHostLoginItem).getMockImplementation();
      vi.mocked(registerHostLoginItem).mockImplementationOnce(
        async (...args) => {
          const result = await register!(...args);
          inRegister.resolve();
          await finishRegister.promise;
          return result;
        },
      );
      const outcome = converge(controller);
      try {
        await inRegister.promise;
        const repairAsked = lockAskedFor(REPAIR);

        const repaired = repair();
        await repairAsked;

        finishRegister.resolve();
        await expect(repaired).resolves.toEqual(REPAIRED);
        await spawned;
        expect(events).toEqual(["register", "ensure"]);
        becomeReady();
        await expect(outcome).resolves.toEqual({
          kind: "ok",
          value: { running: true, version: "1.7.0" },
        });
        expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
      } finally {
        // A job left running would reach the next test's mocks.
        finishRegister.resolve();
        becomeReady();
        await outcome;
      }
    });
  });

  it("defers over an update lock another process holds, and does not start after the check", async () => {
    const lockPath = updateAttemptLockPath(
      getHostFsLayout("production").rootDir,
    );
    const { events } = stageDownHost(async () => {
      // Free by now, so a second start would register.
      rmSync(lockPath);
      return noopEnsure();
    });
    mkdirSync(getHostFsLayout("production").rootDir, { recursive: true });
    writeFileSync(
      lockPath,
      JSON.stringify({
        pid: process.ppid,
        reason: "another-process",
        startedAt: "2026-01-01T00:00:00.000Z",
        hostname: null,
        token: "foreign-token",
        processStartedAtMs: null,
        processStartIdentity: null,
      }),
    );
    const controller = newControllerWithLockTiming(
      "production",
      async () => true,
      150,
      25,
    );

    await expect(converge(controller)).resolves.toMatchObject({
      kind: "deferred",
    });
    expect(events).toEqual(["ensure"]);
  });

  it("returns a start an update attempt refused as it is, without starting again after the check", async () => {
    const { controller } = stageDownHost(noopEnsure);
    writeActivationPark({ attemptId: "parked", generation: 1, sequence: 1 });
    let serviceStarts = 0;
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args[1] === "ensure") return noopEnsure();
      serviceStarts += 1;
      throw new TraycerCliError("E_HOST_UPDATE_ATTEMPT_ACTIVE", "parked");
    });

    await expect(converge(controller)).resolves.toMatchObject({
      kind: "deferred",
    });
    expect(serviceStarts).toBe(1);
  });

  it("starts first over the pid.json a killed host left, with no supervisor alive", async () => {
    const { controller, events } = stageDownHost(noopEnsure);
    writePidMetadata("production", {
      version: "1.7.0",
      pid: await exitedChildPid(),
    });
    readSupervisorRunMock.mockResolvedValue({
      state: "not-enforcing",
      supervisorPid: null,
      admittedAs: null,
      cliVersion: null,
    });

    await expect(converge(controller)).resolves.toMatchObject({ kind: "ok" });

    expect(events[0]).toBe("register");
    expect(events).toContain("ensure");
  });

  it.each([
    {
      when: "the converge is forced",
      force: true,
      policy: "keep-installed" as const,
      arrange: (): void => {},
    },
    {
      when: "the converge seeks a version",
      force: false,
      policy: "pinned-minimum" as const,
      arrange: (): void => {},
    },
    {
      when: "nothing is installed",
      force: false,
      policy: "keep-installed" as const,
      arrange: (): void => {
        rmSync(getHostFsLayout("production").installRecordFile);
      },
    },
    {
      when: "the host is already reachable",
      force: false,
      policy: "keep-installed" as const,
      arrange: (): void => {
        writePidMetadata("production", { version: "1.7.0", pid: process.pid });
      },
    },
    {
      when: "a service supervisor is alive though the host does not answer yet",
      force: false,
      policy: "keep-installed" as const,
      arrange: (): void => {
        readSupervisorRunMock.mockResolvedValue({
          state: "enforcing",
          supervisorPid: 9001,
          admittedAs: "service",
          cliVersion: null,
        });
      },
    },
    {
      when: "the supervisor record is being written",
      force: false,
      policy: "keep-installed" as const,
      arrange: (): void => {
        readSupervisorRunProvingAbsenceMock.mockResolvedValue("in-motion");
      },
    },
    {
      when: "a live host with no supervisor record does not answer",
      force: false,
      policy: "keep-installed" as const,
      arrange: (stopAnswering: () => void): void => {
        stopAnswering();
        writePidMetadata("production", {
          version: "1.7.0",
          pid: process.pid,
          processStartIdentity: ownProcessStartIdentity() ?? undefined,
        });
        readSupervisorRunMock.mockResolvedValue({
          state: "not-enforcing",
          supervisorPid: null,
          admittedAs: null,
          cliVersion: null,
        });
      },
    },
    {
      when: "pid.json is caught mid-write with no supervisor record",
      force: false,
      policy: "keep-installed" as const,
      arrange: (): void => {
        const layout = getHostFsLayout("production");
        mkdirSync(layout.rootDir, { recursive: true });
        writeFileSync(layout.pidMetadataFile, '{"pid":');
        readSupervisorRunMock.mockResolvedValue({
          state: "not-enforcing",
          supervisorPid: null,
          admittedAs: null,
          cliVersion: null,
        });
      },
    },
  ])("runs the check first when $when", async ({ force, policy, arrange }) => {
    const { controller, events, stopAnswering } = stageDownHost(noopEnsure);
    arrange(stopAnswering);

    await controller.convergeReady(force, { kind: "background" }, policy);

    expect(events[0]).toBe("ensure");
  });
});

// SMAppService can report not-found for a valid plist all session after
// bootout. Repeating registration leaves the host down. CLI takeover uses
// a raw LaunchAgent to bypass SMAppService and BTM.
describe("packaged-mac register failure: CLI-owned LaunchAgent takeover fallback", () => {
  const TAKEOVER_ARGV = [
    "host",
    "service",
    "install",
    "--takeover",
    "--lifecycle-origin",
    "desktop",
  ];

  function stagePackagedMacWorld(): HostController {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    // The fallback's readiness check keeps the normal version-equality
    // guard: the recovered host must publish the runtime the committed
    // installation expects (the beforeEach default reports 1.0.0, which
    // this world would rightly reject).
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.7.0",
      pid: 1,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });
    return controller;
  }

  it("activation cycle: register not-found recovers via the CLI takeover without a second SMAppService attempt", async () => {
    const controller = stagePackagedMacWorld();
    vi.mocked(registerHostLoginItem).mockResolvedValue("not-found");

    const outcome = await controller.activateInstalled(true, true);

    expect(outcome.kind).toBe("ok");
    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({ args: TAKEOVER_ARGV }),
    );
    // The futile-retry pin: `not-found` is sticky for this SMAppService
    // session, so neither the S8 wrapper nor the fallback may re-run the
    // register cycle.
    expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
    // SMAppService is unusable this session - the pending-revision monitor
    // must not boot the fallback host back out for a plist revision it
    // cannot land.
    expect(controller.isPendingRevisionRefreshQuarantined()).toBe(true);
  });

  it("activation cycle: a failing takeover returns a safe retry message", async () => {
    const controller = stagePackagedMacWorld();
    vi.mocked(registerHostLoginItem).mockResolvedValue("not-found");
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValue(
      new Error("takeover exploded"),
    );

    const outcome = await controller.activateInstalled(true, true);

    expect(outcome.kind).toBe("failed");
    if (outcome.kind === "failed") {
      expect(outcome.message).toBe("Traycer Host couldn't start. Try again.");
    }
    expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
  });

  // A live host can deny shutdown until its work completes. Surface retry
  // guidance without a reportable restart failure.
  it("activation cycle: a takeover denied by a busy host resolves busy - retry-later information, not a reportable failure", async () => {
    const controller = stagePackagedMacWorld();
    vi.mocked(registerHostLoginItem).mockResolvedValue("not-found");
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValue(
      new TraycerCliError(
        "E_HOST_BUSY",
        "service install --takeover: the running host has work in progress and denied the shutdown claim; retry once the work completes.",
      ),
    );

    const outcome = await controller.activateInstalled(true, true);

    // Workload contention is busy. Lock contention is deferred.
    expect(outcome.kind).not.toBe("failed");
    expect(outcome.kind).toBe("busy");
    if (outcome.kind === "busy") {
      expect(outcome.message).toContain("work in progress");
    }
    // The denial still quarantines this SMAppService session: the register
    // cycle is just as doomed as any other takeover-recoverable failure.
    expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
    expect(controller.isPendingRevisionRefreshQuarantined()).toBe(true);
  });

  it("activation cycle: a takeover that registered but never produced a ready host is a failure, not a silent success", async () => {
    const controller = stagePackagedMacWorld();
    vi.mocked(registerHostLoginItem).mockResolvedValue("not-registered");
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: false,
      version: null,
      pid: null,
      startedAt: null,
      reason: "pid metadata never appeared",
    });

    const outcome = await controller.activateInstalled(true, true);

    expect(outcome.kind).toBe("failed");
    if (outcome.kind === "failed") {
      expect(outcome.message).toContain("couldn't confirm the host started");
    }
  });
  // Check the approval gate on both activateInstalled and registerService.
  it("requires-approval NEVER escalates to the takeover (activateInstalled leg) - the toggle is the user's alone", async () => {
    const controller = stagePackagedMacWorld();
    vi.mocked(registerHostLoginItem).mockResolvedValue("requires-approval");
    // `requires-approval` still means the plist is registered, so the cycle
    // waits for readiness; only when the host does NOT come up does the
    // approval failure surface. A ready host here would be a legitimate
    // success and prove nothing about the escalation gate.
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: false,
      version: null,
      pid: null,
      startedAt: null,
      reason: "pid metadata never appeared",
    });
    vi.mocked(readHostLoginItemStatus).mockImplementation(() =>
      vi.mocked(waitForHostReady).mock.calls.length > 0
        ? "requires-approval"
        : "enabled",
    );

    const activateOutcome = await controller.activateInstalled(true, true);

    expect(activateOutcome.kind).toBe("failed");
    // Guards against a vacuous pass: the pre-bootout `requires-approval`
    // preflight must not have short-circuited before the cycle actually
    // reached registration - otherwise "failed" and no takeover would hold
    // trivially without exercising the escalation gate at all.
    expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
    expect(runBundledTraycerCliJson).not.toHaveBeenCalledWith(TAKEOVER_ARGV);
  });
  it("removed-by-user NEVER escalates to the takeover - reinstalling the service would defy the removal", async () => {
    const controller = stagePackagedMacWorld();
    // The register cycle's own in-lock re-check found the removal sentinel
    // (persisted mid-cycle by an in-app uninstall) - the fallback would
    // resurrect the exact registration the user just removed.
    vi.mocked(registerHostLoginItem).mockResolvedValue("removed-by-user");

    const outcome = await controller.activateInstalled(true, true);

    expect(outcome.kind).toBe("failed");
    if (outcome.kind === "failed") {
      expect(outcome.message).toBe(HOST_REMOVED_BY_USER_MESSAGE);
    }
    expect(runBundledTraycerCliJson).not.toHaveBeenCalledWith(TAKEOVER_ARGV);
  });
});

// Fixup E: `mutationEpoch` ownership. `streamBundled` captures
// `(mutationEpoch, mutationStatus !== null)` at spawn time, and only
// publishes a progress event through `setMutationProgress` when BOTH the
// spawning call was inside the mutation lane AND the epoch is still the one
// captured at spawn. `enqueueMutation` bumps the epoch at mutation start and
// end. Two things must hold:
//   (1) a `streamBundled` call made while NO mutation is active (e.g. the
//       `applyPendingLoginItemRevisionIfIdle` takeover recovery path, which
//       deliberately runs outside `enqueueMutation`) must never alter an
//       unrelated mutation's published progress, even if that mutation
//       starts and is still active when the out-of-lane call's progress
//       events arrive.
//   (2) a normal in-lane call still publishes its progress exactly as
//       before.
describe("streamBundled progress ownership: mutationEpoch (fixup E)", () => {
  it("a streamBundled call spawned OUTSIDE the mutation lane never publishes progress into an unrelated mutation that starts while it is still running", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(true);
    vi.mocked(registerHostLoginItem).mockResolvedValue("not-registered");
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: "1.7.0",
      pid: 1,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });

    const takeoverGate = deferred<{ data: unknown }>();
    const restartGate = deferred<{ data: unknown }>();
    // A plain `let` reassigned only inside the mock's closure loses its
    // narrowed (non-null) type at every read in this outer scope - TS's
    // control-flow analysis does not trace assignments made from inside a
    // nested function expression. Holding it as an object property sidesteps
    // that: property narrowing is re-evaluated from each guard, not frozen
    // to the variable's initializer.
    const takeoverEvents: { onEvent: ((event: NdjsonEvent) => void) | null } = {
      onEvent: null,
    };

    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("--takeover")) {
        takeoverEvents.onEvent = opts.onEvent;
        return takeoverGate.promise;
      }
      if (opts.args.includes("restart")) {
        return restartGate.promise;
      }
      return { data: {} };
    });

    const progresses: MutationProgress[] = [];
    const unsubscribe = controller.onMutationProgress((p) => {
      progresses.push(p);
    });

    // `applyPendingLoginItemRevisionIfIdle` runs OUTSIDE `enqueueMutation` -
    // no mutation is active when its takeover call spawns, so `streamBundled`
    // captures `spawnedInLane = false`. That is exactly what the `caller`
    // argument now names, so this call passes `"outside-lane"`: it is subject
    // to reverse admission and defers to a mutation that takes the lane.
    const refreshPromise =
      controller.applyPendingLoginItemRevisionIfIdle("outside-lane");
    await vi.waitFor(() => {
      if (takeoverEvents.onEvent === null) {
        throw new Error("takeover streamBundled call not reached yet");
      }
    });

    // A completely unrelated mutation starts while the out-of-lane takeover
    // call above is still in flight - `respawn`'s own restart call is gated
    // too, so its mutation stays active for the assertion below.
    const respawnPromise = controller.respawn({ kind: "background" }, "force");
    await flushMicrotasks();

    if (takeoverEvents.onEvent === null) {
      throw new Error("takeoverEvents.onEvent was never captured");
    }
    takeoverEvents.onEvent({
      type: "progress",
      stage: "register",
      percent: 50,
      bytes: null,
      totalBytes: null,
      message: "registering host-credential",
      workUnits: null,
    });
    await flushMicrotasks();

    // The active mutation is `respawn`'s, not the out-of-lane takeover's -
    // the progress event must not have landed anywhere.
    expect(progresses).toHaveLength(0);

    restartGate.resolve({ data: { activated: true } });
    await respawnPromise;
    takeoverGate.resolve({ data: {} });
    await refreshPromise;
    unsubscribe();
  });

  it("a normal in-lane streamBundled call still publishes its progress events", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });

    const progresses: MutationProgress[] = [];
    const unsubscribe = controller.onMutationProgress((p) => {
      progresses.push(p);
    });
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      opts.onEvent({
        type: "progress",
        stage: "restart",
        percent: 10,
        bytes: null,
        totalBytes: null,
        message: "restarting",
        workUnits: null,
      });
      return { data: { activated: true } };
    });

    const outcome = await controller.respawn({ kind: "background" }, "force");
    unsubscribe();

    expect(outcome.kind).toBe("ok");
    expect(progresses).toEqual([
      expect.objectContaining({ stage: "restart", percent: 10 }),
    ]);
  });
});

// On packaged macOS, converge can try host service start over a nonterminal
// attempt if the host is down and installed. Only E_SERVICE_CONTROL_FAILED
// permits fallback registration under supervisor relaunch rules using the
// on-disk install, without stamping the runtime. Attempt or lock contention
// must defer without registration.
//
// CLI-owned activation passes --defer-if-parked so a refusal skips the
// readiness wait and cannot be reported as a successful activation.
describe("the packaged-Mac park kickstart, and CLI-owned --defer-if-parked", () => {
  const RC_INSTALLED_VERSION = "2.0.0";

  function argvHasConsecutive(
    argv: readonly string[],
    needle: readonly string[],
  ): boolean {
    for (let i = 0; i + needle.length <= argv.length; i += 1) {
      if (needle.every((token, j) => argv[i + j] === token)) return true;
    }
    return false;
  }

  function allCliArgvCalls(): readonly (readonly string[])[] {
    const runCalls = vi
      .mocked(runBundledTraycerCliJson)
      .mock.calls.map((call) => call[0] as readonly string[]);
    const streamCalls = vi
      .mocked(streamBundledTraycerCliJson)
      .mock.calls.map(
        (call) => (call[0] as { readonly args: readonly string[] }).args,
      );
    return [...runCalls, ...streamCalls];
  }

  function serviceStartWasCalled(): boolean {
    return allCliArgvCalls().some((argv) =>
      argvHasConsecutive(argv, ["service", "start"]),
    );
  }

  function serviceStartArgv(): readonly string[] | undefined {
    return allCliArgvCalls().find((argv) =>
      argvHasConsecutive(argv, ["service", "start"]),
    );
  }

  function stampRuntimeWasCalled(): boolean {
    return vi
      .mocked(runBundledTraycerCliJson)
      .mock.calls.some((call) =>
        (call[0] as readonly string[]).includes("stamp-runtime"),
      );
  }

  function rcAttemptRecordFields(overrides: {
    readonly phase: HostUpdateAttemptPhase;
    readonly execution: HostUpdateAttemptExecution;
    readonly continuation: "resume-apply" | "activate" | null;
    readonly targetVersion: string;
    readonly claim?: Record<string, unknown>;
  }): Record<string, unknown> {
    const fields: Record<string, unknown> = {
      schemaVersion: 2,
      attemptId: "rc-attempt-1",
      generation: 1,
      sequence: 1,
      trigger: "manual",
      targetVersion: overrides.targetVersion,
      phase: overrides.phase,
      execution: overrides.execution,
      continuation: overrides.continuation,
      progress: null,
      startedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      completedAt: null,
      error: null,
    };
    if (overrides.claim !== undefined) fields.claim = overrides.claim;
    return fields;
  }

  function rcWriteAttemptRecord(fields: Record<string, unknown>): void {
    const layout = getHostFsLayout("production");
    mkdirSync(layout.rootDir, { recursive: true });
    writeFileSync(
      updateAttemptRecordPath(layout.rootDir),
      JSON.stringify(fields),
    );
  }

  function rcReadAttemptRecordBytes(): string {
    const layout = getHostFsLayout("production");
    return readFileSync(updateAttemptRecordPath(layout.rootDir), "utf8");
  }

  function stageParkedHostDown(): HostController {
    return stageParkedHostDownMutable().controller;
  }

  // Same world, but reachability is a live flag this test can flip - and a
  // `comeUp()` helper that flips it AND writes a live pid.json in one call -
  // so a row can simulate the host actually starting mid-cycle (inside a CLI
  // stub or a `registerHostLoginItem` mock), the way the fix is expected
  // to observe it: `readRunningRuntimeVersion`/`publishReachableHostSnapshot`
  // read the reachability probe and pid.json AFTER the start attempt, not
  // before.
  function stageParkedHostDownMutable(): {
    readonly controller: HostController;
    readonly comeUp: () => void;
  } {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    let reachable = false;
    const controller = newControllerWithReachability(
      "production",
      async () => reachable,
    );
    writeInstallRecord("production", {
      version: RC_INSTALLED_VERSION,
      runtimeVersion: RC_INSTALLED_VERSION,
    });
    return {
      controller,
      comeUp: () => {
        reachable = true;
        writePidMetadata("production", {
          version: RC_INSTALLED_VERSION,
          pid: process.pid,
        });
        vi.mocked(waitForHostReady).mockResolvedValue({
          ready: true,
          version: RC_INSTALLED_VERSION,
          pid: process.pid,
          startedAt: "2026-01-01T00:00:00.000Z",
          reason: "ready",
        });
      },
    };
  }

  function stageEnsureNoopAnd(
    serviceStart: () => Promise<StreamTraycerCliResult<unknown>>,
  ): void {
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("ensure")) {
        return {
          data: {
            action: "noop",
            version: RC_INSTALLED_VERSION,
            runtimeVersion: RC_INSTALLED_VERSION,
          },
        };
      }
      if (argvHasConsecutive(opts.args, ["service", "start"])) {
        return serviceStart();
      }
      return { data: {} };
    });
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (argvHasConsecutive(args, ["service", "start"])) {
        return serviceStart();
      }
      return {};
    });
  }

  it("does not boot out a fresh reachable host while a no-op convergence waits for the lock", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    writeInstallRecord("production", {
      version: RC_INSTALLED_VERSION,
      runtimeVersion: RC_INSTALLED_VERSION,
    });
    writePidMetadata("production", {
      version: RC_INSTALLED_VERSION,
      pid: process.pid,
    });
    vi.mocked(waitForHostReady).mockResolvedValue({
      ready: true,
      version: RC_INSTALLED_VERSION,
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    });
    const lockRequested = deferred<void>();
    let reachable = false;
    const controller = newControllerWithReachability(
      "production",
      async () => reachable,
    );
    stageEnsureNoopAnd(async () => ({ data: {} }));
    const held = await acquireDesktopCliLock({
      lockPath: cliLockPath("production"),
      reason: "queued-noop-recovery-test",
      waitMs: 0,
      pollIntervalMs: 10,
    });
    if (held.kind !== "acquired") throw new Error("could not hold CLI lock");

    updateLockAsk.onAsk = (reason) => {
      if (reason === "host-controller-activate") lockRequested.resolve();
    };
    try {
      const convergence = controller.convergeReady(
        false,
        { kind: "background" },
        "pinned-minimum",
      );
      await lockRequested.promise;
      reachable = true;
      await held.handle.release();
      await expect(convergence).resolves.toEqual({
        kind: "ok",
        value: { running: true, version: RC_INSTALLED_VERSION },
      });
      expect(unregisterHostLoginItemGuarded).not.toHaveBeenCalled();
      expect(registerHostLoginItem).not.toHaveBeenCalled();
    } finally {
      updateLockAsk.onAsk = null;
      await held.handle.release();
    }
  });

  it("recovers a failed no-op registration with a takeover bound to an empty host slot", async () => {
    const { controller, comeUp } = stageParkedHostDownMutable();
    vi.mocked(registerHostLoginItem).mockResolvedValueOnce("not-registered");
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(
      async ({ args }) => {
        if (args.includes("ensure")) {
          return {
            data: {
              action: "noop",
              version: RC_INSTALLED_VERSION,
              runtimeVersion: RC_INSTALLED_VERSION,
            },
          };
        }
        if (
          args.includes("--takeover") &&
          args.includes("--only-if-host-down")
        ) {
          comeUp();
          return { data: { runtimeVersion: RC_INSTALLED_VERSION } };
        }
        throw new Error("unexpected unguarded service operation");
      },
    );
    await expect(
      controller.convergeReady(false, { kind: "background" }, "pinned-minimum"),
    ).resolves.toEqual({
      kind: "ok",
      value: { running: true, version: RC_INSTALLED_VERSION },
    });
    expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
  });

  it.each(["keep-installed", "pinned-minimum"] as const)(
    "starts the loaded job over a waiting-for-work attempt with %s",
    async (policy) => {
      const { controller, comeUp } = stageParkedHostDownMutable();
      rcWriteAttemptRecord(
        rcAttemptRecordFields({
          phase: "waiting-for-work",
          execution: "parked",
          continuation: "resume-apply",
          targetVersion: "9.9.9",
        }),
      );
      const beforeBytes = rcReadAttemptRecordBytes();
      stageEnsureNoopAnd(async () => {
        comeUp();
        return { data: {} };
      });

      const outcome = await controller.convergeReady(
        false,
        { kind: "background" },
        policy,
      );
      expect(outcome.kind).toBe("ok");
      expect(serviceStartWasCalled()).toBe(true);
      expect(registerHostLoginItem).not.toHaveBeenCalled();
      expect(rcReadAttemptRecordBytes()).toBe(beforeBytes);
      // The bundled-spawn helper appends `--lifecycle-origin desktop` to every
      // start-capable command it sends (`withDesktopLifecycleOrigin`) - the
      // `host service start` call this row's fix makes is no exception.
      expect(
        argvHasConsecutive(serviceStartArgv() ?? [], [
          "--lifecycle-origin",
          "desktop",
        ]),
      ).toBe(true);
    },
  );

  it("(r2) install lease stopped the host, job booted out: `host service start` refuses E_SERVICE_CONTROL_FAILED, falls back to the login-item register", async () => {
    const { controller, comeUp } = stageParkedHostDownMutable();
    rcWriteAttemptRecord(
      rcAttemptRecordFields({
        phase: "waiting-for-work",
        execution: "parked",
        continuation: "resume-apply",
        targetVersion: "9.9.9",
      }),
    );
    const beforeBytes = rcReadAttemptRecordBytes();
    stageEnsureNoopAnd(async () => {
      throw new TraycerCliError(
        "E_SERVICE_CONTROL_FAILED",
        "the job is not loaded",
      );
    });
    vi.mocked(registerHostLoginItem).mockImplementation(async () => {
      comeUp();
      return "enabled";
    });

    const outcome = await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );

    expect(outcome.kind).toBe("ok");
    expect(registerHostLoginItem).toHaveBeenCalledTimes(1);
    expect(stampRuntimeWasCalled()).toBe(false);
    expect(rcReadAttemptRecordBytes()).toBe(beforeBytes);
  });

  it.each([
    { start: "`host service start`", jobLoaded: true },
    { start: "the login-item register", jobLoaded: false },
  ])(
    "spawns `host ensure` while the host that $start launched over a park is still booting",
    async ({ jobLoaded }) => {
      const { controller, comeUp } = stageParkedHostDownMutable();
      rcWriteAttemptRecord(
        rcAttemptRecordFields({
          phase: "waiting-for-work",
          execution: "parked",
          continuation: "resume-apply",
          targetVersion: "9.9.9",
        }),
      );
      const spawned = deferred<void>();
      const ready = deferred<void>();
      vi.mocked(streamBundledTraycerCliJson).mockImplementation(
        async (opts) => {
          if (opts.args.includes("ensure")) {
            spawned.resolve();
            return {
              data: {
                action: "noop",
                version: RC_INSTALLED_VERSION,
                runtimeVersion: RC_INSTALLED_VERSION,
              },
            };
          }
          if (!jobLoaded && argvHasConsecutive(opts.args, ["service", "start"]))
            throw new TraycerCliError(
              "E_SERVICE_CONTROL_FAILED",
              "the job is not loaded",
            );
          return { data: {} };
        },
      );
      vi.mocked(waitForHostReady).mockImplementation(async () => {
        await ready.promise;
        comeUp();
        return {
          ready: true,
          version: RC_INSTALLED_VERSION,
          pid: process.pid,
          startedAt: "2026-01-01T00:00:00.000Z",
          reason: "ready",
        };
      });

      const outcome = controller.convergeReady(
        false,
        { kind: "background" },
        "keep-installed",
      );
      // Never resolves if the check waits for the start's readiness.
      await spawned.promise;
      ready.resolve();

      await expect(outcome).resolves.toMatchObject({ kind: "ok" });
      expect(registerHostLoginItem).toHaveBeenCalledTimes(jobLoaded ? 0 : 1);
    },
  );

  it("(r6) mode none: a quiesced controller's background convergeReady defers with zero spawns", async () => {
    const controller = stageParkedHostDown();
    rcWriteAttemptRecord(
      rcAttemptRecordFields({
        phase: "waiting-for-work",
        execution: "parked",
        continuation: "resume-apply",
        targetVersion: "9.9.9",
      }),
    );
    controller.quiesce();
    expect(controller.automaticIntentsSuspended).toBe(true);

    const outcome = await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );

    expect(outcome.kind).toBe("deferred");
    expect(runBundledTraycerCliJson).not.toHaveBeenCalled();
    expect(streamBundledTraycerCliJson).not.toHaveBeenCalled();
    expect(registerHostLoginItem).not.toHaveBeenCalled();
  });

  it("(r3) control: a waiting-to-activate park with a MISMATCHED claim keeps the kickstart arm refused", async () => {
    const controller = stageParkedHostDown();
    rcWriteAttemptRecord(
      rcAttemptRecordFields({
        phase: "waiting-to-activate",
        execution: "parked",
        continuation: "activate",
        targetVersion: RC_INSTALLED_VERSION,
        claim: {
          installedVersion: RC_INSTALLED_VERSION,
          installGeneration:
            "mismatched-generation-does-not-match-install-record",
          stageFingerprint: null,
          allowDowngrade: false,
          acceptStoreFormatLoss: false,
        },
      }),
    );
    stageEnsureNoopAnd(async () => {
      throw new TraycerCliError(
        "E_HOST_UPDATE_ATTEMPT_ACTIVE",
        "a host update attempt is active",
      );
    });

    const outcome = await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );

    expect(outcome.kind).toBe("deferred");
    expect(registerHostLoginItem).not.toHaveBeenCalled();
  });

  it("(r4) control: the same mismatched park keeps the register arm refused when `host service start` fails E_SERVICE_CONTROL_FAILED", async () => {
    const controller = stageParkedHostDown();
    rcWriteAttemptRecord(
      rcAttemptRecordFields({
        phase: "waiting-to-activate",
        execution: "parked",
        continuation: "activate",
        targetVersion: RC_INSTALLED_VERSION,
        claim: {
          installedVersion: RC_INSTALLED_VERSION,
          installGeneration:
            "mismatched-generation-does-not-match-install-record",
          stageFingerprint: null,
          allowDowngrade: false,
          acceptStoreFormatLoss: false,
        },
      }),
    );
    stageEnsureNoopAnd(async () => {
      throw new TraycerCliError(
        "E_SERVICE_CONTROL_FAILED",
        "the job is not loaded",
      );
    });

    const outcome = await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );

    expect(outcome.kind).not.toBe("ok");
    expect(registerHostLoginItem).not.toHaveBeenCalled();
  });

  it("(r5) control: an `applying` record keeps everything refused, nothing registered", async () => {
    const controller = stageParkedHostDown();
    rcWriteAttemptRecord(
      rcAttemptRecordFields({
        phase: "applying",
        execution: "active",
        continuation: null,
        targetVersion: "9.9.9",
      }),
    );
    stageEnsureNoopAnd(async () => {
      throw new TraycerCliError(
        "E_SERVICE_CONTROL_FAILED",
        "the job is not loaded",
      );
    });

    const outcome = await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );

    expect(outcome.kind).toBe("deferred");
    expect(registerHostLoginItem).not.toHaveBeenCalled();
  });

  it("(o1) CLI-owned activateInstalled: the `host restart` argv includes --defer-if-parked", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(false);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: RC_INSTALLED_VERSION,
      runtimeVersion: null,
    });
    writePidMetadata("production", {
      version: RC_INSTALLED_VERSION,
      pid: process.pid,
    });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: {
        restarted: true,
        installGeneration: null,
        runtimeVersion: "1.0.0",
        runtimeWasNull: true,
      },
    });
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("available")) {
        return availableSnapshotFixture(RC_INSTALLED_VERSION, [
          RC_INSTALLED_VERSION,
        ]);
      }
      if (args.includes("stamp-runtime")) {
        return { outcome: "stamped" };
      }
      return {};
    });

    await controller.activateInstalled(false, true);

    expect(streamBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.arrayContaining(["--defer-if-parked"]),
      }),
    );
  });

  // `force` is the user's explicit Force after a busy refusal, so the restart
  // passes `--force`: a plain `host restart` asks the host to stand down and
  // refuses a busy one, which would only refuse the Force again.
  it("(o3) CLI-owned activateInstalled(force): the `host restart` argv carries --force and --defer-if-parked, never --if-idle", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(false);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: RC_INSTALLED_VERSION,
      runtimeVersion: null,
    });
    writePidMetadata("production", {
      version: RC_INSTALLED_VERSION,
      pid: process.pid,
    });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: {
        restarted: true,
        installGeneration: null,
        runtimeVersion: "1.0.0",
        runtimeWasNull: true,
      },
    });
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("available")) {
        return availableSnapshotFixture(RC_INSTALLED_VERSION, [
          RC_INSTALLED_VERSION,
        ]);
      }
      if (args.includes("stamp-runtime")) {
        return { outcome: "stamped" };
      }
      return {};
    });

    await controller.activateInstalled(true, true);

    const restartArgv = allCliArgvCalls().find((argv) =>
      argvHasConsecutive(argv, ["host", "restart"]),
    );
    expect(restartArgv).toBeDefined();
    expect(
      argvHasConsecutive(restartArgv ?? [], ["--force", "--defer-if-parked"]),
    ).toBe(true);
    expect((restartArgv ?? []).includes("--if-idle")).toBe(false);
  });

  it("(o2) CLI-owned activateInstalled: a `deferredForParkedActivation` restart result is `deferred`, with no readiness wait", async () => {
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(false);
    const controller = newController("production");
    writeInstallRecord("production", {
      version: RC_INSTALLED_VERSION,
      runtimeVersion: null,
    });
    writePidMetadata("production", {
      version: RC_INSTALLED_VERSION,
      pid: process.pid,
    });
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: {
        restarted: false,
        deferredForParkedActivation: true,
        installGeneration: null,
        runtimeVersion: null,
        runtimeWasNull: false,
      },
    });
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("available")) {
        return availableSnapshotFixture(RC_INSTALLED_VERSION, [
          RC_INSTALLED_VERSION,
        ]);
      }
      return {};
    });

    const outcome = await controller.activateInstalled(false, true);

    expect(outcome.kind).toBe("deferred");
    expect(waitForHostReady).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// A host whose Scheduled Task another Windows user owns, or whose task its
// owner disabled: the update WAITS (launch apply), the explicit apply reports
// the task's state instead of "failed to start", and neither reaches the
// failure table. These drive the controller's mapping of the CLI's typed
// answers (`E_SERVICE_REGISTRATION_DISABLED` / exit 79, `postSwapWarning`,
// `E_SERVICE_TASK_NOT_OWNED`); the CLI side is proved in traycer-cli's suites.
// ---------------------------------------------------------------------------
describe("service-registration states: disabled task and another user's task", () => {
  const STAGE_ID = "stage-1.8.0";
  // T08 ruling 13's sentences, spelled out rather than imported so a copy
  // change is a visible test change.
  const UNCONFIRMED =
    "Traycer couldn't confirm that the Traycer Host task on this PC belongs to your Windows account, so it left the task alone. Try again, or run `traycer host doctor`.";
  const UNCONFIRMED_LEFT_IN_PLACE =
    "Traycer couldn't confirm that the Traycer Host task on this PC belongs to your Windows account, so it left the task in place; everything of yours was removed.";

  function stageOverInstalled(controller: HostController): HostController {
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
    writeStagedRecord("production", "1.8.0", "1.8.0");
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.8.0", ["1.8.0"]),
    );
    return controller;
  }

  const disabledRefusal = (): TraycerCliError =>
    new TraycerCliError("E_SERVICE_REGISTRATION_DISABLED", "task is disabled");
  // The file's `TraycerCliError` mock takes only (code, message); the real
  // class's `exitCode` is stood in for by assigning it, with a code that is
  // not the disabled one, so only the exit code can name the refusal.
  const exitOnlyRefusal = (): TraycerCliError =>
    Object.assign(new TraycerCliError("E_UNNAMED", "host update refused"), {
      exitCode: HOST_UPDATE_SERVICE_UNSTARTABLE_EXIT_CODE,
    });

  function applySpawns(): number {
    return vi
      .mocked(streamBundledTraycerCliJson)
      .mock.calls.filter(([opts]) => opts.args.includes("apply")).length;
  }

  async function latchOnDisk(): Promise<HostUpdateParkLatch | null> {
    return readHostUpdateParkLatch(getHostFsLayout("production"), null);
  }

  describe("14: the launch apply refused over a disabled task is a deferral", () => {
    for (const [name, refusal] of [
      ["the typed code", disabledRefusal],
      ["the exit code alone (a CLI that names no code)", exitOnlyRefusal],
    ] as const) {
      it(`${name} resolves deferred with the update-waiting copy and records the latch for that stage`, async () => {
        const controller = stageOverInstalled(newController("production"));
        vi.mocked(streamBundledTraycerCliJson).mockRejectedValue(refusal());

        const outcome = await controller.applyStaged("launch", false);

        expect(outcome).toEqual({
          kind: "deferred",
          message: HOST_UPDATE_SERVICE_DISABLED_MESSAGE,
        });
        expect(await latchOnDisk()).toEqual({
          stageFingerprint: encodeStageFingerprint(STAGE_ID),
          reason: "disabled",
          latchedAtMs: expect.any(Number),
        });
      });
    }

    it("a manual apply refused the same way is a deferral too, and writes no latch", async () => {
      const controller = stageOverInstalled(newController("production"));
      vi.mocked(streamBundledTraycerCliJson).mockRejectedValue(
        disabledRefusal(),
      );

      const outcome = await controller.applyStaged("manual", false);

      expect(outcome).toEqual({
        kind: "deferred",
        message: HOST_UPDATE_SERVICE_DISABLED_MESSAGE,
      });
      expect(await latchOnDisk()).toBeNull();
    });

    // R5 §G: `E_SERVICE_TASK_NOT_OWNED` outranks the bare-exit-code fallback
    // in `unstartableServiceRefusal` - it names its own reason even carrying
    // the disabled park's exit code (79, `host update`'s automatic path over
    // a not-owned task that admitted no host - the "no-host" refusal still
    // parks the same way a disabled one does).
    it("a launch apply refused exit 79 with E_SERVICE_TASK_NOT_OWNED is a deferral with the not-owned copy, and latches reason: not-owned", async () => {
      const controller = stageOverInstalled(newController("production"));
      const notOwnedRefusal = Object.assign(
        new TraycerCliError(
          "E_SERVICE_TASK_NOT_OWNED",
          "not this account's task",
        ),
        {
          exitCode: HOST_UPDATE_SERVICE_UNSTARTABLE_EXIT_CODE,
          details: { deferred: true, reason: "other-owner" },
        },
      );
      vi.mocked(streamBundledTraycerCliJson).mockRejectedValue(notOwnedRefusal);

      const outcome = await controller.applyStaged("launch", false);

      expect(outcome).toEqual({
        kind: "deferred",
        message: SERVICE_TASK_NOT_OWNED_MESSAGE,
      });
      expect(await latchOnDisk()).toEqual({
        stageFingerprint: encodeStageFingerprint(STAGE_ID),
        reason: "not-owned",
        latchedAtMs: expect.any(Number),
      });
      expect((await controller.getStatus()).updateDeferral).toEqual({
        message: SERVICE_TASK_NOT_OWNED_MESSAGE,
        code: SERVICE_TASK_NOT_OWNED_CODE,
      });
    });

    it("an explicit apply (Update now) refused exit 1 with E_SERVICE_TASK_NOT_OWNED is a deferral with the not-owned copy, and writes no latch", async () => {
      const controller = stageOverInstalled(newController("production"));
      const notOwnedRefusal = Object.assign(
        new TraycerCliError(
          "E_SERVICE_TASK_NOT_OWNED",
          "not this account's task",
        ),
        { exitCode: 1, details: { reason: "other-owner" } },
      );
      vi.mocked(streamBundledTraycerCliJson).mockRejectedValue(notOwnedRefusal);

      const outcome = await controller.applyStaged("manual", false);

      expect(outcome).toEqual({
        kind: "deferred",
        message: SERVICE_TASK_NOT_OWNED_MESSAGE,
      });
      expect(await latchOnDisk()).toBeNull();
    });

    // T08 ruling 13: the same refusal over a task whose owner the CLI could
    // not confirm is not another user's. It parks and latches exactly as
    // before; the copy, on the outcome and on the update row, says that the
    // owner could not be confirmed.
    it("a launch apply refused exit 79 with E_SERVICE_TASK_NOT_OWNED, reason unconfirmed: the unconfirmed copy, latched as owner-unconfirmed, and the row says the same", async () => {
      const controller = stageOverInstalled(newController("production"));
      vi.mocked(streamBundledTraycerCliJson).mockRejectedValue(
        Object.assign(
          new TraycerCliError("E_SERVICE_TASK_NOT_OWNED", "the CLI's words"),
          {
            exitCode: HOST_UPDATE_SERVICE_UNSTARTABLE_EXIT_CODE,
            details: { deferred: true, reason: "unconfirmed" },
          },
        ),
      );

      const outcome = await controller.applyStaged("launch", false);

      expect(outcome).toEqual({ kind: "deferred", message: UNCONFIRMED });
      expect(await latchOnDisk()).toEqual({
        stageFingerprint: encodeStageFingerprint(STAGE_ID),
        reason: "owner-unconfirmed",
        latchedAtMs: expect.any(Number),
      });
      expect((await controller.getStatus()).updateDeferral).toEqual({
        message: UNCONFIRMED,
        code: SERVICE_TASK_NOT_OWNED_CODE,
      });
      // And the next launch, skipping the spawn, says it from the latch.
      expect(await controller.applyStaged("launch", false)).toEqual({
        kind: "deferred",
        message: UNCONFIRMED,
      });
      expect(applySpawns()).toBe(1);
    });

    it("an explicit apply refused with reason unconfirmed: the unconfirmed copy, never another Windows user", async () => {
      const controller = stageOverInstalled(newController("production"));
      vi.mocked(streamBundledTraycerCliJson).mockRejectedValue(
        Object.assign(
          new TraycerCliError("E_SERVICE_TASK_NOT_OWNED", "the CLI's words"),
          { exitCode: 1, details: { reason: "unconfirmed" } },
        ),
      );

      const outcome = await controller.applyStaged("manual", false);

      expect(outcome).toEqual({ kind: "deferred", message: UNCONFIRMED });
    });

    it.each([
      ["missing details", undefined],
      ["missing reason", {}],
      ["unknown reason", { reason: "future-reason" }],
      ["invalid reason", { reason: 17 }],
    ] as const)(
      "a not-owned refusal with %s is not called another user's",
      async (_label, details) => {
        const controller = stageOverInstalled(newController("production"));
        vi.mocked(streamBundledTraycerCliJson).mockRejectedValue(
          Object.assign(
            new TraycerCliError("E_SERVICE_TASK_NOT_OWNED", "the CLI's words"),
            { exitCode: 1, details },
          ),
        );

        const outcome = await controller.applyStaged("manual", false);

        expect(outcome).toEqual({ kind: "deferred", message: UNCONFIRMED });
      },
    );
  });

  describe("15: the latch", () => {
    async function latchTheStage(
      ageMs: number,
      reason: HostUpdateParkReason,
    ): Promise<void> {
      await writeHostUpdateParkLatch(getHostFsLayout("production"), {
        stageFingerprint: encodeStageFingerprint(STAGE_ID),
        reason,
        latchedAtMs: Date.now() - ageMs,
      });
    }

    it("a second launch apply for the same stage makes no CLI spawn", async () => {
      const controller = stageOverInstalled(newController("production"));
      vi.mocked(streamBundledTraycerCliJson).mockRejectedValue(
        disabledRefusal(),
      );
      await controller.applyStaged("launch", false);
      expect(applySpawns()).toBe(1);

      const again = await controller.applyStaged("launch", false);

      expect(again).toEqual({
        kind: "deferred",
        message: HOST_UPDATE_SERVICE_DISABLED_MESSAGE,
      });
      expect(applySpawns()).toBe(1);
    });

    it("a new stage fingerprint asks the CLI again", async () => {
      const controller = stageOverInstalled(newController("production"));
      await latchTheStage(0, "disabled");
      writeStagedRecord("production", "1.9.0", "1.9.0");
      vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
        availableSnapshotFixture("1.9.0", ["1.9.0"]),
      );
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: { outcome: "no-op", installedVersion: "1.7.0" },
      });

      await controller.applyStaged("launch", false);

      expect(applySpawns()).toBe(1);
    });

    it("a latch older than 24 hours asks the CLI again", async () => {
      const controller = stageOverInstalled(newController("production"));
      await latchTheStage(HOST_UPDATE_PARK_LATCH_TTL_MS + 60_000, "disabled");
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: { outcome: "no-op", installedVersion: "1.7.0" },
      });

      await controller.applyStaged("launch", false);

      expect(applySpawns()).toBe(1);
    });

    it("a manual apply ignores a latch that holds", async () => {
      const controller = stageOverInstalled(newController("production"));
      await latchTheStage(0, "disabled");
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: { outcome: "no-op", installedVersion: "1.7.0" },
      });

      await controller.applyStaged("manual", false);

      expect(applySpawns()).toBe(1);
    });

    it("a successful registerService clears the latch, so the next launch apply spawns", async () => {
      const controller = stageOverInstalled(newController("production"));
      await latchTheStage(0, "disabled");
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({ data: {} });
      vi.mocked(waitForHostReady).mockResolvedValue({
        ready: true,
        version: "1.7.0",
        pid: process.pid,
        startedAt: "2026-01-01T00:00:00.000Z",
        reason: "ready",
      });

      const registered = await controller.registerService({
        kind: "background",
      });
      expect(registered.kind).toBe("ok");
      expect(await latchOnDisk()).toBeNull();

      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: { outcome: "no-op", installedVersion: "1.7.0" },
      });
      await controller.applyStaged("launch", false);
      expect(applySpawns()).toBe(1);
    });

    it("a registerService that failed leaves the latch standing", async () => {
      const controller = stageOverInstalled(newController("production"));
      await latchTheStage(0, "disabled");
      vi.mocked(streamBundledTraycerCliJson).mockRejectedValue(
        new TraycerCliError("E_SOMETHING_ELSE", "no"),
      );

      const registered = await controller.registerService({
        kind: "background",
      });

      expect(registered.kind).not.toBe("ok");
      expect(await latchOnDisk()).not.toBeNull();
    });

    it("getStatus().updateDeferral is set while the latch holds for the staged stage and an update is ready", async () => {
      const controller = stageOverInstalled(newController("production"));
      await latchTheStage(0, "disabled");

      expect((await controller.getStatus()).updateDeferral).toEqual({
        message: HOST_UPDATE_SERVICE_DISABLED_MESSAGE,
        code: "E_SERVICE_REGISTRATION_DISABLED",
      });
    });

    it("getStatus().updateDeferral is null with no latch, for another stage, past the bound, and with no update ready", async () => {
      const controller = stageOverInstalled(newController("production"));
      expect((await controller.getStatus()).updateDeferral).toBeNull();

      await writeHostUpdateParkLatch(getHostFsLayout("production"), {
        stageFingerprint: encodeStageFingerprint("stage-other"),
        reason: "disabled",
        latchedAtMs: Date.now(),
      });
      expect((await controller.getStatus()).updateDeferral).toBeNull();

      await latchTheStage(HOST_UPDATE_PARK_LATCH_TTL_MS + 60_000, "disabled");
      expect((await controller.getStatus()).updateDeferral).toBeNull();

      await latchTheStage(0, "disabled");
      writeInstallRecord("production", {
        version: "1.8.0",
        runtimeVersion: "1.8.0",
      });
      expect((await controller.getStatus()).updateDeferral).toBeNull();
    });
  });

  describe("16: an explicit apply that left the task as it found it", () => {
    function appliedWith(postSwapWarning: {
      readonly code: string;
      readonly message: string;
      readonly details: unknown;
    }): void {
      vi.mocked(streamBundledTraycerCliJson).mockImplementation(
        async (opts) => {
          if (opts.args.includes("download")) return { data: {} };
          return {
            data: {
              outcome: "applied",
              record: { version: "1.8.0", runtimeVersion: "1.8.0" },
              runningActivated: false,
              installGeneration: null,
              postSwapError: null,
              postSwapWarning,
            },
          };
        },
      );
    }

    it("a disabled task is a deferral in the app's words, never installed-not-converged", async () => {
      const controller = stageOverInstalled(newController("production"));
      appliedWith({
        code: "E_SERVICE_REGISTRATION_DISABLED",
        message: "the CLI's own words",
        details: null,
      });

      const outcome = await controller.applyStaged("manual", false);

      expect(outcome).toEqual({
        kind: "deferred",
        message: HOST_UPDATED_SERVICE_DISABLED_MESSAGE,
      });
    });

    it("another user's task is a deferral with the not-owned copy", async () => {
      const controller = stageOverInstalled(newController("production"));
      appliedWith({
        code: "E_SERVICE_TASK_NOT_OWNED",
        message: "the CLI's own words",
        details: { reason: "other-owner" },
      });

      const outcome = await controller.applyStaged("manual", false);

      expect(outcome).toEqual({
        kind: "deferred",
        message: SERVICE_TASK_NOT_OWNED_MESSAGE,
      });
    });

    it("a task whose owner could not be confirmed is a deferral with the unconfirmed copy", async () => {
      const controller = stageOverInstalled(newController("production"));
      appliedWith({
        code: "E_SERVICE_TASK_NOT_OWNED",
        message: "the CLI's own words",
        details: { reason: "unconfirmed" },
      });

      const outcome = await controller.applyStaged("manual", false);

      expect(outcome).toEqual({ kind: "deferred", message: UNCONFIRMED });
    });

    it("the disabled deferral ends a standing latch (the bytes are applied now)", async () => {
      const controller = stageOverInstalled(newController("production"));
      await writeHostUpdateParkLatch(getHostFsLayout("production"), {
        stageFingerprint: encodeStageFingerprint(STAGE_ID),
        reason: "disabled",
        latchedAtMs: Date.now(),
      });
      appliedWith({
        code: "E_SERVICE_REGISTRATION_DISABLED",
        message: "x",
        details: null,
      });

      await controller.applyStaged("manual", false);

      expect(await latchOnDisk()).toBeNull();
    });

    it("control: a postSwapError with no warning is still installed-not-converged", async () => {
      const controller = stageOverInstalled(newController("production"));
      vi.mocked(streamBundledTraycerCliJson).mockImplementation(
        async (opts) => {
          if (opts.args.includes("download")) return { data: {} };
          return {
            data: {
              outcome: "applied",
              record: { version: "1.8.0", runtimeVersion: "1.8.0" },
              runningActivated: false,
              installGeneration: null,
              postSwapError: "boom",
            },
          };
        },
      );

      const outcome = await controller.applyStaged("manual", false);

      expect(outcome.kind).toBe("installed-not-converged");
    });
  });

  describe("17: another user's task from ensure, and from a removal", () => {
    it("E_SERVICE_TASK_NOT_OWNED from ensure is a deferral with the not-owned copy, and lastEnsureFailure records it", async () => {
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
        Object.assign(
          new TraycerCliError(
            "E_SERVICE_TASK_NOT_OWNED",
            "the CLI's own words",
          ),
          { details: { verb: "run", reason: "other-owner" } },
        ),
      );

      const outcome = await controller.convergeReady(
        false,
        { kind: "background" },
        "keep-installed",
      );

      expect(outcome).toEqual({
        kind: "deferred",
        message: SERVICE_TASK_NOT_OWNED_MESSAGE,
      });
      expect((await controller.getStatus()).lastEnsureFailure).toEqual({
        message: SERVICE_TASK_NOT_OWNED_MESSAGE,
        code: "E_SERVICE_TASK_NOT_OWNED",
      });
    });

    it("E_SERVICE_TASK_NOT_OWNED from ensure with reason unconfirmed: the unconfirmed copy, on the outcome and in lastEnsureFailure", async () => {
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
        Object.assign(
          new TraycerCliError(
            "E_SERVICE_TASK_NOT_OWNED",
            "the CLI's own words",
          ),
          { details: { verb: "run", reason: "unconfirmed" } },
        ),
      );

      const outcome = await controller.convergeReady(
        false,
        { kind: "background" },
        "keep-installed",
      );

      expect(outcome).toEqual({ kind: "deferred", message: UNCONFIRMED });
      expect((await controller.getStatus()).lastEnsureFailure).toEqual({
        message: UNCONFIRMED,
        code: "E_SERVICE_TASK_NOT_OWNED",
      });
    });

    it("any other deferral leaves lastEnsureFailure as it was", async () => {
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
        new TraycerCliError("E_HOST_RESTART_TARGET_CHANGED", "target changed"),
      );

      const outcome = await controller.convergeReady(
        false,
        { kind: "background" },
        "keep-installed",
      );

      expect(outcome.kind).toBe("deferred");
      expect((await controller.getStatus()).lastEnsureFailure).toBeNull();
    });

    it("uninstallHost carries the warning and reports no deregistration when the CLI left another user's task", async () => {
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: {
          removedInstallDir: true,
          serviceUninstalled: true,
          serviceWarning: {
            code: "E_SERVICE_TASK_NOT_OWNED",
            message: "cli",
            details: { reason: "other-owner" },
          },
        },
      });

      const outcome = await controller.uninstallHost(true);

      expect(outcome).toMatchObject({
        kind: "ok",
        value: {
          removedInstallDir: true,
          deregisteredService: false,
          serviceWarning: SERVICE_TASK_LEFT_IN_PLACE_MESSAGE,
        },
      });
    });

    it("uninstallHost over a task whose owner could not be confirmed carries the unconfirmed warning", async () => {
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: {
          removedInstallDir: true,
          serviceUninstalled: true,
          serviceWarning: {
            code: "E_SERVICE_TASK_NOT_OWNED",
            message: "cli",
            details: { reason: "unconfirmed" },
          },
        },
      });

      const outcome = await controller.uninstallHost(true);

      expect(outcome).toMatchObject({
        kind: "ok",
        value: {
          deregisteredService: false,
          serviceWarning: UNCONFIRMED_LEFT_IN_PLACE,
        },
      });
    });

    it("removeTraycer carries the warning too", async () => {
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      answerMacRemoval(async () => ({
        data: {
          removedInstallDir: true,
          serviceUninstalled: true,
          serviceWarning: {
            code: "E_SERVICE_TASK_NOT_OWNED",
            message: "cli",
            details: { reason: "other-owner" },
          },
        },
      }));

      const outcome = await controller.removeTraycer();

      expect(outcome).toMatchObject({
        kind: "ok",
        value: { serviceWarning: SERVICE_TASK_LEFT_IN_PLACE_MESSAGE },
      });
    });

    it("control: a removal with no warning carries none", async () => {
      const controller = newController("production");
      writeInstallRecord("production", {
        version: "1.7.0",
        runtimeVersion: "1.7.0",
      });
      vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
        data: { removedInstallDir: true, serviceUninstalled: true },
      });

      const outcome = await controller.uninstallHost(true);

      expect(outcome).toMatchObject({
        kind: "ok",
        value: { deregisteredService: true, serviceWarning: null },
      });
    });
  });
});

// ---------------------------------------------------------------------------
// A person's terminal-started host (`traycer host start`) is never started,
// restarted, replaced or killed by this app, and it never holds the lane: the
// ensure adopts one that answers and defers over one that does not.
// ---------------------------------------------------------------------------
describe("host start over a terminal-started host", () => {
  function arrangeTerminalRun(): void {
    readSupervisorRunMock.mockResolvedValue({
      state: "enforcing",
      supervisorPid: 4242,
      admittedAs: "foreground",
      cliVersion: null,
    });
    writeInstallRecord("production", {
      version: "1.7.0",
      runtimeVersion: "1.7.0",
    });
    writePidMetadata("production", { version: "1.7.0", pid: process.pid });
  }

  it("convergeReady adopts a terminal host that answers - ok with its version, no CLI spawn", async () => {
    arrangeTerminalRun();
    const controller = newController("production");

    const outcome = await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );

    expect(outcome).toEqual({
      kind: "ok",
      value: { running: true, version: "1.7.0" },
    });
    expect(streamBundledTraycerCliJson).not.toHaveBeenCalled();
    expect((await controller.getStatus()).lastEnsureFailure).toBeNull();
  });

  it("convergeReady defers over a terminal host that does not answer, spawns nothing, and frees the lane", async () => {
    arrangeTerminalRun();
    const controller = newControllerWithReachability(
      "production",
      async () => false,
    );

    const outcome = await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );

    expect(outcome).toEqual({
      kind: "deferred",
      message: HOST_NOT_SERVICE_RUN_MESSAGE,
    });
    expect(streamBundledTraycerCliJson).not.toHaveBeenCalled();
    const status = await controller.getStatus();
    expect(status.mutation).toBeNull();
    expect(status.lastEnsureFailure).toEqual({
      message: HOST_NOT_SERVICE_RUN_MESSAGE,
      code: "E_HOST_NOT_SERVICE_RUN",
    });
  });

  it("recoverIfDown defers over a terminal host - nothing is spawned to replace it", async () => {
    arrangeTerminalRun();
    const controller = newControllerWithReachability(
      "production",
      async () => false,
    );

    const outcome = await controller.recoverIfDown();

    expect(outcome).toEqual({
      kind: "deferred",
      message: HOST_NOT_SERVICE_RUN_MESSAGE,
    });
    expect(streamBundledTraycerCliJson).not.toHaveBeenCalled();
    expect(runBundledTraycerCliJson).not.toHaveBeenCalled();
    expect((await controller.getStatus()).mutation).toBeNull();
  });
});

describe("manual Update now selects the carried archive", () => {
  function writeCarriedDescriptor(version: string): void {
    const cliDir = join(workHome, "bundled-cli");
    mkdirSync(cliDir, { recursive: true });
    const cliPath = join(cliDir, "traycer");
    writeFileSync(cliPath, "");
    const arch =
      process.platform === "win32" && process.arch === "arm64"
        ? "x64"
        : process.arch;
    writeFileSync(
      join(cliDir, `host-runtime-${process.platform}-${arch}.descriptor.json`),
      JSON.stringify({ version }),
    );
    vi.mocked(resolveBundledCliPath).mockResolvedValue(cliPath);
  }

  function ready(version: string) {
    return {
      ready: true as const,
      version,
      pid: 1,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready" as const,
    };
  }

  function streamed() {
    return vi.mocked(streamBundledTraycerCliJson).mock.calls;
  }

  function commands(name: "ensure" | "apply" | "download") {
    return streamed().filter(
      (call) => call[0].args[0] === "host" && call[0].args[1] === name,
    );
  }

  function assertNoHostDial(): void {
    for (const call of streamed()) {
      expect(call[0].args.join(" ")).not.toMatch(/wss?:\/\//);
      expect(call[0].env).toBeNull();
    }
    for (const call of vi.mocked(runBundledTraycerCliJson).mock.calls) {
      expect(call[0].join(" ")).not.toMatch(/wss?:\/\//);
    }
  }

  const ENSURE_1_6 = {
    installed: true,
    running: true,
    version: "1.6.0",
    runtimeVersion: "1.6.0",
    action: "installed" as const,
  };

  it.each([
    ["ensure", "1.5.4", "2.0.0-rc.1"],
    ["apply", "1.5.4", "2.0.0-rc.1"],
    ["ensure", "2.0.0-rc.1", "2.0.0-rc.2"],
    ["apply", "2.0.0-rc.1", "2.0.0-rc.2"],
  ] as const)(
    "keeps a refused manual %s on %s actionable until %s is running",
    async (command, current, target) => {
      const controller = newController("production");
      writeInstallRecord("production", {
        version: current,
        runtimeVersion: current,
      });
      writePidMetadata("production", { version: current, pid: process.pid });
      if (command === "ensure") writeCarriedDescriptor(target);
      else writeStagedRecord("production", target, target);
      const latest = command === "ensure" ? current : target;
      vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
        availableSnapshotFixture(latest, [latest]),
      );
      vi.mocked(streamBundledTraycerCliJson).mockImplementation(
        async (opts) => {
          if (opts.args.includes("download")) return { data: {} };
          throw windowsHandoffRefusal();
        },
      );
      const result = await controller.applyStaged("manual", false);
      expect(commands(command)).toHaveLength(1);
      expect((await controller.getStatus()).lastEnsureFailure).toEqual({
        code: "E_WINDOWS_HOST_REOPEN_REQUIRED",
        message: reopenMessage,
      });
      expect(result).toMatchObject({
        kind: "failed",
        message: reopenMessage,
        errorCode: "E_WINDOWS_HOST_REOPEN_REQUIRED",
      });
      writePidMetadata("production", { version: target, pid: process.pid });
      expect((await controller.getStatus()).lastEnsureFailure).toBeNull();
    },
  );

  it("shows a later startup failure ahead of a refused update while down", async () => {
    const controller = newController("production");
    writeInstallRecord("production", {
      version: "1.5.4",
      runtimeVersion: "1.5.4",
    });
    writeCarriedDescriptor("2.0.0-rc.1");
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.5.4", ["1.5.4"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      windowsHandoffRefusal(),
    );
    await controller.applyStaged("manual", false);
    expect((await controller.getStatus()).lastEnsureFailure?.code).toBe(
      "E_WINDOWS_HOST_REOPEN_REQUIRED",
    );
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValueOnce(
      new TraycerCliError(
        "E_SERVICE_REGISTRATION_DISABLED",
        "service registration is disabled",
      ),
    );
    await controller.convergeReady(
      false,
      { kind: "background" },
      "keep-installed",
    );
    expect((await controller.getStatus()).lastEnsureFailure?.code).toBe(
      "E_SERVICE_REGISTRATION_DISABLED",
    );
  });

  it("installs the carried 1.6.0 while the registry latest is still 1.5.4, and launch does not", async () => {
    writeInstallRecord("production", {
      version: "1.5.4",
      runtimeVersion: "1.5.4",
    });
    writeCarriedDescriptor("1.6.0");
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.5.4", ["1.5.4"]),
    );
    vi.mocked(waitForHostReady).mockResolvedValue(ready("1.6.0"));
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args[1] === "download") return { data: {} };
      if (opts.args[1] === "ensure") return { data: ENSURE_1_6 };
      throw new Error(`unexpected CLI stream: ${opts.args.join(" ")}`);
    });

    const outcome = await newController("production").applyStaged(
      "manual",
      false,
    );

    expect(outcome).toEqual({
      kind: "ok",
      value: {
        applied: true,
        appliedVersion: "1.6.0",
        runningActivated: true,
      },
    });
    expect(commands("ensure")).toHaveLength(1);
    expect(commands("ensure")[0]?.[0].args).toEqual([
      "host",
      "ensure",
      "--lifecycle-origin",
      "desktop",
    ]);
    expect(commands("apply")).toHaveLength(0);
    assertNoHostDial();

    vi.mocked(streamBundledTraycerCliJson).mockClear();
    vi.mocked(runBundledTraycerCliJson).mockClear();
    writePidMetadata("production", { version: "1.5.4", pid: process.pid });
    const launch = await newController("production").applyStaged(
      "launch",
      false,
    );

    expect(launch).toEqual({
      kind: "ok",
      value: {
        appliedVersion: "1.5.4",
        runningActivated: true,
        applied: false,
      },
    });
    expect(commands("ensure")).toHaveLength(0);
    expect(commands("apply")).toHaveLength(0);
    assertNoHostDial();
  });

  it("asks a host too old for this app about its work before it unpacks anything, and keeps the update waiting", async () => {
    writeInstallRecord("production", {
      version: "1.5.4",
      runtimeVersion: "1.5.4",
    });
    writePidMetadata("production", { version: "1.5.4", pid: process.pid });
    writeCarriedDescriptor("1.6.0");
    vi.mocked(runBundledTraycerCliJson).mockRejectedValue(new Error("offline"));
    vi.mocked(probeHostActivityBusy).mockResolvedValue(true);
    const controller = newController("production");

    await expect(controller.applyStaged("manual", false)).resolves.toEqual({
      kind: "busy",
      continuation: "retry-with-force",
      message: expect.stringContaining("work in progress"),
    });

    expect(commands("ensure")).toHaveLength(0);
    await vi.waitFor(async () => {
      expect((await controller.getStatus()).olderHostUpdate).toEqual({
        kind: "host-busy",
        message: expect.stringContaining("work in progress"),
      });
    });
  });

  it("refreshes older-host activity on each timed read and skips the helper for compatible hosts", async () => {
    writeInstallRecord("production", {
      version: "1.5.4",
      runtimeVersion: "1.5.4",
    });
    writePidMetadata("production", { version: "1.5.4", pid: process.pid });
    const activity = {
      workingAgents: [{ agentId: "agent-1", epicId: "epic-1" }],
      activeTerminalAgents: 0,
      busyTerminals: 1,
      pendingCreates: 0,
    };
    const oldController = newController("production");
    oldController.followLaunchUpdate({
      kind: "busy",
      continuation: "retry-with-force",
      message: "busy",
    });
    await vi.waitFor(async () => {
      expect((await oldController.getStatus()).olderHostUpdate?.kind).toBe(
        "host-busy",
      );
    });

    olderHostActivityRead.read
      .mockClear()
      .mockResolvedValueOnce(activity)
      .mockResolvedValueOnce("idle");
    const first = await oldController.readTimedStatus();
    expect(first.status.olderHostUpdate).toMatchObject({
      kind: "host-busy",
      activity,
    });
    expect(olderHostActivityRead.read).toHaveBeenCalledTimes(1);
    expect(first.expiresAtMs).not.toBeNull();
    expect(first.expiresAtMs).toBeLessThanOrEqual(Date.now() + 5_000);

    const refreshed = await oldController.readTimedStatus();
    expect(olderHostActivityRead.read).toHaveBeenCalledTimes(2);
    expect(refreshed.status.olderHostUpdate).toMatchObject({
      kind: "host-busy",
      activity: "idle",
    });

    writeInstallRecord("production", {
      version: "2.0.0",
      runtimeVersion: "2.0.0",
    });
    writePidMetadata("production", { version: "2.0.0", pid: process.pid });
    const compatible = await oldController.readTimedStatus();
    expect(compatible.status.olderHostUpdate?.kind).not.toBe("host-busy");
    expect(olderHostActivityRead.read).toHaveBeenCalledTimes(2);
  });

  it("tries the start's own update again as the start does, never with the carried archive", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      writeInstallRecord("production", {
        version: "1.5.4",
        runtimeVersion: "1.5.4",
      });
      writeStagedRecord("production", "1.6.0", "1.6.0");
      writePidMetadata("production", { version: "1.5.4", pid: process.pid });
      writeCarriedDescriptor("1.7.0");
      vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
        availableSnapshotFixture("1.6.0", ["1.6.0"]),
      );
      vi.mocked(streamBundledTraycerCliJson).mockImplementation(
        async (opts) => {
          if (opts.args[1] === "download") return { data: {} };
          // A version the person chose to keep.
          return { data: { outcome: "no-op", installedVersion: "1.5.4" } };
        },
      );
      const controller = newController("production");
      controller.followLaunchUpdate({
        kind: "busy",
        continuation: "retry-with-force",
        message: "busy",
      });
      await vi.waitFor(async () => {
        expect((await controller.getStatus()).olderHostUpdate?.kind).toBe(
          "host-busy",
        );
      });

      await vi.advanceTimersByTimeAsync(30_000);
      await vi.waitFor(async () => {
        expect((await controller.getStatus()).olderHostUpdate).toBeNull();
      });

      expect(commands("ensure")).toHaveLength(0);
      expect(commands("apply")).toHaveLength(1);
      expect(commands("apply")[0]?.[0].args).toContain("--respect-hold");
    } finally {
      vi.useRealTimers();
    }
  });

  it("forces the restart onto an update that is installed while the old host still runs", async () => {
    writeInstallRecord("production", {
      version: MINIMUM_HOST_VERSION,
      runtimeVersion: MINIMUM_HOST_VERSION,
    });
    writePidMetadata("production", { version: "1.5.4", pid: process.pid });
    writeCarriedDescriptor(MINIMUM_HOST_VERSION);
    vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
    vi.mocked(runBundledTraycerCliJson).mockRejectedValue(new Error("offline"));
    const controller = newController("production");
    const activate = vi
      .spyOn(controller, "activateInstalled")
      .mockResolvedValue({ kind: "ok", value: { activated: true } });

    await controller.applyStaged("manual", true);

    expect(activate).toHaveBeenCalledExactlyOnceWith(true, false);
  });

  it.each([
    ["the release list has nothing newer", "1.5.4", "no-update"],
    ["the release list can't be reached", null, "check-failed"],
    ["a newer host is listed but not here", "1.6.0", "check-failed"],
  ])(
    "says whether an update could be looked for when %s",
    async (_case, latest, kind) => {
      writeInstallRecord("production", {
        version: "1.5.4",
        runtimeVersion: "1.5.4",
      });
      writePidMetadata("production", { version: "1.5.4", pid: process.pid });
      if (latest === null) {
        vi.mocked(runBundledTraycerCliJson).mockRejectedValue(
          new Error("offline"),
        );
      } else {
        vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
          availableSnapshotFixture(latest, [latest]),
        );
      }
      vi.mocked(streamBundledTraycerCliJson).mockRejectedValue(
        new Error("download failed"),
      );
      const controller = newController("production");

      await expect(controller.applyStaged("manual", false)).resolves.toEqual({
        kind: "ok",
        value: {
          appliedVersion: "1.5.4",
          runningActivated: true,
          applied: false,
        },
      });

      await vi.waitFor(async () => {
        expect((await controller.getStatus()).olderHostUpdate).toEqual({
          kind,
        });
      });
    },
  );

  it("installs the carried archive when an older stage exists, and launch still applies with --respect-hold", async () => {
    writeInstallRecord("production", {
      version: "1.5.4",
      runtimeVersion: "1.5.4",
    });
    writeStagedRecord("production", "1.5.4", "1.5.4");
    writeCarriedDescriptor("1.6.0");
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("1.5.4", ["1.5.4"]),
    );
    vi.mocked(waitForHostReady).mockResolvedValue(ready("1.6.0"));
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args[1] === "download") return { data: {} };
      if (opts.args[1] === "ensure") return { data: ENSURE_1_6 };
      throw new Error(`unexpected CLI stream: ${opts.args.join(" ")}`);
    });

    const outcome = await newController("production").applyStaged(
      "manual",
      false,
    );

    expect(outcome).toEqual({
      kind: "ok",
      value: {
        applied: true,
        appliedVersion: "1.6.0",
        runningActivated: true,
      },
    });
    expect(commands("ensure")).toHaveLength(1);
    expect(commands("ensure")[0]?.[0].args).not.toContain("--keep-installed");
    expect(commands("ensure")[0]?.[0].args).not.toContain("--respect-hold");
    expect(commands("ensure")[0]?.[0].args).toContain("--lifecycle-origin");
    expect(commands("apply")).toHaveLength(0);
    assertNoHostDial();

    vi.mocked(streamBundledTraycerCliJson).mockClear();
    vi.mocked(waitForHostReady).mockResolvedValue(ready("1.5.4"));
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args[1] === "download") return { data: {} };
      if (opts.args[1] === "apply") {
        return {
          data: {
            outcome: "applied",
            record: { version: "1.5.4", runtimeVersion: "1.5.4" },
            runningActivated: true,
            installGeneration: null,
          },
        };
      }
      throw new Error(`unexpected CLI stream: ${opts.args.join(" ")}`);
    });
    const launch = await newController("production").applyStaged(
      "launch",
      false,
    );

    expect(launch.kind).toBe("ok");
    expect(commands("ensure")).toHaveLength(0);
    expect(commands("apply")).toHaveLength(1);
    expect(commands("apply")[0]?.[0].args).toContain("--respect-hold");
    assertNoHostDial();
  });

  it("stages the latest registry release explicitly on manual Update now over a below-floor local-* install", async () => {
    writeInstallRecord("production", {
      version: "local-host-1.5.6-1798400000",
      runtimeVersion: "1.5.6",
    });
    writePidMetadata("production", { version: "1.5.6", pid: process.pid });
    writeCarriedDescriptor(MINIMUM_HOST_VERSION);
    const newerRegistry = "2.1.0";
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture(newerRegistry, [newerRegistry]),
    );
    vi.mocked(waitForHostReady).mockResolvedValue(ready(newerRegistry));
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args[1] === "download" && opts.args[2] === newerRegistry) {
        writeStagedRecord("production", newerRegistry, newerRegistry);
        return { data: {} };
      }
      if (opts.args[1] === "apply") {
        return {
          data: {
            outcome: "applied",
            record: { version: newerRegistry, runtimeVersion: newerRegistry },
            runningActivated: true,
            installGeneration: null,
          },
        };
      }
      throw new Error(`unexpected CLI stream: ${opts.args.join(" ")}`);
    });

    const outcome = await newController("production").applyStaged(
      "manual",
      false,
    );

    expect(outcome).toEqual({
      kind: "ok",
      value: {
        applied: true,
        appliedVersion: newerRegistry,
        runningActivated: true,
      },
    });
    expect(commands("download").map((call) => call[0].args)).toContainEqual([
      "host",
      "download",
      newerRegistry,
    ]);
    expect(commands("apply")).toHaveLength(1);
    expect(commands("ensure")).toHaveLength(0);
  });

  it("falls back to the carried archive on manual Update now when staging a newer registry release fails", async () => {
    writeInstallRecord("production", {
      version: "local-host-1.5.6-1798400000",
      runtimeVersion: "1.5.6",
    });
    writePidMetadata("production", { version: "1.5.6", pid: process.pid });
    writeCarriedDescriptor(MINIMUM_HOST_VERSION);
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("2.1.0", ["2.1.0"]),
    );
    vi.mocked(waitForHostReady).mockResolvedValue(ready(MINIMUM_HOST_VERSION));
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args[1] === "download") {
        throw new Error("download failed");
      }
      if (opts.args[1] === "ensure") {
        return {
          data: {
            installed: true,
            running: true,
            version: MINIMUM_HOST_VERSION,
            runtimeVersion: MINIMUM_HOST_VERSION,
            action: "installed" as const,
          },
        };
      }
      throw new Error(`unexpected CLI stream: ${opts.args.join(" ")}`);
    });

    const outcome = await newController("production").applyStaged(
      "manual",
      false,
    );

    expect(outcome).toEqual({
      kind: "ok",
      value: {
        applied: true,
        appliedVersion: MINIMUM_HOST_VERSION,
        runningActivated: true,
      },
    });
    expect(commands("ensure")).toHaveLength(1);
    expect(commands("apply")).toHaveLength(0);
  });

  it("reports check-failed instead of no-update for an incomparable local-* install when latest cannot be staged and no carried archive exists", async () => {
    writeInstallRecord("production", {
      version: "local-host-1.5.6-1798400000",
      runtimeVersion: "1.5.6",
    });
    writePidMetadata("production", { version: "1.5.6", pid: process.pid });
    vi.mocked(runBundledTraycerCliJson).mockResolvedValue(
      availableSnapshotFixture("2.1.0", ["2.1.0"]),
    );
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValue(
      new Error("download failed"),
    );
    const controller = newController("production");

    await expect(controller.applyStaged("manual", false)).resolves.toEqual({
      kind: "ok",
      value: {
        appliedVersion: "local-host-1.5.6-1798400000",
        runningActivated: true,
        applied: false,
      },
    });

    await vi.waitFor(async () => {
      expect((await controller.getStatus()).olderHostUpdate).toEqual({
        kind: "check-failed",
      });
    });
  });
});
