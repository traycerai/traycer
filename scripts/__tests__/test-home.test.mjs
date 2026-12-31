import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import { GIT_OUTPUT_MAX_BUFFER_BYTES } from "../git-output-limit.cjs";

const root = resolve(import.meta.dirname, "../..");
const home = /^(?:HOME|USERPROFILE)$/u;

function assignsHome(node) {
  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression)
  ) {
    const [key] = node.arguments;
    return (
      node.expression.name.text === "stubEnv" &&
      key !== undefined &&
      ts.isStringLiteralLike(key) &&
      home.test(key.text)
    );
  }
  if (
    !ts.isBinaryExpression(node) ||
    !ts.isAssignmentOperator(node.operatorToken.kind)
  )
    return false;
  const target = node.left;
  if (ts.isPropertyAccessExpression(target)) {
    return (
      target.expression.getText() === "process.env" &&
      home.test(target.name.text)
    );
  }
  return (
    ts.isElementAccessExpression(target) &&
    target.expression.getText() === "process.env" &&
    ts.isStringLiteralLike(target.argumentExpression) &&
    home.test(target.argumentExpression.text)
  );
}

it("changes the test home only through scripts/test-home.ts", () => {
  const files = execFileSync(
    "git",
    [
      "grep",
      "-lzE",
      "HOME|USERPROFILE",
      "--",
      "*.test.*",
      "*.spec.*",
      "*/__tests__/*",
      "*/test-fixtures/*",
      "*/vitest*.ts",
      "clients/traycer-cli/scripts/windows-restoration-proof/*",
    ],
    { cwd: root, encoding: "utf8", maxBuffer: GIT_OUTPUT_MAX_BUFFER_BYTES },
  ).split("\0");
  const violations = [];
  for (const file of files) {
    if (!/\.[cm]?[jt]sx?$/u.test(file)) continue;
    const text = readFileSync(resolve(root, file), "utf8");
    if (!/process\.env|stubEnv/u.test(text)) continue;
    const source = ts.createSourceFile(
      file,
      text,
      ts.ScriptTarget.Latest,
      true,
    );
    function visit(node) {
      if (assignsHome(node)) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart());
        violations.push(`${file}:${line + 1}`);
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  expect(violations).toEqual([]);
}, 30_000);
