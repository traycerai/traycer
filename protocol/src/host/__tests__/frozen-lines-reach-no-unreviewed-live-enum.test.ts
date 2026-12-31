import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  providersListResponseSchema,
  providersListResponseSchemaV70,
  providersListResponseSchemaV80,
  providersListResponseSchemaV90,
  providersListResponseSchemaV91,
} from "@traycer/protocol/host/provider-schemas";
import { providerSettingsTabSchema } from "@traycer/protocol/host/provider-native-schemas";

/**
 * Which fields of a RELEASED `providers.list` line still read a LIVE enum?
 *
 * Sharing an enum OBJECT with the head row is the structural definition of "not
 * frozen": grow the head's enum and the released row grows with it, because
 * both names point at one declaration. No other test can see this. The frozen
 * catalog snapshot compares today's BYTES, and a frozen hand-copy and a live
 * alias dump identically - the difference between them only shows up on the day
 * someone edits the live one, which is the day it is too late.
 *
 * WHEN THIS TEST FAILS:
 *
 *   - A path APPEARED. Someone wired a new live sub-schema into a released
 *     line. Freeze the leaf (hand-copy it under a `...V70`-style name and bind
 *     that), or - if leaving it live is genuinely the right call - add the path
 *     here WITH the reason. Do not add it silently; the whole value of this
 *     list is that every entry was argued for once.
 *   - A path DISAPPEARED. A leaf got pinned. Delete the line. This is the
 *     direction the list is supposed to move.
 *
 * WHAT IT DELIBERATELY DOES NOT ASSERT: the MEMBERS of any enum. Growth is
 * `frozen-catalog-lines.test.ts`'s job and it already dumps every byte. Keying
 * this on paths keeps the two tests from failing together over one edit and
 * makes this one's failure say something the other's cannot.
 *
 * Path notation is the field path from the response root; `[]` is an array
 * element and `|N` selects union arm N.
 */

/**
 * Every field of a released `providers.list` row that still reads a live enum.
 *
 * The rows differ in shape but pin additional fields, so the set of live
 * enum paths should match across rows.
 *
 * These are ACCEPTED as live, not endorsed. The accepted reason for all of them
 * is the same and it is a scoping one: pinning a leaf only helps if the
 * downgrade bridge can then drop what the leaf refuses (see
 * `frozen-line-projection.ts`), and the pins that came with that projection were
 * taken where growth had already happened or was already planned -
 * `supportedTabs`, `advisory`, `managedInstallState`, `autoJudge`. The rest are
 * listed here so the next person inherits a measurement instead of a search.
 *
 * Two of them are worth knowing about specifically:
 *
 *   - `denySources[]` appears TWICE - under `native|0|0.servers[]` and again
 *     under `native|0|3.server` - and neither has a `.catch()` between it and
 *     the response root. Growing that enum does not degrade the response, it
 *     fails the whole `providers.list` call. BOTH are repairable by a pin plus
 *     the projection: arm 3 is `{kind:"mcpDiscover", server: <the same schema
 *     `servers[]` arrays>}`, so `server` not itself sitting in an array is
 *     irrelevant - `denySources` is `z.array(enum)` nested inside `tools[]`
 *     either way, and dropping the member rescues the call on both arms.
 *
 *   - `profiles[].rateLimitLimitedScopes[].severity` needs MORE than a pin when
 *     you come to freeze it. The advice above ("a leaf got pinned, delete the
 *     line") is the whole interaction most entries need; this one is the
 *     exception, and the caveat is repeated here because that is the file you
 *     will have open, not `frozen-line-projection.ts`.
 *
 *     Pinning it arms the projection to DROP scopes, and for this field a drop
 *     is a false statement rather than a smaller truth: `null` means "could not
 *     read", `[]` means "read fine, nothing limited", and the consumer
 *     (`rate-limit-scope-match.ts`) filters by model family and THEN tests
 *     `length === 0`. Drop the one scope that gated the selected model and the
 *     UI says "not limited" about a model that is. The projection's
 *     never-empty-an-array rule does NOT cover this - it is emptiness-shaped
 *     and the hazard is field-shaped. Pin it together with a way for this field
 *     to refuse dropping, or not at all.
 *
 *   - `managedVersions.available[].installState|4.reason` reaches
 *     `providerManagedInstallErrorReasonSchema` - the SAME enum the row's own
 *     `managedInstallState` was just pinned away from. One field being frozen
 *     says nothing about the other path to the same declaration, which is
 *     precisely the reading error this test exists to make impossible.
 *
 * Deduplicating by object identity can hide paths (see collectEnums).
 */
const ACCEPTED_LIVE_ENUM_PATHS: readonly string[] = [
  "apiKey.source",
  "auth.status",
  "candidates[].kind",
  "managedVersions.available[].certification",
  "managedVersions.available[].installState|3.reason",
  "managedVersions.available[].installState|4.reason",
  "managedVersionsUnavailable.reason",
  "nativeCapabilities.envOverrideScope",
  "nativeCapabilities.modelProviders.actions[]",
  "nativeCapabilities.plugins.actionScopes.add[]",
  "nativeCapabilities.plugins.actionScopes.list[]",
  "nativeCapabilities.plugins.actionScopes.remove[]",
  "nativeCapabilities.plugins.actionScopes.setEnabled[]",
  "nativeCapabilities.plugins.addModes[]",
  "nativeCapabilities.skills.actionScopes.add[]",
  "nativeCapabilities.skills.actionScopes.create[]",
  "nativeCapabilities.skills.actionScopes.edit[]",
  "nativeCapabilities.skills.actionScopes.import[]",
  "nativeCapabilities.skills.actionScopes.inspect[]",
  "nativeCapabilities.skills.actionScopes.list[]",
  "nativeCapabilities.skills.actionScopes.remove[]",
  "nativeCapabilities.skills.actionScopes.update[]",
  "native|0|0.servers[].status",
  "native|0|0.servers[].statusSource",
  "native|0|0.servers[].tools[].denySources[]",
  "native|0|2.skills[].source",
  "native|0|3.server.status",
  "native|0|3.server.statusSource",
  "native|0|3.server.tools[].denySources[]",
  "nextRunBinary.kind",
  "profiles[].accentColor",
  "profiles[].auth.status",
  "profiles[].authType",
  "profiles[].kind",
  "profiles[].rateLimitLimitedScopes[].severity",
  "profiles[].rateLimitStatus",
  "profiles[].reusedTombstone.accentColor",
];

/**
 * Depth ceiling for the walk. Not a tuning knob - it is the termination
 * guarantee that replaces identity dedup. The deepest real path is 13, measured
 * rather than eyeballed, and it is the same 13 on all four released rows and on
 * the head: `native|0|0.servers[].transport|0.env[].name`. 50 is set far enough
 * above that so tripping it means a genuinely recursive schema arrived and this
 * walk needs rethinking, not a bigger number.
 */
const MAX_WALK_DEPTH = 50;

/**
 * Node kinds that cannot contain another schema, so reaching one ends that
 * branch honestly. Everything NOT listed here is a kind this walk does not know
 * how to traverse, and the difference matters: a kind that can hold a child
 * schema must be traversed or the guard goes vacuously green through it.
 */
const INERT_LEAF_KINDS = new Set([
  "string",
  "number",
  "int",
  "boolean",
  "bigint",
  "symbol",
  "date",
  "file",
  "literal",
  "null",
  "undefined",
  "void",
  "never",
  "any",
  "unknown",
  "nan",
  "custom",
]);

/**
 * A schema's definition, widened with the child-schema fields zod puts on the
 * specific node kinds - same shape as `frozen-line-projection.ts` uses, and
 * deliberately re-stated rather than exported from there: this walk is a test
 * fixture, and a guard that shares its traversal with the code under test stops
 * being an independent check of it.
 */
type ZodNodeDef = z.core.$ZodTypeDef & {
  readonly innerType?: z.ZodType;
  readonly element?: z.ZodType;
  readonly valueType?: z.ZodType;
  readonly keyType?: z.ZodType;
  readonly shape?: Readonly<Record<string, z.ZodType>>;
  readonly options?: readonly z.ZodType[];
  // An object's UNDECLARED-key schema. `z.object(...).catchall(enum)` puts a
  // live enum on a released row without it ever appearing in `shape`, and
  // `.catchall(...)` is already an idiom in this tree (`notifications/
  // payloads.ts` uses it at 10+ sites). `looseObject` sets it to `unknown` and
  // `strictObject` to `never`, both inert, so traversing it costs nothing and
  // closes a real path.
  readonly catchall?: z.ZodType;
  // A template literal's segments: a mix of string literals and SCHEMAS.
  // `z.templateLiteral(["tab-", providerSettingsTabSchema])` genuinely
  // constrains the wire - it rejects `"tab-zzz"` - so a schema hiding in here
  // is a live enum by any definition this guard uses.
  readonly parts?: readonly unknown[];
};

/** A `parts` entry is a schema rather than a literal segment. */
function isSchemaPart(part: unknown): part is z.ZodType {
  return typeof part === "object" && part !== null && "_zod" in part;
}

function defOf(schema: z.ZodType): ZodNodeDef {
  return schema._zod.def;
}

/**
 * Collect every enum reachable from `schema`, keyed by identity, with the field
 * path that reaches it. Object identity is the point - two structurally equal
 * enums that are separate declarations are correctly NOT the same entry.
 */
function collectEnums(
  schema: z.ZodType,
  path: string,
  found: Map<z.ZodType, string[]>,
  depth: number,
): void {
  // Bounded by DEPTH, not by object identity. Deduplicating on identity is the
  // obvious way to guarantee termination and it silently drops paths: any
  // object schema reached twice reports only its first location, which hid
  // `auth.status` and the whole `native` union's fourth arm - including a
  // SECOND `denySources` with no catch over it. Nothing here can cycle, because
  // zod recursion goes through `z.lazy` and the walk does not follow it.
  if (depth > MAX_WALK_DEPTH) {
    throw new Error(`schema walk exceeded depth ${MAX_WALK_DEPTH} at ${path}`);
  }
  const def = defOf(schema);
  switch (def.type) {
    case "enum": {
      const paths = found.get(schema);
      if (paths) paths.push(path);
      else found.set(schema, [path]);
      return;
    }
    case "catch":
    case "optional":
    case "nullable":
    case "default":
    case "nonoptional":
    case "readonly": {
      if (def.innerType) collectEnums(def.innerType, path, found, depth + 1);
      return;
    }
    case "array": {
      if (def.element) {
        collectEnums(def.element, `${path}[]`, found, depth + 1);
      }
      return;
    }
    case "object": {
      for (const [key, child] of Object.entries(def.shape ?? {})) {
        collectEnums(child, path ? `${path}.${key}` : key, found, depth + 1);
      }
      if (def.catchall) {
        collectEnums(def.catchall, `${path}{catchall}`, found, depth + 1);
      }
      return;
    }
    case "template_literal": {
      // Template schema parts constrain the wire alongside literal segments.
      // The marker indexes into `parts` INCLUDING the literal segments, so
      // adding a prefix renumbers it - `slug`1`` becomes `slug`2`` with nothing
      // having actually moved. Acceptable because the index is what makes two
      // schema parts in one template distinguishable; just read a change here
      // as possible renumbering before reading it as a new path.
      for (const [index, part] of (def.parts ?? []).entries()) {
        if (isSchemaPart(part)) {
          collectEnums(part, `${path}\`${index}\``, found, depth + 1);
        }
      }
      return;
    }
    case "union": {
      for (const [index, arm] of (def.options ?? []).entries()) {
        collectEnums(arm, `${path}|${index}`, found, depth + 1);
      }
      return;
    }
    case "record": {
      // Mark record keys and values separately. The default branch cannot
      // detect a skipped child of a handled kind.
      if (def.valueType) {
        collectEnums(def.valueType, `${path}{}`, found, depth + 1);
      }
      if (def.keyType) {
        collectEnums(def.keyType, `${path}{key}`, found, depth + 1);
      }
      return;
    }
    default:
      // An unrecognised node kind must STOP the walk, never be skipped. A skip
      // makes this whole guard vacuously green: bind the live tab enum onto a
      // released row behind a `z.lazy`, `z.tuple`, `z.intersection`,
      // `.transform()`, `z.set`, or a `z.record` whose KEY is the enum, and a
      // silently-returning walk reports no path and passes while the leak is
      // real. None of those kinds is in these rows today - which is exactly
      // when to make that a checked fact rather than a standing assumption.
      //
      // `def.checks` is the key that LOOKS like a remaining hole and is not.
      // Checks carry functions, numbers and regexes - never schemas (measured:
      // 2078 nodes walked across these rows, 50 carry checks, 0 schema-bearing)
      // - and walking them would be actively wrong, because most builtin checks
      // report `_zod.def.type === undefined`, which is not in the set below and
      // would make this throw on something as ordinary as `z.number().min(1)`.
      if (!INERT_LEAF_KINDS.has(def.type)) {
        throw new Error(
          `unhandled schema kind "${def.type}" at ${path || "<root>"} - teach ` +
            `collectEnums to traverse it before this guard can be trusted`,
        );
      }
      return;
  }
}

function enumsOf(schema: z.ZodType): Map<z.ZodType, string[]> {
  const found = new Map<z.ZodType, string[]>();
  collectEnums(schema, "", found, 0);
  return found;
}

/** Paths on `row` whose enum is the very object the live head row also reads. */
function liveEnumPaths(row: z.ZodType): string[] {
  const live = enumsOf(providersListResponseSchema);
  const paths: string[] = [];
  for (const [enumSchema, where] of enumsOf(row)) {
    if (!live.has(enumSchema)) continue;
    // Keep every path. One per enum would hide new fields using a known enum.
    for (const path of where) paths.push(path.replace("providers[].", ""));
  }
  return paths.sort();
}

const RELEASED_ROWS: ReadonlyArray<readonly [string, z.ZodType]> = [
  ["providers.list@7.0", providersListResponseSchemaV70],
  ["providers.list@8.0", providersListResponseSchemaV80],
  ["providers.list@9.0", providersListResponseSchemaV90],
  ["providers.list@9.1", providersListResponseSchemaV91],
];

describe("released providers.list lines reach no UNREVIEWED live enum", () => {
  for (const [label, row] of RELEASED_ROWS) {
    it(`${label} reaches exactly the reviewed set`, () => {
      expect(liveEnumPaths(row)).toEqual([...ACCEPTED_LIVE_ENUM_PATHS]);
    });
  }

  it("the head row is NOT subject to this rule, by design", () => {
    // The head must expose more enum paths than the reviewed live subset
    // so the catalog snapshot can still detect growth in live schemas.
    expect(liveEnumPaths(providersListResponseSchema).length).toBeGreaterThan(
      ACCEPTED_LIVE_ENUM_PATHS.length,
    );
  });

  it("sees an enum used as a record KEY, not just as a record value", () => {
    // Use a synthetic record because the released rows have no enum keys.
    // `providerSettingsTabSchema` is imported directly rather than plucked out
    // of `enumsOf(...)`, for two reasons. `z.record` needs a key typed as a
    // `$ZodRecordKey`, which the map's `z.ZodType` values are not; and pinning
    // a NAMED live enum makes the fixture say which declaration it is proving
    // reachable, instead of whichever one the walk happened to yield first.
    // The head row binds this exact enum object.
    const keyed = z.object({
      byTab: z.record(providerSettingsTabSchema, z.string()),
    });
    expect(liveEnumPaths(keyed)).toEqual(["byTab{key}"]);

    const valued = z.object({
      byName: z.record(z.string(), providerSettingsTabSchema),
    });
    expect(liveEnumPaths(valued)).toEqual(["byName{}"]);
  });

  it("sees an enum reached through a CATCHALL or a TEMPLATE LITERAL", () => {
    // A skipped child silently passes the guard, so exercise both catchall
    // and template parts with a known live enum.
    const viaCatchall = z
      .object({ a: z.string() })
      .catchall(providerSettingsTabSchema);
    expect(liveEnumPaths(z.object({ byKey: viaCatchall }))).toEqual([
      "byKey{catchall}",
    ]);

    const viaTemplate = z.templateLiteral(["tab-", providerSettingsTabSchema]);
    expect(liveEnumPaths(z.object({ slug: viaTemplate }))).toEqual(["slug`1`"]);

    expect(viaCatchall.safeParse({ a: "s", x: "zzz" }).success).toBe(false);
    expect(viaCatchall.safeParse({ a: "s", x: "mcp" }).success).toBe(true);
    expect(viaTemplate.safeParse("tab-zzz").success).toBe(false);
    expect(viaTemplate.safeParse("tab-mcp").success).toBe(true);

    expect(liveEnumPaths(z.looseObject({ a: z.string() }))).toEqual([]);
    expect(liveEnumPaths(z.strictObject({ a: z.string() }))).toEqual([]);
  });

  it("detects a leaf that is live rather than merely enum-shaped", () => {
    // Control for the test itself: an enum that is a separate DECLARATION with
    // identical members must not be reported, or this would be measuring shape
    // instead of identity and every frozen hand-copy would read as a leak.
    const handCopy = z.object({ kind: z.enum(["stored", "env"]) });
    expect(liveEnumPaths(handCopy)).toEqual([]);
  });
});
