import { describe, expect, it } from "vitest";

import { budgetProblems } from "../scripts/browser-test-budget.ts";
import {
  reportedTests,
  type JsonReport,
} from "../scripts/browser-test-report.ts";
import { planShards } from "../scripts/browser-test-shard-plan.ts";
import { fileTimings } from "../scripts/browser-test-timings.ts";

const REPORT: JsonReport = {
  suites: [
    {
      title: "a.spec.ts",
      specs: [
        {
          title: "top",
          file: "a.spec.ts",
          tests: [{ results: [{ status: "passed", duration: 2_500 }] }],
        },
        {
          title: "skipped",
          file: "a.spec.ts",
          tests: [{ results: [{ status: "skipped", duration: 0 }] }],
        },
      ],
      suites: [
        {
          title: "group",
          specs: [
            {
              title: "retried",
              file: "a.spec.ts",
              tests: [
                {
                  results: [
                    { status: "failed", duration: 60_000 },
                    { status: "passed", duration: 21_000 },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

describe("planShards", () => {
  it("puts every file in exactly one share and balances by weight", () => {
    const shares = planShards(
      ["a", "b", "c", "d"],
      { a: 100, b: 60, c: 30, d: 20 },
      2,
    );
    expect(shares).toEqual([["a"], ["b", "c", "d"]]);
  });

  it("weighs a file with no timing as the mean, so it still lands in a share", () => {
    const shares = planShards(
      ["heavy", "light", "new"],
      { heavy: 30, light: 10 },
      2,
    );
    expect(shares).toEqual([["heavy"], ["light", "new"]]);
  });
});

describe("the JSON report", () => {
  it("reads the last attempt's time and the attempts before it, keeping describes in the name", () => {
    expect(reportedTests(REPORT)).toEqual([
      {
        file: "browser-tests/a.spec.ts",
        name: "top",
        seconds: 2.5,
        retries: 0,
      },
      {
        file: "browser-tests/a.spec.ts",
        name: "group › retried",
        seconds: 21,
        retries: 1,
      },
    ]);
  });

  it("sums a file's tests into its timing", () => {
    expect(fileTimings([REPORT])).toEqual({
      "browser-tests/a.spec.ts": 23.5,
    });
  });
});

describe("budgetProblems", () => {
  it("names a test over budget", () => {
    expect(budgetProblems(REPORT, {}, {})).toEqual([
      "21.0 s, over the 20 s budget: browser-tests/a.spec.ts › group › retried",
    ]);
  });

  it("lets an allowlisted test through", () => {
    expect(
      budgetProblems(
        REPORT,
        {
          "browser-tests/a.spec.ts › group › retried": "the pause is the claim",
        },
        {},
      ),
    ).toEqual([]);
  });

  it("fails an entry whose file ran without it, and ignores another shard's", () => {
    expect(
      budgetProblems(
        REPORT,
        {
          "browser-tests/a.spec.ts › group › retried": "the pause is the claim",
          "browser-tests/a.spec.ts › gone": "the pause is the claim",
          "browser-tests/b.spec.ts › elsewhere": "the pause is the claim",
        },
        {},
      ),
    ).toEqual([
      "allowlisted, but no such test ran: browser-tests/a.spec.ts › gone",
    ]);
  });

  describe("on a runner that is slower than usual", () => {
    const usual = {
      "browser-tests/a.spec.ts": 10,
      "browser-tests/b.spec.ts": 10,
      "browser-tests/c.spec.ts": 10,
      "browser-tests/d.spec.ts": 10,
      "browser-tests/e.spec.ts": 10,
    };
    const shard = (seconds: Readonly<Record<string, number>>): JsonReport => ({
      suites: Object.entries(seconds).map(([file, taken]) => ({
        title: file,
        specs: [
          {
            title: "only",
            file,
            tests: [
              { results: [{ status: "passed", duration: taken * 1_000 }] },
            ],
          },
        ],
      })),
    });

    it("lets a test take longer by as much as the other files did", () => {
      const slow = { "b.spec.ts": 15, "c.spec.ts": 15, "d.spec.ts": 15 };
      expect(
        budgetProblems(shard({ "a.spec.ts": 29, ...slow }), {}, usual),
      ).toEqual([]);
      expect(
        budgetProblems(shard({ "a.spec.ts": 31, ...slow }), {}, usual),
      ).toEqual([
        "31.0 s, over the 30 s budget of this slow runner: browser-tests/a.spec.ts › only",
      ]);
    });

    it("stretches the limit to 36 s at most", () => {
      const slowest = { "b.spec.ts": 20, "c.spec.ts": 20, "d.spec.ts": 20 };
      expect(
        budgetProblems(shard({ "a.spec.ts": 36, ...slowest }), {}, usual),
      ).toEqual([]);
      expect(
        budgetProblems(shard({ "a.spec.ts": 37, ...slowest }), {}, usual),
      ).toEqual([
        "37.0 s, over the 36 s budget of this slow runner: browser-tests/a.spec.ts › only",
      ]);
    });

    it.each([
      ["the other files took their usual time", [10, 10, 10]],
      ["they took a little longer, as on any runner", [13, 13, 13]],
      ["the runner was fast", [5, 5, 5]],
      // Counting the slow file itself, or the upper middle one, would say 1.5.
      ["only half of them took longer", [10, 10, 15, 15]],
    ])("keeps 20 s where %s", (_, others) => {
      const names = ["b.spec.ts", "c.spec.ts", "d.spec.ts", "e.spec.ts"];
      expect(
        budgetProblems(
          shard({
            "a.spec.ts": 21,
            ...Object.fromEntries(
              others.map((seconds, index) => [names[index], seconds]),
            ),
          }),
          {},
          usual,
        ),
      ).toEqual([
        "21.0 s, over the 20 s budget: browser-tests/a.spec.ts › only",
      ]);
    });

    it("keeps 20 s where too few files have a recorded time", () => {
      expect(
        budgetProblems(
          shard({ "a.spec.ts": 21, "b.spec.ts": 19, "new.spec.ts": 19 }),
          {},
          usual,
        ),
      ).toEqual([
        "21.0 s, over the 20 s budget: browser-tests/a.spec.ts › only",
      ]);
    });
  });
});
