import { createHash } from "node:crypto";
import { basename, relative } from "node:path";
import { parseSync, type Plugin, type Rolldown } from "vite";

/** What `getModuleInfo` says of a module, as far as the plan below reads it. */
export type StartModule = Pick<
  Rolldown.ModuleInfo,
  "code" | "importedIds" | "moduleSideEffects"
>;

export type ReadModule = (id: string) => StartModule | null;

/** Source bytes, before minifying. A file ends at the first good place after. */
const SMALLEST_FILE = 250_000;
const LARGEST_FILE = 1_200_000;
/** One module in this many is a good place to end a file. */
const ENDS_ONE_IN = 12;

/**
 * Joins the modules that the app always loads into about a hundred files.
 *
 * Left alone, the bundler gives a file of its own to every set of modules that
 * some other page shares, though the start has loaded them all by then. Most of
 * the start's 700 files held under 3 KB, and a browser pays for each: a request,
 * and on every later visit a read and a compile.
 *
 * `roots` are the modules the app starts with, in the order it does. What each
 * needs is put in the order it runs and cut into consecutive files, so a file
 * only ever needs files before it. See `planFiles`.
 */
export function joinedStartFiles(options: {
  /** Names are made from paths below it, the same on every computer. */
  readonly base: string;
  readonly roots: ReadonlyArray<string>;
}): Plugin {
  const { base, roots } = options;
  let ids: () => ReadonlyArray<string> = () => [];
  let plan: ReadonlyMap<string, string> | null = null;
  return {
    name: "traycer-joined-start-files",
    apply: "build",
    config: () => ({
      build: {
        rolldownOptions: {
          // What a group without its modules' imports asks for.
          preserveEntrySignatures: "allow-extension",
          output: {
            codeSplitting: {
              // `planFiles` places the imports itself, and keeps cycles whole.
              includeDependenciesRecursively: false,
              groups: [
                {
                  debugName: "start",
                  name: (id, graph) => {
                    plan ??= planFiles({
                      read: (module) => graph.getModuleInfo(module),
                      roots: roots.filter((root) => ids().includes(root)),
                      pathOf: (module) => relative(base, module),
                    });
                    return plan.get(id) ?? null;
                  },
                },
              ],
            },
          },
        },
      },
    }),
    renderStart() {
      plan = null;
      ids = () => [...this.getModuleIds()];
    },
    generateBundle(_options, bundle) {
      const loop = loopOfFiles(
        new Map(
          Object.values(bundle).flatMap((file) =>
            file.type === "chunk" ? [[file.fileName, file.imports]] : [],
          ),
        ),
      );
      // The first of them to run would read what the next has not set yet, and
      // the app would not start.
      if (loop !== null) {
        this.error(`These built files need each other: ${loop.join(" > ")}`);
      }
    },
  };
}

/**
 * The file of each module that `roots` need, by the file's name. The roots keep
 * files of their own.
 *
 * A file ends where a module's own path says so, not after so many modules: a
 * module added in one release then moves the ends around it, and the files after
 * them stay what the browser has.
 */
export function planFiles(input: {
  readonly read: ReadModule;
  readonly roots: ReadonlyArray<string>;
  readonly pathOf: (id: string) => string;
}): ReadonlyMap<string, string> {
  const { read, roots, pathOf } = input;
  const needed = neededModules(read, roots);
  const plan = new Map<string, string>();
  const placed = new Set<string>();
  for (const root of roots) {
    let file: string[] = [];
    let size = 0;
    const close = (last: string): void => {
      const path = pathOf(last);
      const name = `${basename(path).replace(/\W.*$/, "")}-${digest(path).toString("hex").slice(0, 4)}`;
      for (const id of file) plan.set(id, name);
      file = [];
      size = 0;
    };
    let last = root;
    for (const cycle of runningOrder(read, root, needed, placed)) {
      if (cycle.includes(root)) continue;
      file.push(...cycle);
      for (const id of cycle) size += read(id)?.code?.length ?? 0;
      last = cycle.toSorted()[0];
      const good = digest(pathOf(last)).readUInt32BE(8) % ENDS_ONE_IN === 0;
      if (size >= LARGEST_FILE || (size >= SMALLEST_FILE && good)) close(last);
    }
    close(last);
  }
  return plan;
}

function digest(text: string): Buffer {
  return createHash("sha256").update(text).digest();
}

/**
 * The needed modules below `root`, each after those it imports. Modules that
 * import each other come as one.
 */
function runningOrder(
  read: ReadModule,
  root: string,
  needed: ReadonlySet<string>,
  placed: Set<string>,
): ReadonlyArray<ReadonlyArray<string>> {
  const order: string[][] = [];
  const open: string[] = [];
  /** The place in `open` of the earliest module each open one leads back to. */
  const back = new Map<string, number>();
  const visit = (id: string) => {
    placed.add(id);
    back.set(id, open.length);
    const at = open.push(id) - 1;
    const imports = (read(id)?.importedIds ?? []).filter((target) =>
      needed.has(target),
    );
    return { id, at, imports: imports.values() };
  };
  const leadsBack = (id: string, place: number): void => {
    back.set(id, Math.min(back.get(id) ?? place, place));
  };
  const path = placed.has(root) ? [] : [visit(root)];
  for (let step = path.at(-1); step !== undefined; step = path.at(-1)) {
    const next = step.imports.next();
    if (next.done !== true) {
      const place = back.get(next.value);
      if (place !== undefined) leadsBack(step.id, place);
      else if (!placed.has(next.value)) path.push(visit(next.value));
      continue;
    }
    path.pop();
    const place = back.get(step.id) ?? step.at;
    const above = path.at(-1);
    if (above !== undefined && place < step.at) leadsBack(above.id, place);
    if (place !== step.at) continue;
    const cycle = open.splice(step.at);
    for (const id of cycle) back.delete(id);
    order.push(cycle);
  }
  return order;
}

/** A name of a module, or `EVERYTHING` it has. */
type Name = string | typeof EVERYTHING;
const EVERYTHING = Symbol("everything");

interface Taken {
  readonly module: string;
  readonly name: Name;
}

interface ModuleNames {
  /** What the module's own code takes from others. */
  readonly takes: ReadonlyArray<Taken>;
  /** Its exports: another module's name passed on, or `null` for its own. */
  readonly exports: ReadonlyMap<string, Taken | null>;
  /** The modules of `export * from`. */
  readonly passesOn: ReadonlyArray<string>;
}

/**
 * The modules the roots need. A package's index names all the package has, and
 * the bundler drops what nobody takes: a module that does nothing on its own is
 * followed only to the names asked of it. Everything in doubt counts as needed.
 */
function neededModules(
  read: ReadModule,
  roots: ReadonlyArray<string>,
): ReadonlySet<string> {
  const names = new Map<string, ModuleNames | null>();
  const namesOf = (id: string): ModuleNames | null => {
    const known = names.get(id);
    if (known !== undefined) return known;
    const found = readNames(read(id));
    names.set(id, found);
    return found;
  };
  const doesNothing = (id: string): boolean =>
    read(id)?.moduleSideEffects === false;
  const needed = new Set<string>();
  const asked = new Map<string, Set<Name>>();
  const open: Taken[] = [];
  const ask = (taken: Taken): void => {
    if (read(taken.module) === null) return;
    const before = asked.get(taken.module) ?? new Set();
    if (before.has(taken.name)) return;
    asked.set(taken.module, before.add(taken.name));
    open.push(taken);
  };
  const run = new Set<string>();
  const runs = (id: string): void => {
    if (run.has(id)) return;
    run.add(id);
    needed.add(id);
    const module = namesOf(id);
    for (const target of read(id)?.importedIds ?? []) {
      if (module === null) ask({ module: target, name: EVERYTHING });
      else if (!doesNothing(target)) runs(target);
    }
    for (const taken of module?.takes ?? []) ask(taken);
  };
  const offers = (id: string, name: string, seen: Set<string>): boolean => {
    if (seen.has(id)) return false;
    seen.add(id);
    const module = namesOf(id);
    return (
      module === null ||
      module.exports.has(name) ||
      module.passesOn.some((target) => offers(target, name, seen))
    );
  };
  for (const root of roots) ask({ module: root, name: EVERYTHING });
  for (let next = open.pop(); next !== undefined; next = open.pop()) {
    const { module: id, name } = next;
    needed.add(id);
    const module = namesOf(id);
    if (module === null || name === EVERYTHING || !doesNothing(id)) runs(id);
    if (module === null) continue;
    if (name === EVERYTHING) {
      for (const taken of module.exports.values()) {
        if (taken !== null) ask(taken);
      }
      for (const target of module.passesOn) {
        ask({ module: target, name: EVERYTHING });
      }
      continue;
    }
    const passed = module.exports.get(name);
    if (passed === undefined) {
      const from = module.passesOn.filter((target) =>
        offers(target, name, new Set()),
      );
      for (const target of from) ask({ module: target, name });
      if (from.length === 0) runs(id);
    } else if (passed === null) runs(id);
    else ask(passed);
  }
  return needed;
}

/** `null` where the code does not say which module each name is from. */
function readNames(info: StartModule | null): ModuleNames | null {
  if (info === null || info.code === null) return null;
  const { module, errors } = parseSync("module.js", info.code, {
    lang: "jsx",
    sourceType: "module",
  });
  if (errors.length > 0) return null;
  const entries = module.staticExports.flatMap((statement) =>
    statement.entries.map((entry) => ({ ...entry, at: statement.start })),
  );
  // `importedIds` has each imported module once, in the order of the code.
  const specifiers = [
    ...new Set(
      [
        ...module.staticImports.map((statement) => ({
          at: statement.start,
          from: statement.moduleRequest.value,
        })),
        ...entries.flatMap(({ at, moduleRequest }) =>
          moduleRequest === null ? [] : [{ at, from: moduleRequest.value }],
        ),
      ]
        .toSorted((left, right) => left.at - right.at)
        .map(({ from }) => from),
    ),
  ];
  if (specifiers.length !== info.importedIds.length) return null;
  const idOf = new Map(
    specifiers.map((specifier, at) => [specifier, info.importedIds[at]]),
  );
  const takes: Taken[] = [];
  const local = new Map<string, Taken>();
  for (const statement of module.staticImports) {
    const from = idOf.get(statement.moduleRequest.value);
    if (from === undefined) return null;
    for (const { importName, localName } of statement.entries) {
      const taken: Taken = { module: from, name: takenName(importName) };
      takes.push(taken);
      local.set(localName.value, taken);
    }
  }
  const exports = new Map<string, Taken | null>();
  const passesOn: string[] = [];
  for (const { moduleRequest, importName, exportName, localName } of entries) {
    const name = exportName.kind === "Name" ? exportName.name : "default";
    if (moduleRequest === null) {
      const own =
        localName.name === null ? undefined : local.get(localName.name);
      exports.set(name ?? "default", own ?? null);
      continue;
    }
    const from = idOf.get(moduleRequest.value);
    if (from === undefined) return null;
    if (importName.kind === "AllButDefault") passesOn.push(from);
    else {
      exports.set(name ?? "default", {
        module: from,
        name: takenName(importName),
      });
    }
  }
  return { takes, exports, passesOn };
}

function takenName(imported: {
  readonly kind: string;
  readonly name: string | null;
}): Name {
  if (imported.kind === "Default") return "default";
  return imported.kind === "Name" && imported.name !== null
    ? imported.name
    : EVERYTHING;
}

/** Files that need each other, as one way around, or `null` when none do. */
export function loopOfFiles(
  imports: ReadonlyMap<string, ReadonlyArray<string>>,
): ReadonlyArray<string> | null {
  const done = new Set<string>();
  const walk = (
    file: string,
    path: ReadonlyArray<string>,
  ): ReadonlyArray<string> | null => {
    const at = path.indexOf(file);
    if (at !== -1) return [...path.slice(at), file];
    if (done.has(file)) return null;
    for (const next of imports.get(file) ?? []) {
      const loop = walk(next, [...path, file]);
      if (loop !== null) return loop;
    }
    done.add(file);
    return null;
  };
  for (const file of imports.keys()) {
    const loop = walk(file, []);
    if (loop !== null) return loop;
  }
  return null;
}
