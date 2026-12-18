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
  listAgentsResponseSchemaV102,
  listAgentsResponseSchemaV103,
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
  getChatRunSettingsResponseSchemaV42,
  getChatRunSettingsBatchResponseSchemaV22,
} from "../../src/host/epic/chat-records";
import {
  providersListRequestSchemaV1016,
  providersListResponseSchemaV1018Preimage,
  providersUsePackVersionResponseSchema,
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
  // (`host-v1.5.1` registers it), so its dump must not regenerate. 10.1 also
  // retains its preimage after 10.2 opened for reach and host connectivity.
  "agent.list@9.1": dump(listAgentsResponseSchemaV91),
  "agent.list@9.2": dump(listAgentsResponseSchemaV92),
  // 10.0 froze when 10.1 opened to put the run tuple on the row; `1.5.1`
  // shipped 10.0, and its dump did not change by the freeze.
  "agent.list@10.0": dump(listAgentsResponseSchemaV100),
  // 10.1 froze when 10.2 opened to put `reach` and `hostConnectivity` on the
  // row. Its dump did not change by the freeze.
  "agent.list@10.1": dump(listAgentsResponseSchemaV101),
  // 10.2 froze when 10.3 opened for serviceTier; its dump did not change by
  // the freeze.
  "agent.list@10.2": dump(listAgentsResponseSchemaV102),
  // 10.3 froze when 10.4 opened for the `screened` reach; its dump did not
  // change by the freeze.
  "agent.list@10.3": dump(listAgentsResponseSchemaV103),
  // The head line. It dumps LIVE, so the next attempt to grow the row goes red
  // on this line.
  "agent.list@10.4": dump(listAgentsResponseSchema),
  // `providers.list` starts at 10.18 and `providers.usePackVersion` starts at
  // 1.2, the minors every peer that passes the compatibility epoch speaks.
  "providers.list@10.18": dump(providersListResponseSchemaV1018Preimage),
  "providers.usePackVersion@1.2": dump(providersUsePackVersionResponseSchema),
  // A FOURTH method, added when Reasonix found it the hard way. Its response
  // embeds the PERSISTED `guiHarnessIdSchema` - a second copy of the harness
  // enum, on a method whose name suggests no catalog at all - and it is
  // `degrade: unsupported`, so it sits outside `RELEASED_FLOOR` and every local
  // test stayed green while it silently absorbed `reasonix`. Only the tag-based
  // `protocol-compat` gate caught it.
  //
  // These rows are what make that class fail locally from now on. Both dump
  // the LIVE line, so the next growth attempt goes red here first. Regenerate
  // them when a growth is intended; once a tag ships a line, freeze it here
  // and open the next major. The lesson generalizes - "the three id-carrying
  // methods" was never the real boundary; grep RESPONSES for id enums.
  "epic.getChatRunSettings@4.2": dump(getChatRunSettingsResponseSchemaV42),
  "epic.getChatRunSettingsBatch@2.2": dump(
    getChatRunSettingsBatchResponseSchemaV22,
  ),
  "providers.list@10.18..10.19 request": dump(providersListRequestSchemaV1016),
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
