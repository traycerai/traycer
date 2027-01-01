import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { keepPreviousDataForSameHost } from "@/hooks/host/keep-previous-data-same-host";

describe("keepPreviousDataForSameHost", () => {
  it("retains previous data when the previous query's hostId matches", () => {
    const keep = keepPreviousDataForSameHost("host-a");
    const previous = { verdict: "git" };
    expect(
      keep(previous, {
        queryKey: ["host", "host-a", "worktree.listByWorkspacePaths", {}],
      }),
    ).toBe(previous);
  });

  it("drops previous data when the previous query's hostId differs", () => {
    const keep = keepPreviousDataForSameHost("host-b");
    const previous = { verdict: "from-host-a" };
    expect(
      keep(previous, {
        queryKey: ["host", "host-a", "worktree.listByWorkspacePaths", {}],
      }),
    ).toBeUndefined();
  });

  it("retains previous data when the previous query is missing (first paint)", () => {
    const keep = keepPreviousDataForSameHost("host-a");
    const previous = { verdict: "any" };
    expect(keep(previous, undefined)).toBe(previous);
  });

  it("retains previous data for non-host query keys", () => {
    const keep = keepPreviousDataForSameHost("host-a");
    const previous = { rows: [1] };
    expect(keep(previous, { queryKey: ["ui", "something"] })).toBe(previous);
  });

  it("returns undefined when there is no previous data", () => {
    const keep = keepPreviousDataForSameHost("host-a");
    expect(
      keep(undefined, { queryKey: ["host", "host-a", "method", {}] }),
    ).toBeUndefined();
  });
});

// Scope placeholder data to the live host ID, including both search and
// legacy options in use-workspace-entries. Bare keepPreviousData can
// show the previous host's rows after a switch.
describe("D1 wiring pins", () => {
  it("wires keepPreviousDataForSameHost in all four host-keyed hooks", () => {
    const hooksRoot = join(import.meta.dirname, "../..");
    const files: ReadonlyArray<{
      readonly rel: string;
      readonly minOccurrences: number;
    }> = [
      {
        rel: "worktree/use-worktree-list-by-workspace-paths-query.ts",
        minOccurrences: 1,
      },
      {
        rel: "composer/use-workspace-entries.ts",
        minOccurrences: 2,
      },
      {
        rel: "workspace/use-workspace-search-paths-query.ts",
        minOccurrences: 1,
      },
      {
        rel: "workspace/use-workspace-search-text-query.ts",
        minOccurrences: 1,
      },
    ];
    for (const file of files) {
      const source = readFileSync(join(hooksRoot, file.rel), "utf8");
      const matches = source.match(/keepPreviousDataForSameHost/g) ?? [];
      // A single shared helper call can serve both option objects.
      expect(
        matches.length,
        `${file.rel} must reference keepPreviousDataForSameHost`,
      ).toBeGreaterThanOrEqual(file.minOccurrences);
      expect(source).not.toMatch(/placeholderData:\s*keepPreviousData\b/);
      if (file.rel.endsWith("use-workspace-entries.ts")) {
        const optionPlaceholderCount = (
          source.match(/placeholderData(?!\s*:)/g) ?? []
        ).length;
        const optionObjectsWithPlaceholder = (
          source.match(/staleTime:\s*30_000,\s*placeholderData/g) ?? []
        ).length;
        expect(
          optionObjectsWithPlaceholder,
          "use-workspace-entries must set placeholderData on BOTH search and legacy option objects",
        ).toBe(2);
        expect(optionPlaceholderCount).toBeGreaterThanOrEqual(2);
      }
    }
  });
});
