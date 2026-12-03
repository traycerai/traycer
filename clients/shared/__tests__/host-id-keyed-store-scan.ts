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
  const written = expression.typeArguments;
  const annotated = typeArguments(annotation);
  const args = written ?? annotated?.args ?? [];
  const keyText = args.length > 0 ? args[0].getText() : null;
  return {
    keyKind: keyKindOf(constructorName, keyText),
    valueTypeText: args.length > 1 ? args[1].getText() : "",
    seeded: initial !== undefined,
    // Each entry as [key, value]; a Set's item is its key.
    entries: (initial?.elements ?? []).flatMap((element) =>
      isSet
        ? [element]
        : ts.isArrayLiteralExpression(element)
          ? element.elements.slice(0, 1)
          : [],
    ),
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

/** An item `push`, `unshift` or `splice` adds to an array. */
interface Pushed {
  /** The array's name at the call, after any alias of it. */
  readonly store: ts.MemberName;
  readonly item: ts.Expression;
  /** Added as a spread: each of its items is added. */
  readonly spread: boolean;
}

/** An entry `x[key] = value` writes. */
interface Entry {
  /** The written object's name, after any alias of it. */
  readonly store: ts.MemberName;
  readonly key: ts.Expression;
  readonly value: ts.Expression;
}

interface KeyIndex {
  readonly checker: ts.TypeChecker;
  /** Each `.set(` and `.add(`, by the name of the store it writes. */
  readonly writes: ReadonlyMap<string, readonly Write[]>;
  /** Each item pushed, unshifted or spliced in, by the name of its array. */
  readonly pushes: ReadonlyMap<string, readonly Pushed[]>;
  /** Each `x[key] = value`, by the name of `x`. */
  readonly entries: ReadonlyMap<string, readonly Entry[]>;
  /** `collectionOf`'s answer per receiver, computed once. */
  readonly collections: Map<ts.Expression, HeldCollection | null>;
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

/** The array methods that add items, by the position of the first item they add. */
const PUSHES: ReadonlyMap<string, number> = new Map([
  ["push", 0],
  ["unshift", 0],
  ["splice", 2],
]);

function indexKeys(files: readonly ts.SourceFile[]): KeyIndex {
  const checker = bindProgram(
    new Map(files.map((file) => [file.fileName, file])),
  );
  const writes = new Map<string, Write[]>();
  const pushes = new Map<string, Pushed[]>();
  const entries = new Map<string, Entry[]>();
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
      const store =
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isElementAccessExpression(node.left)
          ? storeWrittenBy(node.left.expression, checker, new Set())
          : null;
      const storeName = store === null ? null : nameOf(store);
      if (
        store !== null &&
        storeName !== null &&
        ts.isElementAccessExpression(node.left)
      ) {
        append(entries, storeName, {
          store,
          key: node.left.argumentExpression,
          value: node.right,
        });
      }
    }
    const added =
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression)
        ? PUSHES.get(node.expression.name.text)
        : undefined;
    if (
      added !== undefined &&
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression)
    ) {
      const store = storeWrittenBy(
        node.expression.expression,
        checker,
        new Set(),
      );
      const storeName = store === null ? null : nameOf(store);
      if (store !== null && storeName !== null) {
        for (const item of node.arguments.slice(added)) {
          append(pushes, storeName, {
            store,
            item: ts.isSpreadElement(item) ? item.expression : item,
            spread: ts.isSpreadElement(item),
          });
        }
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
  return {
    checker,
    writes,
    pushes,
    entries,
    collections: new Map(),
    assignments,
    names,
    references: new Map(),
  };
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

/** What a reference names as a value: `x.reference` for a member, else itself. */
function calleeOf(reference: ts.MemberName): ts.Node {
  return ts.isPropertyAccessExpression(reference.parent) &&
    reference.parent.name === reference
    ? reference.parent
    : reference;
}

/** The call or `new` that `reference` is the callee of, or null for any other use. */
function callOf(
  reference: ts.MemberName,
): ts.CallExpression | ts.NewExpression | null {
  const callee = calleeOf(reference);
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
 * The writes to a store, an array or an object, of those indexed by its
 * name: in `file`, where it is declared, and in another file only when the
 * receiver means the same declaration.
 */
function writtenTo<Written extends { readonly store: ts.MemberName }>(
  written: readonly Written[] | undefined,
  declared: ts.Declaration | undefined,
  file: ts.SourceFile,
  index: KeyIndex,
): readonly Written[] {
  return (written ?? []).filter(
    (write) =>
      write.store.getSourceFile() === file ||
      (declared !== undefined &&
        declarationAt(write.store, index.checker) === declared),
  );
}

interface HeldCollection {
  readonly kind: "map" | "set";
  /** The keys written to it: a Set's items, a Map's keys. */
  readonly keys: readonly ts.Expression[];
  /** The values written to a Map. */
  readonly values: readonly ts.Expression[];
  /**
   * The construction it is built by, whose argument holds its first items,
   * else the declaration it is: its items may lead back to it.
   */
  readonly at: ts.Node;
}

/**
 * What a container's `keys()`, `values()` or `entries()` yields, as a step
 * into it, settled where it reaches an array, a Map, a Set or an object
 * ({@link settle}).
 */
type Iteration = "keys()" | "values()" | "entries()";

/**
 * A step into a value: `"item"` is each item a collection yields, a number
 * the element at that position of an array or a tuple, `"from:n"` each item
 * from position n on (what a rest element holds), `"keys"` or `"values"`
 * each own property name or value of an object, and an {@link Iteration}
 * followed by the step into what it yields.
 */
type Step = "item" | number | `from:${number}` | "keys" | "values" | Iteration;

/** The position a `"from:n"` step starts at; null for any other step. */
function fromIndex(step: Step | undefined): number | null {
  return typeof step === "string" && step.startsWith("from:")
    ? Number(step.slice("from:".length))
    : null;
}

/**
 * A path deeper than this reads only the names it reaches: loops that feed
 * collections from each other would deepen it without end. An iteration
 * spends none of it until it settles, and is bounded on its own.
 */
const MAX_PATH = 4;

/**
 * The keys and values a Map or Set receiver has written to it, through any
 * local alias of it, by its declared type or the constructor it is built
 * with; null for an array or anything else.
 */
function collectionOf(
  receiver: ts.Expression,
  index: KeyIndex,
): HeldCollection | null {
  const read = withoutWrappers(receiver);
  const known = index.collections.get(read);
  if (known !== undefined) return known;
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
  const identifier = store === null ? null : nameOf(store);
  const writes =
    holder === undefined || identifier === null
      ? []
      : writtenTo(
          index.writes.get(identifier),
          holder,
          holder.getSourceFile(),
          index,
        );
  const held: HeldCollection | null =
    typeName === null || typeName.startsWith("Weak")
      ? null
      : {
          kind: typeName.endsWith("Set") ? "set" : "map",
          keys: writes.map(({ key }) => key),
          values: writes.flatMap(({ value }) =>
            value === undefined ? [] : [value],
          ),
          at: construction ?? holder ?? read,
        };
  index.collections.set(read, held);
  return held;
}

/**
 * What a Map or a Set has written to it at the start of `path`: a Set's
 * items, and the keys (position 0) or values (1) of a Map's [key, value]
 * items, with the steps left after them, once an iteration is settled; null
 * for a whole Map item, or an object's keys or values, which a Map or a Set
 * does not hold. Its items have no positions, so a position among them is
 * any one of them.
 */
function heldAt(
  held: HeldCollection,
  path: readonly Step[],
): {
  readonly items: readonly ts.Expression[];
  readonly rest: readonly Step[];
} | null {
  const [step, position, ...after] = path;
  if (step === undefined || step === "keys" || step === "values") return null;
  if (held.kind === "set") return { items: held.keys, rest: path.slice(1) };
  if (position === 0) return { items: held.keys, rest: after };
  if (position === 1) return { items: held.values, rest: after };
  return null;
}

/** An expression a name is followed to, and the path into its value. */
interface Source {
  readonly expression: ts.Expression;
  readonly path: readonly Step[];
}

/**
 * What `step`, then `rest`, takes from the elements of an array literal or
 * an `Array.of` call: each element, and each item of its spreads, for each
 * item (an array's values are its items, and its keys are indexes); the
 * element at a position; the elements from a position on. A spread hides
 * how many items come before what follows it, so past a spread a position
 * is the spread's own position when it ends the elements, and otherwise any
 * item of a spread or any element from the first spread on.
 */
function arrayElements(
  elements: readonly ts.Expression[],
  step: Step,
  rest: readonly Step[],
): readonly Source[] {
  const each = (element: ts.Expression): Source[] => {
    if (ts.isOmittedExpression(element)) return [];
    return ts.isSpreadElement(element)
      ? [{ expression: element.expression, path: ["item", ...rest] }]
      : [{ expression: element, path: rest }];
  };
  if (step === "keys") return [];
  if (step === "item" || step === "values") return elements.flatMap(each);
  const from = fromIndex(step);
  const at = typeof step === "number" ? step : (from ?? 0);
  const firstSpread = elements.findIndex(ts.isSpreadElement);
  const lastSpread = firstSpread === elements.length - 1;
  const spread = elements[firstSpread];
  if (firstSpread === -1 || firstSpread > at) {
    return from === null
      ? elements.slice(at, at + 1).flatMap(each)
      : elements.slice(at).flatMap(each);
  }
  if (lastSpread && ts.isSpreadElement(spread)) {
    const within = at - firstSpread;
    return [
      {
        expression: spread.expression,
        path: [from === null ? within : `from:${within}`, ...rest],
      },
    ];
  }
  return elements
    .slice(firstSpread, from === null ? at + 1 : elements.length)
    .flatMap(each);
}

/**
 * What an array method's callback parameters receive and what its result
 * holds. `items` lists the parameter positions given an item of the array:
 * a comparator takes two, and reduce's item is its second parameter, its
 * first the running value. The result is a copy of the items, one item, an
 * index (a number), what the callback returns, those returns' items, or
 * reduce's running value.
 */
interface ArrayMethod {
  readonly items: readonly number[];
  readonly result:
    | "none"
    | "copy"
    | "item"
    | "index"
    | "returns"
    | "flatReturns"
    | "reduced";
}

const ARRAY_METHODS: ReadonlyMap<string, ArrayMethod> = new Map<
  string,
  ArrayMethod
>([
  ["forEach", { items: [0], result: "none" }],
  ["some", { items: [0], result: "none" }],
  ["every", { items: [0], result: "none" }],
  ["map", { items: [0], result: "returns" }],
  ["flatMap", { items: [0], result: "flatReturns" }],
  ["filter", { items: [0], result: "copy" }],
  ["find", { items: [0], result: "item" }],
  ["findLast", { items: [0], result: "item" }],
  ["findIndex", { items: [0], result: "index" }],
  ["findLastIndex", { items: [0], result: "index" }],
  ["indexOf", { items: [], result: "index" }],
  ["lastIndexOf", { items: [], result: "index" }],
  ["reduce", { items: [1], result: "reduced" }],
  ["reduceRight", { items: [1], result: "reduced" }],
  ["sort", { items: [0, 1], result: "copy" }],
  ["toSorted", { items: [0, 1], result: "copy" }],
  ["slice", { items: [], result: "copy" }],
  ["splice", { items: [], result: "copy" }],
  ["concat", { items: [], result: "copy" }],
  ["reverse", { items: [], result: "copy" }],
  ["toReversed", { items: [], result: "copy" }],
  ["with", { items: [], result: "copy" }],
  ["toSpliced", { items: [], result: "copy" }],
  ["at", { items: [], result: "item" }],
  ["pop", { items: [], result: "item" }],
  ["shift", { items: [], result: "item" }],
]);

const ITERATIONS: ReadonlyMap<string, Iteration> = new Map<string, Iteration>([
  ["keys", "keys()"],
  ["values", "values()"],
  ["entries", "entries()"],
]);

const ITERATION_STEPS: ReadonlySet<Step> = new Set(ITERATIONS.values());

function isIteration(step: Step | undefined): step is Iteration {
  return step !== undefined && ITERATION_STEPS.has(step);
}

/**
 * `path` with a leading {@link Iteration} settled for the container it
 * reaches: an array's keys are its indexes, numbers (`"index"`), a Map's are
 * its keys, a Set's its items and an object's its property names; values
 * are the items (an array's at the same position) or property values, and
 * each entry a [key, value] pair, null when the whole pair is taken. Any
 * other path is unchanged.
 */
function settle(
  container: "array" | "map" | "set" | "object",
  path: readonly Step[],
): readonly Step[] | "index" | null {
  const [step, item, ...rest] = path;
  if (!isIteration(step)) return path;
  const positioned =
    container === "array" &&
    (typeof item === "number" || fromIndex(item) !== null);
  const keys: readonly Step[] | "index" =
    container === "array"
      ? "index"
      : container === "map"
        ? ["item", 0]
        : container === "set"
          ? ["item"]
          : ["keys"];
  const values: readonly Step[] =
    container === "map"
      ? ["item", 1]
      : container === "object"
        ? ["values"]
        : [positioned && item !== undefined ? item : "item"];
  const [position, ...after] = rest;
  const taken = (from: readonly Step[] | "index", tail: readonly Step[]) =>
    from === "index" ? "index" : [...from, ...tail];
  if (step === "keys()") return taken(keys, rest);
  if (step === "values()") return taken(values, rest);
  if (position === 0) return taken(keys, after);
  return position === 1 ? taken(values, after) : null;
}

/** Whether a type is written as an array or a tuple. */
function isArrayType(type: ts.TypeNode | undefined): boolean {
  if (type === undefined) return false;
  if (ts.isTypeOperatorNode(type)) return isArrayType(type.type);
  if (ts.isArrayTypeNode(type) || ts.isTupleTypeNode(type)) return true;
  return (
    ts.isTypeReferenceNode(type) &&
    /^(?:Readonly)?Array$/.test(type.typeName.getText())
  );
}

/**
 * The function an expression is, and whether another can stand in for it
 * (`open`): one written in place; a name or a member declared as a function
 * or a method, or holding one. A method a subclass can override, an object
 * literal's member, and a binding that can be reassigned are open.
 */
function functionAt(
  expression: ts.Expression,
  index: KeyIndex,
): { readonly fn: ts.FunctionLikeDeclaration; readonly open: boolean } | null {
  const read = withoutWrappers(expression);
  if (ts.isArrowFunction(read) || ts.isFunctionExpression(read)) {
    return { fn: read, open: false };
  }
  const name = ts.isPropertyAccessExpression(read) ? read.name : read;
  const declared = declarationAt(name, index.checker);
  if (declared === undefined) return null;
  if (ts.isFunctionDeclaration(declared)) return { fn: declared, open: false };
  if (ts.isMethodDeclaration(declared)) {
    return {
      fn: declared,
      open:
        !ts.isClassLike(declared.parent) ||
        (!ts.isPrivateIdentifier(declared.name) &&
          (flagsOf(declared) & ts.ModifierFlags.Private) === 0),
    };
  }
  const value =
    (ts.isVariableDeclaration(declared) ||
      ts.isPropertyDeclaration(declared) ||
      ts.isPropertyAssignment(declared)) &&
    declared.initializer !== undefined
      ? withoutWrappers(declared.initializer)
      : undefined;
  if (
    value === undefined ||
    !(ts.isArrowFunction(value) || ts.isFunctionExpression(value))
  ) {
    return null;
  }
  const fixed = ts.isVariableDeclaration(declared)
    ? (ts.getCombinedNodeFlags(declared) & ts.NodeFlags.Const) !== 0
    : ts.isPropertyDeclaration(declared) &&
      (ts.isPrivateIdentifier(declared.name) ||
        (flagsOf(declared) &
          (ts.ModifierFlags.Private | ts.ModifierFlags.Readonly)) !==
          0);
  return { fn: value, open: !fixed };
}

/** The expressions a function returns, leaving out nested functions. */
function returnsOf(fn: ts.SignatureDeclaration): readonly ts.Expression[] {
  const body = "body" in fn ? fn.body : undefined;
  if (body === undefined) return [];
  if (!ts.isBlock(body)) return [body];
  const returned: ts.Expression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node) && node.expression !== undefined) {
      returned.push(node.expression);
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(body, visit);
  return returned;
}

/**
 * Where reduce's running value comes from: its initial value, else an item
 * (the first, or the last for reduceRight), and each value its callback
 * returns; with `fn` null, the callback is not one the scan can read.
 */
function runningValue(
  receiver: ts.Expression,
  initial: ts.Expression | undefined,
  fn: ts.SignatureDeclaration | null,
): readonly Source[] {
  return [
    initial === undefined
      ? { expression: receiver, path: ["item"] }
      : { expression: initial, path: [] },
    ...(fn === null ? [] : returnsOf(fn)).map((expression) => ({
      expression,
      path: [],
    })),
  ];
}

/**
 * What a callback `fn`, passed to a call as `passed`, receives at the
 * parameter at `position`: a Map's forEach passes (value, key), a Set's
 * (item, item), `Array.from(x, mapper)` the mapper each item of `x`, an
 * array method its item to each position {@link ARRAY_METHODS} lists, and
 * reduce its {@link runningValue}; null for any other parameter or call.
 */
function callbackInput(
  fn: ts.SignatureDeclaration,
  position: number,
  passed: ts.Node,
  index: KeyIndex,
): readonly Source[] | null {
  let argument = passed;
  while (isWrapper(argument.parent)) argument = argument.parent;
  const call = argument.parent;
  if (
    !ts.isCallExpression(call) ||
    !ts.isPropertyAccessExpression(call.expression)
  ) {
    return null;
  }
  const method = call.expression.name.text;
  const receiver = call.expression.expression;
  const [first, second] = call.arguments;
  if (
    second === argument &&
    method === "from" &&
    ts.isIdentifier(receiver) &&
    receiver.text === "Array"
  ) {
    return position === 0 ? [{ expression: first, path: ["item"] }] : null;
  }
  if (first !== argument) return null;
  if (method === "forEach" && position <= 1) {
    const held = collectionOf(receiver, index);
    if (held !== null) {
      return [
        {
          expression: receiver,
          path: held.kind === "map" ? ["item", 1 - position] : ["item"],
        },
      ];
    }
  }
  const arrayMethod = ARRAY_METHODS.get(method);
  if (arrayMethod?.items.includes(position) === true) {
    return [{ expression: receiver, path: ["item"] }];
  }
  return arrayMethod?.result === "reduced" && position === 0
    ? runningValue(receiver, second, fn)
    : null;
}

/**
 * A parameter's values: the argument each call or `new` in the program
 * passes, and what a call it is passed to as a callback gives it
 * ({@link callbackInput}); and `open` when a caller the scan does not show
 * can pass another, because the function is exported, a class member that
 * is not private (an object literal's method counts as one, since its
 * object can be handed anywhere), or used otherwise.
 */
function argumentsFor(
  parameter: ts.ParameterDeclaration,
  index: KeyIndex,
): { readonly sources: readonly Source[]; readonly open: boolean } {
  const fn = parameter.parent;
  const position = fn.parameters.indexOf(parameter);
  if (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) {
    const given = callbackInput(fn, position, fn, index);
    if (given !== null) return { sources: given, open: false };
  }
  const callable = callableOf(fn);
  const name = callable.name;
  if (
    name === undefined ||
    !(ts.isIdentifier(name) || ts.isPrivateIdentifier(name))
  ) {
    return { sources: [], open: true };
  }
  const sources: Source[] = [];
  let open =
    (flagsOf(callable) & ts.ModifierFlags.Export) !== 0 ||
    (ts.isClassElement(callable) &&
      !ts.isPrivateIdentifier(name) &&
      (flagsOf(callable) & ts.ModifierFlags.Private) === 0);
  for (const reference of referencesTo(name, index)) {
    const caller = callOf(reference);
    if (caller !== null) {
      const argument = caller.arguments?.[position];
      if (argument !== undefined) {
        sources.push({ expression: argument, path: [] });
      }
      continue;
    }
    const given = callbackInput(fn, position, calleeOf(reference), index);
    if (given === null) open = true;
    else sources.push(...given);
  }
  return { sources, open };
}

/**
 * The variable or parameter that holds a declared name, and the positions
 * from its value down to the name when it is destructured from arrays, with
 * `restFrom` the position a rest element that is the name itself starts at;
 * null when an object pattern is on the way, or for any other declaration.
 */
function valueRoot(declaration: ts.Declaration): {
  readonly root: ts.VariableDeclaration | ts.ParameterDeclaration;
  readonly path: readonly Step[];
  readonly restFrom: number | null;
} | null {
  const path: Step[] = [];
  let restFrom: number | null = null;
  let node: ts.Node = declaration;
  while (ts.isBindingElement(node)) {
    if (!ts.isArrayBindingPattern(node.parent)) return null;
    const at = node.parent.elements.indexOf(node);
    const [inner] = path;
    if (node.dotDotDotToken === undefined) path.unshift(at);
    else if (path.length === 0) restFrom = at;
    else if (typeof inner === "number") path[0] = at + inner;
    node = node.parent.parent;
  }
  return ts.isVariableDeclaration(node) || ts.isParameter(node)
    ? { root: node, path, restFrom }
    : null;
}

/**
 * The path into the array a rest element takes from, given `path` into the
 * rest: a position shifts by where the rest starts, and its items are the
 * array's items from there on.
 */
function restPath(from: number | null, path: readonly Step[]): readonly Step[] {
  const [step, ...rest] = path;
  if (from === null || step === undefined) return path;
  if (typeof step === "number") return [from + step, ...rest];
  const inner = fromIndex(step);
  if (inner !== null) return [`from:${from + inner}`, ...rest];
  return step === "item" ? [`from:${from}`, ...rest] : path;
}

/**
 * Where a variable or a parameter takes its value, with `path` into it: its
 * initializer; for a for-of variable, the items of what it iterates; for a
 * for-in key, the keys of the object; for a parameter,
 * {@link argumentsFor}.
 */
function valueSources(
  root: ts.VariableDeclaration | ts.ParameterDeclaration,
  path: readonly Step[],
  index: KeyIndex,
): { readonly sources: readonly Source[]; readonly open: boolean } {
  if (ts.isParameter(root)) {
    const passed = argumentsFor(root, index);
    return {
      sources: passed.sources.map((source) => ({
        expression: source.expression,
        path: [...source.path, ...path],
      })),
      open: passed.open,
    };
  }
  if (root.initializer !== undefined) {
    return { sources: [{ expression: root.initializer, path }], open: false };
  }
  const loop = root.parent.parent;
  if (ts.isForOfStatement(loop)) {
    return {
      sources: [{ expression: loop.expression, path: ["item", ...path] }],
      open: false,
    };
  }
  if (ts.isForInStatement(loop)) {
    return {
      sources: [{ expression: loop.expression, path: ["keys", ...path] }],
      open: false,
    };
  }
  return { sources: [], open: false };
}

/**
 * What an array or an object is given after it is declared, at `path`: each
 * item pushed, unshifted or spliced in (a position may be any of them), and
 * each entry written by index, its key among the object's keys and its
 * value otherwise; what it is written with is an array's, so an iteration
 * settles as one.
 */
function writtenInto(
  name: ts.MemberName,
  declaration: ts.Declaration,
  path: readonly Step[],
  index: KeyIndex,
): readonly Source[] {
  const settled = settle("array", path);
  if (settled === "index" || settled === null) return [];
  const [step, ...rest] = settled;
  const identifier = nameOf(name);
  if (step === undefined || identifier === null) return [];
  const file = declaration.getSourceFile();
  const entries = writtenTo(
    index.entries.get(identifier),
    declaration,
    file,
    index,
  );
  if (step === "keys" || step === "values") {
    return entries.map((entry) => ({
      expression: step === "keys" ? entry.key : entry.value,
      path: rest,
    }));
  }
  return [
    ...writtenTo(index.pushes.get(identifier), declaration, file, index).map(
      ({ item, spread }): Source => ({
        expression: item,
        path: spread ? ["item", ...rest] : rest,
      }),
    ),
    ...entries
      .filter(
        ({ key }) =>
          typeof step !== "number" ||
          !ts.isNumericLiteral(key) ||
          Number(key.text) === step,
      )
      .map(({ value }) => ({ expression: value, path: rest })),
  ];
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
 * Whether `node`'s sources, its items when it is a collection, or the
 * returns of the callback it is a call with, are followed with `path` for
 * the first time for this key; marks them.
 */
function firstVisit(
  seen: Map<ts.Node, Set<string>>,
  node: ts.Node,
  what: "sources" | "items" | "returns",
  path: readonly Step[],
): boolean {
  const paths = seen.get(node) ?? new Set<string>();
  const at = `${what}:${path.join(".")}`;
  if (paths.has(at)) return false;
  paths.add(at);
  seen.set(node, paths);
  return true;
}

/** `??`, `||` and `&&`: the value is one side or the other. */
const FALLBACK_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.AmpersandAmpersandToken,
]);

type Go = (expression: ts.Expression, path: readonly Step[]) => void;

/**
 * {@link follow}'s step into a call whose result the scan can name, with
 * `path` into it: null for any other call, else whether a function the scan
 * cannot see can stand in for the callback it reads.
 */
function enterCall(
  read: ts.CallExpression,
  path: readonly Step[],
  go: Go,
  look: Go,
  seen: Map<ts.Node, Set<string>>,
  index: KeyIndex,
): boolean | null {
  if (!ts.isPropertyAccessExpression(read.expression)) return null;
  const method = read.expression.name.text;
  const target = read.expression.expression;
  const [first, second] = read.arguments;
  const [step, ...rest] = path;
  const arrayMethod = ARRAY_METHODS.get(method);
  const owner = ts.isIdentifier(target) ? target.text : null;
  const iteration = ITERATIONS.get(method);
  let open = false;
  /**
   * Follows the `sources` a callback gives, once for this call and path: a
   * callback's returns can hold the call again. Read when the scan cannot
   * see it.
   */
  const intoReturns = (
    callback: ts.Expression | undefined,
    sources: (fn: ts.SignatureDeclaration | null) => readonly Source[],
  ): void => {
    if (!firstVisit(seen, read, "returns", path)) return;
    const found = callback === undefined ? null : functionAt(callback, index);
    if (callback !== undefined && found === null) look(callback, []);
    open ||= found?.open === true;
    for (const source of sources(found?.fn ?? null)) {
      go(source.expression, source.path);
    }
  };
  const returnedAt =
    (...paths: readonly (readonly Step[])[]) =>
    (fn: ts.SignatureDeclaration | null): readonly Source[] =>
      (fn === null ? [] : returnsOf(fn)).flatMap((expression) =>
        paths.map((into) => ({ expression, path: into })),
      );
  // A lookup returns an item, and a Map's `get` one of its values, whatever
  // the path; what it looks up by is read.
  if (
    arrayMethod?.result === "item" ||
    (method === "get" && collectionOf(target, index)?.kind === "map")
  ) {
    const at =
      method === "at" && first !== undefined && ts.isNumericLiteral(first)
        ? Number(first.text)
        : "item";
    go(target, method === "get" ? ["item", 1, ...path] : [at, ...path]);
    for (const lookup of read.arguments) look(lookup, []);
    return false;
  }
  if (arrayMethod?.result === "reduced") {
    intoReturns(first, (fn) =>
      runningValue(target, second, fn).map((source) => ({
        expression: source.expression,
        path: [...source.path, ...path],
      })),
    );
    return open;
  }
  if (arrayMethod?.result === "index") return false;
  if (step === undefined) return null;
  const arrayResult =
    (owner === "Array" && (method === "from" || method === "of")) ||
    (owner === "Object" && iteration !== undefined) ||
    arrayMethod?.result === "copy" ||
    arrayMethod?.result === "returns" ||
    arrayMethod?.result === "flatReturns";
  if (arrayResult && settle("array", path) !== path) {
    const settled = settle("array", path);
    if (settled === null)
      return enterCall(read, ["item"], look, look, seen, index);
    return settled === "index"
      ? false
      : enterCall(read, settled, go, look, seen, index);
  }
  if (owner === "Array" && method === "from" && first !== undefined) {
    if (second === undefined) go(first, path);
    else intoReturns(second, returnedAt(rest));
    return open;
  }
  if (owner === "Array" && method === "of") {
    for (const element of arrayElements(read.arguments, step, rest)) {
      go(element.expression, element.path);
    }
    return false;
  }
  if (owner === "Object" && first !== undefined) {
    if (method === "fromEntries") {
      if (step === "keys" || step === "values") {
        go(first, ["item", step === "keys" ? 0 : 1, ...rest]);
      } else look(first, []);
      return false;
    }
    if (method === "assign") {
      for (const added of read.arguments) {
        if (step === "keys" || step === "values") go(added, path);
        else look(added, []);
      }
      return false;
    }
    if (iteration !== undefined) {
      const settled = settle("object", [iteration, ...path]);
      if (settled === null) look(first, ["values"]);
      else if (settled !== "index") go(first, settled);
      return false;
    }
  }
  if (iteration !== undefined && read.arguments.length === 0) {
    go(target, [iteration, ...path]);
    return false;
  }
  if (arrayMethod?.result === "copy") {
    const start =
      method === "slice" &&
      first !== undefined &&
      ts.isNumericLiteral(first) &&
      typeof step === "number"
        ? Number(first.text) + step
        : null;
    go(target, [start ?? "item", ...rest]);
    // `concat` adds each argument's items, or the argument as one item;
    // `with` its value; `toSpliced` the items it inserts.
    const added =
      method === "concat"
        ? read.arguments
        : method === "with"
          ? read.arguments.slice(1)
          : method === "toSpliced"
            ? read.arguments.slice(2)
            : [];
    for (const item of added) {
      go(item, rest);
      if (method === "concat") go(item, ["item", ...rest]);
    }
    return false;
  }
  if (arrayMethod?.result === "returns") {
    intoReturns(first, returnedAt(rest));
    return open;
  }
  if (arrayMethod?.result === "flatReturns") {
    intoReturns(first, returnedAt(rest, ["item", ...rest]));
    return open;
  }
  return null;
}

/**
 * Whether the property `name` of an array-like is at `step`: a numbered name
 * at that position or from it on, or any for each item; a computed name may
 * be any. `length` and other names are none.
 */
function holdsPosition(name: ts.PropertyName, step: Step): boolean {
  if (ts.isComputedPropertyName(name)) return true;
  const at =
    (ts.isNumericLiteral(name) || ts.isStringLiteral(name)) &&
    /^(?:0|[1-9]\d*)$/.test(name.text)
      ? Number(name.text)
      : null;
  if (at === null) return false;
  if (step === "item") return true;
  if (typeof step === "number") return at === step;
  const from = fromIndex(step);
  return from !== null && at >= from;
}

/**
 * Follows a key (`whole`) or a name it reads, with `path` into its value, to
 * each value its variable or field is declared, destructured or assigned
 * with, to the items a loop variable or a callback's parameter takes from
 * its collection, and to each argument a call or `new` in the program passes
 * its parameter. A path enters an array literal by position and the items
 * of its spreads, an object literal by its keys and values, a call the scan
 * can name ({@link enterCall}), a Map or a Set by the items written to it
 * ({@link heldAt}) and its construction's argument, and an array or an
 * object by what is pushed or written into it ({@link writtenInto}); a
 * fallback is either side. What a path cannot enter is read for the names
 * it reads.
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
  const go: Go = (expression, into) =>
    follow(expression, into, index, seen, key, whole);
  const look: Go = (expression, into) =>
    follow(expression, into, index, seen, key, false);
  let iterations = 0;
  if (path.length > MAX_PATH) {
    for (const step of path) if (isIteration(step)) iterations += 1;
  }
  if (Math.max(iterations, path.length - iterations) > MAX_PATH) {
    look(read, []);
    return false;
  }
  const [step, ...rest] = path;
  // A fallback is either side; the condition is only read.
  if (ts.isConditionalExpression(read)) {
    look(read.condition, []);
    go(read.whenTrue, path);
    go(read.whenFalse, path);
    return false;
  }
  if (
    ts.isBinaryExpression(read) &&
    FALLBACK_OPERATORS.has(read.operatorToken.kind)
  ) {
    go(read.left, path);
    go(read.right, path);
    return false;
  }
  if (step !== undefined && ts.isArrayLiteralExpression(read)) {
    const settled = settle("array", path);
    const [at, ...after] =
      settled === "index" || settled === null ? [] : settled;
    if (at !== undefined) {
      for (const element of arrayElements(read.elements, at, after)) {
        go(element.expression, element.path);
      }
    }
    return false;
  }
  // An object's keys and values, or as an array-like its numbered
  // properties; a written key, or a method, is its own value.
  if (
    step !== undefined &&
    settle("object", path) === path &&
    ts.isObjectLiteralExpression(read)
  ) {
    for (const property of read.properties) {
      if (ts.isSpreadAssignment(property)) {
        go(property.expression, path);
      } else if (step === "keys") {
        if (ts.isComputedPropertyName(property.name)) {
          go(property.name.expression, rest);
        } else if (whole) {
          key.values.push(property.name.getText());
        }
      } else if (
        ts.isPropertyAssignment(property) ||
        ts.isShorthandPropertyAssignment(property)
      ) {
        if (step === "values" || holdsPosition(property.name, step)) {
          go(
            ts.isPropertyAssignment(property)
              ? property.initializer
              : property.name,
            rest,
          );
        }
      } else if (step === "values" && whole) {
        key.values.push(property.name.getText());
      }
    }
    return false;
  }
  if (ts.isCallExpression(read)) {
    const entered = enterCall(read, path, go, look, seen, index);
    if (entered !== null) return entered;
  }
  if (
    ts.isElementAccessExpression(read) &&
    ts.isNumericLiteral(read.argumentExpression)
  ) {
    key.reached.push(read.getText());
    go(read.expression, [Number(read.argumentExpression.text), ...path]);
    return false;
  }
  const reachedBefore = key.reached.length;
  const held = step === undefined ? null : collectionOf(read, index);
  if (held !== null && firstVisit(seen, held.at, "items", path)) {
    const settled = settle(held.kind, path);
    const picked =
      settled === "index" || settled === null ? null : heldAt(held, settled);
    if (picked !== null) {
      for (const item of picked.items) go(item, picked.rest);
    }
    // Its construction's argument holds its first items, at the same path,
    // and has no positions either.
    const [seed] = ts.isNewExpression(held.at) ? (held.at.arguments ?? []) : [];
    const [at, ...after] =
      settled === "index" || settled === null ? [] : settled;
    if (seed !== undefined && at !== undefined) {
      go(
        seed,
        typeof at === "number" || fromIndex(at) !== null
          ? ["item", ...after]
          : [at, ...after],
      );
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
  const name = nameReadBy(read);
  if (name === null) {
    key.reached.push(read.getText());
    for (const inner of readsIn(read)) look(inner, []);
    return false;
  }
  const declaration = declarationAt(name, index.checker);
  // A name declared as an array settles an iteration as one.
  const typed =
    declaration !== undefined &&
    (ts.isVariableDeclaration(declaration) ||
      ts.isParameter(declaration) ||
      ts.isPropertyDeclaration(declaration) ||
      ts.isPropertySignature(declaration)) &&
    isArrayType(declaration.type)
      ? settle("array", path)
      : path;
  if (typed === "index") return false;
  if (typed === null) {
    key.reached.push(read.getText());
    return false;
  }
  // What an iteration reads is what the container holds, so its name is
  // reached only when what it is followed to reaches something, or nothing
  // is found for it.
  const iterated = settle("set", typed) !== typed;
  if (!iterated) key.reached.push(read.getText());
  if (
    declaration === undefined ||
    !firstVisit(seen, declaration, "sources", typed)
  ) {
    if (iterated && declaration === undefined) {
      key.reached.push(read.getText());
    }
    return false;
  }
  let open = false;
  const sources: Source[] = [...writtenInto(name, declaration, typed, index)];
  const root = valueRoot(declaration);
  const rootPath =
    root === null || root.restFrom === null ? typed : settle("array", typed);
  if (root !== null && rootPath !== null && rootPath !== "index") {
    const found = valueSources(
      root.root,
      [...root.path, ...restPath(root.restFrom, rootPath)],
      index,
    );
    sources.push(...found.sources);
    open = found.open;
  }
  if (ts.isPropertyDeclaration(declaration)) {
    if (declaration.initializer !== undefined) {
      sources.push({ expression: declaration.initializer, path: typed });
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
      sources.push({ expression: assigned.value, path: typed });
    }
  }
  // The construction a Map or a Set is held from was entered above.
  const followed = sources.filter(
    (source) => held === null || withoutWrappers(source.expression) !== held.at,
  );
  for (const source of followed) go(source.expression, source.path);
  if (
    iterated &&
    (open || followed.length === 0 || key.reached.length > reachedBefore)
  ) {
    key.reached.push(read.getText());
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
      const writes = writtenTo(
        programIndex.writes.get(candidate.identifier),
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

/** Parentheses, a type assertion or `!`: the same value as what it wraps. */
function isWrapper(
  node: ts.Node,
): node is
  | ts.ParenthesizedExpression
  | ts.AsExpression
  | ts.SatisfiesExpression
  | ts.NonNullExpression
  | ts.TypeAssertion {
  return (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isTypeAssertionExpression(node)
  );
}

function withoutWrappers(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (isWrapper(current)) current = current.expression;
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
