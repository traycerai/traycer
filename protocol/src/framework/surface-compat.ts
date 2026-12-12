import { z } from "zod";
import {
  surfaceVersionKey,
  type ProtocolSurface,
  type SurfaceMethod,
  type SurfaceMethodDegrade,
  type SurfaceOptionalMethod,
  type SurfaceVersion,
} from "@traycer/protocol/framework/surface-build";

/**
 * Released-peer compatibility oracle over dumped protocol surfaces.
 *
 * Compares the working tree's surface ("mine") against a surface dumped from
 * an immutable released tag ("theirs") and reports every way a peer running
 * that release would fail against a peer built from this tree. Severities
 * mirror the SHIPPED transports' actual behavior:
 *
 * - **fatal** (unary handshake): a `/rpc` method name present on one side
 *   only, or canonical versions neither side can bridge. The unary open-frame
 *   check is fail-closed for the whole connection
 *   (`compatibility-checker.check`), so these kill every RPC. Never
 *   exceptable.
 * - **breaking** (blocking, exceptable): released peers lose something they
 *   shipped with - a stream method or optional unary method removed, or
 *   either one version-unbridgeable (both are negotiated per method and
 *   degrade, so this is a feature outage rather than a dead connection), or
 *   a same-version wire-schema
 *   change that makes existing payloads unparseable (removed/renamed
 *   properties, required-set changes, removed enum values or union variants,
 *   structural type changes).
 * - **advisory** (reported, non-blocking): additive growth that cannot break a
 *   released peer's strict decode of what it already receives - new stream
 *   methods, and enum-value / union-variant additions on **client→host**
 *   slots (`request`, `openRequest`, `clientFrame`). An old peer never emits
 *   the new value; a new peer sending it to an old host fails per-call with
 *   a clear upgrade path.
 * - **breaking** (for additions): enum-value / union-variant additions at a
 *   released negotiated version on **host→client** slots (`response`,
 *   `serverFrame`) - catalogs and broadcast frames a released client
 *   strict-decodes unconditionally. Fix by freezing the shipped line and
 *   opening a new major with downgrade bridges that drop the new values
 *   (amp 003d7586 / devin 407d110 template).
 * - **breaking** (for additions, same rule as above): a brand-new PROPERTY
 *   KEY added at a released version on a host→client slot, even when it is
 *   parse-tolerant (optional, or `.catch()`/default-backed). Tolerance makes
 *   the schema-level parse succeed; it says nothing about whether the
 *   released peer's wire payload ever carries the key, and nothing about
 *   whether every consumer actually runs that parse before touching the
 *   field (the providers.list #258 incident: `profiles: z.array(...).catch([])`
 *   landed on the live 3.0 line, the gate credited the tolerance, and the
 *   untouched-by-parse transport delivered `undefined` to code typed as if
 *   the field were always populated). Mirrored on **client→host** slots as
 *   **advisory**: a released host simply ignores the unrecognized key.
 *
 * Paths that are deliberately catalog-gated (additive ids safe only because a
 * negotiated catalog already gated the client) are encoded as static policy
 * in `compat-exceptions.json` — id-agnostic method/path patterns, not a
 * per-change review mechanism (see `compatExceptionsFileSchema`).
 *
 * Pure data-in/data-out - no registry imports - so a single checker built
 * from the PR tree can adjudicate surfaces dumped from arbitrary old tags.
 * `surface-compat.test.ts` pins its bridging verdicts to the real
 * `compatibility-checker`/`stream-compat` oracles so the mirror cannot drift.
 */

const surfaceVersionSchema = z.object({
  major: z.number().int(),
  minor: z.number().int(),
});

const surfaceMajorLineSchema = z.object({
  latestMinor: z.number().int(),
  installedMinors: z.array(z.number().int()),
  downgradeTargets: z.array(z.number().int()),
});

const surfaceMethodSchema = z.object({
  canonical: surfaceVersionSchema,
  majors: z.record(z.string(), surfaceMajorLineSchema),
  schemas: z.record(z.string(), z.record(z.string(), z.unknown())),
});

const surfaceMethodDegradeSchema: z.ZodType<SurfaceMethodDegrade> =
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("unsupported") }),
    z.object({
      kind: z.literal("fallback"),
      to: z.object({
        method: z.string().min(1),
        major: z.number().int(),
        minor: z.number().int(),
      }),
    }),
  ]);

const surfaceOptionalMethodSchema: z.ZodType<SurfaceOptionalMethod> =
  surfaceMethodSchema.extend({
    degrade: surfaceMethodDegradeSchema.nullable(),
  });

/** Boundary parser for surface JSON files produced by `dump-protocol-surface.ts`. */
export const protocolSurfaceSchema = z.object({
  formatVersion: z.number().int(),
  unary: z.record(z.string(), surfaceMethodSchema),
  optionalUnary: z.record(z.string(), surfaceOptionalMethodSchema).default({}),
  stream: z.record(z.string(), surfaceMethodSchema),
  /**
   * The client epoch the dumped tree declared; `null` for a surface dumped
   * before surfaces carried it. Every such surface comes from a tree below
   * epoch 4, the first epoch whose released floor differs.
   */
  clientCompatibilityEpoch: z
    .number()
    .int()
    .positive()
    .nullable()
    .default(null),
});

/** A surface file as read back, with the epoch of the tree it was dumped from. */
export type ParsedProtocolSurface = z.infer<typeof protocolSurfaceSchema>;

export type SurfaceFamily = "unary" | "stream";

export const compatExceptionSchema = z.object({
  family: z.enum(["unary", "stream"]),
  /**
   * Exact method name, or a narrow glob: `*` matches any characters within a
   * single method-name segment (no `.`). Examples: `providers.set*`,
   * `agent.gui.listModels`. Do not use a glob that would match the full
   * catalog methods (`agent.gui.listHarnesses`, `agent.list`, `providers.list`)
   * for host→client slots - those must always block (validated on load).
   */
  method: z.string().min(1),
  /**
   * `"M.m"` version key, or `"*"` to match any negotiated version.
   */
  version: z.string().min(1),
  /**
   * Payload slot: request/response (unary) or openRequest/serverFrame/clientFrame (stream).
   * `null` together with a `null` path names the method-level verdict instead
   * of a schema path: an optional method whose canonical major cannot bridge a
   * released peer's, or that this tree removed. Such an entry must name one
   * exact method, and is the only entry a catalog method may take.
   */
  payload: z.string().min(1).nullable(),
  /**
   * Finding path glob. Path segments are `.`-separated with bracket depth
   * respected (`anyOf[{...}]` is one segment). `*` matches one segment (and
   * also works as a within-segment wildcard when the segment pattern itself
   * contains `*`, e.g. `anyOf[*]`). `**` matches zero or more segments.
   * `null` only with a `null` payload (see `payload`).
   */
  path: z.string().min(1).nullable(),
  reason: z.string().min(1),
});
export type CompatException = z.infer<typeof compatExceptionSchema>;

/**
 * Host→client catalog methods whose response (or equivalent) enum/union
 * growth at a released version must NEVER be grandfathered. Adding an
 * exception that matches these for host→client payloads is a load-time error.
 * A method-level entry is not one: it excepts dropping the whole method.
 */
export const CATALOG_HOST_TO_CLIENT_METHODS = [
  "agent.gui.listHarnesses",
  "agent.list",
  "providers.list",
] as const;

export const HOST_TO_CLIENT_PAYLOADS = ["response", "serverFrame"] as const;

export const CLIENT_TO_HOST_PAYLOADS = [
  "request",
  "openRequest",
  "clientFrame",
] as const;

// Widened readonly views so membership checks derive from the canonical
// arrays above without duplicating literals or asserting tuple element types.
const hostToClientPayloadNames: readonly string[] = HOST_TO_CLIENT_PAYLOADS;
const clientToHostPayloadNames: readonly string[] = CLIENT_TO_HOST_PAYLOADS;
const catalogHostToClientMethodNames: readonly string[] =
  CATALOG_HOST_TO_CLIENT_METHODS;

export const compatExceptionsFileSchema = z.object({
  exceptions: z.array(compatExceptionSchema),
});
export type CompatExceptionsFile = z.infer<typeof compatExceptionsFileSchema>;

export type CompatSeverity = "fatal" | "blocking" | "breaking" | "advisory";

export type CompatFinding = {
  readonly family: SurfaceFamily;
  readonly method: string;
  readonly severity: CompatSeverity;
  /** `"M.m"` for schema findings; null for handshake findings. */
  readonly version: string | null;
  readonly payload: string | null;
  /** JSON-schema path for schema findings; null for handshake findings. */
  readonly path: string | null;
  readonly detail: string;
  /** True when a reviewed exception suppresses this finding. */
  readonly excepted: boolean;
};

export type SurfaceCompatibilityResult = {
  readonly findings: readonly CompatFinding[];
  /**
   * Fatal/breaking findings not covered by an exception - non-empty means
   * incompatible. Advisory findings never block.
   */
  readonly blocking: readonly CompatFinding[];
};

function formatVersionValue(version: SurfaceVersion): string {
  return `${version.major}.${version.minor}`;
}

/**
 * Mirror of `compatibility-checker.canBridgeFromMySide`, driven by dumped
 * surface data instead of a live registry.
 */
function canBridgeUnaryFromSurface(
  mine: SurfaceMethod,
  myVersion: SurfaceVersion,
  theirVersion: SurfaceVersion,
): boolean {
  if (
    myVersion.major === theirVersion.major &&
    myVersion.minor === theirVersion.minor
  ) {
    return true;
  }
  if (myVersion.major < theirVersion.major) {
    return true;
  }
  const line = mine.majors[String(myVersion.major)];
  if (line === undefined) {
    return false;
  }
  if (myVersion.major === theirVersion.major) {
    if (myVersion.minor < theirVersion.minor) {
      return true;
    }
    return line.installedMinors.includes(theirVersion.minor);
  }
  return line.downgradeTargets.includes(theirVersion.major);
}

/** The highest major both dumped surfaces still install a line for. */
function highestSharedSurfaceMajor(
  mine: SurfaceMethod,
  theirs: SurfaceMethod,
): number | null {
  let highest: number | null = null;
  for (const key of Object.keys(mine.majors)) {
    const major = Number(key);
    if (!Number.isInteger(major)) continue;
    if (theirs.majors[key] === undefined) continue;
    if (highest === null || major > highest) highest = major;
  }
  return highest;
}

function highestInstalledMinor(minors: readonly number[]): number | null {
  let highest: number | null = null;
  for (const minor of minors) {
    if (highest === null || minor > highest) highest = minor;
  }
  return highest;
}

/**
 * Whether the two surfaces can actually talk on `major`.
 *
 * Each side selects its OWN newest installed minor on the shared line (see
 * `capability-manifest.selectConnectionManifestForPeer`), so the older of the
 * two is what gets spoken, and the newer side has to still install it.
 * Identical in substance to the same-major branch below - deliberately, since
 * that is the check the cross-major path was missing.
 */
function surfaceLinesBridgeOnMajor(
  mine: SurfaceMethod,
  theirs: SurfaceMethod,
  major: number,
): boolean {
  const myLine = mine.majors[String(major)];
  const theirLine = theirs.majors[String(major)];
  if (myLine === undefined || theirLine === undefined) return false;
  const myMinor = highestInstalledMinor(myLine.installedMinors);
  const theirMinor = highestInstalledMinor(theirLine.installedMinors);
  if (myMinor === null || theirMinor === null) return false;
  // We are the older (or equal) side: additive-minors makes the frames we
  // author parse against whatever they grew on top.
  if (myMinor <= theirMinor) return true;
  return myLine.installedMinors.includes(theirMinor);
}

/**
 * Mirror of `stream-compat.canBridgeStream` over two dumped surfaces.
 *
 * A canonical-major skew bridges when both surfaces retain a shared major AND
 * that shared LINE can still carry the minor the older side will speak.
 * Retaining a major says nothing about which of its minors survive: keeping
 * the `v1` line while deleting released `v1.0` used to pass here, and at
 * runtime the released peer was then rejected at subscribe time. Unlike the
 * live handshake - where a peer's minor on a non-canonical major is simply
 * not in the manifest - both surfaces are dumped here, so this side CAN check
 * it, and does.
 */
function canBridgeStreamFromSurface(
  mine: SurfaceMethod,
  myVersion: SurfaceVersion,
  theirVersion: SurfaceVersion,
  theirs: SurfaceMethod,
): boolean {
  if (myVersion.major !== theirVersion.major) {
    const shared = highestSharedSurfaceMajor(mine, theirs);
    if (shared === null) return false;
    return surfaceLinesBridgeOnMajor(mine, theirs, shared);
  }
  if (myVersion.minor <= theirVersion.minor) {
    return true;
  }
  const line = mine.majors[String(myVersion.major)];
  if (line === undefined) {
    return false;
  }
  return line.installedMinors.includes(theirVersion.minor);
}

type JsonObjectSchema = {
  readonly properties: Readonly<Record<string, unknown>>;
  readonly required: readonly string[];
};

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Readonly<Record<string, unknown>>;
}

function asObjectSchema(value: unknown): JsonObjectSchema | null {
  const record = asRecord(value);
  if (record === null || record["type"] !== "object") {
    return null;
  }
  const properties = asRecord(record["properties"]);
  if (properties === null) {
    return null;
  }
  const required = record["required"];
  const requiredList = Array.isArray(required)
    ? required.filter((entry): entry is string => typeof entry === "string")
    : [];
  return { properties, required: requiredList };
}

function asEnumValues(value: unknown): readonly unknown[] | null {
  const record = asRecord(value);
  if (record === null) {
    return null;
  }
  const values = record["enum"];
  return Array.isArray(values) ? values : null;
}

function isUnavailableSentinel(value: unknown): boolean {
  const record = asRecord(value);
  return record !== null && record["$unavailable"] !== undefined;
}

function asArraySchema(value: unknown): unknown | null {
  const record = asRecord(value);
  if (record === null || record["type"] !== "array") {
    return null;
  }
  return record["items"] ?? null;
}

function asAnyOfVariants(value: unknown): readonly unknown[] | null {
  const record = asRecord(value);
  if (record === null) {
    return null;
  }
  const variants = record["anyOf"] ?? record["oneOf"];
  return Array.isArray(variants) ? variants : null;
}

/**
 * Stable identity for a union variant so the two sides' variants can be
 * paired for recursive diffing. Discriminated-union variants are identified
 * by their const-valued properties (e.g. `kind: "user_message"`); other
 * variants (nullable arms, primitive unions) fall back to their JSON-Schema
 * `type`. Returns null when signatures do not uniquely identify variants on
 * either side - the caller then falls back to whole-value comparison.
 */
/** Browser-safe FNV-1a hash for capping unwieldy variant signatures. */
function shortHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

function variantSignature(variant: unknown): string {
  const record = asRecord(variant);
  if (record === null) {
    return stableStringify(variant);
  }
  if (record["const"] !== undefined) {
    return `const:${stableStringify(record["const"])}`;
  }
  if (Array.isArray(record["anyOf"]) || Array.isArray(record["oneOf"])) {
    // A nested union arm (e.g. the non-null side of a nullable union). One
    // such arm per side is the norm; recursion pairs its inner variants.
    return "anyOf";
  }
  const properties = asRecord(record["properties"]);
  if (properties !== null) {
    const consts: Record<string, unknown> = {};
    for (const key of Object.keys(properties)) {
      const property = asRecord(properties[key]);
      if (property !== null && property["const"] !== undefined) {
        consts[key] = property["const"];
      }
    }
    if (Object.keys(consts).length > 0) {
      const signature = stableStringify(consts);
      return signature.length > 64 ? `sig:${shortHash(signature)}` : signature;
    }
    return "object";
  }
  const type = record["type"];
  if (typeof type === "string") {
    return `type:${type}`;
  }
  const fallback = stableStringify(variant);
  return fallback.length > 64 ? `sig:${shortHash(fallback)}` : fallback;
}

type VariantMatch = {
  readonly pairs: readonly {
    readonly signature: string;
    readonly theirs: unknown;
    readonly mine: unknown;
  }[];
  readonly removedFromMine: readonly string[];
  readonly addedInMine: readonly string[];
};

function matchVariants(
  theirs: readonly unknown[],
  mine: readonly unknown[],
): VariantMatch | null {
  const theirBySignature = new Map<string, unknown>();
  for (const variant of theirs) {
    const signature = variantSignature(variant);
    if (theirBySignature.has(signature)) {
      return null;
    }
    theirBySignature.set(signature, variant);
  }
  const mineBySignature = new Map<string, unknown>();
  for (const variant of mine) {
    const signature = variantSignature(variant);
    if (mineBySignature.has(signature)) {
      return null;
    }
    mineBySignature.set(signature, variant);
  }
  const pairs: { signature: string; theirs: unknown; mine: unknown }[] = [];
  const removedFromMine: string[] = [];
  for (const [signature, theirVariant] of theirBySignature) {
    const mineVariant = mineBySignature.get(signature);
    if (mineVariant === undefined) {
      removedFromMine.push(signature);
      continue;
    }
    pairs.push({ signature, theirs: theirVariant, mine: mineVariant });
  }
  const addedInMine = [...mineBySignature.keys()].filter(
    (signature) => !theirBySignature.has(signature),
  );
  return { pairs, removedFromMine, addedInMine };
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  const record = asRecord(value);
  if (record !== null) {
    const body = Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
      .join(",");
    return `{${body}}`;
  }
  return JSON.stringify(value);
}

/** True when this payload slot is host→client (unconditionally decoded by clients). */
export function isHostToClientPayload(payload: string | null): boolean {
  return payload !== null && hostToClientPayloadNames.includes(payload);
}

/** True when this payload slot is client→host. */
export function isClientToHostPayload(payload: string | null): boolean {
  return payload !== null && clientToHostPayloadNames.includes(payload);
}

/**
 * Split a finding path into segments, treating `.` inside `[...]` as part of
 * the segment (so `anyOf[{...nested...}]` is one segment).
 */
export function splitPathSegments(path: string): string[] {
  const segments: string[] = [];
  let current = "";
  let depth = 0;
  for (const char of path) {
    if (char === "[") {
      depth += 1;
      current += char;
      continue;
    }
    if (char === "]") {
      depth = Math.max(0, depth - 1);
      current += char;
      continue;
    }
    if (char === "." && depth === 0) {
      segments.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  if (current.length > 0 || path.endsWith(".")) {
    segments.push(current);
  }
  return segments;
}

function matchSegmentGlob(pattern: string, segment: string): boolean {
  // Within a segment, `*` matches any characters (including empty).
  let regex = "^";
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i];
    if (char === "*") {
      regex += ".*";
      continue;
    }
    if ("\\.^$+?()[]{}|".includes(char)) {
      regex += `\\${char}`;
      continue;
    }
    regex += char;
  }
  regex += "$";
  return new RegExp(regex).test(segment);
}

/**
 * Match a path against a glob. `*` = one segment (with within-segment `*`
 * wildcards), `**` = zero or more segments.
 */
export function matchPathGlob(pattern: string, path: string): boolean {
  const patternSegments = splitPathSegments(pattern);
  const pathSegments = splitPathSegments(path);

  function matchAt(pi: number, si: number): boolean {
    if (pi === patternSegments.length) {
      return si === pathSegments.length;
    }
    const pat = patternSegments[pi];
    if (pat === "**") {
      // Consume zero or more path segments.
      if (pi === patternSegments.length - 1) return true;
      for (let next = si; next <= pathSegments.length; next += 1) {
        if (matchAt(pi + 1, next)) return true;
      }
      return false;
    }
    if (si === pathSegments.length) return false;
    if (!matchSegmentGlob(pat, pathSegments[si])) return false;
    return matchAt(pi + 1, si + 1);
  }

  return matchAt(0, 0);
}

/** Method name glob: `*` matches any run of characters that is not `.`. */
export function matchMethodGlob(pattern: string, method: string): boolean {
  let regex = "^";
  for (const char of pattern) {
    if (char === "*") {
      regex += "[^.]*";
      continue;
    }
    if ("\\.^$+?()[]{}|".includes(char)) {
      regex += `\\${char}`;
      continue;
    }
    regex += char;
  }
  regex += "$";
  return new RegExp(regex).test(method);
}

export function matchVersionGlob(
  pattern: string,
  version: string | null,
): boolean {
  if (pattern === "*") return true;
  return pattern === version;
}

/**
 * A verdict about a whole method - removed, or its canonicals unbridgeable -
 * rather than about a payload slot's schema: no payload and no path.
 */
function isMethodLevel(entry: {
  readonly payload: string | null;
  readonly path: string | null;
}): boolean {
  return entry.payload === null && entry.path === null;
}

/**
 * Whether an exception entry matches a finding. Uses method/path/version
 * globs; family and payload must match exactly.
 */
export function exceptionMatchesFinding(
  exception: CompatException,
  finding: {
    readonly family: SurfaceFamily;
    readonly method: string;
    readonly severity: CompatSeverity;
    readonly version: string | null;
    readonly payload: string | null;
    readonly path: string | null;
  },
): boolean {
  // Oracle-boundary hard rule: catalog host→client findings can never be
  // excepted - not even by a hand-built exceptions array that never went
  // through parseCompatExceptionsFile. Unrecognized payload slots count as
  // host→client (fail closed). A method-level verdict carries no payload: it
  // says released peers lose the whole method, and only an exact
  // method-level entry reaches it below.
  if (
    !isMethodLevel(finding) &&
    !isClientToHostPayload(finding.payload) &&
    catalogHostToClientMethodNames.includes(finding.method)
  ) {
    return false;
  }
  if (exception.family !== finding.family) return false;
  if (exception.payload !== finding.payload) return false;
  // A method-level verdict carries no path. Only a method-level entry naming
  // exactly this method reaches it; a path entry never does.
  if (finding.path === null || exception.path === null) {
    return (
      finding.path === null &&
      exception.path === null &&
      exception.method === finding.method &&
      matchVersionGlob(exception.version, finding.version)
    );
  }
  if (!matchMethodGlob(exception.method, finding.method)) return false;
  if (!matchVersionGlob(exception.version, finding.version)) return false;
  return matchPathGlob(exception.path, finding.path);
}

/**
 * Reject exception files that would grandfather host→client catalog growth.
 * Returns human-readable problems (empty = ok).
 */
export function validateCompatExceptions(
  exceptions: readonly CompatException[],
): string[] {
  const problems: string[] = [];
  for (const exception of exceptions) {
    if ((exception.payload === null) !== (exception.path === null)) {
      problems.push(
        `exception for ${JSON.stringify(exception.method)} sets only one of payload and path to null - a method-level entry sets both`,
      );
    }
    if (exception.path === null && exception.method.includes("*")) {
      problems.push(
        `method-level exception ${JSON.stringify(exception.method)} uses a glob - it must name one exact method`,
      );
    }
    // Only known client→host slots and method-level entries are exempt from
    // the catalog ban; unrecognized payload names count as host→client (fail
    // closed). A method-level entry names one exact method (checked above).
    if (isClientToHostPayload(exception.payload) || isMethodLevel(exception)) {
      continue;
    }
    for (const catalogMethod of CATALOG_HOST_TO_CLIENT_METHODS) {
      if (matchMethodGlob(exception.method, catalogMethod)) {
        problems.push(
          `exception method pattern ${JSON.stringify(exception.method)} matches catalog method ${catalogMethod} for host→client payload ${exception.payload} - catalog response growth must never be grandfathered`,
        );
      }
    }
  }
  return problems;
}

export function parseCompatExceptionsFile(raw: unknown): CompatExceptionsFile {
  const parsed = compatExceptionsFileSchema.parse(raw);
  const problems = validateCompatExceptions(parsed.exceptions);
  if (problems.length > 0) {
    throw new Error(
      `invalid compat-exceptions.json:\n${problems.map((p) => `  - ${p}`).join("\n")}`,
    );
  }
  return parsed;
}

const HOST_TO_CLIENT_ADDITION_HINT =
  "freeze the shipped line and open a new major with downgrade bridges that drop the new values (amp 003d7586 / devin 407d110 template); for genuinely catalog-gated growth on non-catalog methods, encode the path in protocol/scripts/compat/compat-exceptions.json";

type SchemaDivergence = {
  readonly path: string;
  readonly detail: string;
  readonly severity: "breaking" | "advisory";
};

function joinPath(parent: string, segment: string): string {
  return parent.length === 0 ? segment : `${parent}.${segment}`;
}

/**
 * Directional-safety diff between the released schema (`theirs`) and the
 * working tree's schema (`mine`) for the SAME negotiated version. Because a
 * registry ships on both ends, every reported divergence is one that breaks
 * at least one deployment direction:
 *
 * - required-set changes break the side that omits the newly-required (or
 *   still-requires the now-optional-and-omitted) property;
 * - a property added as REQUIRED breaks released senders that don't produce it;
 * - removing a property the released side requires breaks released receivers;
 * - enum value-set changes break whichever released side parses the value
 *   the other side no longer/newly produces;
 * - any other structural change (type, items, variants) must be deep-equal.
 */
function diffSchemasAtSameVersion(
  theirs: unknown,
  mine: unknown,
  path: string,
  hostToClient: boolean,
): SchemaDivergence[] {
  if (isUnavailableSentinel(theirs) || isUnavailableSentinel(mine)) {
    // One side could not serialize this schema - nothing to compare. Layer-1
    // handshake checking still applies to the method.
    return [];
  }

  const theirObject = asObjectSchema(theirs);
  const mineObject = asObjectSchema(mine);
  if (theirObject !== null && mineObject !== null) {
    const divergences: SchemaDivergence[] = [];
    const theirRequired = new Set(theirObject.required);
    const mineRequired = new Set(mineObject.required);

    for (const property of Object.keys(theirObject.properties)) {
      const propertyPath = joinPath(path, `properties.${property}`);
      if (!(property in mineObject.properties)) {
        if (theirRequired.has(property)) {
          divergences.push({
            path: propertyPath,
            severity: "breaking",
            detail:
              "property required by the released schema was removed - payloads built from this tree omit it and released peers fail to parse them",
          });
        }
        // Removing a property the released side treats as optional is safe:
        // released senders' extra key is stripped, released receivers accept
        // its absence.
        continue;
      }
      if (theirRequired.has(property) && !mineRequired.has(property)) {
        divergences.push({
          path: propertyPath,
          severity: "breaking",
          detail:
            "property demoted from required to optional - payloads built from this tree may omit it and released peers fail to parse them",
        });
      }
      if (!theirRequired.has(property) && mineRequired.has(property)) {
        divergences.push({
          path: propertyPath,
          severity: "breaking",
          detail:
            "property promoted from optional to required - released peers may omit it and this tree fails to parse their payloads",
        });
      }
      divergences.push(
        ...diffSchemasAtSameVersion(
          theirObject.properties[property],
          mineObject.properties[property],
          propertyPath,
          hostToClient,
        ),
      );
    }

    for (const property of Object.keys(mineObject.properties)) {
      if (property in theirObject.properties) {
        continue;
      }
      const propertyPath = joinPath(path, `properties.${property}`);
      if (mineRequired.has(property)) {
        divergences.push({
          path: propertyPath,
          severity: "breaking",
          detail:
            "new property added as required - released peers do not produce it and this tree fails to parse their payloads",
        });
        continue;
      }
      // A tolerated addition (optional, or backed by .catch()/default) is
      // schema-parse-safe but is still a same-version wire-shape change on an
      // already-released line: the key genuinely does not exist on the
      // released peer's wire. This is the exact shape of the providers.list
      // incident - `profiles: z.array(...).catch([])` landed on the live 3.0
      // line without a version bump, the gate credited the tolerance and
      // passed, and the client transport (which did not parse responses at
      // the time) never ran the catch default, so code typed as if the field
      // is always populated read `undefined` at runtime against released
      // 1.1.5/1.1.6 hosts. `.catch()`/optional tolerance is parse-time
      // hardening only, not a versioning mechanism - see the "Conventions
      // going forward" note in the fix's decision log.
      if (hostToClient) {
        divergences.push({
          path: propertyPath,
          severity: "breaking",
          detail: `new property added (tolerated via optional/.catch()/default) at a released version on a host→client slot - a released peer's wire payload never carries this key, so any consumer that assumes it is always populated reads undefined; ${HOST_TO_CLIENT_ADDITION_HINT}`,
        });
      } else {
        divergences.push({
          path: propertyPath,
          severity: "advisory",
          detail:
            "new property added (tolerated via optional/.catch()/default) at a released version on a client→host slot - safe because a released host ignores unrecognized request fields; still prefer a minor bump so the field's presence stays a version fact instead of a runtime coin flip",
        });
      }
    }

    return divergences;
  }

  const theirArray = asArraySchema(theirs);
  const mineArray = asArraySchema(mine);
  if (theirArray !== null && mineArray !== null) {
    return diffSchemasAtSameVersion(
      theirArray,
      mineArray,
      joinPath(path, "items"),
      hostToClient,
    );
  }

  const theirVariants = asAnyOfVariants(theirs);
  const mineVariants = asAnyOfVariants(mine);
  if (theirVariants !== null && mineVariants !== null) {
    const matched = matchVariants(theirVariants, mineVariants);
    if (matched !== null) {
      const divergences: SchemaDivergence[] = [];
      for (const pair of matched.pairs) {
        divergences.push(
          ...diffSchemasAtSameVersion(
            pair.theirs,
            pair.mine,
            joinPath(path, `anyOf[${pair.signature}]`),
            hostToClient,
          ),
        );
      }
      for (const signature of matched.removedFromMine) {
        divergences.push({
          path: joinPath(path, `anyOf[${signature}]`),
          severity: "breaking",
          detail:
            "union variant removed - released peers may still send it and this tree fails to parse",
        });
      }
      for (const signature of matched.addedInMine) {
        if (hostToClient) {
          divergences.push({
            path: joinPath(path, `anyOf[${signature}]`),
            severity: "breaking",
            detail: `union variant added at a released version on a host→client slot - a released client strict-decodes this frame and will fail; ${HOST_TO_CLIENT_ADDITION_HINT}`,
          });
        } else {
          divergences.push({
            path: joinPath(path, `anyOf[${signature}]`),
            severity: "advisory",
            detail:
              "union variant added at a released version on a client→host slot - safe only while feature-gated (old hosts reject per-call when a new client emits the value)",
          });
        }
      }
      return divergences;
    }
  }

  const theirEnum = asEnumValues(theirs);
  const mineEnum = asEnumValues(mine);
  if (theirEnum !== null && mineEnum !== null) {
    const stripEnum = (value: unknown): Record<string, unknown> => {
      const { enum: _values, ...rest } = asRecord(value) ?? {};
      return rest;
    };
    if (
      stableStringify(stripEnum(theirs)) !== stableStringify(stripEnum(mine))
    ) {
      return [
        {
          path: path.length === 0 ? "(root)" : path,
          severity: "breaking",
          detail:
            "enum schema changed beyond its value set (e.g. representation type) at an already-released version",
        },
      ];
    }
    const theirSet = new Set(theirEnum.map(stableStringify));
    const mineSet = new Set(mineEnum.map(stableStringify));
    const added = [...mineSet].filter((value) => !theirSet.has(value));
    const removed = [...theirSet].filter((value) => !mineSet.has(value));
    const divergences: SchemaDivergence[] = [];
    if (added.length > 0) {
      if (hostToClient) {
        divergences.push({
          path: joinPath(path, "enum"),
          severity: "breaking",
          detail: `enum values added at a released version on a host→client slot (${added.join(", ")}) - a released client strict-decodes this payload and will fail; ${HOST_TO_CLIENT_ADDITION_HINT}`,
        });
      } else {
        divergences.push({
          path: joinPath(path, "enum"),
          severity: "advisory",
          detail: `enum values added at a released version on a client→host slot (${added.join(", ")}) - safe only while feature-gated (old hosts reject per-call when a new client emits the value)`,
        });
      }
    }
    if (removed.length > 0) {
      divergences.push({
        path: joinPath(path, "enum"),
        severity: "breaking",
        detail: `enum values removed (${removed.join(", ")}) - released peers may still send them and this tree fails to parse`,
      });
    }
    return divergences;
  }

  if (stableStringify(theirs) !== stableStringify(mine)) {
    return [
      {
        path: path.length === 0 ? "(root)" : path,
        severity: "breaking",
        detail:
          "schema changed structurally at an already-released version - ship the change as a version bump instead",
      },
    ];
  }
  return [];
}

function checkFamily(
  family: SurfaceFamily,
  mine: Readonly<Record<string, SurfaceMethod>>,
  theirs: Readonly<Record<string, SurfaceMethod>>,
  theirsLabel: string,
  canBridge: (
    side: SurfaceMethod,
    myVersion: SurfaceVersion,
    theirVersion: SurfaceVersion,
    otherSide: SurfaceMethod,
  ) => boolean,
  isExcepted: (finding: Omit<CompatFinding, "excepted">) => boolean,
): CompatFinding[] {
  const findings: CompatFinding[] = [];
  const methods = [
    ...new Set([...Object.keys(mine), ...Object.keys(theirs)]),
  ].sort();

  const pushFinding = (finding: Omit<CompatFinding, "excepted">): void => {
    findings.push({ ...finding, excepted: isExcepted(finding) });
  };

  // The unary `/rpc` open-frame check is fail-closed for the whole
  // connection, so unary handshake mismatches are fatal. Streams check
  // per-method at subscribe time and degrade (`onMethodSupport`), so a
  // stream mismatch is a per-feature outage: a method the released peer
  // never had is advisory (it degrades there by design - the
  // `resources.subscribe` precedent), while removing or un-bridging a
  // method the released peer shipped with is breaking.
  const handshakeSeverity: CompatSeverity =
    family === "unary" ? "fatal" : "breaking";

  for (const method of methods) {
    const mineMethod = mine[method];
    const theirsMethod = theirs[method];

    if (mineMethod === undefined || theirsMethod === undefined) {
      const missingFromMine = mineMethod === undefined;
      const missingSide = missingFromMine
        ? `missing from this tree but advertised by ${theirsLabel}`
        : `missing from ${theirsLabel} but advertised by this tree`;
      pushFinding({
        family,
        method,
        severity:
          family === "stream" && !missingFromMine
            ? "advisory"
            : handshakeSeverity,
        version: null,
        payload: null,
        path: null,
        detail:
          family === "unary"
            ? `handshake-fatal method-name mismatch: ${missingSide} - every RPC on the connection fails`
            : `stream method-name mismatch: ${missingSide} - the subscription degrades as unsupported on the side that lacks it`,
      });
      continue;
    }

    const mineCanonical = mineMethod.canonical;
    const theirsCanonical = theirsMethod.canonical;
    if (!canBridge(mineMethod, mineCanonical, theirsCanonical, theirsMethod)) {
      pushFinding({
        family,
        method,
        severity: handshakeSeverity,
        version: null,
        payload: null,
        path: null,
        detail: `this tree (canonical ${formatVersionValue(mineCanonical)}) cannot bridge ${theirsLabel}'s canonical ${formatVersionValue(theirsCanonical)}`,
      });
    }
    if (!canBridge(theirsMethod, theirsCanonical, mineCanonical, mineMethod)) {
      pushFinding({
        family,
        method,
        severity: handshakeSeverity,
        version: null,
        payload: null,
        path: null,
        detail: `${theirsLabel} (canonical ${formatVersionValue(theirsCanonical)}) cannot bridge this tree's canonical ${formatVersionValue(mineCanonical)}`,
      });
    }

    for (const versionKey of Object.keys(theirsMethod.schemas).sort()) {
      const mineSlots = mineMethod.schemas[versionKey];
      if (mineSlots === undefined) {
        // The version is not installed here; whether that matters for the
        // handshake is already covered by the bridging verdicts above.
        continue;
      }
      const theirSlots = theirsMethod.schemas[versionKey];
      for (const slot of Object.keys(theirSlots).sort()) {
        if (!(slot in mineSlots)) {
          continue;
        }
        for (const divergence of diffSchemasAtSameVersion(
          theirSlots[slot],
          mineSlots[slot],
          "",
          // Only known client→host slots get the lenient branch;
          // unrecognized slots are treated as host→client (fail closed).
          !isClientToHostPayload(slot),
        )) {
          pushFinding({
            family,
            method,
            severity: divergence.severity,
            version: versionKey,
            payload: slot,
            path: divergence.path,
            detail: `wire schema diverges from ${theirsLabel} at negotiated version ${versionKey}: ${divergence.detail}`,
          });
        }
      }
    }
  }

  return findings;
}

function targetVersionKey(degrade: SurfaceMethodDegrade): string {
  if (degrade.kind !== "fallback") {
    return "";
  }
  return surfaceVersionKey(degrade.to.major, degrade.to.minor);
}

function fallbackTargetProblem(
  mineFloor: Readonly<Record<string, SurfaceMethod>>,
  theirsFloor: Readonly<Record<string, SurfaceMethod>>,
  degrade: SurfaceMethodDegrade,
  theirsLabel: string,
): string | null {
  if (degrade.kind !== "fallback") {
    return null;
  }
  const target = degrade.to;
  const targetMine = mineFloor[target.method];
  if (targetMine === undefined) {
    return `fallback target ${target.method}@${target.major}.${target.minor} is not present in this tree's unary floor`;
  }
  if (targetMine.schemas[targetVersionKey(degrade)] === undefined) {
    return `fallback target ${target.method}@${target.major}.${target.minor} is not installed in this tree`;
  }
  const targetTheirs = theirsFloor[target.method];
  if (targetTheirs === undefined) {
    return `fallback target ${target.method}@${target.major}.${target.minor} is not present in ${theirsLabel}'s unary floor`;
  }
  const targetVersion = { major: target.major, minor: target.minor };
  if (
    !canBridgeUnaryFromSurface(
      targetMine,
      targetVersion,
      targetTheirs.canonical,
    )
  ) {
    return `this tree cannot bridge fallback target ${target.method}@${target.major}.${target.minor} to ${theirsLabel}'s canonical ${formatVersionValue(targetTheirs.canonical)}`;
  }
  if (
    !canBridgeUnaryFromSurface(
      targetTheirs,
      targetTheirs.canonical,
      targetVersion,
    )
  ) {
    return `${theirsLabel} cannot bridge its canonical ${formatVersionValue(targetTheirs.canonical)} to fallback target ${target.method}@${target.major}.${target.minor}`;
  }
  return null;
}

function checkOptionalUnary(
  mine: Readonly<Record<string, SurfaceOptionalMethod>>,
  theirs: Readonly<Record<string, SurfaceOptionalMethod>>,
  mineFloor: Readonly<Record<string, SurfaceMethod>>,
  theirsFloor: Readonly<Record<string, SurfaceMethod>>,
  theirsLabel: string,
  isExcepted: (finding: Omit<CompatFinding, "excepted">) => boolean,
): CompatFinding[] {
  const findings: CompatFinding[] = [];
  const methods = [
    ...new Set([...Object.keys(mine), ...Object.keys(theirs)]),
  ].sort();

  const pushFinding = (finding: Omit<CompatFinding, "excepted">): void => {
    findings.push({ ...finding, excepted: isExcepted(finding) });
  };

  for (const method of methods) {
    const mineMethod = mine[method];
    const theirsMethod = theirs[method];

    // A removal fails no handshake, but a released client still calls it and
    // now gets `E_HOST_UNSUPPORTED` where it was served. Breaking, so an
    // accidental removal fails the gate; an intentional one is a method-level
    // exception (`version: "*"`, `payload: null`, `path: null`), the same entry
    // a removed stream method takes.
    if (mineMethod === undefined) {
      pushFinding({
        family: "unary",
        method,
        severity: "breaking",
        version: null,
        payload: null,
        path: null,
        detail: `optional unary method is advertised by ${theirsLabel} but removed from this tree - ${theirsLabel}'s callers of it fail per call against a host built from this tree`,
      });
      continue;
    }

    if (theirsMethod === undefined) {
      const degrade = mineMethod.degrade;
      if (degrade === null) {
        pushFinding({
          family: "unary",
          method,
          severity: "blocking",
          version: null,
          payload: null,
          path: null,
          detail: `optional unary method is absent from ${theirsLabel} and declares no degrade story`,
        });
        continue;
      }
      if (degrade.kind === "unsupported") {
        pushFinding({
          family: "unary",
          method,
          severity: "advisory",
          version: null,
          payload: null,
          path: null,
          detail: `optional unary method is absent from ${theirsLabel}; declared degrade story is unsupported, so calls fail per-call with upgrade guidance`,
        });
        continue;
      }
      const problem = fallbackTargetProblem(
        mineFloor,
        theirsFloor,
        degrade,
        theirsLabel,
      );
      if (problem !== null) {
        pushFinding({
          family: "unary",
          method,
          severity: "blocking",
          version: null,
          payload: null,
          path: null,
          detail: `optional unary method fallback is unreachable on ${theirsLabel}: ${problem}`,
        });
      }
      continue;
    }

    const mineCanonical = mineMethod.canonical;
    const theirsCanonical = theirsMethod.canonical;
    if (
      !canBridgeUnaryFromSurface(mineMethod, mineCanonical, theirsCanonical)
    ) {
      pushFinding({
        family: "unary",
        method,
        severity: "breaking",
        version: null,
        payload: null,
        path: null,
        detail: `optional unary method in this tree (canonical ${formatVersionValue(mineCanonical)}) cannot bridge ${theirsLabel}'s canonical ${formatVersionValue(theirsCanonical)}`,
      });
    }
    if (
      !canBridgeUnaryFromSurface(theirsMethod, theirsCanonical, mineCanonical)
    ) {
      pushFinding({
        family: "unary",
        method,
        severity: "breaking",
        version: null,
        payload: null,
        path: null,
        detail: `optional unary method in ${theirsLabel} (canonical ${formatVersionValue(theirsCanonical)}) cannot bridge this tree's canonical ${formatVersionValue(mineCanonical)}`,
      });
    }

    for (const versionKey of Object.keys(theirsMethod.schemas).sort()) {
      const mineSlots = mineMethod.schemas[versionKey];
      if (mineSlots === undefined) {
        continue;
      }
      const theirSlots = theirsMethod.schemas[versionKey];
      for (const slot of Object.keys(theirSlots).sort()) {
        if (!(slot in mineSlots)) {
          continue;
        }
        for (const divergence of diffSchemasAtSameVersion(
          theirSlots[slot],
          mineSlots[slot],
          "",
          // Only known client→host slots get the lenient branch;
          // unrecognized slots are treated as host→client (fail closed).
          !isClientToHostPayload(slot),
        )) {
          pushFinding({
            family: "unary",
            method,
            severity: divergence.severity,
            version: versionKey,
            payload: slot,
            path: divergence.path,
            detail: `optional unary wire schema diverges from ${theirsLabel} at negotiated version ${versionKey}: ${divergence.detail}`,
          });
        }
      }
    }
  }

  return findings;
}

/**
 * Full two-sided compatibility verdict of this tree's surface against one
 * released baseline surface. `blocking` (findings with no reviewed exception)
 * must be empty for the gate to pass.
 */
export function checkSurfaceCompatibility(args: {
  readonly mine: ProtocolSurface;
  readonly theirs: ProtocolSurface;
  readonly theirsLabel: string;
  readonly exceptions: readonly CompatException[];
}): SurfaceCompatibilityResult {
  const isExcepted = (finding: Omit<CompatFinding, "excepted">): boolean =>
    finding.severity === "breaking" &&
    args.exceptions.some((exception) =>
      exceptionMatchesFinding(exception, finding),
    );

  const findings = [
    ...checkFamily(
      "unary",
      args.mine.unary,
      args.theirs.unary,
      args.theirsLabel,
      canBridgeUnaryFromSurface,
      isExcepted,
    ),
    ...checkOptionalUnary(
      args.mine.optionalUnary,
      args.theirs.optionalUnary,
      args.mine.unary,
      args.theirs.unary,
      args.theirsLabel,
      isExcepted,
    ),
    ...checkFamily(
      "stream",
      args.mine.stream,
      args.theirs.stream,
      args.theirsLabel,
      canBridgeStreamFromSurface,
      isExcepted,
    ),
  ];

  return {
    findings,
    blocking: findings.filter(
      (finding) => finding.severity !== "advisory" && !finding.excepted,
    ),
  };
}

/** The one method a host built from this tree serves a client below the floor epoch. */
const STATUS_ONLY_SURFACE_METHOD = "host.status";

/**
 * How a host built from this tree admits a released baseline's clients:
 * `theirsClientEpoch` is the epoch that baseline's clients declare (read from
 * its own tree at its commit), `releasedFloorMinimumEpoch` this tree's
 * `RELEASED_FLOOR_MINIMUM_EPOCH`.
 */
export type SurfaceAdmission = {
  readonly theirsClientEpoch: number;
  readonly releasedFloorMinimumEpoch: number;
};

/**
 * True when this tree's floor excludes the baseline's clients from the full
 * surface, so a host built from it serves them `host.status` alone.
 */
export function isStatusOnlyAdmission(admission: SurfaceAdmission): boolean {
  return admission.theirsClientEpoch < admission.releasedFloorMinimumEpoch;
}

/**
 * The gate's verdict for one released baseline, against exactly the surface
 * a host built from this tree admits it to.
 *
 * At or above the floor epoch this is {@link checkSurfaceCompatibility},
 * unchanged. Below it the host answers only `host.status` and refuses
 * `/stream` and remote mux, so only `host.status` is checked: present on
 * both sides, bridgeable both ways, and its wire schemas at every released
 * minor unchanged. Each other unary method on the baseline's floor and absent
 * from this tree's floor is reported as advisory (unsupported below the
 * floor), never as a handshake-fatal mismatch.
 */
export function checkBaselineSurfaceCompatibility(args: {
  readonly mine: ProtocolSurface;
  readonly theirs: ProtocolSurface;
  readonly theirsLabel: string;
  readonly exceptions: readonly CompatException[];
  readonly admission: SurfaceAdmission;
}): SurfaceCompatibilityResult {
  if (!isStatusOnlyAdmission(args.admission)) {
    return checkSurfaceCompatibility(args);
  }
  const isExcepted = (finding: Omit<CompatFinding, "excepted">): boolean =>
    finding.severity === "breaking" &&
    args.exceptions.some((exception) =>
      exceptionMatchesFinding(exception, finding),
    );
  const statusOnly = (
    methods: Readonly<Record<string, SurfaceMethod>>,
  ): Record<string, SurfaceMethod> => {
    const method = methods[STATUS_ONLY_SURFACE_METHOD];
    return method === undefined ? {} : { [STATUS_ONLY_SURFACE_METHOD]: method };
  };
  // A side missing `host.status` is a fatal name mismatch here, exactly as
  // on the full surface.
  const findings: CompatFinding[] = checkFamily(
    "unary",
    statusOnly(args.mine.unary),
    statusOnly(args.theirs.unary),
    args.theirsLabel,
    canBridgeUnaryFromSurface,
    isExcepted,
  );
  const reason = `${args.theirsLabel} declares client epoch ${String(args.admission.theirsClientEpoch)}, below this tree's floor epoch ${String(args.admission.releasedFloorMinimumEpoch)}: a host built from this tree serves it ${STATUS_ONLY_SURFACE_METHOD} only`;
  for (const method of Object.keys(args.theirs.unary).sort()) {
    if (method === STATUS_ONLY_SURFACE_METHOD) continue;
    if (args.mine.unary[method] !== undefined) continue;
    findings.push({
      family: "unary",
      method,
      severity: "advisory",
      version: null,
      payload: null,
      path: null,
      detail: `unsupported below floor: absent from this tree's floor but advertised by ${args.theirsLabel}; ${reason}`,
      excepted: false,
    });
  }
  return {
    findings,
    blocking: findings.filter(
      (finding) => finding.severity !== "advisory" && !finding.excepted,
    ),
  };
}

/** Canonical handshake manifest (method -> version) from a surface family. */
export function manifestFromSurface(
  surface: ProtocolSurface,
  family: SurfaceFamily,
): Readonly<Record<string, SurfaceVersion>> {
  const methods = family === "unary" ? surface.unary : surface.stream;
  const manifest: Record<string, SurfaceVersion> = {};
  for (const method of Object.keys(methods)) {
    manifest[method] = methods[method].canonical;
  }
  return manifest;
}

export { surfaceVersionKey };
