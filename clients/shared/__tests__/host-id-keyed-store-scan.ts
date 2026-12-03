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
  /(?:^|\.)hostIds?\b|keyOf\(.*hostId|`[^`]*\$\{[^}]*hostId/;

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
}

interface NewStore {
  readonly keyKind: KeyKind;
  readonly valueTypeText: string;
  /** Built with entries written in place. */
  readonly seeded: boolean;
  /** The keys of the entries written in place. */
  readonly entries: readonly ts.Expression[];
  /** The values of a Map's entries written in place. */
  readonly values: readonly ts.Expression[];
}

type StoreCandidate = Candidate &
  NewStore & {
    /** The store's name where it is declared or set on `this`. */
    readonly name: ts.Node;
  };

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
): NewStore | null {
  if (expression === undefined || !ts.isNewExpression(expression)) return null;
  const constructorName = expression.expression.getText();
  if (!STORE_CONSTRUCTORS.has(constructorName)) return null;
  // A store starts empty or with entries written in place. One built from
  // any other argument is a copy: a call's own collection, or the next
  // version of a store whose own declaration is read.
  const [initial] = expression.arguments ?? [];
  if (initial !== undefined && !ts.isArrayLiteralExpression(initial)) {
    return null;
  }
  const isSet = constructorName.endsWith("Set");
  // Each entry as [key, value]; a Set's item is its key.
  const pairs = (initial?.elements ?? []).map((element) =>
    isSet
      ? [element]
      : ts.isArrayLiteralExpression(element)
        ? [...element.elements]
        : [],
  );
  const written = expression.typeArguments;
  const annotated = typeArguments(annotation);
  const args = written ?? annotated?.args ?? [];
  const keyText = args.length > 0 ? args[0].getText() : null;
  return {
    keyKind: keyKindOf(constructorName, keyText),
    valueTypeText: args.length > 1 ? args[1].getText() : "",
    seeded: initial !== undefined,
    entries: pairs.flatMap((pair) => pair.slice(0, 1)),
    values: pairs.flatMap((pair) => pair.slice(1, 2)),
  };
}

function nameOf(name: ts.Node): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  if (ts.isPrivateIdentifier(name)) return name.text.replace(/^#/, "");
  return null;
}

function collectCandidates(sourceFile: ts.SourceFile): StoreCandidate[] {
  const found: StoreCandidate[] = [];
  const lineOf = (node: ts.Node): number =>
    sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line +
    1;
  const add = (name: ts.Node, node: ts.Node, store: NewStore | null): void => {
    const identifier = nameOf(name);
    if (identifier === null || store === null) return;
    found.push({ identifier, name, line: lineOf(node), ...store });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node)) {
      add(node.name, node, storeOfNew(node.initializer, node.type));
    } else if (ts.isPropertyDeclaration(node)) {
      add(node.name, node, storeOfNew(node.initializer, node.type));
    } else if (ts.isPropertyAssignment(node)) {
      add(node.name, node, storeOfNew(node.initializer, undefined));
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      const left = node.left;
      // `this.store = new Map()`; a plain local reassigned inside a function is not a store.
      const field = ts.isPropertyAccessExpression(left)
        ? nameReadBy(left)
        : null;
      if (field !== null) {
        add(field, node, storeOfNew(node.right, undefined));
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
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

/**
 * The import aliases of the scanned packages, as their tsconfig `paths` map
 * them, relative to `clients/`. The baseline test holds this to each
 * package's tsconfig, so a renamed alias cannot silently cut its callers off.
 */
export const SCAN_IMPORT_PATHS: Readonly<Record<string, readonly string[]>> = {
  "@traycer-clients/shared/*": ["shared/*"],
  "@traycer-clients/desktop/*": ["desktop/src/*"],
  "@traycer-clients/gui-app": ["gui-app/index", "gui-app/index.ts"],
  "@traycer-clients/gui-app/*": ["gui-app/*"],
  "@traycer-clients/mobile/*": ["mobile/src/*"],
  "@traycer/cli/*": ["traycer-cli/src/*"],
  "@/*": ["gui-app/src/*"],
};

/** One program over the files read, so TypeScript answers which declaration a name means across them. */
function bindProgram(
  files: ReadonlyMap<string, ts.SourceFile>,
): ts.TypeChecker {
  const host: ts.CompilerHost = {
    getSourceFile: (name) => files.get(name),
    writeFile: () => undefined,
    getDefaultLibFileName: () => "/lib.d.ts",
    useCaseSensitiveFileNames: () => true,
    getCanonicalFileName: (name) => name,
    getCurrentDirectory: () => "/",
    getNewLine: () => "\n",
    fileExists: (name) => files.has(name),
    readFile: () => undefined,
  };
  return ts
    .createProgram(
      [...files.keys()],
      {
        noLib: true,
        noEmit: true,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        baseUrl: "/",
        paths: Object.fromEntries(
          Object.entries(SCAN_IMPORT_PATHS).map(([alias, targets]) => [
            alias,
            [...targets],
          ]),
        ),
      },
      host,
    )
    .getTypeChecker();
}

/** The name a key reads: a variable or parameter, or the field of `this.field`. */
function nameReadBy(node: ts.Node): ts.MemberName | null {
  if (ts.isIdentifier(node)) return node;
  return ts.isPropertyAccessExpression(node) &&
    node.expression.kind === ts.SyntaxKind.ThisKeyword
    ? node.name
    : null;
}

interface Write {
  /** The store's name at the write, after any alias of it. */
  readonly store: ts.MemberName;
  readonly key: ts.Expression;
  /** The value a Map's `.set(` writes; undefined for a Set's `.add(`. */
  readonly value: ts.Expression | undefined;
}

interface KeyIndex {
  readonly checker: ts.TypeChecker;
  /** Each `.set(` and `.add(`, by the name of the store it writes. */
  readonly writes: ReadonlyMap<string, readonly Write[]>;
  /** Each value assigned to a name or a `this` field, `=` or compound, by that name. */
  readonly assignments: ReadonlyMap<
    string,
    readonly { readonly name: ts.MemberName; readonly value: ts.Expression }[]
  >;
  /** Every name in the program, declarations and references, by its text. */
  readonly names: ReadonlyMap<string, readonly ts.MemberName[]>;
  /** `referencesTo`'s answer per declaration, computed once. */
  readonly references: Map<ts.Declaration, readonly ts.MemberName[]>;
}

function append<T>(map: Map<string, T[]>, name: string, value: T): void {
  const list = map.get(name);
  if (list === undefined) map.set(name, [value]);
  else list.push(value);
}

/** The declaration a name means: through an import, `{ name }` and `export { name }`. */
function declarationAt(
  name: ts.Node,
  checker: ts.TypeChecker,
): ts.Declaration | undefined {
  const parent = name.parent;
  const symbol =
    ts.isShorthandPropertyAssignment(parent) && parent.name === name
      ? checker.getShorthandAssignmentValueSymbol(parent)
      : ts.isExportSpecifier(parent)
        ? checker.getExportSpecifierLocalTargetSymbol(parent)
        : checker.getSymbolAtLocation(name);
  const target =
    symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0
      ? checker.getAliasedSymbol(symbol)
      : symbol;
  return target?.valueDeclaration ?? target?.declarations?.[0];
}

/**
 * The store a write's receiver names: the receiver itself, or the store a
 * local alias of it was declared or destructured from.
 */
function storeWrittenBy(
  receiver: ts.Expression,
  checker: ts.TypeChecker,
  seen: Set<ts.Node>,
): ts.MemberName | null {
  const read = withoutWrappers(receiver);
  if (ts.isPropertyAccessExpression(read)) return read.name;
  if (!ts.isIdentifier(read)) return null;
  const declaration = declarationAt(read, checker);
  if (declaration === undefined || seen.has(declaration)) return read;
  seen.add(declaration);
  if (
    ts.isVariableDeclaration(declaration) &&
    declaration.initializer !== undefined
  ) {
    return storeWrittenBy(declaration.initializer, checker, seen) ?? read;
  }
  if (
    ts.isBindingElement(declaration) &&
    ts.isObjectBindingPattern(declaration.parent)
  ) {
    const property = declaration.propertyName ?? declaration.name;
    if (ts.isIdentifier(property)) return property;
  }
  return read;
}

function indexKeys(files: readonly ts.SourceFile[]): KeyIndex {
  const checker = bindProgram(
    new Map(files.map((file) => [file.fileName, file])),
  );
  const writes = new Map<string, Write[]>();
  const assignments = new Map<
    string,
    { readonly name: ts.MemberName; readonly value: ts.Expression }[]
  >();
  const names = new Map<string, ts.MemberName[]>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
      append(names, node.text, node);
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    ) {
      const name = nameReadBy(node.left);
      if (name !== null) {
        append(assignments, name.text, { name, value: node.right });
      }
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      (node.expression.name.text === "set" ||
        node.expression.name.text === "add") &&
      node.arguments.length > 0
    ) {
      const store = storeWrittenBy(
        node.expression.expression,
        checker,
        new Set(),
      );
      const storeName = store === null ? null : nameOf(store);
      if (store !== null && storeName !== null) {
        append(writes, storeName, {
          store,
          key: node.arguments[0],
          value: node.arguments[1],
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  for (const file of files) visit(file);
  return { checker, writes, assignments, names, references: new Map() };
}

/** The names in the program that mean the same declaration as `name`, but for its own. */
function referencesTo(
  name: ts.MemberName,
  index: KeyIndex,
): readonly ts.MemberName[] {
  const declaration = declarationAt(name, index.checker);
  if (declaration === undefined) return [];
  const known = index.references.get(declaration);
  if (known !== undefined) return known;
  const found = (index.names.get(name.text) ?? []).filter(
    (other) =>
      other !== name && declarationAt(other, index.checker) === declaration,
  );
  index.references.set(declaration, found);
  return found;
}

/** The call or `new` that `reference` is the callee of, or null for any other use. */
function callOf(
  reference: ts.MemberName,
): ts.CallExpression | ts.NewExpression | null {
  const callee =
    ts.isPropertyAccessExpression(reference.parent) &&
    reference.parent.name === reference
      ? reference.parent
      : reference;
  const call = callee.parent;
  return (ts.isCallExpression(call) || ts.isNewExpression(call)) &&
    call.expression === callee
    ? call
    : null;
}

/** The declaration a function is called by: its class for a constructor, else itself or the binding that holds it. */
function callableOf(fn: ts.SignatureDeclaration): ts.NamedDeclaration {
  if (ts.isConstructorDeclaration(fn)) return fn.parent;
  if (fn.name !== undefined) return fn;
  const holder = fn.parent;
  return ts.isVariableDeclaration(holder) ||
    ts.isPropertyDeclaration(holder) ||
    ts.isPropertyAssignment(holder)
    ? holder
    : fn;
}

function flagsOf(declaration: ts.Declaration): ts.ModifierFlags {
  return ts.getCombinedModifierFlags(declaration);
}

/**
 * The writes to a store: by its name in `file`, where it is declared, and in
 * another file only when the receiver means the same declaration.
 */
function writesTo(
  identifier: string,
  declared: ts.Declaration | undefined,
  file: ts.SourceFile,
  index: KeyIndex,
): readonly Write[] {
  return (index.writes.get(identifier) ?? []).filter(
    (write) =>
      write.store.getSourceFile() === file ||
      (declared !== undefined &&
        declarationAt(write.store, index.checker) === declared),
  );
}

interface HeldCollection {
  readonly kind: "map" | "set";
  readonly keys: readonly ts.Expression[];
  readonly values: readonly ts.Expression[];
  /**
   * The construction whose entries `keys` and `values` already count, else
   * the declaration the collection is: its items may lead back to it.
   */
  readonly at: ts.Node;
}

/**
 * A step into a value: `"item"` is each item a collection yields, and a
 * number the element at that position of an array or a tuple.
 */
type Step = "item" | number;

/**
 * A path deeper than this reads only the names it reaches: loops that feed
 * collections from each other would deepen it without end.
 */
const MAX_PATH = 4;

/**
 * The keys and values a Map or Set receiver holds, through any local alias
 * of it: the entries it is built with and every write to it, by its declared
 * type or the constructor it is built with; null for an array or anything
 * else.
 */
function collectionOf(
  receiver: ts.Expression,
  index: KeyIndex,
): HeldCollection | null {
  const read = withoutWrappers(receiver);
  const store = ts.isNewExpression(read)
    ? null
    : storeWrittenBy(read, index.checker, new Set());
  const declared =
    store === null ? undefined : declarationAt(store, index.checker);
  const holder =
    declared !== undefined &&
    (ts.isVariableDeclaration(declared) ||
      ts.isPropertyDeclaration(declared) ||
      ts.isParameter(declared) ||
      ts.isPropertySignature(declared))
      ? declared
      : undefined;
  const built = ts.isNewExpression(read)
    ? read
    : holder !== undefined &&
        !ts.isPropertySignature(holder) &&
        holder.initializer !== undefined
      ? withoutWrappers(holder.initializer)
      : undefined;
  const construction =
    built !== undefined && ts.isNewExpression(built) ? built : undefined;
  const constructorName = construction?.expression.getText() ?? "";
  const typeName =
    typeArguments(holder?.type)?.name ??
    (STORE_CONSTRUCTORS.has(constructorName) ? constructorName : null);
  if (typeName === null || typeName.startsWith("Weak")) return null;
  const seeded = storeOfNew(built, holder?.type);
  const identifier = store === null ? null : nameOf(store);
  const writes =
    holder === undefined || identifier === null
      ? []
      : writesTo(identifier, holder, holder.getSourceFile(), index);
  return {
    kind: typeName.endsWith("Set") ? "set" : "map",
    keys: [...(seeded?.entries ?? []), ...writes.map(({ key }) => key)],
    values: [
      ...(seeded?.values ?? []),
      ...writes.flatMap(({ value }) => (value === undefined ? [] : [value])),
    ],
    at: construction ?? holder ?? read,
  };
}

/**
 * The elements of an array literal that `step` may take: every one for each
 * item, else the one at the position; past a spread, any spread at or before
 * the position and any element from the first spread up to it, since a
 * spread hides how many items come before what follows it.
 */
function elementsAt(
  literal: ts.ArrayLiteralExpression,
  step: Step,
): readonly ts.Expression[] {
  if (step === "item") return literal.elements;
  const upTo = literal.elements.slice(0, step + 1);
  const firstSpread = upTo.findIndex(ts.isSpreadElement);
  return firstSpread === -1 ? upTo.slice(step) : upTo.slice(firstSpread);
}

/**
 * What a Map or a Set holds at the start of `path`, as written to it: a
 * Set's items, and the keys (position 0) or values (1) of a Map's
 * [key, value] items, with the steps left after them; null for a whole Map
 * item or anything else the scan does not hold.
 */
function heldAt(
  held: HeldCollection,
  path: readonly Step[],
): {
  readonly items: readonly ts.Expression[];
  readonly rest: readonly Step[];
} | null {
  const [step, position, ...after] = path;
  if (step !== "item") return null;
  if (held.kind === "set") return { items: held.keys, rest: path.slice(1) };
  if (position === 0) return { items: held.keys, rest: after };
  if (position === 1) return { items: held.values, rest: after };
  return null;
}

/** The parameter position that receives each item, for an array method that takes a callback. */
const CALLBACK_ITEM: ReadonlyMap<string, number> = new Map([
  ["forEach", 0],
  ["map", 0],
  ["flatMap", 0],
  ["filter", 0],
  ["some", 0],
  ["every", 0],
  ["find", 0],
  ["findIndex", 0],
  ["findLast", 0],
  ["findLastIndex", 0],
  ["reduce", 1],
  ["reduceRight", 1],
]);

const ITERATOR_METHODS = new Set(["keys", "values", "entries"]);
const OBJECT_ITERATORS = new Set([
  "Object.entries",
  "Object.keys",
  "Object.values",
]);

/**
 * The path into `x` to the items `x.keys()`, `.values()` or `.entries()`
 * yields, then `rest`: a Map's keys, values and [key, value] items; a Set's
 * items, items and [item, item] pairs; an array's indexes, items and
 * [index, item] pairs. Null when that reaches no item of `x`.
 */
function iteratedPath(
  method: string,
  kind: "map" | "set" | "array",
  rest: readonly Step[],
): readonly Step[] | null {
  const [position, ...after] = rest;
  if (method === "entries") {
    if (kind === "map") return ["item", ...rest];
    if (kind === "set" && (position === 0 || position === 1)) {
      return ["item", ...after];
    }
    return kind === "array" && position === 1 ? ["item", ...after] : null;
  }
  if (kind === "map") return ["item", method === "keys" ? 0 : 1, ...rest];
  return kind === "set" || method === "values" ? ["item", ...rest] : null;
}

/**
 * The collection a callback's parameter takes its items from, and the path
 * into it: a Map's forEach passes (value, key), a Set's (item, item), and an
 * array method its item; null for any other parameter.
 */
function callbackItem(
  parameter: ts.ParameterDeclaration,
  index: KeyIndex,
): { readonly receiver: ts.Expression; readonly path: readonly Step[] } | null {
  const fn = parameter.parent;
  const position = fn.parameters.indexOf(parameter);
  const call = fn.parent;
  if (
    !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) ||
    !ts.isCallExpression(call) ||
    call.arguments[0] !== fn ||
    !ts.isPropertyAccessExpression(call.expression)
  ) {
    return null;
  }
  const method = call.expression.name.text;
  const receiver = call.expression.expression;
  if (method === "forEach" && position <= 1) {
    const held = collectionOf(receiver, index);
    if (held !== null) {
      return {
        receiver,
        path: held.kind === "map" ? ["item", 1 - position] : ["item"],
      };
    }
  }
  return CALLBACK_ITEM.get(method) === position
    ? { receiver, path: ["item"] }
    : null;
}

/**
 * A parameter's values: the argument each call or `new` in the program
 * passes; and `open` when a caller the scan does not show can pass another,
 * because the function is exported, a class member that is not private (an
 * object literal's method counts as one, since its object can be handed
 * anywhere), or used other than by being called.
 */
function argumentsFor(
  parameter: ts.ParameterDeclaration,
  index: KeyIndex,
): { readonly values: ts.Expression[]; readonly open: boolean } {
  const fn = parameter.parent;
  const position = fn.parameters.indexOf(parameter);
  const callable = callableOf(fn);
  const name = callable.name;
  if (
    name === undefined ||
    !(ts.isIdentifier(name) || ts.isPrivateIdentifier(name))
  ) {
    return { values: [], open: true };
  }
  const values: ts.Expression[] = [];
  let open =
    (flagsOf(callable) & ts.ModifierFlags.Export) !== 0 ||
    (ts.isClassElement(callable) &&
      !ts.isPrivateIdentifier(name) &&
      (flagsOf(callable) & ts.ModifierFlags.Private) === 0);
  for (const reference of referencesTo(name, index)) {
    const caller = callOf(reference);
    const argument = caller?.arguments?.[position];
    if (caller === null) open = true;
    else if (argument !== undefined) values.push(argument);
  }
  return { values, open };
}

/**
 * The variable or parameter that holds a declared name, and the positions
 * from its value down to the name when it is destructured from arrays; null
 * when an object pattern is on the way, or for any other declaration.
 */
function valueRoot(declaration: ts.Declaration): {
  readonly root: ts.VariableDeclaration | ts.ParameterDeclaration;
  readonly path: readonly Step[];
} | null {
  const path: Step[] = [];
  let node: ts.Node = declaration;
  while (ts.isBindingElement(node)) {
    if (!ts.isArrayBindingPattern(node.parent)) return null;
    path.unshift(node.parent.elements.indexOf(node));
    node = node.parent.parent;
  }
  return ts.isVariableDeclaration(node) || ts.isParameter(node)
    ? { root: node, path }
    : null;
}

/** An expression a name is followed to, and the path into its value. */
interface Source {
  readonly expression: ts.Expression;
  readonly path: readonly Step[];
}

/**
 * Where a variable or a parameter takes its value, with `path` into it: its
 * initializer; for a for-of variable, the items of what it iterates; for a
 * for-in key, the object; for a callback's item, the collection; for any
 * other parameter, each argument passed, `open` when a caller the scan does
 * not show can pass another.
 */
function valueSources(
  root: ts.VariableDeclaration | ts.ParameterDeclaration,
  path: readonly Step[],
  index: KeyIndex,
): { readonly sources: readonly Source[]; readonly open: boolean } {
  if (ts.isParameter(root)) {
    const item = callbackItem(root, index);
    if (item !== null) {
      return {
        sources: [{ expression: item.receiver, path: [...item.path, ...path] }],
        open: false,
      };
    }
    const passed = argumentsFor(root, index);
    return {
      sources: passed.values.map((expression) => ({ expression, path })),
      open: passed.open,
    };
  }
  const loop = root.parent.parent;
  const expression =
    root.initializer ??
    (ts.isForOfStatement(loop) || ts.isForInStatement(loop)
      ? loop.expression
      : undefined);
  if (expression === undefined) return { sources: [], open: false };
  return {
    sources: [
      {
        expression,
        path:
          root.initializer === undefined && ts.isForOfStatement(loop)
            ? ["item", ...path]
            : path,
      },
    ],
    open: false,
  };
}

/** The names a composite key reads, leaving out callees, property names, types and nested functions. */
function readsIn(expression: ts.Expression): ts.Expression[] {
  const reads: ts.Expression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node) || ts.isFunctionLike(node)) return;
    if (ts.isPropertyAccessExpression(node) && nameReadBy(node) !== null) {
      reads.push(node);
      return;
    }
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
  /** Each value the key can be; a name the scan gives no value is its own. */
  readonly values: string[];
}

/**
 * Whether `node`'s sources, or its items when it is a collection, are
 * followed with `path` for the first time for this key; marks them.
 */
function firstVisit(
  seen: Map<ts.Node, Set<string>>,
  node: ts.Node,
  what: "sources" | "items",
  path: readonly Step[],
): boolean {
  const paths = seen.get(node) ?? new Set<string>();
  const at = `${what}:${path.join(".")}`;
  if (paths.has(at)) return false;
  paths.add(at);
  seen.set(node, paths);
  return true;
}

/**
 * Follows a key (`whole`) or a name it reads, with `path` into its value, to
 * each value its variable or field is declared, destructured or assigned
 * with, to the items a loop variable or a callback's item takes from its
 * collection, and to each argument a call or `new` in the program passes its
 * parameter. Into an array literal a path takes the element at a position
 * and each item of its spreads; into `Array.from(x)` or a keys(), values() or
 * entries() chain, `x`'s items; into a Map or a Set, the items written to it
 * ({@link heldAt}) beside the collection's own sources. What a path cannot
 * enter is read for the names it reads.
 *
 * A key the scan finds no value for is its own, and one that a caller the
 * scan does not show can pass (a parameter another file can pass, a field
 * another file can write) keeps its own beside the rest, so no position or
 * value the scan cannot see passes as an owner key.
 */
function follow(
  expression: ts.Expression,
  path: readonly Step[],
  index: KeyIndex,
  seen: Map<ts.Node, Set<string>>,
  key: WrittenKey,
  whole: boolean,
): void {
  const read = withoutWrappers(expression);
  const before = key.values.length;
  const open = enter(read, path, index, seen, key, whole);
  if (whole && (open || key.values.length === before)) {
    key.values.push(read.getText());
  }
}

/** {@link follow}'s step for one expression; true when a caller the scan does not show can give it another value. */
function enter(
  read: ts.Expression,
  path: readonly Step[],
  index: KeyIndex,
  seen: Map<ts.Node, Set<string>>,
  key: WrittenKey,
  whole: boolean,
): boolean {
  if (path.length > MAX_PATH) {
    follow(read, [], index, seen, key, false);
    return false;
  }
  const [step, ...rest] = path;
  if (step !== undefined && ts.isArrayLiteralExpression(read)) {
    for (const element of elementsAt(read, step)) {
      if (ts.isSpreadElement(element)) {
        follow(element.expression, ["item", ...rest], index, seen, key, whole);
      } else if (!ts.isOmittedExpression(element)) {
        follow(element, rest, index, seen, key, whole);
      }
    }
    return false;
  }
  // An element at a position of a copy or an iterator is one of its items.
  if (
    step !== undefined &&
    ts.isCallExpression(read) &&
    ts.isPropertyAccessExpression(read.expression)
  ) {
    const callee = read.expression.getText();
    const method = read.expression.name.text;
    const target = read.expression.expression;
    const [source] = read.arguments;
    if (callee === "Array.from" && read.arguments.length === 1) {
      follow(source, ["item", ...rest], index, seen, key, whole);
      return false;
    }
    if (ITERATOR_METHODS.has(method) && read.arguments.length === 0) {
      const into = iteratedPath(
        method,
        collectionOf(target, index)?.kind ?? "array",
        rest,
      );
      follow(target, into ?? [], index, seen, key, whole && into !== null);
      return false;
    }
    if (OBJECT_ITERATORS.has(callee) && source !== undefined) {
      follow(source, [], index, seen, key, false);
      return false;
    }
  }
  if (
    ts.isElementAccessExpression(read) &&
    ts.isNumericLiteral(read.argumentExpression)
  ) {
    key.reached.push(read.getText());
    follow(
      read.expression,
      [Number(read.argumentExpression.text), ...path],
      index,
      seen,
      key,
      whole,
    );
    return false;
  }
  const held = step === undefined ? null : collectionOf(read, index);
  if (held !== null) {
    const picked = heldAt(held, path);
    if (picked !== null && firstVisit(seen, held.at, "items", path)) {
      for (const item of picked.items) {
        follow(item, picked.rest, index, seen, key, whole);
      }
    }
  }
  // An object is its own identity, whatever its fields read.
  if (
    ts.isObjectLiteralExpression(read) ||
    ts.isArrayLiteralExpression(read) ||
    ts.isNewExpression(read) ||
    ts.isFunctionLike(read)
  ) {
    return false;
  }
  key.reached.push(read.getText());
  const name = nameReadBy(read);
  if (name === null) {
    for (const inner of readsIn(read)) {
      follow(inner, [], index, seen, key, false);
    }
    return false;
  }
  const declaration = declarationAt(name, index.checker);
  if (
    declaration === undefined ||
    !firstVisit(seen, declaration, "sources", path)
  ) {
    return false;
  }
  let open = false;
  const sources: Source[] = [];
  const root = valueRoot(declaration);
  if (root !== null) {
    const found = valueSources(root.root, [...root.path, ...path], index);
    sources.push(...found.sources);
    open = found.open;
  }
  if (ts.isPropertyDeclaration(declaration)) {
    if (declaration.initializer !== undefined) {
      sources.push({ expression: declaration.initializer, path });
    }
    open =
      !ts.isPrivateIdentifier(declaration.name) &&
      (flagsOf(declaration) &
        (ts.ModifierFlags.Private | ts.ModifierFlags.Readonly)) ===
        0;
  }
  if (
    ts.isBindingElement(declaration) &&
    ts.isObjectBindingPattern(declaration.parent)
  ) {
    key.reached.push((declaration.propertyName ?? declaration.name).getText());
  }
  for (const assigned of index.assignments.get(name.text) ?? []) {
    if (declarationAt(assigned.name, index.checker) === declaration) {
      sources.push({ expression: assigned.value, path });
    }
  }
  for (const source of sources) {
    if (held === null || withoutWrappers(source.expression) !== held.at) {
      follow(source.expression, source.path, index, seen, key, whole);
    }
  }
  return open;
}

function followKey(written: ts.Expression, index: KeyIndex): WrittenKey {
  const key: WrittenKey = { reached: [], values: [] };
  follow(written, [], index, new Map(), key, true);
  return key;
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

/**
 * The key kind of a store built without type arguments, read from where its
 * type is declared: the interface an object literal is typed by, or the
 * field `this.store = new Map()` sets.
 */
function declaredKeyKind(name: ts.Node, checker: ts.TypeChecker): KeyKind {
  const holder = name.parent;
  const identifier = nameOf(name);
  const declaration =
    ts.isPropertyAssignment(holder) && identifier !== null
      ? checker.getContextualType(holder.parent)?.getProperty(identifier)
          ?.valueDeclaration
      : declarationAt(name, checker);
  const declared =
    declaration !== undefined &&
    (ts.isPropertySignature(declaration) ||
      ts.isPropertyDeclaration(declaration))
      ? typeArguments(declaration.type)
      : null;
  return declared === null || declared.args.length === 0
    ? "unknown"
    : keyKindOf(declared.name, declared.args[0].getText());
}

interface ScanSource {
  /** Relative to `clients/`. */
  readonly path: string;
  readonly text: string;
  /** Under a scan root: its stores are scanned. Every other source only calls them. */
  readonly scanned: boolean;
}

/**
 * The stores of `sources`, read as one program: a key is followed to the
 * callers and writers of every file scanned with it.
 */
function findStoresIn(sources: readonly ScanSource[]): FoundStore[] {
  // No rule reads a doc comment, and they are a fifth of the source.
  const files = sources.map(({ path, text }) =>
    ts.createSourceFile(
      `/${path}`,
      text,
      {
        languageVersion: ts.ScriptTarget.Latest,
        jsDocParsingMode: ts.JSDocParsingMode.ParseNone,
      },
      true,
      path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    ),
  );
  let index: KeyIndex | null = null;
  const stores = new Map<string, FoundStore>();
  for (const [at, { path, scanned }] of sources.entries()) {
    if (!scanned) continue;
    const file = files[at];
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
    for (const candidate of collectCandidates(file)) {
      if (candidate.keyKind !== "string" && candidate.keyKind !== "unknown") {
        continue;
      }
      const programIndex = (index ??= indexKeys(files));
      const declaredKind =
        candidate.keyKind === "unknown"
          ? declaredKeyKind(candidate.name, programIndex.checker)
          : candidate.keyKind;
      if (declaredKind !== "unknown" && declaredKind !== "string") continue;
      const writes = writesTo(
        candidate.identifier,
        declarationAt(candidate.name, programIndex.checker),
        file,
        programIndex,
      ).map((write) => write.key);
      const keys = [...candidate.entries, ...writes].map((written) =>
        followKey(written, programIndex),
      );
      if (keyedByOwner(keys)) continue;
      // Seeded and never written after, a store is a constant table: only a
      // key that reads a host id marks it.
      const constant = candidate.seeded && writes.length === 0;
      if (
        (!constant &&
          (ANSWER_NAME.test(candidate.identifier) ||
            ANSWER_VALUE_TYPE.test(candidate.valueTypeText))) ||
        keys.some(({ reached }) =>
          reached.some((text) => HOST_ID_ARGUMENT.test(text)),
        )
      ) {
        keep(candidate);
      }
    }
    for (const candidate of collectScalarPairs(file)) keep(candidate);
  }
  return [...stores.values()];
}

export function findHostIdKeyedStores(
  path: string,
  sourceText: string,
): FoundStore[] {
  return findStoresIn([{ path, text: sourceText, scanned: true }]);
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

/**
 * The stores under the scan roots, read in one program with every client
 * source, since any of them can call a scanned store; the protocol cannot
 * import one.
 */
export function scanHostIdKeyedStores(clientsRoot: string): FoundStore[] {
  const roots = SCAN_ROOTS.map((root) => join(clientsRoot, root) + sep);
  return findStoresIn(
    unexcludedClientSources(clientsRoot)
      .filter((file) => file.startsWith(clientsRoot + sep))
      .map((file) => ({
        path: relative(clientsRoot, file).split(sep).join("/"),
        text: readFileSync(file, "utf8"),
        scanned: roots.some((root) => file.startsWith(root)),
      })),
  );
}
