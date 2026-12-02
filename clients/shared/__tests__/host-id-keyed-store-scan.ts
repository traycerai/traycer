import { readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "typescript";
import { collectExecSyncStdioScanFiles } from "./exec-sync-stdio-checker";

/**
 * The scan behind `host-id-keyed-stores-baseline.test.ts`: every process-memory
 * store, in the sources a host or mint answer reaches, that is keyed by a host
 * id as a plain string. An answer kept under a host id alone outlives the host
 * process that gave it, so each such store is listed with the reason it may.
 */

/** Source roots, relative to `clients/`. A directory means everything under it. */
export const SCAN_ROOTS: readonly string[] = [
  "shared",
  "gui-app/src/lib/host",
  "gui-app/src/stores/host",
  "desktop/src/electron-main",
  "desktop/src/renderer-shell",
  "traycer-cli/src/commands",
  "traycer-cli/src/auth",
  "traycer-cli/src/internal",
  "traycer-cli/src/host",
];

/** A path segment or suffix that no scanned source carries: fixtures, build output, generated files. */
const EXCLUDED_PATH =
  /[\\/](?:node_modules|__tests__|__testing__|test-support|mock|mocks|dist|dist-sea|coverage|out)[\\/]|\.d\.ts$|\.test\.tsx?$|\.generated\.ts$/;

const STORE_CONSTRUCTORS = new Set(["Map", "Set", "WeakMap", "WeakSet"]);
const STORE_TYPE_NAMES = new Set([
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "ReadonlyMap",
  "ReadonlySet",
]);

/** Names that mark a store as holding a host or mint answer (rule 3 (i)). */
const ANSWER_NAME =
  /host|refus|admit|mint|flight|verdict|credential|provision|reprobe|challeng|declin|invit|named|released|noProgress|tombstone|evidence|failure|record|session/i;

/** Value types that are a host or mint answer (rule 3 (ii)). */
const ANSWER_VALUE_TYPE =
  /\b(?:FatalErrorDetails|HostRpcError|HostTokenMintOutcome|HostTokenMintFailure|HostCredentialState|HostDoorState|CachedRefusal|HostToken|CliHostBearer)\b/;

/** A key built from a host id (rule 3 (iii)). */
const HOST_ID_ARGUMENT =
  /(?:^|\.)hostId\b|keyOf\(.*hostId|`[^`]*\$\{[^}]*hostId/;

type KeyKind = "string" | "unknown" | "instance" | "object" | "other";

export interface FoundStore {
  /** `path::identifier`, the baseline key; the path is relative to `clients/`. */
  readonly key: string;
  readonly path: string;
  readonly identifier: string;
  readonly line: number;
}

interface Candidate {
  readonly identifier: string;
  readonly line: number;
  readonly keyKind: KeyKind;
  readonly valueTypeText: string;
}

function keyKindOf(constructorName: string, keyText: string | null): KeyKind {
  if (constructorName === "WeakMap" || constructorName === "WeakSet") {
    return "object";
  }
  if (keyText === null) return "unknown";
  if (keyText === "string") return "string";
  if (/HostInstance/.test(keyText)) return "instance";
  return "other";
}

function typeArguments(
  node: ts.TypeNode | undefined,
): { readonly name: string; readonly args: readonly ts.TypeNode[] } | null {
  if (node === undefined || !ts.isTypeReferenceNode(node)) return null;
  if (!STORE_TYPE_NAMES.has(node.typeName.getText())) return null;
  return { name: node.typeName.getText(), args: node.typeArguments ?? [] };
}

function storeOfNew(
  expression: ts.Expression | undefined,
  annotation: ts.TypeNode | undefined,
): { readonly keyKind: KeyKind; readonly valueTypeText: string } | null {
  if (expression === undefined || !ts.isNewExpression(expression)) return null;
  const constructorName = expression.expression.getText();
  if (!STORE_CONSTRUCTORS.has(constructorName)) return null;
  // A store starts empty. One built from an argument is a constant table or a copy.
  if ((expression.arguments?.length ?? 0) > 0) return null;
  const written = expression.typeArguments;
  const annotated = typeArguments(annotation);
  const args = written ?? annotated?.args ?? [];
  const keyText = args.length > 0 ? args[0].getText() : null;
  return {
    keyKind: keyKindOf(constructorName, keyText),
    valueTypeText: args.length > 1 ? args[1].getText() : "",
  };
}

function nameOf(name: ts.Node): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  if (ts.isPrivateIdentifier(name)) return name.text.replace(/^#/, "");
  return null;
}

function collectCandidates(sourceFile: ts.SourceFile): Candidate[] {
  const found: Candidate[] = [];
  const lineOf = (node: ts.Node): number =>
    sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line +
    1;
  const add = (
    identifier: string | null,
    node: ts.Node,
    store: {
      readonly keyKind: KeyKind;
      readonly valueTypeText: string;
    } | null,
  ): void => {
    if (identifier === null || store === null) return;
    found.push({ identifier, line: lineOf(node), ...store });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node)) {
      add(nameOf(node.name), node, storeOfNew(node.initializer, node.type));
    } else if (ts.isPropertyDeclaration(node)) {
      add(nameOf(node.name), node, storeOfNew(node.initializer, node.type));
    } else if (ts.isPropertyAssignment(node)) {
      add(nameOf(node.name), node, storeOfNew(node.initializer, undefined));
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      const left = node.left;
      // `this.store = new Map()`; a plain local reassigned inside a function is not a store.
      if (
        ts.isPropertyAccessExpression(left) &&
        left.expression.kind === ts.SyntaxKind.ThisKeyword
      ) {
        add(left.name.text, node, storeOfNew(node.right, undefined));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

/** A numeric `let` or property: `let n = 0`, `count = 0`. */
function isNumericCounter(node: ts.Node): boolean {
  return (
    (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)) &&
    node.initializer !== undefined &&
    ts.isNumericLiteral(node.initializer)
  );
}

/** The declarations that share a scope with `node`: one block, one class, one file. */
function siblingDeclarations(node: ts.Node): ts.Node[] {
  const holder = ts.isVariableDeclaration(node)
    ? node.parent.parent.parent
    : node.parent;
  const found: ts.Node[] = [];
  ts.forEachChild(holder, (child) => {
    if (ts.isVariableStatement(child)) {
      found.push(...child.declarationList.declarations);
    } else {
      found.push(child);
    }
  });
  return found;
}

/** The name an assignment writes: `x = ...` or `this.x = ...`. */
function assignedName(node: ts.Node): string | null {
  if (
    !ts.isBinaryExpression(node) ||
    node.operatorToken.kind !== ts.SyntaxKind.EqualsToken
  ) {
    return null;
  }
  const left = node.left;
  if (ts.isIdentifier(left)) return left.text;
  return ts.isPropertyAccessExpression(left) ? left.name.text : null;
}

/** Whether one block assigns `hostIdName` and also assigns `0` to one of `counters`. */
function resetsCounterWithHostId(
  sourceFile: ts.SourceFile,
  hostIdName: string,
  counters: ReadonlySet<string>,
): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isBlock(node)) {
      const written: string[] = [];
      const zeroed: string[] = [];
      const collect = (inner: ts.Node): void => {
        const name = assignedName(inner);
        if (name !== null && ts.isBinaryExpression(inner)) {
          written.push(name);
          if (ts.isNumericLiteral(inner.right) && inner.right.text === "0") {
            zeroed.push(name);
          }
        }
        ts.forEachChild(inner, collect);
      };
      ts.forEachChild(node, collect);
      if (
        written.includes(hostIdName) &&
        zeroed.some((name) => counters.has(name))
      ) {
        found = true;
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

/**
 * The scalar pair: a `string | null` host id kept beside a numeric counter in
 * the same scope, which a block resets to zero when it assigns the host id
 * (`noProgressHostId` and its count, `countedHostId` and `authRefreshCount`).
 * The counter is the answer the host id scopes.
 */
function collectScalarPairs(sourceFile: ts.SourceFile): Candidate[] {
  const found: Candidate[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)) &&
      node.type !== undefined &&
      /^string \| null$/.test(node.type.getText().trim())
    ) {
      const identifier = nameOf(node.name);
      if (
        identifier !== null &&
        /HostId$/.test(identifier) &&
        resetsCounterWithHostId(
          sourceFile,
          identifier,
          new Set(
            siblingDeclarations(node)
              .filter(isNumericCounter)
              .flatMap((counter) => {
                const counterName =
                  ts.isVariableDeclaration(counter) ||
                  ts.isPropertyDeclaration(counter)
                    ? nameOf(counter.name)
                    : null;
                return counterName === null ? [] : [counterName];
              }),
          ),
        )
      ) {
        found.push({
          identifier,
          line:
            sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
              .line + 1,
          keyKind: "string",
          valueTypeText: "",
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

/** One file bound on its own, so TypeScript answers which declaration a name means. */
function bindSingleFile(source: ts.SourceFile): ts.TypeChecker {
  const host: ts.CompilerHost = {
    getSourceFile: (name) => (name === source.fileName ? source : undefined),
    writeFile: () => undefined,
    getDefaultLibFileName: () => "lib.d.ts",
    useCaseSensitiveFileNames: () => true,
    getCanonicalFileName: (name) => name,
    getCurrentDirectory: () => "",
    getNewLine: () => "\n",
    fileExists: (name) => name === source.fileName,
    readFile: () => undefined,
  };
  return ts
    .createProgram([source.fileName], { noLib: true, noResolve: true }, host)
    .getTypeChecker();
}

interface KeyIndex {
  readonly checker: ts.TypeChecker;
  /** Each `.set(` and `.add(` with an argument, by the name of the store it is called on. */
  readonly writes: ReadonlyMap<string, readonly ts.CallExpression[]>;
  /** Each assignment to a name, `=` or compound, by that name. */
  readonly assignments: ReadonlyMap<string, readonly ts.BinaryExpression[]>;
  /** Each call by the name it calls, `name(` or `x.name(`. */
  readonly calls: ReadonlyMap<string, readonly ts.CallExpression[]>;
}

function append<T>(map: Map<string, T[]>, name: string, value: T): void {
  const list = map.get(name);
  if (list === undefined) map.set(name, [value]);
  else list.push(value);
}

function indexKeys(sourceFile: ts.SourceFile): KeyIndex {
  const writes = new Map<string, ts.CallExpression[]>();
  const assignments = new Map<string, ts.BinaryExpression[]>();
  const calls = new Map<string, ts.CallExpression[]>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isBinaryExpression(node) &&
      ts.isIdentifier(node.left) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    ) {
      append(assignments, node.left.text, node);
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const called = nameOf(
        ts.isPropertyAccessExpression(callee) ? callee.name : callee,
      );
      if (called !== null) append(calls, called, node);
      if (
        ts.isPropertyAccessExpression(callee) &&
        (called === "set" || called === "add") &&
        node.arguments.length > 0
      ) {
        const store = nameOf(
          ts.isPropertyAccessExpression(callee.expression)
            ? callee.expression.name
            : callee.expression,
        );
        if (store !== null) append(writes, store, node);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { checker: bindSingleFile(sourceFile), writes, assignments, calls };
}

/** The argument each call in this file passes for `parameter`; a caller in another file is not seen. */
function argumentsFor(
  parameter: ts.ParameterDeclaration,
  index: KeyIndex,
): ts.Expression[] {
  const fn = parameter.parent;
  const holder = fn.parent;
  const name =
    fn.name ??
    (ts.isVariableDeclaration(holder) ||
    ts.isPropertyDeclaration(holder) ||
    ts.isPropertyAssignment(holder)
      ? holder.name
      : undefined);
  const called = name === undefined ? null : nameOf(name);
  if (name === undefined || called === null) return [];
  const target = index.checker.getSymbolAtLocation(name);
  const position = fn.parameters.indexOf(parameter);
  return (index.calls.get(called) ?? []).flatMap((call) => {
    const callee = ts.isPropertyAccessExpression(call.expression)
      ? call.expression.name
      : call.expression;
    return target !== undefined &&
      index.checker.getSymbolAtLocation(callee) === target &&
      call.arguments.length > position
      ? [call.arguments[position]]
      : [];
  });
}

/** The names a composite key reads, leaving out callees, property names, types and nested functions. */
function readsIn(expression: ts.Expression): ts.Identifier[] {
  const reads: ts.Identifier[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node) || ts.isFunctionLike(node)) return;
    if (
      ts.isIdentifier(node) &&
      !(
        (ts.isPropertyAccessExpression(node.parent) ||
          ts.isPropertyAssignment(node.parent)) &&
        node.parent.name === node
      ) &&
      !(ts.isCallExpression(node.parent) && node.parent.expression === node)
    ) {
      reads.push(node);
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(expression, visit);
  return reads;
}

interface WrittenKey {
  /** Every text the key reads, followed through its variables and parameters. */
  readonly reached: string[];
  /** Each value the key can be; a name the file gives no value is its own. */
  readonly values: string[];
}

/**
 * Follows a key (`whole`) or a name it reads to each value its variable is
 * declared, destructured or assigned with, and to each argument a call in
 * this file passes its parameter.
 */
function follow(
  expression: ts.Expression,
  index: KeyIndex,
  seen: Set<ts.Symbol>,
  key: WrittenKey,
  whole: boolean,
): void {
  const read = withoutWrappers(expression);
  // An object is its own identity, whatever its fields read.
  if (
    ts.isObjectLiteralExpression(read) ||
    ts.isArrayLiteralExpression(read) ||
    ts.isNewExpression(read) ||
    ts.isFunctionLike(read)
  ) {
    if (whole) key.values.push(read.getText());
    return;
  }
  key.reached.push(read.getText());
  if (!ts.isIdentifier(read)) {
    if (whole) key.values.push(read.getText());
    for (const name of readsIn(read)) follow(name, index, seen, key, false);
    return;
  }
  const valuesBefore = key.values.length;
  const symbol = index.checker.getSymbolAtLocation(read);
  const declaration = symbol?.valueDeclaration;
  if (symbol !== undefined && declaration !== undefined && !seen.has(symbol)) {
    seen.add(symbol);
    const sources: ts.Expression[] = [];
    if (
      ts.isVariableDeclaration(declaration) &&
      declaration.initializer !== undefined
    ) {
      sources.push(declaration.initializer);
    }
    if (
      ts.isBindingElement(declaration) &&
      ts.isObjectBindingPattern(declaration.parent)
    ) {
      key.reached.push(
        (declaration.propertyName ?? declaration.name).getText(),
      );
    }
    if (ts.isParameter(declaration)) {
      sources.push(...argumentsFor(declaration, index));
    }
    for (const assignment of index.assignments.get(read.text) ?? []) {
      if (index.checker.getSymbolAtLocation(assignment.left) === symbol) {
        sources.push(assignment.right);
      }
    }
    for (const source of sources) follow(source, index, seen, key, whole);
  }
  if (whole && key.values.length === valuesBefore) key.values.push(read.text);
}

function keysWrittenTo(index: KeyIndex, identifier: string): WrittenKey[] {
  return (index.writes.get(identifier) ?? []).map((write) => {
    const key: WrittenKey = { reached: [], values: [] };
    follow(write.arguments[0], index, new Set(), key, true);
    return key;
  });
}

/**
 * A string key built by the owner helper names the process instance, so the
 * store forgets an earlier process (rule 4). Every write must use it.
 */
function keyedByOwner(keys: readonly WrittenKey[]): boolean {
  return (
    keys.length > 0 &&
    keys.every(({ values }) =>
      values.every((value) => /^ownerKey\(/.test(value)),
    )
  );
}

export function findHostIdKeyedStores(
  path: string,
  sourceText: string,
): FoundStore[] {
  const sourceFile = ts.createSourceFile(
    path,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  let index: KeyIndex | null = null;
  const stores = new Map<string, FoundStore>();
  const keep = (candidate: Candidate): void => {
    const key = `${path}::${candidate.identifier}`;
    if (!stores.has(key)) {
      stores.set(key, {
        key,
        path,
        identifier: candidate.identifier,
        line: candidate.line,
      });
    }
  };
  for (const candidate of collectCandidates(sourceFile)) {
    if (candidate.keyKind !== "string" && candidate.keyKind !== "unknown") {
      continue;
    }
    index ??= indexKeys(sourceFile);
    const keys = keysWrittenTo(index, candidate.identifier);
    if (keyedByOwner(keys)) continue;
    if (
      ANSWER_NAME.test(candidate.identifier) ||
      ANSWER_VALUE_TYPE.test(candidate.valueTypeText) ||
      keys.some(({ reached }) =>
        reached.some((text) => HOST_ID_ARGUMENT.test(text)),
      )
    ) {
      keep(candidate);
    }
  }
  for (const candidate of collectScalarPairs(sourceFile)) keep(candidate);
  return [...stores.values()];
}

/**
 * Every production source of every client and the protocol, with no scan root:
 * a constructor called anywhere a person's app runs counts, wherever it sits.
 * The excluded-path rule reads the path under `clientsRoot`, so a checkout
 * that sits under a directory named `out` or `mock` is still read.
 */
export function unexcludedClientSources(clientsRoot: string): string[] {
  return collectExecSyncStdioScanFiles(join(clientsRoot, ".."))
    .filter(
      (file) =>
        /\.tsx?$/.test(file) &&
        !EXCLUDED_PATH.test(sep + relative(clientsRoot, file)),
    )
    .sort();
}

function scannedSources(clientsRoot: string): string[] {
  const roots = SCAN_ROOTS.map((root) => join(clientsRoot, root) + sep);
  return unexcludedClientSources(clientsRoot).filter((file) =>
    roots.some((root) => file.startsWith(root)),
  );
}

export interface DormantCaller {
  /** The dormant constructor the call reaches, never the alias it went through. */
  readonly name: string;
  readonly line: number;
}

function withoutWrappers(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

/**
 * Each call or `new` whose callee is one of `names`, or a local binding of one:
 * an import specifier (a renamed one too), a `const x = name` chain, or a
 * member of a namespace import. A declaration, a comment and a binding that is
 * never called are not callers. Bindings match by name, not by module, so a
 * same-named constructor from another module is reported too.
 */
export function dormantCallers(
  path: string,
  sourceText: string,
  names: Iterable<string>,
): DormantCaller[] {
  const dormant = new Set(names);
  // Every binding starts from a written name, so a file that never writes one has no caller.
  if (![...dormant].some((name) => sourceText.includes(name))) return [];
  const sourceFile = ts.createSourceFile(
    path,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const bindings = new Map<string, string>([...dormant].map((n) => [n, n]));
  const namespaces = new Set<string>();
  const resolve = (expression: ts.Expression): string | undefined => {
    const target = withoutWrappers(expression);
    if (ts.isIdentifier(target)) return bindings.get(target.text);
    if (
      ts.isPropertyAccessExpression(target) &&
      ts.isIdentifier(target.expression) &&
      namespaces.has(target.expression.text) &&
      dormant.has(target.name.text)
    ) {
      return target.name.text;
    }
    return undefined;
  };
  const visitAll = (visit: (node: ts.Node) => void): void => {
    const walk = (node: ts.Node): void => {
      visit(node);
      ts.forEachChild(node, walk);
    };
    walk(sourceFile);
  };
  visitAll((node) => {
    if (ts.isNamespaceImport(node)) namespaces.add(node.name.text);
  });
  // An alias may be declared before the binding it copies: repeat until none is new.
  let grew = true;
  while (grew) {
    grew = false;
    visitAll((node) => {
      let local: string | undefined;
      let original: string | undefined;
      if (ts.isImportSpecifier(node)) {
        local = node.name.text;
        original = bindings.get((node.propertyName ?? node.name).text);
      } else if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer !== undefined
      ) {
        local = node.name.text;
        original = resolve(node.initializer);
      }
      if (
        local !== undefined &&
        original !== undefined &&
        !bindings.has(local)
      ) {
        bindings.set(local, original);
        grew = true;
      }
    });
  }
  const callers: DormantCaller[] = [];
  visitAll((node) => {
    if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return;
    const name = resolve(node.expression);
    if (name === undefined) return;
    callers.push({
      name,
      line:
        sourceFile.getLineAndCharacterOfPosition(
          node.expression.getStart(sourceFile),
        ).line + 1,
    });
  });
  return callers;
}

export function scanHostIdKeyedStores(clientsRoot: string): FoundStore[] {
  const found: FoundStore[] = [];
  for (const file of scannedSources(clientsRoot)) {
    found.push(
      ...findHostIdKeyedStores(
        relative(clientsRoot, file),
        readFileSync(file, "utf8"),
      ),
    );
  }
  return found;
}
