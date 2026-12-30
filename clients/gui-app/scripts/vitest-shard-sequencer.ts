import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { BaseSequencer, type TestSpecification } from "vitest/node";

import { type FileTimings, planShards } from "./browser-test-shard-plan.ts";

const GUI_APP_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const VITEST_TIMINGS_PATH = join(GUI_APP_ROOT, "test-timings.json");

const TIMINGS = JSON.parse(
  readFileSync(VITEST_TIMINGS_PATH, "utf8"),
) as FileTimings;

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

  override async shard(
    files: TestSpecification[],
  ): Promise<TestSpecification[]> {
    const shard = this.ctx.config.shard;
    if (!shard) {
      return files;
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
    const chosenRest = await super.shard(rest);
    return [...chosenHeavy, ...chosenRest];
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
