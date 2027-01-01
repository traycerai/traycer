/// <reference types="node" />

import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";

/**
 * No module owning PROCESS-SCOPED state may be value-reachable from the worker
 * entry.
 *
 * Separate worker module instances would duplicate appHostCredentialMintFlow's
 * single flight, the RemoteSession cache and the process memory accountant.
 *
 * Every one of them is invisible to an in-process suite, because in-process the
 * "worker" shares the module instance and there is exactly one copy. No
 * behavioural test can find these; only the import graph can.
 *
 * The worker includes installEpicRuntimeCore. Inject EpicRuntimeAccountingPort
 * to keep the accountant import in the main-thread adapter.
 * Keep the allowlists empty to flag known process singletons in the
 * composition.
 */
const WORKER_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
// Ascend seven levels to clients. Stopping at gui-app breaks both aliases and
// can leave the traversal blind to forbidden imports.
const CLIENTS_DIR = path.join(
  WORKER_DIR,
  "..",
  "..",
  "..",
  "..",
  "..",
  "..",
  "..",
);

const PROTOCOL_DIR = path.join(CLIENTS_DIR, "..", "protocol");
const PROTOCOL_PACKAGE = "@traycer/protocol";

/** The list of every host method, with every method's schemas behind it. */
const HOST_REGISTRY = path.join(PROTOCOL_DIR, "src", "host", "registry.ts");

const ENTRY = path.join(WORKER_DIR, "epic-runtime-worker-entry.ts");

/**
 * Walk the reachable runtime separately so a regression in its imports points
 * directly to the runtime.
 */
const RUNTIME_ENTRY = path.join(WORKER_DIR, "..", "epic-replica-runtime.ts");

/**
 * Known process-scoped modules, each with the chain that reaches it.
 *
 * The runtime receives its accountant through a port.
 */
const ALLOWED: ReadonlyMap<string, string> = new Map();

/**
 * The floor under {@link GraphWalk.resolvedAliasCount}. Today's count is 5.
 *
 * Deliberately BELOW the real count and well above zero. The failure this
 * guards - a `CLIENTS_DIR` that points at the wrong directory - takes the
 * count to zero outright rather than decrementing it, because both alias
 * families (`@/` and `@traycer-clients/shared/`) resolve off that one anchor.
 * A floor pinned to the exact count would instead red on any unrelated import
 * being removed, and a pin that reds for uninteresting reasons gets its number
 * bumped without being read.
 */
const MIN_RESOLVED_ALIAS_IMPORTS = 3;

/** Modules that own module-level state and are CORRECT to duplicate per thread. */
const PER_THREAD_OK: readonly string[] = [];

/**
 * Value imports only.
 *
 * `import type X`, and a braced clause whose specifiers are ALL `type`, emit
 * nothing - so they create no module instance and cannot fork a singleton.
 */
function valueImportSpecs(source: string): string[] {
  const specs: string[] = [];
  const withClause =
    /^\s*import\s+(?!type\s)([^;]*?)\s*from\s*["']([^"']+)["']/gm;
  let match = withClause.exec(source);
  while (match !== null) {
    const clause = match[1];
    const braced = /\{([^}]*)\}/s.exec(clause);
    const names =
      braced === null
        ? []
        : braced[1]
            .split(",")
            .map((n) => n.trim())
            .filter((n) => n.length > 0);
    const allTypes =
      names.length > 0 && names.every((n) => n.startsWith("type "));
    if (!allTypes) specs.push(match[2]);
    match = withClause.exec(source);
  }
  const bare = /^\s*import\s+["']([^"']+)["']/gm;
  let sideEffect = bare.exec(source);
  while (sideEffect !== null) {
    specs.push(sideEffect[1]);
    sideEffect = bare.exec(source);
  }
  return specs;
}

/**
 * The sources of `export … from`, which load a module as an import does.
 * `export type` and a braced clause of only `type` names emit nothing.
 */
function valueReexportSpecs(source: string): string[] {
  const clause =
    /^\s*export\s+(\*(?:\s+as\s+\w+)?|\{[^}]*\})\s*from\s*["']([^"']+)["']/gm;
  return [...source.matchAll(clause)]
    .filter(([, names]) => {
      const listed = names
        .replace(/[{}]/g, "")
        .split(",")
        .map((name) => name.trim())
        .filter((name) => name.length > 0);
      return listed.some((name) => !name.startsWith("type "));
    })
    .map((match) => match[2]);
}

const PROTOCOL_EXPORTS: ReadonlyMap<string, string> = new Map(
  Object.entries(
    z
      .object({ exports: z.record(z.string(), z.string()) })
      .parse(
        JSON.parse(
          readFileSync(path.join(PROTOCOL_DIR, "package.json"), "utf8"),
        ),
      ).exports,
  ),
);

function isProtocolSpec(spec: string): boolean {
  return spec === PROTOCOL_PACKAGE || spec.startsWith(`${PROTOCOL_PACKAGE}/`);
}

/**
 * The file `protocol/package.json` exports as `spec`. An exact entry wins, then
 * the pattern with the longest text before its `*`, as Node picks them.
 *
 * Throws where there is none: a protocol import that is silently not followed
 * would make the registry check pass by seeing nothing.
 */
function resolveProtocolSpec(spec: string): string {
  const subpath = `.${spec.slice(PROTOCOL_PACKAGE.length)}`;
  const exact = PROTOCOL_EXPORTS.get(subpath);
  const pattern = [...PROTOCOL_EXPORTS]
    .flatMap(([key, target]) => {
      const star = key.indexOf("*");
      const prefix = key.slice(0, star);
      const suffix = key.slice(star + 1);
      return star !== -1 &&
        subpath.length > prefix.length + suffix.length &&
        subpath.startsWith(prefix) &&
        subpath.endsWith(suffix)
        ? [
            {
              prefix,
              target: target.replace(
                "*",
                subpath.slice(prefix.length, subpath.length - suffix.length),
              ),
            },
          ]
        : [];
    })
    .sort((a, b) => b.prefix.length - a.prefix.length)
    .at(0);
  const target = exact ?? pattern?.target;
  const file =
    target === undefined ? undefined : path.join(PROTOCOL_DIR, target);
  if (file === undefined || !existsSync(file))
    throw new Error(`protocol/package.json exports no file for ${spec}`);
  return file;
}

function resolveSpec(spec: string, from: string): string | null {
  if (isProtocolSpec(spec)) return resolveProtocolSpec(spec);
  let base: string;
  if (spec.startsWith("@/"))
    base = path.join(CLIENTS_DIR, "gui-app/src", spec.slice(2));
  else if (spec.startsWith("@traycer-clients/shared/"))
    base = path.join(
      CLIENTS_DIR,
      "shared",
      spec.slice("@traycer-clients/shared/".length),
    );
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(from), spec);
  else return null;
  for (const candidate of [
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, "index.ts"),
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** By PREDICATE, never a name list - the 4th member must fail here too. */
function ownsProcessState(source: string): boolean {
  const body = source
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join("\n");
  return (
    /^let\s+\w+/m.test(body) ||
    /^const\s+\w+\s*=\s*new (?:Map|Set|WeakMap|WeakSet)\b/m.test(body)
  );
}

interface GraphWalk {
  /** Process-scoped modules found, keyed by module, valued by the chain. */
  readonly stateful: ReadonlyMap<string, string>;
  /**
   * How many WORKSPACE-ALIASED specifiers (`@/`, `@traycer-clients/shared/`)
   * actually resolved to a file on disk.
   *
   * This is the pin's own liveness signal. `resolveSpec` returns `null` for
   * anything it cannot place, and a null is indistinguishable from "this
   * module imports nothing forbidden" - which is precisely how a wrong
   * `CLIENTS_DIR` made the whole walk vacuous while it reported success.
   */
  readonly resolvedAliasCount: number;
}

/** The imports from the entry of a walk to `file`, one per line. */
function chainTo(
  file: string,
  parent: ReadonlyMap<string, string>,
  root: string,
): string {
  const chain: string[] = [];
  let cursor: string | undefined = file;
  while (cursor !== undefined) {
    chain.push(path.relative(root, cursor));
    cursor = parent.get(cursor);
  }
  return chain.reverse().join("\n      -> ");
}

/**
 * Every module that loads with `entry`, protocol's included, valued by the
 * module that brings it in.
 *
 * Apart from {@link walk}, which leaves protocol out: a few protocol modules
 * keep module-level state, and whether each thread may have its own copy is
 * another question than how much code a worker loads.
 */
function loadedWith(entry: string): ReadonlyMap<string, string> {
  const parent = new Map<string, string>();
  const queue: string[] = [entry];
  for (const file of queue) {
    const source = readFileSync(file, "utf8");
    for (const spec of [
      ...valueImportSpecs(source),
      ...valueReexportSpecs(source),
    ]) {
      const resolved = resolveSpec(spec, file);
      if (resolved === null || resolved === entry || parent.has(resolved))
        continue;
      parent.set(resolved, file);
      queue.push(resolved);
    }
  }
  return parent;
}

function walk(entry: string): GraphWalk {
  const parent = new Map<string, string>();
  const seen = new Set<string>([entry]);
  const queue: string[] = [entry];
  let resolvedAliasCount = 0;
  while (queue.length > 0) {
    const file = queue.shift();
    if (file === undefined || !existsSync(file)) continue;
    for (const spec of valueImportSpecs(readFileSync(file, "utf8"))) {
      if (isProtocolSpec(spec)) continue;
      const resolved = resolveSpec(spec, file);
      // Counted per SPECIFIER, not per newly-seen module: a module reached
      // twice still proves its alias resolved both times, and counting only
      // first sights would make the floor drift with graph shape.
      if (resolved !== null && !spec.startsWith(".")) resolvedAliasCount += 1;
      if (resolved !== null && !seen.has(resolved)) {
        seen.add(resolved);
        parent.set(resolved, file);
        queue.push(resolved);
      }
    }
  }
  const stateful = new Map<string, string>();
  for (const file of seen) {
    if (file.includes("__tests__") || file.includes("test-support")) continue;
    if (!ownsProcessState(readFileSync(file, "utf8"))) continue;
    stateful.set(
      path.relative(CLIENTS_DIR, file),
      chainTo(file, parent, CLIENTS_DIR),
    );
  }
  return { stateful, resolvedAliasCount };
}

/**
 * Keep the runtime allowlist empty too. Import StaleHostBindingAuthorityError
 * from its dependency-free leaf for instanceof checks. Importing the registry
 * would pull in the process-wide RemoteSession cache.
 */
const RUNTIME_ALLOWED: ReadonlyMap<string, string> = new Map();

describe("the epic replica runtime's value-import graph", () => {
  it("no longer reaches the process memory accountant - 4e's inversion, pinned", () => {
    // Supply options.accounting from main to keep its singleton out of the
    // worker.
    const found = walk(RUNTIME_ENTRY).stateful;
    const detail = [...found.keys()]
      .filter((file) => !RUNTIME_ALLOWED.has(file))
      .map((file) => `${file}\n      via ${found.get(file) ?? "?"}`)
      .join("\n\n");
    expect(detail).toBe("");
  });

  it("keeps ITS allowlist honest - the recorded chain must still exist", () => {
    // Same anti-rot check as the worker entry's. An entry naming a chain the
    // graph no longer has is permission granted to nothing, and it would wave
    // through the next singleton to appear under that name. When the
    // write-command ruling lands, this test is what tells you to delete the
    // entry rather than leaving it as cover.
    const found = walk(RUNTIME_ENTRY).stateful;
    for (const file of RUNTIME_ALLOWED.keys()) {
      expect(found.has(file)).toBe(true);
    }
  });

  it("resolves its own anchor, so the walk above is not vacuous", () => {
    expect(walk(RUNTIME_ENTRY).resolvedAliasCount).toBeGreaterThanOrEqual(
      MIN_RESOLVED_ALIAS_IMPORTS,
    );
  });
});

describe("the worker entry's value-import graph", () => {
  // A graph pin that resolves nothing is indistinguishable from a clean graph,
  // so the resolver's own success is the thing to assert. Both halves matter:
  // the anchor check fails loudly and exactly on a path change, and the
  // positive count fails if resolution breaks for any other reason.
  it("resolves its own anchor and a positive number of aliased imports", () => {
    // Exact, and immune to how large the graph happens to be.
    expect(existsSync(path.join(CLIENTS_DIR, "gui-app"))).toBe(true);
    expect(existsSync(path.join(CLIENTS_DIR, "shared"))).toBe(true);

    // A floor, not the current count: the graph legitimately grows, and a
    // pin that must be edited on every unrelated import gets edited without
    // being read.
    expect(walk(ENTRY).resolvedAliasCount).toBeGreaterThanOrEqual(
      MIN_RESOLVED_ALIAS_IMPORTS,
    );
  });

  it("reaches no process-scoped module outside the ratchet's allowlist", () => {
    const found = walk(ENTRY).stateful;
    const unexpected = [...found.keys()].filter(
      (file) => !ALLOWED.has(file) && !PER_THREAD_OK.includes(file),
    );
    // The chain, not just the module: "which import pulled it in" is the whole
    // of the fix, and a bare module name sends the reader looking for it.
    const detail = unexpected
      .map((file) => `${file}\n      via ${found.get(file) ?? "?"}`)
      .join("\n\n");
    expect(detail).toBe("");
  });

  it("keeps the allowlist honest - every entry must still be reachable", () => {
    // The other direction, and it is why the allowlist is empty today. An
    // entry naming a module the graph does not reach is a permission granted
    // to nothing, and the next singleton to appear under that name would be
    // waved through. With an empty allowlist this holds vacuously and starts
    // meaning something the moment an entry is added.
    const found = walk(ENTRY).stateful;
    for (const file of ALLOWED.keys()) {
      expect(found.has(file)).toBe(true);
    }
  });
});

describe("the code a task's worker loads", () => {
  it("leaves out the list of every host method", () => {
    const parent = loadedWith(ENTRY);
    // The walk is worth nothing if it cannot see the registry at all.
    expect(existsSync(HOST_REGISTRY)).toBe(true);
    expect(
      [...parent.keys()].filter((file) => file.startsWith(PROTOCOL_DIR)),
    ).not.toEqual([]);

    const chain = parent.has(HOST_REGISTRY)
      ? chainTo(HOST_REGISTRY, parent, path.join(CLIENTS_DIR, ".."))
      : "";
    expect(chain).toBe("");
  });

  it("finds that list where a module does import it", () => {
    const importer = path.join(
      CLIENTS_DIR,
      "shared/host-transport/served-stream-majors.ts",
    );
    expect(loadedWith(importer).get(HOST_REGISTRY)).toBe(importer);
  });
});
