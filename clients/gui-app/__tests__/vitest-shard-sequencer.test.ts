import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createVitest,
  type TestProject,
  type TestSpecification,
  type Vitest,
} from "vitest/node";

import { type FileTimings } from "../scripts/browser-test-shard-plan.ts";
import { VitestShardSequencer } from "../scripts/vitest-shard-sequencer.ts";

class TestableShardSequencer extends VitestShardSequencer {
  protected override readonly timings: Readonly<Partial<FileTimings>>;

  constructor(ctx: Vitest, timings: Readonly<Partial<FileTimings>>) {
    super(ctx);
    this.timings = timings;
  }
}

let rootDir = "";
let vitestInstance: Vitest | null = null;
let alphaProject: TestProject | null = null;
let betaProject: TestProject | null = null;

function requireVitest(): {
  readonly vitest: Vitest;
  readonly alpha: TestProject;
  readonly beta: TestProject;
} {
  if (
    vitestInstance === null ||
    alphaProject === null ||
    betaProject === null
  ) {
    throw new Error("Vitest fixture was not initialized");
  }
  return { vitest: vitestInstance, alpha: alphaProject, beta: betaProject };
}

function makeSpec(
  project: TestProject,
  relPath: string,
  contents: string,
): TestSpecification {
  const fullPath = join(rootDir, relPath);
  writeFileSync(fullPath, contents);
  return project.createSpecification(fullPath);
}

beforeAll(async () => {
  rootDir = mkdtempSync(join(tmpdir(), "vitest-shard-sequencer-"));
  const created = await createVitest({
    config: false,
    root: rootDir,
    watch: false,
    projects: [
      { test: { name: "alpha", root: rootDir } },
      { test: { name: "beta", root: rootDir } },
    ],
  });
  vitestInstance = created;
  alphaProject =
    created.projects.find((project) => project.name === "alpha") ?? null;
  betaProject =
    created.projects.find((project) => project.name === "beta") ?? null;
});

afterAll(async () => {
  await vitestInstance?.close();
  if (rootDir !== "") {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

describe("VitestShardSequencer", () => {
  it("assigns every file on disk to exactly one shard and ignores deleted timing entries", async () => {
    const { vitest, alpha } = requireVitest();
    const specs = [
      "heavy-a.test.tsx",
      "heavy-b.test.tsx",
      "heavy-c.test.tsx",
      "light-1.test.ts",
      "light-2.test.ts",
      "light-3.test.ts",
      "light-4.test.ts",
      "light-5.test.ts",
    ].map((file) => makeSpec(alpha, file, ""));
    const timings: FileTimings = {
      "deleted-suite.test.tsx": 95,
      "heavy-a.test.tsx": 80,
      "heavy-b.test.tsx": 45,
      "heavy-c.test.tsx": 30,
    };

    const shards: string[][] = [];
    for (let index = 1; index <= 3; index += 1) {
      vitest.config.shard = { index, count: 3 };
      const share = await new TestableShardSequencer(vitest, timings).shard(
        specs,
      );
      shards.push(share.map((spec) => spec.moduleId));
    }

    const assigned = shards.flat();
    expect(assigned).toHaveLength(specs.length);
    expect(new Set(assigned)).toEqual(
      new Set(specs.map((spec) => spec.moduleId)),
    );
  });

  it("gives a shard with a heavy top fewer light files while assigning every file once", async () => {
    const { vitest, alpha } = requireVitest();
    const lightFiles = Array.from(
      { length: 20 },
      (_, index) => `comp-light-${String(index)}.test.ts`,
    );
    const specs = ["comp-heavy.test.tsx", ...lightFiles].map((file) =>
      makeSpec(alpha, file, ""),
    );
    const timings: FileTimings = { "comp-heavy.test.tsx": 10 };

    vitest.config.shard = { index: 1, count: 2 };
    const heavyTopShard = await new TestableShardSequencer(
      vitest,
      timings,
    ).shard(specs);
    vitest.config.shard = { index: 2, count: 2 };
    const lightOnlyShard = await new TestableShardSequencer(
      vitest,
      timings,
    ).shard(specs);

    const assigned = [...heavyTopShard, ...lightOnlyShard].map(
      (spec) => spec.moduleId,
    );
    expect(assigned).toHaveLength(specs.length);
    expect(new Set(assigned)).toEqual(
      new Set(specs.map((spec) => spec.moduleId)),
    );
    expect(heavyTopShard.map((spec) => spec.moduleId)).toContain(
      join(rootDir, "comp-heavy.test.tsx"),
    );
    expect(heavyTopShard.length - 1).toBeLessThan(lightOnlyShard.length);
  });

  it("spreads heavy files longest-first across shards that would collide under path hashing", async () => {
    const { vitest, alpha } = requireVitest();
    const candidates = Array.from(
      { length: 20 },
      (_, index) => `suite-${String(index)}.test.tsx`,
    ).sort((left, right) =>
      createHash("sha1")
        .update(`/${left}`)
        .digest("hex")
        .localeCompare(createHash("sha1").update(`/${right}`).digest("hex")),
    );
    const [collidingA, collidingB, lightA, lightB] = candidates;
    const specs = [collidingA, collidingB, lightA, lightB].map((file) =>
      makeSpec(alpha, file, ""),
    );
    const timings: FileTimings = {
      [collidingA]: 82,
      [collidingB]: 64,
    };

    vitest.config.shard = { index: 1, count: 2 };
    const shard1 = await new TestableShardSequencer(vitest, timings).shard(
      specs,
    );
    vitest.config.shard = { index: 2, count: 2 };
    const shard2 = await new TestableShardSequencer(vitest, timings).shard(
      specs,
    );

    expect(shard1.map((spec) => spec.moduleId)).toContain(
      join(rootDir, collidingA),
    );
    expect(shard2.map((spec) => spec.moduleId)).toContain(
      join(rootDir, collidingB),
    );
  });

  it("orders listed heavy files longest-first within each project only when sharded", async () => {
    const { vitest, alpha, beta } = requireVitest();
    const alphaFast = makeSpec(alpha, "a-alpha-fast.test.ts", "x".repeat(400));
    const alphaHeavyShort = makeSpec(
      alpha,
      "b-alpha-heavy-short.test.tsx",
      "x".repeat(200),
    );
    const alphaHeavyLong = makeSpec(
      alpha,
      "c-alpha-heavy-long.test.tsx",
      "x".repeat(100),
    );
    const betaFast = makeSpec(beta, "d-beta-fast.test.ts", "x".repeat(350));
    const betaHeavy = makeSpec(beta, "e-beta-heavy.test.tsx", "x".repeat(150));
    const timings: FileTimings = {
      "b-alpha-heavy-short.test.tsx": 18,
      "c-alpha-heavy-long.test.tsx": 75,
      "e-beta-heavy.test.tsx": 95,
    };
    const input = [
      alphaFast,
      alphaHeavyShort,
      alphaHeavyLong,
      betaFast,
      betaHeavy,
    ];

    vitest.config.shard = undefined;
    const unsharded = await new TestableShardSequencer(vitest, timings).sort(
      input,
    );
    expect(unsharded).toEqual([
      alphaFast,
      alphaHeavyShort,
      alphaHeavyLong,
      betaFast,
      betaHeavy,
    ]);

    vitest.config.shard = { index: 1, count: 2 };
    const sharded = await new TestableShardSequencer(vitest, timings).sort(
      input,
    );
    expect(sharded).toEqual([
      alphaHeavyLong,
      alphaHeavyShort,
      alphaFast,
      betaHeavy,
      betaFast,
    ]);
  });
});
