/**
 * Snapshot frozen response schemas for every method whose response embeds a
 * growing harness/provider id enum - the three canonical id-carrying catalog
 * methods, plus `epic.getChatRunSettings` (see its rows below for why "three"
 * was never the real boundary) - plus the frozen `providers.list` REQUEST lines
 * (that method is the one whose request shape has its own freeze history - see
 * the `native` rows below).
 *
 *   bun run protocol/scripts/compat/snapshot-frozen-catalog-lines.ts > \
 *     protocol/src/host/__tests__/__fixtures__/frozen-catalog-lines.ts
 *
 * The companion test fails if a frozen export drifts from this snapshot.
 * When a new frozen line lands (e.g. V30 with Amp), add it here and re-run.
 */
import { z } from "zod";
import {
  listAgentsResponseSchemaV10,
  listAgentsResponseSchemaV20,
  listAgentsResponseSchemaV30,
  listAgentsResponseSchemaV40,
  listAgentsResponseSchemaV50,
  listAgentsResponseSchemaV60,
  listAgentsResponseSchemaV70,
  listAgentsResponseSchemaV90,
  listAgentsResponseSchemaV91,
  listAgentsResponseSchemaV92,
  listAgentsResponseSchemaV100,
  listAgentsResponseSchemaV101,
  listAgentsResponseSchema,
} from "../../src/host/agent/shared";
import {
  listGuiHarnessesResponseSchemaV10,
  listGuiHarnessesResponseSchemaV20,
  listGuiHarnessesResponseSchemaV21,
  listGuiHarnessesResponseSchemaV30,
  listGuiHarnessesResponseSchemaV40,
  listGuiHarnessesResponseSchemaV50,
  listGuiHarnessesResponseSchemaV60,
  listGuiHarnessesResponseSchemaV70,
  listGuiHarnessesResponseSchemaV71,
  listGuiHarnessesResponseSchemaV80,
  listGuiHarnessesResponseSchemaV90,
  listGuiHarnessesResponseSchemaV91,
  listGuiHarnessesResponseSchemaV92,
  listGuiHarnessesResponseSchemaV100,
  listGuiHarnessesResponseSchema,
} from "../../src/host/agent/gui/unary-schemas";
import {
  getChatRunSettingsResponseSchema,
  getChatRunSettingsResponseSchemaV10,
  getChatRunSettingsResponseSchemaV20,
  getChatRunSettingsResponseSchemaV30,
  getChatRunSettingsBatchResponseSchema,
  getChatRunSettingsBatchResponseSchemaV10,
} from "../../src/host/epic/chat-records";
import {
  providersListRequestSchema,
  providersListRequestSchemaBeforeV70,
  providersListRequestSchemaV1016,
  providersListResponseSchema,
  providersListResponseSchemaV1013Preimage,
  providersListResponseSchemaV1014Preimage,
  providersListResponseSchemaV1015Preimage,
  providersListResponseSchemaV1016Preimage,
  providersListResponseSchemaV1017Preimage,
  providersListResponseSchemaV100Preimage,
  providersListResponseSchemaV101Preimage,
  providersListResponseSchemaV102Preimage,
  providersListResponseSchemaV103Preimage,
  providersListResponseSchemaV104Preimage,
  providersListResponseSchemaV105Preimage,
  providersListResponseSchemaV106Preimage,
  providersListResponseSchemaV107Preimage,
  providersListResponseSchemaV108Preimage,
  providersListResponseSchemaV109Preimage,
  providersListResponseSchemaV1010Preimage,
  providersListResponseSchemaV1011Preimage,
  providersListResponseSchemaV1012Preimage,
  providersUsePackVersionResponseSchemaV10,
  providersUsePackVersionResponseSchema,
  providersListResponseSchemaV70,
  providersListResponseSchemaV90,
  providersListResponseSchemaV91,
  providersListResponseSchemaV92,
  providersListResponseSchemaV80,
  providersListResponseSchemaV10,
  providersListResponseSchemaV20,
  providersListResponseSchemaV30,
  providersListResponseSchemaV40,
  providersListResponseSchemaV50,
  providersListResponseSchemaV60,
} from "../../src/host/provider-schemas";
import { toCanonicalJsonSchema } from "../../src/framework/json-schema-fingerprint";

function dump(schema: z.ZodType): unknown {
  return toCanonicalJsonSchema(schema, { unrepresentable: "any" });
}

// Every released line of the three id-carrying catalog methods. The v5.0 row
// of each is why this list is now exhaustive: those lines pointed at the LIVE
// canonical schema until `cli-v1.1.8`/`host-v1.1.8` shipped them, so `omp`
// silently rode a released contract and only the tag-based gate caught it.
// Pinning every frozen line makes that same class of drift fail in plain
// `bun run test`, with no tags to resolve.
const FIXTURES = {
  "agent.gui.listHarnesses@1.0": dump(listGuiHarnessesResponseSchemaV10),
  "agent.gui.listHarnesses@2.0": dump(listGuiHarnessesResponseSchemaV20),
  "agent.gui.listHarnesses@2.1": dump(listGuiHarnessesResponseSchemaV21),
  "agent.gui.listHarnesses@3.0": dump(listGuiHarnessesResponseSchemaV30),
  "agent.gui.listHarnesses@4.0": dump(listGuiHarnessesResponseSchemaV40),
  "agent.gui.listHarnesses@5.0": dump(listGuiHarnessesResponseSchemaV50),
  "agent.gui.listHarnesses@6.0": dump(listGuiHarnessesResponseSchemaV60),
  // v7.0 froze when v7.1 opened for the row's `authStatus`. Up
  // to that point the 2.1-6.0 rows above were `guiHarnessOptionSchema.extend({
  // id })` - a pinned id over the LIVE body - so these dumps were only ever
  // half-frozen. They now share the hand-frozen `guiHarnessOptionBaseShapeV70`
  // and are byte-identical to what they were, which is why the freeze added
  // rows here without changing any existing one.
  "agent.gui.listHarnesses@7.0": dump(listGuiHarnessesResponseSchemaV70),
  // 7.1 froze when 8.0 opened for Reasonix. It could not simply absorb the id:
  // 7.0 is released, and `versioned-rpc.ts` refuses a minor whose response
  // grows an enum over its predecessor - so no minor of major 7 can carry an id
  // 7.0 lacks, released or not. Its dump is unchanged by that freeze.
  "agent.gui.listHarnesses@7.1": dump(listGuiHarnessesResponseSchemaV71),
  // Two separate freezes, one line apart, and they are not the same event.
  // 8.0 froze when 9.0 opened for Antigravity: `cli-v1.3.0` / `host-v1.3.0`
  // shipped 8.0, so it must keep serving the twenty-id row those peers
  // negotiate. 9.0 then froze when 9.1 opened for the `auto` permission mode
  // and the `nativeAutoJudge` row field. Neither dump changed by its freeze.
  "agent.gui.listHarnesses@8.0": dump(listGuiHarnessesResponseSchemaV80),
  "agent.gui.listHarnesses@9.0": dump(listGuiHarnessesResponseSchemaV90),
  // 9.1 froze when 9.2 opened for the row's `judgeDefaultModel`; its dump did
  // not change by the freeze.
  "agent.gui.listHarnesses@9.1": dump(listGuiHarnessesResponseSchemaV91),
  // 9.2 froze when 10.0 opened for the first harness id after 1.5.0 (Command
  // Code): the 1.5.0 tags shipped 9.2, so it keeps the twenty-one-id row those
  // peers negotiate. Its dump did not change by the freeze.
  "agent.gui.listHarnesses@9.2": dump(listGuiHarnessesResponseSchemaV92),
  // 10.0 froze when 10.1 opened for the sandbox credential keys: `host-v1.5.1`
  // shipped 10.0. Its dump did not change by the freeze.
  "agent.gui.listHarnesses@10.0": dump(listGuiHarnessesResponseSchemaV100),
  // The head line since the sandbox credential keys opened it.
  "agent.gui.listHarnesses@10.1": dump(listGuiHarnessesResponseSchema),
  "agent.list@1.0": dump(listAgentsResponseSchemaV10),
  "agent.list@2.0": dump(listAgentsResponseSchemaV20),
  "agent.list@3.0": dump(listAgentsResponseSchemaV30),
  "agent.list@4.0": dump(listAgentsResponseSchemaV40),
  "agent.list@5.0": dump(listAgentsResponseSchemaV50),
  "agent.list@6.0": dump(listAgentsResponseSchemaV60),
  // v7.0 froze when the v1.2.0 tags shipped it; until then it pointed at the
  // live canonical schema, the same defect that let `omp` ride v5.0 and
  // `huggingface` v6.0. `agent.list` had no row for its head line at all before
  // this, which is why nothing local caught it - only the tag-based gate could.
  "agent.list@7.0": dump(listAgentsResponseSchemaV70),
  // The head line, pinned so the NEXT attempt to grow the live shape goes red
  // here rather than on the release that ships it - keyed at the head VERSION,
  // which this row stopped being when major 9 opened against live under a
  // major-8 name. `@9.0` holds the pre-session-facet bytes it used to dump.
  "agent.list@9.0": dump(listAgentsResponseSchemaV90),
  // 9.1 froze when 9.2 opened to put `archived` on the row. It is RELEASED
  // (`host-v1.4.2` registers `agent.list@9.1`), so it names its own frozen
  // schema and must not regenerate. 9.2 froze when 10.0 opened for the first
  // harness id after 1.5.0; its dump did not change by the freeze. 10.0 froze
  // when 10.1 opened to put the run tuple on the row; it is RELEASED
  // (`host-v1.5.1` registers it), so its dump must not regenerate. 10.1 is the
  // head line and dumps LIVE, so the next attempt to grow the row goes red on
  // that line.
  "agent.list@9.1": dump(listAgentsResponseSchemaV91),
  "agent.list@9.2": dump(listAgentsResponseSchemaV92),
  // 10.0 froze when 10.1 opened to put the run tuple on the row; `1.5.1`
  // shipped 10.0, and its dump did not change by the freeze.
  "agent.list@10.0": dump(listAgentsResponseSchemaV100),
  // 10.1 froze when 10.2 opened to put `reach` and `hostConnectivity` on the
  // row. Its dump did not change by the freeze.
  "agent.list@10.1": dump(listAgentsResponseSchemaV101),
  // The head line. It dumps LIVE, so the next attempt to grow the row goes red
  // on this line.
  "agent.list@10.2": dump(listAgentsResponseSchema),
  "providers.list@1.0": dump(providersListResponseSchemaV10),
  "providers.list@2.0": dump(providersListResponseSchemaV20),
  // Frozen with Amp, before `profiles` (the v4.0 cut) - pinned now that this
  // line is released, so a future `.extend()` onto the live shape leaking
  // back into this frozen export goes red locally (see the providers.list
  // #258 incident this whole gate exists to catch).
  "providers.list@3.0": dump(providersListResponseSchemaV30),
  "providers.list@4.0": dump(providersListResponseSchemaV40),
  "providers.list@5.0": dump(providersListResponseSchemaV50),
  "providers.list@6.0": dump(providersListResponseSchemaV60),
  // Pinned BEFORE the line ships - the only row here that is. Every row above
  // it was added after a released tag caught a field already riding it, so each
  // one only ever locked in drift that had already happened. v7.0 is the HEAD
  // line, so this row is the one that gets to prevent the leak instead of
  // recording it, and it is what mechanizes "freeze line N before N ships".
  //
  // THAT PREVENTION WORKED, and this row now dumps the FROZEN v7.0 schema
  // rather than the live one. When the (since removed) auth-aware enablement
  // fields `enablementMode`/`enablementSource` were added to
  // `providerCliStateBaseShape`, this row went red exactly as designed; the
  // response was to hand-freeze v7.0 under the reserved `V70` names and open a
  // 7.1 against live, NOT to regenerate this row. Its dump is unchanged - by
  // that freeze, and by the later removal of the two fields, which took the
  // whole 7.1 line with it (they were its entire delta) and left v7.0 as the
  // last frozen line under the live v8.0.
  //
  // The dump is DEEP - it walks `providerProfileSchema`,
  // `providerNativeCapabilitiesSchema`, `nativeListResultSchema` and every
  // other sub-schema this line reaches, all of which `providerCliStateSchemaV70`
  // deliberately still references live - so growth ANYWHERE beneath it fails
  // this snapshot. When that happens, hand-freeze the sub-schema that grew (the
  // `*V70Preimage` shapes are the precedent); do not regenerate to green.
  "providers.list@7.0": dump(providersListResponseSchemaV70),
  // Two freezes here too, in the same order as `agent.gui.listHarnesses`
  // above: 8.0 froze when 9.0 opened (it bound the live schema while it was
  // the unreleased head, which is how `antigravity` and `profiles[].apiKey`
  // reached a wire already in the field), and 9.0 froze at the pre-`autoJudge`
  // provider state when 9.1 opened to publish the per-provider judge. Neither
  // dump is changed by its freeze.
  //
  // They have since parted over the `remoteSafe` login-capability marker, and
  // the split is release status rather than taste. 8.0 is RELEASED
  // (`cli-v1.3.0` / `host-v1.3.0`), so it was kept byte-identical by pinning
  // `providerCliStateBaseShapeV80` to the hand-frozen four-key
  // `providerLoginCapabilitySchemaV70` - the response rows above are never
  // regenerated to green, and this one did not have to be. Major 9 is
  // UNRELEASED (no tag contains the commit that opened 9.1, rcs included; the
  // newest non-rc OSS tag registers `providers.list` only to 8.0), and
  // `providerCliStateSchemaV90` is `.omit({ autoJudge })` off the LIVE state,
  // so it widens with the live shape by construction and its row regenerates -
  // the `agent.list@9.0` licence, verbatim. Re-derive that status from the tags
  // before copying this paragraph; it moves with every release.
  "providers.list@8.0": dump(providersListResponseSchemaV80),
  "providers.list@9.0": dump(providersListResponseSchemaV90),
  // 9.1 froze when 9.2 opened for the login-capability markers. It is RELEASED
  // - the published host `host-v1.3.2-staging.39.g3a73077` advertises it - so
  // it names its own frozen schema and must not regenerate.
  "providers.list@9.1": dump(providersListResponseSchemaV91),
  // 9.2 froze when 10.0 opened for the first provider id after 1.5.0 (Command
  // Code). It is RELEASED - the 1.5.0 tags ship it - so it names its own frozen
  // schema and must not regenerate. Its dump did not change by the freeze.
  "providers.list@9.2": dump(providersListResponseSchemaV92),
  "providers.list@10.0": dump(providersListResponseSchemaV100Preimage),
  "providers.list@10.1": dump(providersListResponseSchemaV101Preimage),
  "providers.list@10.2": dump(providersListResponseSchemaV102Preimage),
  // Kilo's published 10.3 remains frozen at its original MCP result/error shape.
  "providers.list@10.3": dump(providersListResponseSchemaV103Preimage),
  // 10.4 froze when `credentialsManagedInAccount`, `scope` and `onHostOnly`
  // opened 10.5. Its dump did not change by the freeze.
  "providers.list@10.4": dump(providersListResponseSchemaV104Preimage),
  // 10.5 froze when `managedLines` and the selection's `line` opened 10.6. Its
  // dump did not change by the freeze.
  "providers.list@10.5": dump(providersListResponseSchemaV105Preimage),
  // 10.6 froze when `chatsFollow` opened 10.7. Its dump did not change by the
  // freeze.
  "providers.list@10.6": dump(providersListResponseSchemaV106Preimage),
  // 10.7 froze when native-memory fields opened the released 10.8 line.
  "providers.list@10.7": dump(providersListResponseSchemaV107Preimage),
  // 10.8 froze when credential projections opened 10.9. Dump the released
  // preimage, so generation cannot copy the current credential-bearing shape.
  "providers.list@10.8": dump(providersListResponseSchemaV108Preimage),
  // 10.9 froze when `hiddenModelProviders` opened 10.10.
  "providers.list@10.9": dump(providersListResponseSchemaV109Preimage),
  // 10.10 froze when the profile-sync keys opened 10.11.
  "providers.list@10.10": dump(providersListResponseSchemaV1010Preimage),
  // 10.11 froze when the sign-in offer flag opened 10.12.
  "providers.list@10.11": dump(providersListResponseSchemaV1011Preimage),
  // 10.12 froze when the key-record environment fact opened 10.13.
  "providers.list@10.12": dump(providersListResponseSchemaV1012Preimage),
  // 10.13 froze when the list began carrying its mirror environment.
  "providers.list@10.13": dump(providersListResponseSchemaV1013Preimage),
  // 10.14 froze when the list began naming each act's environment item.
  "providers.list@10.14": dump(providersListResponseSchemaV1014Preimage),
  // 10.15 froze when account-scoped Antigravity tabs and read-only skills opened 10.16.
  "providers.list@10.15": dump(providersListResponseSchemaV1015Preimage),
  // 10.16 froze when the Antigravity row began stating whether it projects the CLI picker.
  "providers.list@10.16": dump(providersListResponseSchemaV1016Preimage),
  // 10.17 froze when the row began carrying the observed Antigravity CLI.
  "providers.list@10.17": dump(providersListResponseSchemaV1017Preimage),
  "providers.list@10.18": dump(providersListResponseSchema),
  "providers.usePackVersion@1.0": dump(providersUsePackVersionResponseSchemaV10),
  "providers.usePackVersion@1.1": dump(providersUsePackVersionResponseSchema),
  // The REQUEST lines carry their own freeze history (`native` grew the
  // already-shipped v4.0/v5.0/v6.0 requests before `host-v1.1.10` re-pinned
  // them), and nothing pinned them locally until now - the tag-based gate was
  // the only thing that could see it. Three rows cover every line: v1.0..v6.0
  // all share `providersListRequestSchemaBeforeV70`, v7.0..v10.15 bind
  // `providersListRequestSchema`, and v10.16..v10.18 share
  // `providersListRequestSchemaV1016`, whose `native` arms carry `account`.
  // A FOURTH method, added when Reasonix found it the hard way. Its response
  // embeds the PERSISTED `guiHarnessIdSchema` - a second copy of the harness
  // enum, on a method whose name suggests no catalog at all - and it is
  // `degrade: unsupported`, so it sits outside `RELEASED_FLOOR` and every local
  // test stayed green while it silently absorbed `reasonix`. Only the tag-based
  // `protocol-compat` gate caught it.
  //
  // These rows are what make that class fail locally from now on. `1.0`, `2.0`
  // and `3.0` are all FROZEN released lines - `2.0` stopped being the live one
  // when `auto` opened `3.0`, and `3.0` when the first harness id after 1.5.0
  // opened `4.0` - and `4.0` dumps LIVE, so the next growth attempt goes red
  // here first. The batch method follows the same split: `1.0` frozen, `2.0`
  // live. Regenerate the live row when a growth is intended;
  // never regenerate a frozen one, which is the mistake this comment previously
  // invited by naming `2.0` as the live dump. The lesson generalizes - "the
  // three id-carrying methods" was never the real boundary; grep RESPONSES for
  // id enums.
  "epic.getChatRunSettings@1.0": dump(getChatRunSettingsResponseSchemaV10),
  "epic.getChatRunSettings@2.0": dump(getChatRunSettingsResponseSchemaV20),
  "epic.getChatRunSettings@3.0": dump(getChatRunSettingsResponseSchemaV30),
  "epic.getChatRunSettings@4.0": dump(getChatRunSettingsResponseSchema),
  "epic.getChatRunSettingsBatch@1.0": dump(
    getChatRunSettingsBatchResponseSchemaV10,
  ),
  "epic.getChatRunSettingsBatch@2.0": dump(
    getChatRunSettingsBatchResponseSchema,
  ),
  "providers.list@1.0..6.0 request": dump(providersListRequestSchemaBeforeV70),
  // This row DOES get regenerated when a provider id is added, and it is the
  // one row here where that is the right answer rather than the forbidden one.
  // It dumps the LIVE request (which v7.0 and v8.0 both bind), and the growth
  // reaches it through `nativeListQuerySchema.providerId`. A request is a
  // client->host slot: `surface-compat.ts` scores enum growth there ADVISORY,
  // because a released client never emits the new value and a new client
  // sending it to an old host fails per-call with a clear upgrade path. The
  // row exists to make that growth VISIBLE, not to forbid it.
  //
  // The response rows are the opposite and must never be regenerated to green
  // - see `providers.list@7.0` above, and `providerManagedVersionsSchemaV70`
  // for the sub-schema freeze that kept it byte-identical when Reasonix landed.
  "providers.list@7.0 request": dump(providersListRequestSchema),
  "providers.list@10.16..10.18 request": dump(providersListRequestSchemaV1016),
};

const HEADER =
  "// AUTO-GENERATED by protocol/scripts/compat/snapshot-frozen-catalog-lines.ts - do not edit by hand.\n" +
  "// Frozen catalog response schemas for the three id-carrying methods. The\n" +
  "// companion test fails if a frozen export drifts from this snapshot.\n";

process.stdout.write(
  `${HEADER}export const FROZEN_CATALOG_LINE_SNAPSHOTS = ${JSON.stringify(
    { formatVersion: 1, fixtures: FIXTURES },
    null,
    2,
  )} as const;\n`,
);
