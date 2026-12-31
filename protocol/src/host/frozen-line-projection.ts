import { z } from "zod";

/**
 * Project a live value onto a FROZEN line's schema by dropping the array
 * members that line cannot represent, instead of letting the nearest `.catch()`
 * discard everything around them.
 *
 * WHY THIS EXISTS. A downgrade bridge reparses the live response through the
 * frozen schema of the line it is serving. That reparse is the freeze doing its
 * job for an added KEY - a non-strict `z.object` strips it. It is the opposite
 * of its job for an added ENUM MEMBER: `z.array(enum)` rejects the WHOLE array
 * over one unknown element, the object holding it fails with it, and the
 * nearest `.catch()` then serves its default.
 *
 * One unknown `supportedTabs` entry can reset all of `nativeCapabilities`
 * on a 7.0 peer, losing MCP, Plugins and Skills together. Without a catch,
 * an unknown value can fail the whole response. Dropping an array member
 * can rescue nested arrays such as `server.tools[].denySources[]`, but
 * scalars outside arrays need their own fallback:
 *
 *   native|0|3.server.status         native|0|3.server.statusSource
 *   native|1.code
 *
 * Pin array enums as well so the frozen schema can detect unknown values.
 *
 * WHAT ARMS THIS, AND WHAT IS DORMANT. The host parses the resolver result
 * against the CANONICAL (head) schema and fails the call before any downgrade
 * runs (`traycer-host`'s `handler.ts`, `canonicalResultParse`). So a value only
 * reaches this projection if the head ALREADY accepted it - and where a frozen
 * row binds the same enum OBJECT as the head, it accepts exactly what the head
 * accepts and this walk drops nothing. Only a leaf pinned STRICTLY NARROWER
 * than the head is ever acted on.
 *
 * Today the older major lines have two provider-id leaves: `providerId` (a
 * scalar, so the row drops exactly as it always did) and
 * `managedVersions.sharedWithProviders[]`. The latter is the array this walk
 * repairs. Published list lines also have a narrower native refusal `code`
 * enum now that the head admits `server_not_found` and `change_shadowed`.
 * That scalar cannot be repaired by dropping array members; the direct
 * v10-to-older-major bridges map those two refusals to the published
 * `unsupported_action` code while preserving detail. Other pinned leaves
 * remain dormant until their live enums move. The projection test asserts
 * the exact narrower-path inventory.
 *
 * WHAT IT DOES. Exactly one rule, applied recursively: **an array keeps the
 * elements that survive the frozen schema, and drops the ones that do not.**
 * That is not a new policy - it is the rule `downgradeProviderCliStateListToV70`
 * already applies to the provider list itself (`flatMap` over rows, dropping
 * any row the frozen state rejects), pushed down the whole tree so a nested
 * array degrades the way the top-level one always has.
 *
 * Dropping beats not dropping wherever the array is a plain list, because the
 * peer's OWN compiled copy of this frozen schema rejects the same element:
 * without the projection it discards the element's whole catch scope, and with
 * it the peer receives bytes it can parse. It is NOT better where an emptied
 * array would read as a claim rather than a gap, which is why the array case
 * carries the exception it does. And it is the only half of the freeze that can
 * change what a peer receives at all - a pin alone moves WHERE the collapse
 * happens, not WHETHER it happens, since the peer re-rejects the same bytes.
 *
 * WHAT IT DOES NOT DO. A scalar enum has no member to drop, so an unknown
 * scalar still fails its object and still hits the nearest `.catch()` - or, on
 * a provider row, still drops that row, which is exactly how a post-vN provider
 * id stays off an already-shipped wire. The two new native refusal codes have
 * a separate, explicit bridge mapping to the published `unsupported_action`
 * code; this generic array walk does not invent substitute scalar values.
 *
 * It also does not reach every caller. This runs inside the MAJOR-version
 * downgrade bridges, so it covers 7.0 and 8.0 callers. A caller on the
 * canonical major but an older MINOR takes a different path: the dispatcher
 * leaves the canonical value untouched for a matching major and applies the
 * same-major projection table (`WITHIN_MAJOR_RESPONSE_PROJECTIONS` in
 * `@traycerai/common`, applied by `projectResponseWithinMajor`). Its
 * `providers.list` entries project only named growth: a pre-`10.3` caller's
 * answer is re-parsed through the published `10.2` preimage with the two new
 * native refusal codes mapped, and a pre-`10.16` caller's answer is projected
 * for Antigravity's per-account tabs. They do not run this walk, so enum
 * growth in an array leaf within a major degrades or 500s exactly as it did
 * before. Running this walk there means calling it from those entries for the
 * caller's minor; it is deliberately not done, because the table's own
 * comment records how a projection written for one minor silently captured
 * the next one, and getting it wrong there costs more than the gap does.
 *
 * WHY IT WALKS THE SCHEMA rather than reading parse errors. The obvious
 * implementation - parse, then delete whatever the issues point at - cannot
 * work here, and the reason is the whole problem in miniature: `.catch()` makes
 * the parse SUCCEED. `sharedWithProviders` is `z.array(providerId).catch([])`,
 * so a list containing one unknown id reports no issue at all and silently
 * yields `[]`. The leaves worth repairing are precisely the ones whose failure
 * is already being swallowed, so the repair has to look THROUGH the catch, not
 * at what the catch reports.
 */

/**
 * A schema's definition, widened with the child-schema fields zod puts on the
 * specific node kinds. `_zod.def` is public API typed as `$ZodTypeDef`, which
 * carries the discriminating `type` but not the children, so this states the
 * children as OPTIONAL - every read below is guarded, and a node kind that does
 * not have the field simply reads `undefined` rather than being asserted away.
 */
type ZodNodeDef = z.core.$ZodTypeDef & {
  readonly innerType?: z.ZodType;
  readonly element?: z.ZodType;
  readonly valueType?: z.ZodType;
  readonly shape?: Readonly<Record<string, z.ZodType>>;
  readonly options?: readonly z.ZodType[];
};

function nodeOf(schema: z.ZodType): ZodNodeDef {
  return schema._zod.def;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Total array elements anywhere in a value. Used only to choose between union
 * arms that both accept a projection - it is a "how much survived" score, not a
 * validity check, so it counts elements rather than weighing them.
 */
function countArrayElements(value: unknown): number {
  if (Array.isArray(value)) {
    let total = value.length;
    for (const entry of value) total += countArrayElements(entry);
    return total;
  }
  if (isPlainRecord(value)) {
    let total = 0;
    for (const entry of Object.values(value))
      total += countArrayElements(entry);
    return total;
  }
  return 0;
}

/**
 * Project `value` onto `schema`. Returns `value` BY IDENTITY when nothing had
 * to change, so a caller can tell the two cases apart by reference and an
 * undrifted payload is handed on untouched rather than rebuilt.
 *
 * ONE EXCEPTION, inside an overlapping union. There, identity is preserved only
 * when the unrepaired value TIES the best-scoring candidate - which is the
 * common case, and every union these rows reach - but a repaired candidate that
 * strictly outscores it wins, and then a value the union already accepted comes
 * back as a copy. The score counts elements across all arrays, so a gain
 * in one field can cost a representable element in another. Revisit this
 * trade-off before adding overlapping arms.
 *
 * Identity is about the RESULT, not about the work. Every object and record
 * node allocates a `{ ...value }` on the way down and discards it when no child
 * moved, and the union case runs TWO `safeParse` calls per candidate arm - one
 * on the arm to decide candidacy, one on the whole union to score it - which is
 * where the cost actually is. That is 2N top-level parses for an N-arm union,
 * not N+1, and each union parse internally re-tries arms, so the arm-level work
 * is nearer N + N^2. Measured on a 3-arm union: 3 arm parses, 3 union parses.
 *
 * Cost depends on how many arms qualify for a full union parse, even when
 * the walk returns its input. Measured on a `providers.list` accepted by
 * head and 7.0 (8 full nativeCapabilities rows, 6 MCP servers x 8 tools),
 * over 5000 iterations after 500 warm-up runs. Bare parse took about
 * 0.040-0.047 ms in both runtimes. CI uses Node.
 *
 *     vitest Node workers   walk ~11-12x parse, combined ~12-13x, ~0.53 ms
 *     Bun directly          walk ~6.6-7.2x,     combined ~7.7-8.1x, ~0.33 ms
 *
 * One structural note for whoever profiles this next: on a 9->7 downgrade each
 * row is walked twice and fully parsed four times over (the live enabled-
 * profiles pre-pass, the row helper's `safeParse`, this walk's per-element
 * `safeParse` on `providers[]`, and the final frozen parse), plus the handler's
 * own caller-side parse. `parseProvidersListResponseForFrozenLine` re-walks
 * rows that `projectRowsOntoFrozenLine` already handled. That redundancy is
 * known and deliberate for now - each parse has a different owner and merging
 * them would couple the row helper to the response helper - but it is the first
 * place to look if this ever shows up in a profile.
 */
function project(schema: z.ZodType, value: unknown): unknown {
  const def = nodeOf(schema);

  switch (def.type) {
    // Look THROUGH a catch: its default is what we are trying not to serve.
    case "catch": {
      return def.innerType ? project(def.innerType, value) : value;
    }
    // Wrappers that legitimately admit an absent value. Only recurse when the
    // value is actually present, so `undefined`/`null` stay themselves.
    case "optional":
    case "nullable":
    case "default":
    case "nonoptional":
    case "readonly": {
      if (value === null || value === undefined) return value;
      return def.innerType ? project(def.innerType, value) : value;
    }
    // NOTE for `object` and `record` below: both deliberately visit only the
    // declared children - an object's `shape`, a record's `valueType`. An
    // object's `catchall` and a record's `keyType` are NOT walked, and that is
    // a scope decision rather than an oversight. The rule here is "an array
    // keeps the elements that survive"; a record key or a catchall-typed value
    // is not an array member, so dropping one would be a SECOND rule needing
    // its own never-empty exception. Skipping them leaves the enclosing object
    // to fail into its nearest `.catch()` - the behaviour that already shipped.
    // The guard test must walk both children to prove full coverage.
    case "object": {
      const shape = def.shape;
      if (!shape || !isPlainRecord(value)) return value;
      let changed = false;
      const out: Record<string, unknown> = { ...value };
      for (const [key, child] of Object.entries(shape)) {
        if (!(key in value)) continue;
        const projected = project(child, value[key]);
        if (projected !== value[key]) {
          out[key] = projected;
          changed = true;
        }
      }
      return changed ? out : value;
    }
    case "array": {
      const element = def.element;
      if (!element || !Array.isArray(value)) return value;
      const kept: unknown[] = [];
      let changed = false;
      for (const entry of value) {
        const projected = project(element, entry);
        if (projected !== entry) changed = true;
        // THE RULE: an element the frozen line cannot represent is dropped,
        // rather than taking the array - and whatever the array is nested in -
        // down with it.
        if (element.safeParse(projected).success) kept.push(projected);
        else changed = true;
      }
      // ...WITH ONE EXCEPTION: never empty a non-empty array. For several
      // fields `[]` is a POSITIVE assertion, not an absence, and the two are
      // read differently downstream - `profiles[].rateLimitLimitedScopes` is
      // the sharp one, where `null` means "could not read, fall back to
      // `rateLimitStatus`" and `[]` means "read fine, nothing is limited"
      // (`rate-limit-scope-match.ts` implements exactly that split). Emptying
      // it would turn "this model is rate limited" into "not limited", which is
      // a confident wrong answer; letting the enclosing `.catch()` serve its
      // default says "unknown" instead. Degrading to unknown is allowed;
      // fabricating a positive claim is not.
      //
      // TWO HONEST LIMITS on that reasoning, both dormant today and both worth
      // stating rather than discovering later:
      //
      //   1. It is emptiness-shaped where the hazard is field-shaped. That same
      //      consumer filters by model family and THEN tests `length === 0`, so
      //      dropping the one scope that gated the selected model produces the
      //      identical false "not limited" without ever emptying the array.
      //      This rule does not cover that; only pinning the severity enum and
      //      refusing to drop from THIS field would. `severity` is unpinned, so
      //      nothing reaches it yet.
      //   2. It fires on EVERY array, including ones with no enclosing
      //      `.catch()` at all - and `native` has none on any of the four
      //      response schemas. There, restoring the original means the whole
      //      response fails where an emptied array would at least have
      //      delivered something parseable. That is the one place the stated
      //      rationale ("let the catch say unknown") has no catch to appeal to.
      if (kept.length === 0 && value.length > 0) return value;
      return changed ? kept : value;
    }
    case "union": {
      const options = def.options;
      if (!options) return value;
      // An arm becomes a candidate only by PARSING, never by being first - but
      // parsing is not enough to CHOOSE between two candidates, and "first that
      // parses" is both order-dependent and lossy. Where two arms overlap, an
      // earlier one can accept the value after dropping members a later one
      // would have kept, and nothing downstream could tell a better answer
      // existed.
      //
      // So: every arm that parses becomes a candidate, and the one whose
      // projection SURVIVES THE UNION best wins - measured by array elements
      // retained, with the unrepaired value preferred on a tie.
      //
      // The caller's union parse takes the first matching arm, so changing
      // declaration order can change which elements the peer receives.
      //
      // Of the eleven union nodes these rows reach, ten are discriminated. The
      // eleventh is `nativeListResultSchema`, a plain `z.union` whose arms are
      // separated by `ok: z.literal(true|false)` - mutually exclusive in fact,
      // but not by construction, which is exactly why the choice here does not
      // rest on "they are all discriminated".
      let best: unknown = null;
      let bestRetained = -1;
      for (const arm of options) {
        const projected = project(arm, value);
        if (!arm.safeParse(projected).success) continue;
        // Score what the UNION yields for this projection, not what the ARM
        // alone would. The caller re-parses the finished value through this
        // same union, and a union resolves FIRST-MATCH-WINS in declaration
        // order - so an arm can win the score and then hand its value to an
        // EARLIER arm that keeps less. Scoring `arm.safeParse(...)` was wrong
        // for exactly the overlap this branch exists to handle:
        //
        //   armA = { items: array(enum["a","b"]) }                 (first)
        //   armB = { items: array(enum["a"]), extra: array(...) }  (second)
        //   value = { items: ["a","b","c"], extra: ["x","x","x"] }
        //
        // armB scored 4 against armA's 2 and won, but the caller's parse then
        // matched armA and delivered `{items:["a"]}` - one element, where
        // armA's own projection would have delivered `{items:["a","b"]}`. The
        // scoring actively chose the worse answer. Scoring the union's own
        // resolution is the only measure that matches what the peer receives.
        const resolved = schema.safeParse(projected);
        // `-1` is reachable, not dead: a union can carry its OWN `.refine()` /
        // `.superRefine()` - `def.type` stays `"union"` and `def.checks` is
        // non-empty - so an arm can accept while the union rejects. Scoring it
        // below every real candidate is right, because `schema.safeParse` IS
        // the test for whether a repair helps: -1 everywhere means no candidate
        // satisfies the union at all, and the fallback returns `value`. No
        // union on these five response schemas is refined today, so this is a
        // guard rather than a live branch - do not "simplify" it away.
        const retained = resolved.success
          ? countArrayElements(resolved.data)
          : -1;
        // Don't return early for an unchanged value. First-match parsing
        // can retain fewer elements than a repair would. Prefer identity
        // on equal scores and declaration order between tied repairs.
        if (
          retained > bestRetained ||
          (retained === bestRetained && projected === value)
        ) {
          best = projected;
          bestRetained = retained;
        }
      }
      return bestRetained >= 0 ? best : value;
    }
    case "record": {
      const valueType = def.valueType;
      if (!valueType || !isPlainRecord(value)) return value;
      let changed = false;
      const out: Record<string, unknown> = { ...value };
      for (const [key, entry] of Object.entries(value)) {
        const projected = project(valueType, entry);
        if (projected !== entry) {
          out[key] = projected;
          changed = true;
        }
      }
      return changed ? out : value;
    }
    // Scalars, literals, pipes, effects and anything zod adds later: not
    // something an array member can be dropped from, so leave it exactly as it
    // arrived and let the caller's existing `.catch()` / row filter decide.
    default:
      return value;
  }
}

/**
 * Drop the array members `frozen` cannot represent and return the repaired
 * value, or `value` itself when nothing needed repairing.
 *
 * The caller still parses the result - this only removes what would otherwise
 * take a whole object down with it.
 */
export function projectOntoFrozenLine(
  frozen: z.ZodType,
  value: unknown,
): unknown {
  return project(frozen, value);
}
