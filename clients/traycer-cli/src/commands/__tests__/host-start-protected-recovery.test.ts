import { mkdirSync, rmSync } from "node:fs";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const home = vi.hoisted(() => ({ path: "" }));
const state = vi.hoisted(() => ({
  refuse: false,
  guardCalls: [] as Array<{ attempt: string; cli: string }>,
}));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const { mkdtempSync } = await import("node:fs");
  const { join } = await import("node:path");
  if (home.path === "")
    home.path = mkdtempSync(
      join(actual.tmpdir(), "host-start-protected-recovery-"),
    );
  return { ...actual, homedir: () => home.path };
});

vi.mock("../../host/protected-automatic-recovery", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../host/protected-automatic-recovery")
    >();
  return {
    ...actual,
    assertProtectedAutomaticRecovery: async (
      environment: "production" | "dev",
    ) => {
      const [{ readLockHolder }, paths, { updateAttemptLockPath }] =
        await Promise.all([
          import("@traycer-clients/shared/host-lock/cross-process-lock"),
          import("../../store/paths"),
          import("@traycer-clients/shared/host-update"),
        ]);
      const [attempt, cli] = await Promise.all([
        readLockHolder(updateAttemptLockPath(paths.hostHomeDir(environment))),
        readLockHolder(paths.cliLockPath(environment)),
      ]);
      state.guardCalls.push({ attempt: attempt.kind, cli: cli.kind });
      if (state.refuse) {
        throw Object.assign(
          new Error("protected recovery deferred standalone start"),
          {
            code: "E_HOST_UPDATE_ATTEMPT_ACTIVE",
            details: { reason: "protected-recovery" },
          },
        );
      }
    },
  };
});

import { config } from "../../config";
import { defaultRunHostStartDeps } from "../host-start";

let originalTrust: readonly string[];

beforeEach(() => {
  mkdirSync(home.path, { recursive: true });
  originalTrust = config.hostTrustedMldsaPubkeys;
  config.hostTrustedMldsaPubkeys = ["test-trust-key"];
  state.refuse = false;
  state.guardCalls = [];
});

afterEach(() => {
  config.hostTrustedMldsaPubkeys = originalTrust;
});

afterAll(() => {
  if (home.path !== "") rmSync(home.path, { recursive: true, force: true });
});

describe("protected standalone host-start recovery actuator", () => {
  it.each([
    [
      "foreground without a service label",
      { environment: "production" as const, cwd: null },
    ],
    [
      "service-labelled start without an adoption grant",
      {
        environment: "production" as const,
        cwd: null,
        serviceLabel: "com.traycer.host",
        adoptionNonce: null,
      },
    ],
  ])(
    "defers %s on unresolved protected recovery debt before spawn",
    async (_label, options) => {
      state.refuse = true;
      const run = vi.fn(async () => {
        throw new Error("spawn callback must not run");
      });

      await expect(
        defaultRunHostStartDeps.admitHostStartSpawn(
          options,
          run,
          () => undefined,
          { consumed: null, onGranted: () => undefined },
        ),
      ).rejects.toMatchObject({
        code: "E_HOST_UPDATE_ATTEMPT_ACTIVE",
        details: { reason: "protected-recovery" },
      });

      expect(state.guardCalls).toEqual([{ attempt: "held", cli: "held" }]);
      expect(run).not.toHaveBeenCalled();
    },
  );

  it("allows an ordinary no-debt standalone start through the same protected guard", async () => {
    const child = { pid: 1234 } as never;
    const run = vi.fn(async () => child);

    const outcome = await defaultRunHostStartDeps.admitHostStartSpawn(
      { environment: "production", cwd: null },
      run,
      () => undefined,
      { consumed: null, onGranted: () => undefined },
    );

    expect(state.guardCalls).toEqual([{ attempt: "held", cli: "held" }]);
    expect(run).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({ kind: "ran", result: child });
  });
});
