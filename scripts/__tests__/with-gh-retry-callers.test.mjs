// Which `gh` calls in the workflows, actions and scripts go through
// scripts/with-gh-retry.cjs, and that every job reaching it has checked it out.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const HELPER = "scripts/with-gh-retry.cjs";
const HELPER_NAME = "with-gh-retry.cjs";

// Sending one of these again can do it twice.
const NEVER_REPEATED =
  /^gh\s+(?:pr\s+create|release\s+create|workflow\s+run)\b/u;

/** The files under `directory` whose name matches, as repository paths. */
function filesUnder(directory, pattern) {
  return readdirSync(join(REPO_ROOT, directory), { recursive: true })
    .map((file) => `${directory}/${file.replaceAll("\\", "/")}`)
    .filter((file) => pattern.test(file) && !file.includes("/__tests__/"));
}

const read = (file) => readFileSync(join(REPO_ROOT, file), "utf8");

/** Shell or JavaScript without whole-line comments, continuations joined. */
function statements(source) {
  return source
    .replace(/^[ \t]*\/\*[\s\S]*?\*\//gmu, "")
    .replace(/^[ \t]*(?:#|\/\/).*$/gmu, "")
    .replace(/\\\r?\n\s*/gu, " ")
    .split("\n");
}

const workflows = filesUnder(".github/workflows", /\.ya?ml$/u).map((file) => ({
  file,
  jobs: Object.entries(parse(read(file)).jobs),
}));

const actionSteps = filesUnder(".github/actions", /\/action\.ya?ml$/u).flatMap(
  (file) =>
    (parse(read(file)).runs.steps ?? []).map((step) => ({ file, step })),
);

const scripts = [
  ...filesUnder("scripts", /\.(?:sh|cjs|mjs)$/u),
  ...filesUnder(".github/actions", /\.(?:sh|cjs|mjs)$/u),
];

/** Every `gh` call, with what stands before and after it on its statement. */
function ghCalls() {
  const sources = [
    ...workflows.flatMap(({ file, jobs }) =>
      jobs.flatMap(([, job]) =>
        (job.steps ?? []).map((step) => ({ file, code: step.run ?? "" })),
      ),
    ),
    ...actionSteps.map(({ file, step }) => ({ file, code: step.run ?? "" })),
    ...scripts.map((file) => ({ file, code: read(file) })),
  ];
  return sources.flatMap(({ file, code }) =>
    statements(code).flatMap((statement) =>
      [...statement.matchAll(/\bgh\s+(?:api|release|run|pr|workflow)\b/gu)].map(
        (match) => {
          const before = statement.slice(0, match.index);
          const through =
            /with-gh-retry\.cjs["']?\s+(?:(--release-must-exist)\s+|(\$\{must_exist:\+--release-must-exist\})\s+)?$/u.exec(
              before,
            );
          return {
            file,
            command: statement.slice(match.index).trim(),
            through: through !== null,
            mustExist: through?.[1] !== undefined,
            conditional: through?.[2] !== undefined,
          };
        },
      ),
    ),
  );
}

describe("gh calls and with-gh-retry", () => {
  const calls = ghCalls();
  const name = ({ file, command }) => `${file}: ${command}`;
  const throughHelper = calls.filter((call) => call.through);

  it("sends every gh call through the helper, except one that is not safe to send again", () => {
    expect(throughHelper).not.toEqual([]);
    expect(
      calls
        .filter((call) => call.through === NEVER_REPEATED.test(call.command))
        .map(name),
    ).toEqual([]);
  });

  it("waits for a release that must exist, and lets a repeated download overwrite", () => {
    const reads = throughHelper.filter((call) =>
      /^gh\s+release\s+(?:view|download)\b/u.test(call.command),
    );
    const downloads = reads.filter((call) =>
      /^gh\s+release\s+download\b/u.test(call.command),
    );

    expect(downloads).not.toEqual([]);
    expect(
      reads.filter((call) => !call.mustExist && !call.conditional).map(name),
    ).toEqual([]);
    expect(
      downloads
        .filter((call) => !/\s--clobber\b/u.test(call.command))
        .map(name),
    ).toEqual([]);
  });

  // These take the flag from the event: a dispatched tag is typed by hand.
  it("leaves the flag to the event on the first release read of three publishers only", () => {
    expect(
      calls
        .filter((call) => call.conditional)
        .map(
          ({ file, command }) => `${file}: ${command.split(" ", 3).join(" ")}`,
        )
        .sort(),
    ).toEqual([
      ".github/workflows/publish-cli-package-managers.yml: gh release view",
      ".github/workflows/publish-desktop-cask.yml: gh release view",
      ".github/workflows/publish-desktop-windows-package-managers.yml: gh release view",
    ]);
  });

  it("checks out the helper in every job before the first step that runs it", () => {
    // A script that runs the helper makes its caller a caller too.
    const runners = [
      HELPER_NAME,
      ...scripts
        .filter(
          (file) =>
            file !== HELPER &&
            statements(read(file)).some((line) => line.includes(HELPER_NAME)),
        )
        .map((file) => file.split("/").at(-1)),
    ];
    // Cone mode, the default, takes directories only.
    const holdsHelper = (checkout) => {
      const sparse = checkout.with?.["sparse-checkout"];
      if (sparse === undefined) return true;
      const entries = sparse
        .split("\n")
        .map((entry) => entry.trim().replace(/^\/|\/$/gu, ""));
      return (
        entries.includes("scripts") ||
        (checkout.with["sparse-checkout-cone-mode"] === false &&
          entries.includes(HELPER))
      );
    };

    const callers = workflows.flatMap(({ file, jobs }) =>
      jobs.flatMap(([id, job]) => {
        const steps = job.steps ?? [];
        return steps.flatMap((step, index) => {
          const code = statements(step.run ?? "").join("\n");
          if (!runners.some((runner) => code.includes(runner))) return [];
          // The last checkout of this repository into the workspace.
          const checkout = steps
            .slice(0, index)
            .filter(
              (earlier) =>
                earlier.uses?.startsWith("actions/checkout@") &&
                earlier.with?.repository === undefined &&
                earlier.with?.path === undefined,
            )
            .at(-1);
          const ready =
            checkout !== undefined &&
            (checkout.if === undefined || checkout.if === step.if) &&
            holdsHelper(checkout);
          return [{ where: `${file} ${id}: ${step.name}`, ready }];
        });
      }),
    );

    expect(callers).not.toEqual([]);
    expect(callers.filter((caller) => !caller.ready)).toEqual([]);
  });
});
