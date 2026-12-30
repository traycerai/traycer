import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";

import {
  type FileTimings,
  planShards,
  VITEST_TIMINGS_PATH,
} from "./browser-test-shard-plan.ts";

const TIMINGS = JSON.parse(
  readFileSync(VITEST_TIMINGS_PATH, "utf8"),
) as FileTimings;

// Unlisted (< 8 s) gui-app suites average 0.8 s in whole-run JUnit reports (5,384 s / 6,505 files).
const MEAN_UNLISTED_SECONDS = 0.8;

function specRelativePath(root: string, moduleId: string): string {
  return relative(root, moduleId).split("\\").join("/");
}

export class VitestShardSequencer extends BaseSequencer {
  protected readonly timings: Readonly<Partial<FileTimings>> = TIMINGS;

  private durationOf(
    root: string,
    spec: TestSpecification,
  ): number | undefined {
    return this.timings[specRelativePath(root, spec.moduleId)];
  }

  override shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const shard = this.ctx.config.shard;
    if (!shard) {
      return Promise.resolve(files);
    }
    const root = this.ctx.config.root;
    const heavyByPath = new Map<string, TestSpecification[]>();
    const rest: TestSpecification[] = [];
    for (const spec of files) {
      const rel = specRelativePath(root, spec.moduleId);
      if (this.timings[rel] !== undefined) {
        const list = heavyByPath.get(rel);
        if (list) {
          list.push(spec);
        } else {
          heavyByPath.set(rel, [spec]);
        }
      } else {
        rest.push(spec);
      }
    }
    const heavyShares = planShards(
      [...heavyByPath.keys()],
      this.timings,
      shard.count,
    );
    const chosenHeavy = (heavyShares[shard.index - 1] ?? []).flatMap(
      (rel) => heavyByPath.get(rel) ?? [],
    );
    const sortedRest = rest
      .map((spec) => ({
        spec,
        hash: createHash("sha1")
          .update(`/${specRelativePath(root, spec.moduleId)}`)
          .digest("hex"),
      }))
      .sort((a, b) => {
        if (a.hash < b.hash) return -1;
        return a.hash > b.hash ? 1 : 0;
      })
      .map(({ spec }) => spec);
    const heavyLoads = heavyShares.map((share) =>
      share.reduce((sum, rel) => sum + (this.timings[rel] ?? 0), 0),
    );
    const targetSeconds =
      (heavyLoads.reduce((sum, load) => sum + load, 0) +
        sortedRest.length * MEAN_UNLISTED_SECONDS) /
      shard.count;
    const quotas = heavyLoads.map((load) => Math.max(0, targetSeconds - load));
    const quotaSum = quotas.reduce((sum, quota) => sum + quota, 0);
    const edge = (at: number): number => {
      if (at <= 0) return 0;
      if (at >= shard.count) return sortedRest.length;
      const share =
        quotaSum === 0
          ? at / shard.count
          : quotas.slice(0, at).reduce((sum, quota) => sum + quota, 0) /
            quotaSum;
      return Math.round(share * sortedRest.length);
    };
    const chosenRest = sortedRest.slice(
      edge(shard.index - 1),
      edge(shard.index),
    );
    return Promise.resolve([...chosenHeavy, ...chosenRest]);
  }

  override async sort(
    files: TestSpecification[],
  ): Promise<TestSpecification[]> {
    const baseSorted = await super.sort(files);
    if (!this.ctx.config.shard) {
      return baseSorted;
    }
    const root = this.ctx.config.root;
    // Keep each project block from `super.sort` contiguous so Vitest's
    // non-isolated runner pool does not tear down workers across projects.
    const byProject = new Map<string, TestSpecification[]>();
    for (const spec of baseSorted) {
      const list = byProject.get(spec.project.name);
      if (list) {
        list.push(spec);
      } else {
        byProject.set(spec.project.name, [spec]);
      }
    }
    const ordered: TestSpecification[] = [];
    for (const projectSpecs of byProject.values()) {
      const heavy = projectSpecs
        .filter((spec) => this.durationOf(root, spec) !== undefined)
        .sort(
          (left, right) =>
            (this.durationOf(root, right) ?? 0) -
            (this.durationOf(root, left) ?? 0),
        );
      const rest = projectSpecs.filter(
        (spec) => this.durationOf(root, spec) === undefined,
      );
      ordered.push(...heavy, ...rest);
    }
    return ordered;
  }
}
