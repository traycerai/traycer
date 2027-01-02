import { z } from "zod";
import type { ToJSONSchemaContext, ToJSONSchemaParams } from "zod/v4/core";
import type { UncheckedVersionedRpcRegistry } from "@traycer/protocol/framework/versioned-rpc-types";
import type { UncheckedVersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";

/**
 * Protocol-surface serialization for the released-peer compatibility gate.
 *
 * A "surface" is a registry reduced to plain JSON: per method, the canonical
 * `{ major, minor }` a peer advertises at the handshake, the installed
 * version/bridge graph the compatibility checkers walk, and a canonicalized
 * JSON Schema per installed version for wire-shape diffing. CI takes the
 * baseline from a release asset or rebuilds it from the released tag, so
 * editing a fixture in the PR cannot change the baseline.
 *
 * BACKFILL CONSTRAINT: this module (and the `dump-protocol-surface.ts` CLI
 * that wraps it) is copied verbatim into checkouts of already-released tags
 * that predate it. Its runtime imports must therefore stay limited to `zod`;
 * type-only imports are erased before execution and are safe. Do not import
 * other framework modules at runtime.
 */

export const SURFACE_FORMAT_VERSION = 2;

/** Version key inside a surface: `"<major>.<minor>"`. */
export function surfaceVersionKey(major: number, minor: number): string {
  return `${major}.${minor}`;
}

export type SurfaceVersion = {
  readonly major: number;
  readonly minor: number;
};

export type SurfaceMajorLine = {
  readonly latestMinor: number;
  readonly installedMinors: readonly number[];
  /** Majors reachable via a unary `downgradePathsFromLatest` bridge. */
  readonly downgradeTargets: readonly number[];
};

/**
 * One method's surface. `schemas` maps `"M.m"` to a record of payload slots
 * (`request`/`response` for unary; `openRequest`/`serverFrame`/`clientFrame`
 * for streams), each a canonicalized JSON Schema. When the dumping tree's zod
 * cannot serialize a schema, the slot holds `{ "$unavailable": <reason> }` and
 * schema-level diffing is skipped for it.
 */
export type SurfaceMethod = {
  readonly canonical: SurfaceVersion;
  readonly majors: Readonly<Record<string, SurfaceMajorLine>>;
  readonly schemas: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
};

export type SurfaceMethodDegrade =
  | { readonly kind: "unsupported" }
  | {
      readonly kind: "fallback";
      readonly to: {
        readonly method: string;
        readonly major: number;
        readonly minor: number;
      };
    };

export type SurfaceOptionalMethod = SurfaceMethod & {
  readonly degrade: SurfaceMethodDegrade | null;
};

export type ProtocolSurface = {
  readonly formatVersion: number;
  /** Unary floor/legacy channel. Missing method names here are fatal. */
  readonly unary: Readonly<Record<string, SurfaceMethod>>;
  /** Unary optional channel. Missing method names here trigger degrade policy. */
  readonly optionalUnary: Readonly<Record<string, SurfaceOptionalMethod>>;
  /** Stream legacy channel. Stream feature detection remains intersection-based. */
  readonly stream: Readonly<Record<string, SurfaceMethod>>;
};

/**
 * The JSON Schema form of the protocol's committed snapshots, of every released
 * tag's `protocol-surface.json`, and of the tag dumps CI compares against is
 * zod 4.4.3's. zod 4.5 and 4.6 changed three things in what the protocol's
 * schemas emit, and `withCanonicalJsonSchemaOverride` puts each back:
 *
 * - An `anyOf` of bare `{ type }` branches becomes a `type` array
 *   (`z.string().nullable()` reads `{ type: ["string", "null"] }`), and an
 *   object intersection folds into one object. Both passes leave a node alone
 *   when it carries a key beyond the ones they fold, so every node gets
 *   `CANONICAL_STAMP`, which `removeCanonicalJsonSchemaStamp` deletes from the
 *   result.
 * - With `io: "input"`, `required` lists a `.catch()` or transform field,
 *   although the parser still accepts a payload without it. The surface
 *   checkers read input `required` as what a receiver accepts, so it again
 *   lists exactly the keys whose schema has no `optin`.
 * - `.startsWith()`, `.endsWith()` and `.includes()` add a `format` named after
 *   the check, next to the `pattern` that already states it. It is dropped.
 *
 * Under zod 4.4.3 none of this changes the output. Here rather than in
 * `json-schema-fingerprint.ts` because this module may import only zod.
 */
const CANONICAL_STAMP = "x-traycer-canonical";

const CHECK_FORMATS: ReadonlySet<string> = new Set([
  "starts_with",
  "ends_with",
  "includes",
]);

export function removeCanonicalJsonSchemaStamp(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      removeCanonicalJsonSchemaStamp(item);
    }
    return;
  }
  if (value !== null && typeof value === "object") {
    Reflect.deleteProperty(value, CANONICAL_STAMP);
    for (const item of Object.values(value)) {
      removeCanonicalJsonSchemaStamp(item);
    }
  }
}

export function withCanonicalJsonSchemaOverride(
  params: ToJSONSchemaParams,
): ToJSONSchemaParams {
  const override = params.override;
  return {
    ...params,
    override: (context) => {
      if (override !== undefined) {
        override(context);
      }
      const json = context.jsonSchema;
      const def = context.zodSchema._zod.def;
      if (
        params.io === "input" &&
        def.type === "object" &&
        json.properties !== undefined
      ) {
        const required = Object.keys(def.shape).filter(
          (key) => def.shape[key]?._zod.optin === undefined,
        );
        if (required.length > 0) {
          json.required = required;
        } else {
          delete json.required;
        }
      }
      if (
        def.type === "string" &&
        typeof json.format === "string" &&
        CHECK_FORMATS.has(json.format)
      ) {
        delete json.format;
      }
      json[CANONICAL_STAMP] = true;
    },
  };
}

function sortKeysDeep(value: unknown, memo: Map<object, unknown>): unknown {
  if (value === null || typeof value !== "object") return value;
  if (memo.has(value)) return memo.get(value);
  if (Array.isArray(value)) {
    const sorted = value.map((item) => sortKeysDeep(item, memo));
    memo.set(value, sorted);
    return sorted;
  }
  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    if (key !== CANONICAL_STAMP) sorted[key] = sortKeysDeep(record[key], memo);
  }
  memo.set(value, sorted);
  return sorted;
}

/**
 * Zod visits each schema once and counts every incoming edge, even from
 * wrappers that disappear when refs are flattened. Walk the definition on
 * its own. An extra edge into any of its descendants could make another
 * root enter the cycle there, changing which schema Zod extracts. Only the
 * definition itself may have extra edges from outside.
 */
function hasSingleEntry(context: ToJSONSchemaContext): boolean {
  for (const [definition, seen] of context.seen) {
    if (seen.defId !== "__schema0") continue;
    const isolated = z.core.initializeContext({
      processors: context.processors,
      io: context.io,
      unrepresentable: context.unrepresentable,
    });
    z.core.processSchema(definition, isolated);
    for (const [child, entry] of isolated.seen) {
      if (child === definition) continue;
      if (
        !Number.isSafeInteger(entry.count) ||
        entry.count < 1 ||
        entry.count !== context.seen.get(child)?.count
      ) {
        return false;
      }
    }
    return true;
  }
  return false;
}

/**
 * Give Zod one graph to visit for all the roots of a method. The synthetic
 * object is only a container. Keep its properties in the override, before
 * Zod's final JSON round trip would expand every shared subtree into copies.
 */
export function batchJsonSchemas(
  roots: readonly z.ZodType[],
  io: "input" | "output",
): Map<z.ZodType, Record<string, unknown>> | null {
  if (roots.length < 2 || typeof z.core?.processSchema !== "function")
    return null;
  const shape = Object.fromEntries(roots.map((schema, i) => [i, schema]));
  const container = z.object(shape);
  let properties: unknown;
  let standalone = false;
  try {
    // Keep Zod's traversal context until we have checked the cycle entries.
    // Classic schemas supply their own processors. Older trees without the
    // core API or a required processor use the standalone converter.
    const traversal = z.core.initializeContext({
      processors: {},
      ...withCanonicalJsonSchemaOverride({
        io,
        unrepresentable: io === "input" ? "any" : "throw",
        override(context) {
          // Metadata can supply its own ids, references or non-JSON values.
          // Leave those to Zod's independent finalization.
          if (
            z.globalRegistry.has(context.zodSchema) ||
            context.zodSchema._zod.toJSONSchema !== undefined
          )
            standalone = true;
          // A catch value can be a Date or another caller-owned object.
          // Never strip a stamp from it or bypass its JSON conversion.
          if (
            context.zodSchema._zod.def.type === "catch" &&
            "default" in context.jsonSchema
          ) {
            const encoded = JSON.stringify({
              default: context.jsonSchema.default,
            });
            const cloned: { default?: unknown } = JSON.parse(encoded);
            if ("default" in cloned)
              context.jsonSchema.default = cloned.default;
            else delete context.jsonSchema.default;
          }
          if (context.zodSchema === container) {
            properties = context.jsonSchema.properties;
            delete context.jsonSchema.properties;
          }
        },
      }),
    });
    z.core.processSchema(container, traversal);
    z.core.extractDefs(traversal, container);
    const batch = asRecord(z.core.finalize(traversal, container));
    const members = asRecord(properties);
    if (standalone || !batch || !members || batch["definitions"] !== undefined)
      return null;

    // Generated definition numbers belong to the document. Only a single
    // shared recursive definition can keep its original number in every
    // document that references it. Otherwise render the roots separately.
    const defs = asRecord(batch["$defs"]);
    if (
      defs &&
      (Object.keys(defs).length !== 1 ||
        !("__schema0" in defs) ||
        !hasSingleEntry(traversal))
    )
      return null;
    const references = new Map<object, boolean>();
    // Only Zod's own schema nodes can refer to the definition. A default
    // value can contain the very same $ref string as ordinary data.
    if (defs) {
      for (const { schema } of traversal.seen.values()) {
        if (schema.$ref === "#/$defs/__schema0") references.set(schema, true);
      }
    }
    function usesDefinition(value: unknown): boolean {
      if (!value || typeof value !== "object") return false;
      const known = references.get(value);
      if (known !== undefined) return known;
      const uses = Object.values(value).some(usesDefinition);
      references.set(value, uses);
      return uses;
    }
    const result = new Map<z.ZodType, Record<string, unknown>>();
    for (const [index, schema] of roots.entries()) {
      const member = asRecord(members[index]);
      // A recursive root refers to itself as "#" when emitted alone.
      if (!member || "$ref" in member) continue;
      const document: Record<string, unknown> = {
        $schema: batch["$schema"],
        ...member,
      };
      if (defs && usesDefinition(member)) document["$defs"] = defs;
      result.set(schema, document);
    }
    return result;
  } catch {
    // The individual conversions retain each slot's own error or sentinel.
    return null;
  }
}

/**
 * Stamped JSON Schema for one zod schema, or an `$unavailable` sentinel
 * when the tree's zod cannot represent it (old zod without `toJSONSchema`, or
 * a schema kind the converter rejects). The sentinel keeps Layer-1 handshake
 * checking fully functional against trees whose schemas cannot be dumped.
 */
function serializeSchema(schema: z.ZodType): unknown {
  // Property read (not a call) so trees whose zod predates `toJSONSchema`
  // degrade to the sentinel instead of throwing at dump time.
  const converter: unknown = z.toJSONSchema;
  if (typeof converter !== "function") {
    return { $unavailable: "zod.toJSONSchema is not available in this tree" };
  }
  try {
    // Wire compatibility concerns what a receiver accepts.
    return (converter as (s: z.ZodType, opts: ToJSONSchemaParams) => unknown)(
      schema,
      withCanonicalJsonSchemaOverride({ unrepresentable: "any", io: "input" }),
    );
  } catch (error) {
    return { $unavailable: `toJSONSchema failed: ${String(error)}` };
  }
}

function serializeSchemas(
  schemas: readonly z.ZodType[],
): Map<z.ZodType, unknown> {
  const unique = [...new Set(schemas)];
  const batch = batchJsonSchemas(unique, "input");
  const memo = new Map<object, unknown>();
  return new Map(
    unique.map((schema) => [
      schema,
      sortKeysDeep(batch?.get(schema) ?? serializeSchema(schema), memo),
    ]),
  );
}

function numberKeys(record: Readonly<Record<number, unknown>>): number[] {
  return Object.keys(record)
    .map(Number)
    .filter((value) => Number.isInteger(value))
    .sort((a, b) => a - b);
}

type UnarySchemaCarrier = {
  readonly requestSchema: z.ZodType;
  readonly responseSchema: z.ZodType;
};

type StreamSchemaCarrier = {
  readonly openRequestSchema: z.ZodType;
  readonly serverFrameSchema: z.ZodType;
  readonly clientFrameSchema: z.ZodType;
};

function buildMethodSurface(
  majors: Readonly<
    Record<
      number,
      {
        readonly latestMinor: number;
        readonly versions: Readonly<
          Record<number, { readonly contract: object }>
        >;
        readonly downgradeTargets: readonly number[];
      }
    >
  >,
  schemaSlots: (contract: object) => Record<string, z.ZodType>,
): SurfaceMethod {
  const majorKeys = numberKeys(majors);
  const highestMajor = majorKeys[majorKeys.length - 1];
  const majorLines: Record<string, SurfaceMajorLine> = {};
  const slots: Record<string, Record<string, z.ZodType>> = {};

  for (const major of majorKeys) {
    const line = majors[major];
    const installedMinors = numberKeys(line.versions);
    majorLines[String(major)] = {
      latestMinor: line.latestMinor,
      installedMinors,
      downgradeTargets: line.downgradeTargets,
    };
    for (const minor of installedMinors) {
      slots[surfaceVersionKey(major, minor)] = schemaSlots(
        line.versions[minor].contract,
      );
    }
  }

  const serialized = serializeSchemas(
    Object.values(slots).flatMap((slot) => Object.values(slot)),
  );
  const schemas: Record<string, Record<string, unknown>> = {};
  for (const [version, slot] of Object.entries(slots)) {
    schemas[version] = {};
    for (const [name, schema] of Object.entries(slot)) {
      schemas[version][name] = serialized.get(schema);
    }
  }

  return {
    canonical: {
      major: highestMajor,
      minor: majors[highestMajor].latestMinor,
    },
    majors: majorLines,
    schemas,
  };
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Readonly<Record<string, unknown>>;
}

function buildDegradeSurface(
  method: string,
  methodRegistry: UncheckedVersionedRpcRegistry[string],
): SurfaceMethodDegrade | null {
  const degrade = methodRegistry.degrade;
  if (degrade === undefined) {
    return null;
  }
  if (degrade.kind === "unsupported") {
    return { kind: "unsupported" };
  }
  if (degrade.kind !== "fallback") {
    throw new Error(`Unknown degrade kind for method '${method}'`);
  }
  const target = asRecord(degrade.to);
  if (
    target === null ||
    typeof target["method"] !== "string" ||
    typeof target["major"] !== "number" ||
    typeof target["minor"] !== "number"
  ) {
    throw new Error(
      `Fallback degrade for method '${method}' has invalid target`,
    );
  }
  return {
    kind: "fallback",
    to: {
      method: target["method"],
      major: target["major"],
      minor: target["minor"],
    },
  };
}

/**
 * Reduces the live unary + stream registries to a plain-JSON protocol
 * surface. Accepts the unchecked structural registry shapes so both the
 * validated branded registries and raw literals (tests) can be passed.
 */
export function buildProtocolSurface(args: {
  readonly unary: UncheckedVersionedRpcRegistry;
  readonly unaryFloorMethodNames: readonly string[];
  readonly stream: UncheckedVersionedStreamRpcRegistry;
}): ProtocolSurface {
  const unaryFloorMethods = new Set(args.unaryFloorMethodNames);
  const unary: Record<string, SurfaceMethod> = {};
  const optionalUnary: Record<string, SurfaceOptionalMethod> = {};
  for (const method of Object.keys(args.unary).sort()) {
    const methodRegistry = args.unary[method];
    const majors: Record<
      number,
      {
        latestMinor: number;
        versions: Record<number, { contract: object }>;
        downgradeTargets: readonly number[];
      }
    > = {};
    for (const major of numberKeys(methodRegistry)) {
      const line = methodRegistry[major];
      majors[major] = {
        latestMinor: line.latestMinor,
        versions: line.versions,
        downgradeTargets: numberKeys(line.downgradePathsFromLatest),
      };
    }
    const surface = buildMethodSurface(majors, (contract) => {
      const carrier = contract as UnarySchemaCarrier;
      return {
        request: carrier.requestSchema,
        response: carrier.responseSchema,
      };
    });
    if (unaryFloorMethods.has(method)) {
      unary[method] = surface;
    } else {
      optionalUnary[method] = {
        ...surface,
        degrade: buildDegradeSurface(method, methodRegistry),
      };
    }
  }

  const stream: Record<string, SurfaceMethod> = {};
  for (const method of Object.keys(args.stream).sort()) {
    const methodRegistry = args.stream[method];
    const majors: Record<
      number,
      {
        latestMinor: number;
        versions: Record<number, { contract: object }>;
        downgradeTargets: readonly number[];
      }
    > = {};
    for (const major of numberKeys(methodRegistry)) {
      const line = methodRegistry[major];
      majors[major] = {
        latestMinor: line.latestMinor,
        versions: line.versions,
        // Stream major selection uses the installed-major lines themselves,
        // rather than unary-style payload downgrade paths.
        downgradeTargets: [],
      };
    }
    stream[method] = buildMethodSurface(majors, (contract) => {
      const carrier = contract as StreamSchemaCarrier;
      return {
        openRequest: carrier.openRequestSchema,
        serverFrame: carrier.serverFrameSchema,
        clientFrame: carrier.clientFrameSchema,
      };
    });
  }

  return {
    formatVersion: SURFACE_FORMAT_VERSION,
    unary,
    optionalUnary,
    stream,
  };
}
