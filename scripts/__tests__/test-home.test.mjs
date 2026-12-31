import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import { GIT_OUTPUT_MAX_BUFFER_BYTES } from "../git-output-limit.cjs";

const root = resolve(import.meta.dirname, "../..");
const helpers = new Set([
  "scripts/test-home.ts",
  "scripts/vitest-private-home.ts",
  "clients/shared/test-fixtures/private-home.ts",
  "clients/desktop/src/electron-main/__tests__/sandbox-home.ts",
]);

// Walk through the same transparent wrappers in both directions. TypeScript
// preserves these nodes in the source tree but erases them before Vitest runs.
function unwrap(node) {
  return node && ts.skipOuterExpressions(node);
}

function parentOf(node) {
  let parent = node.parent;
  while (unwrap(parent) === node) parent = parent.parent;
  return parent;
}

function methodName(expression) {
  const access = unwrap(expression);
  if (!ts.isPropertyAccessExpression(access)) return undefined;
  const receiver = unwrap(access.expression);
  if (!ts.isIdentifier(receiver)) return undefined;
  return `${receiver.text}.${access.name.text}`;
}

function moduleName(call) {
  const first = unwrap(call.arguments[0]);
  const module =
    first &&
    ts.isCallExpression(first) &&
    unwrap(first.expression).kind === ts.SyntaxKind.ImportKeyword
      ? unwrap(first.arguments[0])
      : first;
  return module && ts.isStringLiteralLike(module) ? module.text : undefined;
}

function isOsMock(call) {
  return (
    /^(?:vi(?:test)?\.(?:mock|doMock)|mock\.module)$/u.test(
      methodName(call.expression),
    ) && /^(node:)?os$/u.test(moduleName(call))
  );
}

function osMockFactory(node) {
  const property = node.parent;
  if (!ts.isPropertyAssignment(property) || property.name !== node) return null;
  for (let parent = property.parent; parent; parent = parent.parent) {
    if (!ts.isArrowFunction(parent) && !ts.isFunctionExpression(parent))
      continue;
    const call = parentOf(parent);
    if (!ts.isCallExpression(call) || unwrap(call.arguments[1]) !== parent)
      continue;
    return isOsMock(call) ? call : null;
  }
  return null;
}

// Only a trailing comment on the token's own line can account for it.
// Collect actual comments so snippets inside string fixtures have no effect.
function allowances(source) {
  const comments = new Map();
  const { text } = source;
  function add(start, end) {
    const comment = text.slice(start, end);
    if (/^\/\/\s*home-use\b/u.test(comment)) {
      const { line } = source.getLineAndCharacterOfPosition(start);
      comments.set(line, comment);
    }
  }
  function visit(node) {
    if (ts.isToken(node)) {
      ts.forEachLeadingCommentRange(text, node.pos, add);
      ts.forEachTrailingCommentRange(text, node.end, add);
    } else {
      node.getChildren(source).forEach(visit);
    }
  }
  if (text.includes("home-use")) visit(source);
  return comments;
}

function violations(file, text) {
  if (helpers.has(file)) return [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const comments = allowances(source);
  const tokens = [];
  // File-wide API presence covers keys under casts, spreads and parentheses.
  let environment = false;
  const problems = [];
  function visit(node) {
    if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) {
      if (node.text === "env" || node.text === "stubEnv") environment = true;
      if (/^(HOME|USERPROFILE|homedir)$/u.test(node.text)) tokens.push(node);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);

  const lookup = "homedir"; // home-use homedir fixture scanner token name
  for (const token of tokens) {
    if (token.text === lookup && osMockFactory(token)) continue;
    if (token.text !== lookup && !environment) continue;
    const { line, character } = source.getLineAndCharacterOfPosition(
      token.getStart(),
    );
    const comment = comments.get(line);
    const allowance = comment?.match(
      /^\/\/ home-use (HOME|USERPROFILE|homedir) (child|launcher|fixture|read) \S.*$/u,
    );
    if (allowance?.[1] === token.text) {
      comments.delete(line);
    } else {
      problems.push(`${file}:${line + 1}:${character + 1} ${token.text}`);
    }
  }
  for (const line of comments.keys())
    problems.push(`${file}:${line + 1} unused home-use`);
  return problems;
}

it.each([
  ['require("node:process").env.HOME = home', 1],
  ['import { env } from "node:process"; env.USERPROFILE = home', 1],
  ["import.meta.env.HOME = home", 1],
  ["Object.assign(process.env, { HOME: home, USERPROFILE: home })", 2],
  ['Object.assign(process.env, other, { "USERPROFILE": home })', 1],
  ['Object.assign(process.env, { ["HOME"]: home })', 1],
  ["Object.assign(process.env, { HOME })", 1],
  [
    "useHome(home); Object.assign(process.env, { HOME: home, USERPROFILE: home } as const)",
    2,
  ],
  ["process.env = { HOME: home, USERPROFILE: home }", 2],
  ["process.env = (({ HOME: home } satisfies Options)!)", 1],
  [String.raw`process["env"]["\x48OME"] = home`, 1],
  [String.raw`process.env.\u0048OME`, 1],
  [String.raw`vi["stubEnv"]("\x55SERPROFILE", home)`, 1],
  ['Object.defineProperty(process, "env", { value: { HOME: home } })', 1],
  ['Object.defineProperty(process.env, "HOME", { value: home })', 1],
  [
    'vi.mock("node:os", () => ({ homedir: () => original.homedir() })); os.homedir()',
    2,
  ],
  [
    'vi.mock("node:os", () => ({ homedir: () => home })); process.env.HOME = home',
    1,
  ],
  ["// homedir and HOME\nprocess.env.XDG_CONFIG_HOME = home", 0],
  ["Object.assign(childEnv, { HOME: home })", 0],
  ["Object.assign(process.env, { [key]: home })", 0],
])("checks individual tokens in %s", (text, count) => {
  expect(violations("fixture.ts", text)).toHaveLength(count);
});

it("requires a reason on exactly one occurrence, even beside a helper call", () => {
  const reason = "// home-use HOME read caller path";
  expect(
    violations(
      "fixture.ts",
      `useHome(dir); const path = process.env.HOME; ${reason}`,
    ),
  ).toEqual([]);
  expect(
    violations(
      "fixture.ts",
      `process.env.HOME; process.env.HOME = dir; ${reason}`,
    ),
  ).not.toEqual([]);
  expect(violations("fixture.ts", reason)).not.toEqual([]);
  expect(violations("fixture.ts", `process.env.OTHER; ${reason}`)).not.toEqual(
    [],
  );
  expect(
    violations("fixture.ts", "process.env.HOME; // home-use HOME read"),
  ).not.toEqual([]);
});

it("accounts for each home token in test sources", () => {
  const files = execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--",
      "*.test.*",
      "*.spec.*",
      "*/__tests__/*",
      "*/test-fixtures/*",
      "*/test-support/*",
      "scripts/test-worker-environment.ts",
      "scripts/test-poll-lasts-its-test.ts",
      "*/vitest*.ts",
      "clients/traycer-cli/scripts/windows-restoration-proof/*",
      ...helpers,
      // Playwright's review desk writes proposal screenshots outside the test runner.
      ":(exclude)clients/gui-app/browser-tests/a2a-review-desk-layout.spec.ts",
    ],
    { cwd: root, encoding: "utf8", maxBuffer: GIT_OUTPUT_MAX_BUFFER_BYTES },
  ).split("\0");
  const problems = [];
  for (const file of files) {
    if (!/\.[cm]?[jt]sx?$/u.test(file)) continue;
    problems.push(
      ...violations(file, readFileSync(resolve(root, file), "utf8")),
    );
  }
  expect(problems).toEqual([]);
}, 120_000);
