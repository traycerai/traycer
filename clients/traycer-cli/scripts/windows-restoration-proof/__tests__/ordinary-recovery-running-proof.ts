import { win32 } from "node:path";
import {
  withCliAttemptMutation,
  withCliUpdateExecutionSegment,
  type WithCliUpdateContenderOptions,
} from "../../../src/host/update-contender";
import { startHostServiceWithAttempt } from "../../../src/host/update-mutation";
import { CLI_ERROR_CODES, CliError } from "../../../src/runner/errors";
import { windowsTaskName, type ServiceLabel } from "../../../src/service/label";
import {
  createWindowsController,
  epochMicrosNow,
  type ProcessRunner,
} from "../../../src/service/platforms/windows";
import {
  runCommand,
  type RunResult,
} from "../../../src/service/process-runner";

interface NativeTaskInstance {
  readonly guid: string;
  readonly enginePid: number;
}

interface NativeTaskSnapshot {
  readonly taskState: number;
  readonly instances: readonly NativeTaskInstance[];
}

interface ProcessIdentity {
  readonly pid: number;
  readonly processStartIdentity: string;
}

interface HeldRecoveryFixture {
  readonly label: ServiceLabel;
  readonly captured: NativeTaskInstance;
  readonly originalRuntime: ProcessIdentity;
  readonly snapshotTask: (timeoutMs: number) => Promise<NativeTaskSnapshot>;
  readonly releaseInvocation: () => Promise<void>;
  readonly runtimeCount: () => number;
  readonly launcherCount: () => number;
  readonly launcherIdentities: () => readonly ProcessIdentity[];
  readonly wrapperCount: () => number;
  readonly wrapperIdentities: () => readonly ProcessIdentity[];
  readonly supervisorIdentities: () => readonly ProcessIdentity[];
  readonly waitForSuccessorSupervisor: (
    initialPids: ReadonlySet<number>,
  ) => Promise<ProcessIdentity>;
  readonly waitForReadySuccessor: () => Promise<ProcessIdentity>;
}

interface RecoveryOutcome {
  readonly started: boolean;
  readonly serviceControlFailed: boolean;
  readonly errorMessage: string | null;
}

interface TaskDemand {
  readonly at: number;
  readonly orderAt: number;
  readonly released: boolean;
  readonly accepted: boolean;
  readonly stateBeforeDispatch: number;
  readonly instancesBeforeDispatch: readonly NativeTaskInstance[];
}

interface ProductStateObservation {
  readonly state: number;
  readonly at: number;
}

function taskStateFromResult(
  argv: readonly string[],
  task: string,
  result: RunResult,
): number | null {
  const taskLeaf = task.split("\\").at(-1);
  if (
    result.exitCode !== 0 ||
    taskLeaf === undefined ||
    !argv.join(" ").toLowerCase().includes(taskLeaf.toLowerCase())
  ) {
    return null;
  }
  const state = /^[1-4]$/u.exec(result.stdout.trim())?.[0];
  return state === undefined ? null : Number(state);
}

function processStartedAfter(identity: string, demandTime: number): boolean {
  const match = /^win32:(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z)$/u.exec(
    identity,
  );
  if (match?.[1] === undefined) return false;
  const demandIso = new Date(demandTime)
    .toISOString()
    .replace(/\.(\d{3})Z$/u, (_whole, fraction: string) => `.${fraction}0000Z`);
  return match[1] > demandIso;
}

function isTargetedSchedulerDemand(
  command: string,
  argv: readonly string[],
  task: string,
): boolean {
  const program = win32.basename(command).toLowerCase();
  if (program !== "schtasks" && program !== "schtasks.exe") return false;
  const normalizedTask = task.toLowerCase();
  const taskLeaf = normalizedTask.split("\\").at(-1) ?? normalizedTask;
  const taskIsTargeted = argv.some((argument) => {
    const normalized = argument.toLowerCase();
    return (
      normalized === normalizedTask ||
      normalized === taskLeaf ||
      normalized.endsWith(`\\${normalizedTask}`) ||
      normalized.endsWith(`\\${taskLeaf}`)
    );
  });
  if (!taskIsTargeted) return false;
  if (argv.some((argument) => argument.toLowerCase() === "/run")) return true;
  if (!argv.some((argument) => argument.toLowerCase() === "/query")) {
    throw new Error(
      `The recovery worker used an unsupported Task Scheduler actuator: ${argv.join(" ")}`,
    );
  }
  return false;
}

function isPowerShellTaskDemand(
  command: string,
  argv: readonly string[],
  task: string,
): boolean {
  const program = win32.basename(command).toLowerCase();
  if (program !== "powershell" && program !== "powershell.exe") return false;
  const script = argv.join(" ");
  const taskLeaf = task.split("\\").at(-1) ?? task;
  return (
    script.toLowerCase().includes(taskLeaf.toLowerCase()) &&
    /Start-ScheduledTask|\.Run\s*\(/iu.test(script)
  );
}

function formatEvents(events: readonly string[]): string {
  return events.join(" -> ");
}

export async function proveOrdinaryRecoveryWithRunningTask(
  fixture: HeldRecoveryFixture,
): Promise<void> {
  const task = windowsTaskName(fixture.label);
  const startSnapshot = await fixture.snapshotTask(25_000);
  if (
    startSnapshot.taskState !== 4 ||
    startSnapshot.instances.length !== 1 ||
    startSnapshot.instances[0]?.guid !== fixture.captured.guid ||
    startSnapshot.instances[0]?.enginePid !== fixture.captured.enginePid ||
    fixture.runtimeCount() !== 1
  ) {
    throw new Error("The ordinary recovery predecessor was not held");
  }

  const events: string[] = [];
  const runningAt = performance.now();
  events.push(
    `native-running:${JSON.stringify({ at: runningAt, ...startSnapshot })}`,
  );
  const initialWrapperCount = fixture.wrapperCount();
  const initialLauncherCount = fixture.launcherCount();
  const initialLauncherPids = new Set(
    fixture.launcherIdentities().map((identity) => identity.pid),
  );
  const initialWrapperPids = new Set(
    fixture.wrapperIdentities().map((identity) => identity.pid),
  );
  const initialSupervisorPids = new Set(
    fixture.supervisorIdentities().map((identity) => identity.pid),
  );
  const initialSupervisorCount = initialSupervisorPids.size;
  let released = false;
  let releaseRequested = false;
  let demandAttempts = 0;
  let demand: TaskDemand | null = null;
  let productRunningObservation: ProductStateObservation | null = null;
  let productReadyObservedAt: number | null = null;
  let secondStatePollStartedAt: number | null = null;
  let adoptionCompletedAt: number | null = null;
  let completionFinished = false;

  const demandFinished = Promise.withResolvers<TaskDemand>();
  const run: ProcessRunner = async (command, argv, options) => {
    const taskDemand = isTargetedSchedulerDemand(command, argv, task);
    const powerShellTaskDemand = isPowerShellTaskDemand(command, argv, task);
    if (powerShellTaskDemand) {
      throw new Error(
        `The recovery worker used an unsupported PowerShell scheduler demand: ${win32.basename(command)}`,
      );
    }

    if (!taskDemand) {
      const taskLeaf = task.split("\\").at(-1);
      const taskScopedRead =
        taskLeaf !== undefined &&
        argv.join(" ").toLowerCase().includes(taskLeaf.toLowerCase());
      if (
        productRunningObservation !== null &&
        taskScopedRead &&
        secondStatePollStartedAt === null
      ) {
        secondStatePollStartedAt = performance.now();
        events.push(
          `next-product-state-poll-started:${secondStatePollStartedAt}`,
        );
      }
      const result = await runCommand(command, argv, options);
      const state = taskStateFromResult(argv, task, result);
      if (state !== null) {
        const observedAt = performance.now();
        events.push(
          `production-state-result:${JSON.stringify({
            at: observedAt,
            state,
          })}`,
        );
        if (state === 4) {
          productRunningObservation = { state, at: observedAt };
        }
        if (state === 3) {
          productReadyObservedAt = observedAt;
        }
      }
      return result;
    }

    demandAttempts += 1;
    let before: NativeTaskSnapshot;
    try {
      before = await fixture.snapshotTask(5_000);
    } catch (error: unknown) {
      demand = {
        at: Date.now(),
        orderAt: performance.now(),
        released,
        accepted: false,
        stateBeforeDispatch: -1,
        instancesBeforeDispatch: [],
      };
      demandFinished.resolve(demand);
      throw error;
    }
    const demandAt = Date.now();
    const orderAt = performance.now();
    events.push(
      `demand-before-dispatch:${JSON.stringify({
        attempt: demandAttempts,
        released,
        state: before.taskState,
        instances: before.instances,
      })}`,
    );
    let result: RunResult;
    try {
      result = await runCommand(command, argv, options);
    } catch (error: unknown) {
      demand = {
        at: demandAt,
        orderAt,
        released,
        accepted: false,
        stateBeforeDispatch: before.taskState,
        instancesBeforeDispatch: before.instances,
      };
      demandFinished.resolve(demand);
      throw error;
    }
    demand = {
      at: demandAt,
      orderAt,
      released,
      accepted: result.exitCode === 0,
      stateBeforeDispatch: before.taskState,
      instancesBeforeDispatch: before.instances,
    };
    demandFinished.resolve(demand);
    events.push(
      `demand-result:${JSON.stringify({ accepted: demand.accepted, exitCode: result.exitCode })}`,
    );
    return result;
  };

  const controller = createWindowsController(run, { now: epochMicrosNow });
  const finalizeController = {
    ...controller,
    start: (serviceLabel: ServiceLabel) =>
      controller.startForWindowsRecovery(serviceLabel, undefined),
  };
  const options: WithCliUpdateContenderOptions = {
    environment: fixture.label.environment,
    reason: "cli-finalize-upgrade",
    waitMs: 0,
    pollIntervalMs: 100,
    admission: "recovery-maintenance",
  };
  const completion = withCliUpdateExecutionSegment(options, (capability) =>
    withCliAttemptMutation(capability, options, () =>
      startHostServiceWithAttempt(
        capability,
        options,
        "maintenance",
        finalizeController,
        fixture.label,
        undefined,
      ),
    ),
  ).then(
    (outcome): RecoveryOutcome => {
      completionFinished = true;
      adoptionCompletedAt = performance.now();
      events.push(`adoption-lease-completed:${adoptionCompletedAt}`);
      return {
        started: outcome.kind === "started",
        serviceControlFailed: false,
        errorMessage: null,
      };
    },
    (error: unknown): RecoveryOutcome => {
      completionFinished = true;
      return {
        started: false,
        serviceControlFailed:
          error instanceof CliError &&
          error.code === CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        errorMessage: error instanceof Error ? error.message : String(error),
      };
    },
  );

  const release = async (): Promise<void> => {
    if (releaseRequested) return;
    releaseRequested = true;
    released = true;
    events.push(`release:${performance.now()}`);
    await fixture.releaseInvocation();
  };

  const assertCapturedTaskHeld = async (
    timeoutMs: number,
  ): Promise<NativeTaskSnapshot> => {
    const snapshot = await fixture.snapshotTask(timeoutMs);
    if (
      snapshot.taskState !== 4 ||
      snapshot.instances.length !== 1 ||
      snapshot.instances[0]?.guid !== fixture.captured.guid ||
      snapshot.instances[0]?.enginePid !== fixture.captured.enginePid
    ) {
      throw new Error(
        "The captured Scheduler instance changed before wrapper release",
      );
    }
    return snapshot;
  };
  const failForHeldDemand = async (
    current: NativeTaskSnapshot,
  ): Promise<never> => {
    const heldDemand = await demandFinished.promise;
    const heldWrapperLaunches = fixture.wrapperCount() - initialWrapperCount;
    const heldLauncherLaunches = fixture.launcherCount() - initialLauncherCount;
    const heldSupervisorLaunches = fixture
      .supervisorIdentities()
      .filter((identity) => !initialSupervisorPids.has(identity.pid)).length;
    const heldRuntimeCount = fixture.runtimeCount();
    await release();
    const outcome = await completion;
    const evidence = {
      attempts: demandAttempts,
      accepted: heldDemand.accepted,
      heldBeforeDispatch: !heldDemand.released,
      stateBeforeDispatch: heldDemand.stateBeforeDispatch,
      capturedInstanceStillRunning:
        current.instances[0]?.guid === fixture.captured.guid &&
        current.instances[0]?.enginePid === fixture.captured.enginePid,
      wrappersStartedWhileHeld: heldWrapperLaunches,
      launchersStartedWhileHeld: heldLauncherLaunches,
      supervisorsStartedWhileHeld: heldSupervisorLaunches,
      runtimesWhileHeld: heldRuntimeCount,
      productObservedCapturedRunning: productRunningObservation !== null,
      typedServiceControlFailure: outcome.serviceControlFailed,
    };
    console.log(
      `Ordinary recovery held-demand evidence: ${JSON.stringify(evidence)}`,
    );
    if (
      heldDemand.accepted &&
      !heldDemand.released &&
      heldDemand.stateBeforeDispatch === 4 &&
      evidence.capturedInstanceStillRunning &&
      heldWrapperLaunches === 0 &&
      heldLauncherLaunches === 0 &&
      heldSupervisorLaunches === 0 &&
      heldRuntimeCount === 1
    ) {
      throw new Error(
        `The real ordinary finalizer accepted /Run while the captured task was RUNNING: ${formatEvents(events)}`,
      );
    }
    throw new Error(
      `The ordinary finalizer attempted a scheduler demand before the READY gate was proved: ${formatEvents(events)}`,
    );
  };

  try {
    const runningObservationDeadline = performance.now() + 40_000;
    while (
      performance.now() < runningObservationDeadline &&
      productRunningObservation === null &&
      demandAttempts === 0 &&
      !completionFinished
    ) {
      const remaining = runningObservationDeadline - performance.now();
      await new Promise<void>((resolveDelay) => {
        setTimeout(resolveDelay, Math.min(50, Math.max(1, remaining)));
      });
    }

    if (demandAttempts > 0) {
      await failForHeldDemand(await assertCapturedTaskHeld(5_000));
    }

    if (completionFinished) {
      const outcome = await completion;
      throw new Error(
        `The ordinary finalizer completed before a scheduler demand: ${outcome.errorMessage ?? "success"}; ${formatEvents(events)}`,
      );
    }
    if (productRunningObservation === null) {
      throw new Error(
        `The real ordinary finalizer did not return a native RUNNING result within the 40-second held checkpoint: ${formatEvents(events)}`,
      );
    }

    const independentRunningSnapshot = await assertCapturedTaskHeld(5_000);
    if (demandAttempts > 0) {
      await failForHeldDemand(independentRunningSnapshot);
    }
    if (
      fixture.wrapperCount() !== initialWrapperCount ||
      fixture.launcherCount() !== initialLauncherCount ||
      fixture.runtimeCount() !== 1
    ) {
      throw new Error("The old task launched a successor before READY");
    }
    events.push(
      `captured-running-checkpoint:${JSON.stringify({
        at: productRunningObservation.at,
        guid: independentRunningSnapshot.instances[0]?.guid,
        enginePid: independentRunningSnapshot.instances[0]?.enginePid,
      })}`,
    );

    const nextPollDeadline = performance.now() + 5_000;
    while (
      performance.now() < nextPollDeadline &&
      secondStatePollStartedAt === null &&
      demandAttempts === 0
    ) {
      await new Promise<void>((resolveDelay) => {
        setTimeout(resolveDelay, 25);
      });
    }
    if (demandAttempts !== 0) {
      await failForHeldDemand(await assertCapturedTaskHeld(5_000));
    }
    if (secondStatePollStartedAt === null) {
      throw new Error(
        `The finalizer did not begin another task-scoped State poll after observing RUNNING: ${formatEvents(events)}`,
      );
    }
    events.push(
      `held-instance-released-after-next-poll:${secondStatePollStartedAt}`,
    );

    await release();
    const outcome = await completion;
    if (
      !outcome.started ||
      outcome.serviceControlFailed ||
      demandAttempts !== 1
    ) {
      throw new Error(
        `The ordinary finalizer did not complete one post-READY demand: ${outcome.errorMessage ?? "invalid result"}; ${formatEvents(events)}`,
      );
    }
    const completedDemand = demand;
    if (
      completedDemand === null ||
      !completedDemand.accepted ||
      !completedDemand.released ||
      completedDemand.stateBeforeDispatch !== 3 ||
      completedDemand.instancesBeforeDispatch.length !== 0 ||
      productReadyObservedAt === null ||
      productReadyObservedAt > completedDemand.orderAt
    ) {
      throw new Error(
        `The one accepted task demand did not follow the product and native READY observations: ${formatEvents(events)}`,
      );
    }

    const [successorSupervisor, successor] = await Promise.all([
      fixture.waitForSuccessorSupervisor(initialSupervisorPids),
      fixture.waitForReadySuccessor(),
    ]);
    const newWrappers = fixture
      .wrapperIdentities()
      .filter((identity) => !initialWrapperPids.has(identity.pid));
    const newLaunchers = fixture
      .launcherIdentities()
      .filter((identity) => !initialLauncherPids.has(identity.pid));
    if (
      newWrappers.length !== 1 ||
      newLaunchers.length !== 1 ||
      !processStartedAfter(
        newWrappers[0]?.processStartIdentity ?? "",
        completedDemand.at,
      ) ||
      !processStartedAfter(
        newLaunchers[0]?.processStartIdentity ?? "",
        completedDemand.at,
      ) ||
      !processStartedAfter(
        successorSupervisor.processStartIdentity,
        completedDemand.at,
      ) ||
      successorSupervisor.pid === fixture.originalRuntime.pid ||
      successor.pid === fixture.originalRuntime.pid ||
      successor.processStartIdentity ===
        fixture.originalRuntime.processStartIdentity ||
      !processStartedAfter(
        successor.processStartIdentity,
        completedDemand.at,
      ) ||
      fixture.runtimeCount() !== 2 ||
      fixture.supervisorIdentities().length !== initialSupervisorCount + 1 ||
      fixture.wrapperCount() !== initialWrapperCount + 1 ||
      fixture.launcherCount() !== initialLauncherCount + 1
    ) {
      throw new Error(
        `The post-demand supervisor, wrapper, launcher, and ready runtime were not one new invocation: ${formatEvents(events)}`,
      );
    }
    if (adoptionCompletedAt === null) {
      throw new Error(
        `The ordinary finalizer adoption lease did not complete: ${formatEvents(events)}`,
      );
    }
    if (
      productRunningObservation.at >= completedDemand.orderAt ||
      (productReadyObservedAt ?? 0) < productRunningObservation.at ||
      completedDemand.orderAt >= adoptionCompletedAt
    ) {
      throw new Error(
        `The native RUNNING → READY → demand → adoption order was invalid: ${formatEvents(events)}`,
      );
    }

    events.push(
      `ready-runtime:${JSON.stringify({ pid: successor.pid, at: performance.now() })}`,
    );
    console.log(
      `PASS ordinary finalizer recovery: production observed the captured task RUNNING with zero demand, then READY before one /Run; adoption completed for new supervisor PID ${successorSupervisor.pid} and ready runtime PID ${successor.pid}; events=${formatEvents(events)}`,
    );
  } catch (error: unknown) {
    events.push(
      `failure:${error instanceof Error ? error.message : String(error)}`,
    );
    console.error(`Ordinary recovery event history: ${formatEvents(events)}`);
    throw error;
  } finally {
    await release();
    await completion;
  }
}
