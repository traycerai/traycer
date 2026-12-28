import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ExternalAction } from "@traycer/protocol/config/data-migration-contracts";
import { withDataRootPaths } from "@traycer/protocol/config/data-root";
import { serializeHostLifecyclePolicy } from "@traycer/protocol/config/host-lifecycle-policy";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { hostLifecyclePolicyFilePath } from "../../../host/lifecycle-files";
import type * as HomeBindingModule from "../../../service/home-binding";
import { serviceLabelFor, type ServiceLabel } from "../../../service/label";
import { verifyServiceMutationAuthority } from "../../../service/mutation-authority";
import type * as LinuxModule from "../../../service/platforms/linux";
import type * as MacosModule from "../../../service/platforms/macos";
import { DATA_ROOT_AVAILABILITY } from "../../commands/data-availability";
import { dataStatus } from "../../commands/data-status";
import { planFileImageAction } from "../../external-actions/file-image-action";
import { WINDOWS_TASK_DEFINITION_ADAPTER } from "../../external-actions/windows-task-actions";
import { startMigration } from "../migration-engine";
import { readMoveReason } from "../move-reason";
import { windowsServiceRelocationPort } from "../service-port";
import {
  assertStopped,
  FakeMoveTask,
  harnessScope,
  readActiveJournal,
  type EngineHarness,
} from "./engine-fixtures";

/**
 * The real relocated start, from the Windows port down to the service
 * controller. Only the platform controller is a fake: its `start` is the
 * Scheduler edge.
 */

type Demand = {
  readonly labelId: string;
  readonly root: string;
  readonly slotEnv: string | undefined;
};

const scheduler = vi.hoisted(() => ({
  demands: new Array<Demand>(),
  /** Label ids the controller reports running. */
  running: new Set<string>(),
  /** Label ids whose demanded start is running by the next status read. */
  comesUp: new Set<string>(),
  /** Runs inside the controller's start, before its last authority check. */
  atEdge: async (_labelId: string): Promise<void> => undefined,
}));

const controller = vi.hoisted(() => () => ({
  status: (label: ServiceLabel) =>
    Promise.resolve({
      state: scheduler.running.has(label.id) ? "running" : "stopped",
      version: null,
      listenUrl: null,
      pid: null,
    }),
  start: async (label: ServiceLabel, root: string): Promise<void> => {
    await scheduler.atEdge(label.id);
    await verifyServiceMutationAuthority();
    scheduler.demands.push({
      labelId: label.id,
      root,
      slotEnv: process.env.DEV_DESKTOP_SLOT,
    });
    if (scheduler.comesUp.has(label.id)) scheduler.running.add(label.id);
  },
}));

const homeBinding = vi.hoisted(() => ({
  runsThisHome: true,
}));

vi.mock("../../../service/home-binding", async (importOriginal) => ({
  ...(await importOriginal<typeof HomeBindingModule>()),
  serviceManagerRunsThisHome: () => homeBinding.runsThisHome,
}));
vi.mock("../../../service/platforms/macos", async (importOriginal) => ({
  ...(await importOriginal<typeof MacosModule>()),
  createMacosController: controller,
}));
vi.mock("../../../service/platforms/linux", async (importOriginal) => ({
  ...(await importOriginal<typeof LinuxModule>()),
  createLinuxController: controller,
}));

const SLOTTED: ServiceLabel = {
  id: "ai.traycer.host.dev.s",
  displayName: "Traycer Host (Dev s)",
  environment: "dev",
  devSlot: "s",
};

function taskAction(
  label: ServiceLabel,
  stage: "quiesce" | "prepare",
): ExternalAction {
  return {
    ...planFileImageAction({
      kind: "service-registration",
      stage,
      path: `/unused/${label.id}/${stage}`,
      before: Buffer.from("before"),
      after: Buffer.from("after"),
    }),
    forward: {
      adapter: WINDOWS_TASK_DEFINITION_ADAPTER,
      version: 1,
      stage,
      step: stage === "quiesce" ? "disable" : "retarget",
      label: {
        id: label.id,
        displayName: label.displayName,
        environment: label.environment,
        devSlot: label.devSlot,
      },
      taskName: `\\Traycer\\${label.id}`,
      xml: "<Task/>",
    },
  };
}

describe.skipIf(process.platform === "win32")(
  "windowsServiceRelocationPort.startHosts",
  { timeout: 120_000 },
  () => {
    const scope = harnessScope();

    beforeEach(() => {
      homeBinding.runsThisHome = true;
      scheduler.demands.length = 0;
      scheduler.running.clear();
      scheduler.comesUp.clear();
      scheduler.atEdge = async () => undefined;
    });

    it("skips Scheduled Task quiesce and host starts when Task Scheduler runs another home", async () => {
      homeBinding.runsThisHome = false;
      const h = await scope.create();
      const production = serviceLabelFor("production");
      const port = windowsServiceRelocationPort();
      const quiesce = await port.planQuiesce({
        sourceRoot: h.sourceRoot,
        destinationRoot: h.destinationRoot,
      });
      expect(quiesce).toEqual({ actions: [], blockers: [] });
      const blockers = await port.startHosts(
        h.destinationRoot,
        [taskAction(production, "quiesce")],
        () => undefined,
        () => undefined,
      );
      expect(blockers).toEqual([]);
      expect(scheduler.demands).toEqual([]);
    });

    it("starts each quiesced registration's host from the given folder, in ledger order and its own slot, past an ordinary start failure", async () => {
      const h = await scope.create();
      const production = serviceLabelFor("production");
      const asked: string[] = [];
      scheduler.atEdge = async (labelId) => {
        asked.push(labelId);
        if (labelId === SLOTTED.id) throw new Error("the task did not start");
      };
      scheduler.comesUp.add(production.id);
      let confirmations = 0;

      const blockers = await windowsServiceRelocationPort().startHosts(
        h.sourceRoot,
        [
          taskAction(SLOTTED, "quiesce"),
          taskAction(production, "prepare"),
          taskAction(production, "quiesce"),
        ],
        () => undefined,
        () => {
          confirmations += 1;
        },
      );

      expect(asked).toEqual([SLOTTED.id, production.id]);
      expect(scheduler.demands).toEqual([
        { labelId: production.id, root: h.sourceRoot, slotEnv: undefined },
      ]);
      expect(blockers).toEqual([
        {
          code: "host-start-failed",
          object: SLOTTED.id,
          message:
            "Traycer could not confirm the host started. Run `traycer host service start` to try again.",
        },
      ]);
      expect(confirmations).toBe(0);
    });

    const PRODUCTION = serviceLabelFor("production");

    it.each([
      {
        found: "no quiesced registration",
        quiesced: [],
        running: [],
        comesUp: [],
        demanded: [],
        confirmed: 0,
      },
      {
        found: "a host already running",
        quiesced: [PRODUCTION],
        running: [PRODUCTION.id],
        comesUp: [],
        demanded: [],
        confirmed: 1,
      },
      {
        found: "a new host running after its start",
        quiesced: [PRODUCTION],
        running: [],
        comesUp: [PRODUCTION.id],
        demanded: [PRODUCTION.id],
        confirmed: 1,
      },
      {
        found: "a started host not running yet",
        quiesced: [PRODUCTION],
        running: [],
        comesUp: [],
        demanded: [PRODUCTION.id],
        confirmed: 0,
      },
      {
        found: "every one of two hosts running",
        quiesced: [SLOTTED, PRODUCTION],
        running: [SLOTTED.id],
        comesUp: [PRODUCTION.id],
        demanded: [PRODUCTION.id],
        confirmed: 1,
      },
      {
        found: "only one of two hosts running",
        quiesced: [SLOTTED, PRODUCTION],
        running: [],
        comesUp: [PRODUCTION.id],
        demanded: [SLOTTED.id, PRODUCTION.id],
        confirmed: 0,
      },
    ])(
      "confirms a running host only when all are: $found",
      async ({ quiesced, running, comesUp, demanded, confirmed }) => {
        const h = await scope.create();
        for (const id of running) scheduler.running.add(id);
        for (const id of comesUp) scheduler.comesUp.add(id);
        let confirmations = 0;

        const blockers = await windowsServiceRelocationPort().startHosts(
          h.sourceRoot,
          [
            taskAction(PRODUCTION, "prepare"),
            ...quiesced.map((label) => taskAction(label, "quiesce")),
          ],
          () => undefined,
          () => {
            confirmations += 1;
          },
        );

        expect(blockers).toEqual([]);
        expect(scheduler.demands.map((demand) => demand.labelId)).toEqual(
          demanded,
        );
        expect(confirmations).toBe(confirmed);
      },
    );

    it("gives no blocker and confirms nothing when the folder's lifecycle policy parks the start", async () => {
      const h = await scope.create();
      const policy = withDataRootPaths(h.sourceRoot, () =>
        hostLifecyclePolicyFilePath("production"),
      );
      await mkdir(dirname(policy), { recursive: true });
      await writeFile(
        policy,
        serializeHostLifecyclePolicy({
          v: 1,
          rev: 1,
          mode: "linked",
          updatedAt: "2026-01-01T00:00:00.000Z",
          updatedBy: "cli",
        }),
      );
      scheduler.comesUp.add(PRODUCTION.id);
      let confirmations = 0;

      const blockers = await windowsServiceRelocationPort().startHosts(
        h.sourceRoot,
        [taskAction(PRODUCTION, "quiesce")],
        () => undefined,
        () => {
          confirmations += 1;
        },
      );

      expect(blockers).toEqual([]);
      expect(scheduler.demands).toEqual([]);
      expect(confirmations).toBe(0);
    });

    it("finishes a move whose host died on its first start with that reason in status and its task removed", async () => {
      const h = await scope.create();
      const moveTask = new FakeMoveTask(h.services);
      scheduler.atEdge = async () => {
        throw new Error("The relocated host failed to start");
      };
      const port = windowsServiceRelocationPort();
      h.services.startHosts = (root, _actions, verify, confirmRunning) =>
        port.startHosts(
          root,
          [taskAction(PRODUCTION, "quiesce")],
          verify,
          confirmRunning,
        );

      const result = assertStopped(
        await startMigration(h.makeDeps({ moveTask }), {
          destination: h.destinationRoot,
          acceptedSessionImpactDigest: null,
          reviewImpact: false,
        }),
      );
      const status = await dataStatus({
        homeDir: h.home,
        platform: "posix",
        env: {},
        availability: DATA_ROOT_AVAILABILITY,
        probe: h.probe,
        engine: () => h.makeDeps({}),
        signal: new AbortController().signal,
        io: {
          json: false,
          interactive: false,
          note: () => undefined,
          progress: () => undefined,
          confirm: () => Promise.resolve(false),
        },
      });

      const journal = readActiveJournal(h.bootstrapDir);
      const reason = {
        code: "host-start-failed",
        message:
          "Traycer could not confirm the host started. Run `traycer host service start` to try again.",
        digest: null,
      };
      expect(journal.phase).toBe("complete");
      expect(result.blockers).toEqual([
        {
          code: reason.code,
          object: PRODUCTION.id,
          message: reason.message,
        },
      ]);
      if (status.status !== "ok") throw new Error(status.message);
      expect(status.data.migrations).toEqual([
        expect.objectContaining({ id: journal.id, stopReason: reason }),
      ]);
      expect(status.text).toContain(`  ${reason.message}`);
      expect([...moveTask.armed]).toEqual([]);
    });

    /** Selects a third folder, as an outside edit of the location record would. */
    async function selectAnotherFolder(h: EngineHarness): Promise<void> {
      const elsewhere = join(h.base, "elsewhere");
      await mkdir(elsewhere);
      await writeFile(
        join(h.bootstrapDir, "location.json"),
        `${JSON.stringify({ version: 1, generation: 99, root: elsewhere, migrationId: null })}\n`,
      );
    }

    it.each([
      { when: "before the landing", atEdge: false },
      { when: "at the Scheduler edge", atEdge: true },
    ])(
      "a location record changed $when is a pointer-conflict: nothing starts and the move's task stays",
      async ({ atEdge }) => {
        const h = await scope.create();
        const moveTask = new FakeMoveTask(h.services);
        const production = serviceLabelFor("production");
        const reachedEdge: string[] = [];
        scheduler.atEdge = async (labelId) => {
          reachedEdge.push(labelId);
          if (atEdge) await selectAnotherFolder(h);
        };
        const port = windowsServiceRelocationPort();
        h.services.startHosts = (root, _actions, verify, confirmRunning) =>
          port.startHosts(
            root,
            [taskAction(production, "quiesce")],
            verify,
            confirmRunning,
          );

        const result = assertStopped(
          await startMigration(
            h.makeDeps({
              moveTask,
              checkpoint: async (point) => {
                if (!atEdge && point === "after-journal:complete")
                  await selectAnotherFolder(h);
              },
            }),
            {
              destination: h.destinationRoot,
              acceptedSessionImpactDigest: null,
              reviewImpact: false,
            },
          ),
        );

        const journal = readActiveJournal(h.bootstrapDir);
        const message =
          "Traycer's selected folder changed before the host could start. Run `traycer data status`.";
        expect(journal.phase).toBe("complete");
        expect(result.reason).toBe("conflict");
        expect(result.blockers).toEqual([
          { code: "pointer-conflict", object: null, message },
        ]);
        expect(reachedEdge).toEqual(atEdge ? [production.id] : []);
        expect(scheduler.demands).toEqual([]);
        expect(readMoveReason(h.bootstrapDir, journal.id)).toEqual({
          code: "pointer-conflict",
          message,
          digest: null,
        });
        expect([...moveTask.armed]).toEqual([journal.id]);
      },
    );
  },
);
