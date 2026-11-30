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
import { runCommand } from "../../../src/service/process-runner";

interface HeldRecoveryFixture {
  readonly label: ServiceLabel;
  readonly taskIsRunning: () => Promise<boolean>;
  readonly releaseInvocation: () => Promise<void>;
  readonly runtimeCount: () => number;
  readonly waitForReadySuccessor: () => Promise<void>;
}

type HeldStartObservation = "running-rechecked" | "demand-accepted-while-held";

/**
 * Exercise the finalize worker's ordinary start facade and native adapter
 * while a disposable task invocation is held after its own host has exited.
 * Test the post-stop boundary directly, without depending on /End timing.
 */
export async function proveOrdinaryRecoveryWithRunningTask(
  fixture: HeldRecoveryFixture,
): Promise<void> {
  if (!(await fixture.taskIsRunning()) || fixture.runtimeCount() !== 1) {
    throw new Error("The ordinary recovery predecessor was not held");
  }
  const task = windowsTaskName(fixture.label);
  const heldObservation = Promise.withResolvers<HeldStartObservation>();
  const returnHeldRecheck = Promise.withResolvers<void>();
  let releaseRequested = false;
  let released = false;
  let heldRunningReads = 0;
  let readyAfterRelease = false;
  let demands = 0;
  let demandWhileHeld = false;
  let acknowledged = false;
  const run: ProcessRunner = async (command, argv, options) => {
    const program = win32.basename(command).toLowerCase();
    const demand =
      (program === "schtasks" || program === "schtasks.exe") &&
      argv.length === 3 &&
      argv[0] === "/Run" &&
      argv[1] === "/TN" &&
      argv[2] === task;
    const held = !released;
    if (demand) {
      demands += 1;
      demandWhileHeld ||= held;
      // The baseline has no State reader. Let its native demand run to
      // prove that acceptance while held does not start another invocation.
      if (held && heldRunningReads > 0) {
        throw new Error("Recovery demanded start after observing Running");
      }
      if (!held && !readyAfterRelease) {
        throw new Error("Recovery demanded start without a fresh Ready read");
      }
    }
    const result = await runCommand(command, argv, options);
    if (held && demand && result.exitCode === 0) {
      heldObservation.resolve("demand-accepted-while-held");
    } else if (
      program === "powershell.exe" &&
      argv.at(-1)?.includes("Schedule.Service") === true &&
      argv.at(-1)?.includes("$task.State") === true
    ) {
      const state = result.exitCode === 0 ? result.stdout.trim() : null;
      if (!held) readyAfterRelease = state === "3";
      if (held && state === "4") {
        heldRunningReads += 1;
        // The first Running result must reach the controller while the
        // wrapper is held. Its next read proves it chose to poll again.
        if (heldRunningReads === 2) {
          heldObservation.resolve("running-rechecked");
          await returnHeldRecheck.promise;
        }
      }
    }
    return result;
  };

  const controller = createWindowsController(run, { now: epochMicrosNow });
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
        { ...controller, canRunWindowsRecovery: () => true },
        fixture.label,
        () => {
          acknowledged = true;
        },
      ),
    ),
  ).then(
    (outcome) => ({
      kind: "finished" as const,
      started: outcome.kind === "started",
      serviceControlFailed: false,
    }),
    (error: unknown) => ({
      kind: "finished" as const,
      started: false,
      serviceControlFailed:
        error instanceof CliError &&
        error.code === CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    }),
  );

  try {
    const first = await Promise.race([heldObservation.promise, completion]);
    if (typeof first !== "string") {
      throw new Error(
        "Ordinary recovery finished before the held task was observed",
      );
    }
    if (first === "demand-accepted-while-held") {
      const outcome = await completion;
      const stillRunning = await fixture.taskIsRunning();
      const successorObserved = fixture.runtimeCount() > 1;
      console.log(
        `Ordinary recovery held demand: ${JSON.stringify({
          demandAccepted: true,
          oneDemand: demands === 1,
          stillRunning,
          successorObserved,
          acknowledged,
          serviceControlFailed: outcome.serviceControlFailed,
        })}`,
      );
      if (
        !stillRunning ||
        demands !== 1 ||
        successorObserved ||
        acknowledged ||
        !outcome.serviceControlFailed
      ) {
        throw new Error("The ordinary recovery demand was not isolated");
      }
      throw new Error(
        "Ordinary recovery lost an accepted demand against the held task",
      );
    }
    if (demands !== 0 || !(await fixture.taskIsRunning())) {
      throw new Error(
        "Ordinary recovery demanded start before task retirement",
      );
    }

    releaseRequested = true;
    await fixture.releaseInvocation();
    released = true;
    returnHeldRecheck.resolve();
    const outcome = await completion;
    if (!outcome.started || !acknowledged || demandWhileHeld || demands !== 1) {
      throw new Error("Ordinary recovery did not make one acknowledged demand");
    }
    await fixture.waitForReadySuccessor();
    if (fixture.runtimeCount() !== 2) {
      throw new Error("Ordinary recovery did not start exactly one successor");
    }
    console.log(
      "PASS ordinary recovery observed Running, then made one acknowledged demand and proved its successor ready",
    );
  } finally {
    returnHeldRecheck.resolve();
    if (!releaseRequested) await fixture.releaseInvocation();
    await completion;
  }
}
