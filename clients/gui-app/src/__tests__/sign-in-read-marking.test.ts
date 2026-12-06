/// <reference types="node" />

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";

const SRC_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const APP_ROOT = path.resolve(SRC_DIR, "..");
const AUTH_SERVICE = "lib/auth/auth-service.ts";
const AUTH_SERVICE_PATH = path.join(SRC_DIR, AUTH_SERVICE);
const PRODUCTION_SOURCE_PATHS = Object.keys(
  import.meta.glob([
    "/src/**/*.{ts,tsx}",
    "!/src/**/__tests__/**",
    "!/src/**/*.test.{ts,tsx}",
    "!/src/**/*.spec.{ts,tsx}",
  ]),
);

const LOCAL_AUTH_STATE_METHODS = new Set([
  "currentAuthEra",
  "getCredentialGeneration",
  "getCurrentSessionSnapshot",
  "getLastError",
  "getRequestContextProvider",
]);

const EXEMPTIONS: ReadonlyMap<string, string> = new Map([
  [
    "hooks/host/use-host-claim.ts\nauthQueryKeys.claimedComputers(auth, userId, environmentId)",
    "Each disabled door-state observer repeats its failed read after checking the live sign-in.",
  ],
  [
    "components/settings/panels/team-give-dialog.tsx\nauthQueryKeys.hostOwnershipAfterMove( attempt?.press.runtime.auth ?? null, attempt?.press.userId ?? null, attempt?.press.hostId ?? null, attempt?.attemptId ?? null, )",
    "The disabled readback repeats a failed ownership answer inside its own sign-in check.",
  ],
  [
    "hooks/teams/use-claimed-computer-notice.ts\nauthQueryKeys.claimedComputers(auth, userId, environmentId)",
    "The notice is refreshed with the registered-host list and does not hold a failed answer.",
  ],
  [
    "hooks/auth/use-user-sessions-query.ts\nauthQueryKeys.userSessions(auth, userId)",
    "The 30-second poll owns repair; fetchUserSessions rotates the bearer itself and must not restart its query.",
  ],
]);

interface QueryLiteral {
  readonly queryKeyText: string;
  readonly queryFn: ts.Expression;
  readonly hasSignInReadMeta: boolean;
}

function parseSource(file: string, sourceText: string): ts.SourceFile {
  return ts.createSourceFile(
    file,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

function authServiceMethods(): ReadonlySet<string> {
  const source = readFileSync(AUTH_SERVICE_PATH, "utf8");
  const parsed = parseSource(AUTH_SERVICE_PATH, source);
  const methods = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isClassDeclaration(node) && node.name?.text === "AuthService") {
      for (const member of node.members) {
        if (
          (ts.isMethodDeclaration(member) ||
            ts.isGetAccessorDeclaration(member)) &&
          (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)) &&
          !LOCAL_AUTH_STATE_METHODS.has(member.name.text)
        )
          methods.add(member.name.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  return methods;
}

function functionDefinitions(
  source: ts.SourceFile,
): ReadonlyMap<string, ReadonlyArray<ts.FunctionLikeDeclaration>> {
  const definitions = new Map<string, ts.FunctionLikeDeclaration[]>();
  const add = (name: string, fn: ts.FunctionLikeDeclaration): void => {
    const existing = definitions.get(name) ?? [];
    existing.push(fn);
    definitions.set(name, existing);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name !== undefined)
      add(node.name.text, node);
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const initializer = node.initializer;
      if (
        initializer !== undefined &&
        (ts.isArrowFunction(initializer) ||
          ts.isFunctionExpression(initializer))
      )
        add(node.name.text, initializer);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return definitions;
}

function queryLiterals(parsed: ts.SourceFile): QueryLiteral[] {
  const literals: QueryLiteral[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node)) {
      const queryFn = node.properties.find(
        (property): property is ts.PropertyAssignment =>
          ts.isPropertyAssignment(property) &&
          propertyName(property.name) === "queryFn",
      );
      if (queryFn !== undefined) {
        const key = node.properties.find(
          (property): property is ts.PropertyAssignment =>
            ts.isPropertyAssignment(property) &&
            propertyName(property.name) === "queryKey",
        );
        const meta = node.properties.find(
          (property): property is ts.PropertyAssignment =>
            ts.isPropertyAssignment(property) &&
            propertyName(property.name) === "meta",
        );
        const cloud = node.properties.find(
          (property): property is ts.SpreadAssignment =>
            ts.isSpreadAssignment(property) &&
            ts.isCallExpression(property.expression) &&
            ts.isIdentifier(property.expression.expression) &&
            property.expression.expression.text === "environmentCloudQuery",
        );
        literals.push({
          queryKeyText: normalizeQueryKeyText(
            key?.initializer.getText(parsed) ??
              cloud?.expression.getText(parsed) ??
              "<missing queryKey>",
          ),
          queryFn: queryFn.initializer,
          hasSignInReadMeta:
            meta !== undefined
              ? containsSignInReadMeta(meta.initializer)
              : cloud !== undefined,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  return literals;
}

function normalizeQueryKeyText(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

function propertyName(name: ts.PropertyName): string | null {
  return ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : null;
}

function containsSignInReadMeta(node: ts.Node): boolean {
  if (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "signInReadMeta"
  )
    return true;
  return node.getChildren().some(containsSignInReadMeta);
}

function reachesAuthServiceRead(
  queryFn: ts.Expression,
  definitions: ReadonlyMap<string, ReadonlyArray<ts.FunctionLikeDeclaration>>,
  serviceMethods: ReadonlySet<string>,
): boolean {
  const visitedFunctions = new Set<ts.FunctionLikeDeclaration>();
  let found = false;
  const scanFunction = (fn: ts.FunctionLikeDeclaration): void => {
    if (visitedFunctions.has(fn) || fn.body === undefined) return;
    visitedFunctions.add(fn);
    scan(fn.body);
  };
  const followIdentifier = (name: string): void => {
    for (const definition of definitions.get(name) ?? [])
      scanFunction(definition);
  };
  const followCallable = (expression: ts.Expression): void => {
    if (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression))
      scanFunction(expression);
    else if (ts.isIdentifier(expression)) followIdentifier(expression.text);
  };
  const scanCall = (node: ts.CallExpression): void => {
    if (
      ts.isPropertyAccessExpression(node.expression) &&
      serviceMethods.has(node.expression.name.text)
    ) {
      found = true;
      return;
    }
    if (ts.isIdentifier(node.expression))
      followIdentifier(node.expression.text);
    for (const argument of node.arguments) followCallable(argument);
  };
  const scan = (node: ts.Node): void => {
    if (found) return;
    if (ts.isReturnStatement(node) && node.expression !== undefined) {
      followCallable(node.expression);
    }
    if (ts.isCallExpression(node)) scanCall(node);
    if (
      ts.isArrowFunction(node) ||
      ts.isFunctionExpression(node) ||
      ts.isFunctionDeclaration(node)
    ) {
      if (node !== queryFn) return;
    }
    ts.forEachChild(node, scan);
  };

  if (ts.isArrowFunction(queryFn) || ts.isFunctionExpression(queryFn))
    scanFunction(queryFn);
  else if (ts.isIdentifier(queryFn)) followIdentifier(queryFn.text);
  else scan(queryFn);
  return found;
}

function unmarkedReaders(): {
  readonly unmarked: string[];
  readonly exempted: ReadonlySet<string>;
} {
  const methods = authServiceMethods();
  const exempted = new Set<string>();
  const unmarked = PRODUCTION_SOURCE_PATHS.flatMap((key) => {
    const file = path.join(APP_ROOT, key);
    const relative = path.relative(SRC_DIR, file).split(path.sep).join("/");
    if (relative === AUTH_SERVICE) return [];
    const sourceText = readFileSync(file, "utf8");
    // A query here is an object literal with a `queryFn` property, so a file
    // whose text never says `queryFn` holds none and is not parsed.
    if (!sourceText.includes("queryFn")) return [];
    const parsed = parseSource(file, sourceText);
    const definitions = functionDefinitions(parsed);
    return queryLiterals(parsed).flatMap((query) => {
      if (
        !reachesAuthServiceRead(query.queryFn, definitions, methods) ||
        query.hasSignInReadMeta
      )
        return [];
      const exemptionKey = `${relative}\n${query.queryKeyText}`;
      if (!EXEMPTIONS.has(exemptionKey)) return [exemptionKey];
      exempted.add(exemptionKey);
      return [];
    });
  });
  return { unmarked, exempted };
}

describe("sign-in reads in production queries", () => {
  it("requires the cloud query helper to mark sign-in reads", () => {
    const file = path.join(
      SRC_DIR,
      "hooks/environment/use-environment-cloud.ts",
    );
    const source = parseSource(file, readFileSync(file, "utf8"));
    const helper = functionDefinitions(source).get("environmentCloudQuery");
    if (helper === undefined) throw new Error("cloud query helper not found");
    expect(helper.some(containsSignInReadMeta)).toBe(true);
  });

  it("marks each query that reaches an AuthService read or explains its own recovery", () => {
    const { unmarked, exempted } = unmarkedReaders();
    expect(unmarked).toEqual([]);
    expect([...EXEMPTIONS.keys()].filter((key) => !exempted.has(key))).toEqual(
      [],
    );
  });
});
