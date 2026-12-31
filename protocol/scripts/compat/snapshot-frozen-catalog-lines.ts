/**
 * Snapshot catalog and chat settings responses, including persisted harness
 * and provider IDs, plus providers.list request schemas. Search for ID enums
 * across response schemas when adding a line, including nested fields.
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
  providersListRequestSchema,
  providersListRequestSchemaBeforeV70,
  providersListRequestSchemaV1016,
  providersListResponseSchemaV1013Preimage,
  providersListResponseSchemaV1014Preimage,
  providersListResponseSchemaV1015Preimage,
  providersListResponseSchemaV1016Preimage,
  providersListResponseSchemaV1017Preimage,
  providersListResponseSchemaV1018Preimage,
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

// Pin the live schema under its actual head version before release so local
// tests catch drift without resolving tags. Freeze published schemas before
// extending the head. Preserve their dumps for peers negotiating those lines.
const FIXTURES = {
  "agent.gui.listHarnesses@1.0": dump(listGuiHarnessesResponseSchemaV10),
  "agent.gui.listHarnesses@2.0": dump(listGuiHarnessesResponseSchemaV20),
  "agent.gui.listHarnesses@2.1": dump(listGuiHarnessesResponseSchemaV21),
  "agent.gui.listHarnesses@3.0": dump(listGuiHarnessesResponseSchemaV30),
  "agent.gui.listHarnesses@4.0": dump(listGuiHarnessesResponseSchemaV40),
  "agent.gui.listHarnesses@5.0": dump(listGuiHarnessesResponseSchemaV50),
  "agent.gui.listHarnesses@6.0": dump(listGuiHarnessesResponseSchemaV60),
  // Freeze the row body as well as its ID. Versions 2.1–7.0 share
  // guiHarnessOptionBaseShapeV70.
  "agent.gui.listHarnesses@7.0": dump(listGuiHarnessesResponseSchemaV70),
  // versioned-rpc rejects response enum growth in a minor, even before
  // that minor ships. New harness IDs require a new major.
  "agent.gui.listHarnesses@7.1": dump(listGuiHarnessesResponseSchemaV71),
  // Peers on 1.3.0 negotiate the twenty IDs published in 8.0.
  "agent.gui.listHarnesses@8.0": dump(listGuiHarnessesResponseSchemaV80),
  "agent.gui.listHarnesses@9.0": dump(listGuiHarnessesResponseSchemaV90),
  "agent.gui.listHarnesses@9.1": dump(listGuiHarnessesResponseSchemaV91),
  // Peers on 1.5.0 negotiate the twenty-one IDs published in 9.2.
  "agent.gui.listHarnesses@9.2": dump(listGuiHarnessesResponseSchemaV92),
  // Host 1.5.1 shipped 10.0 without sandbox credential keys.
  "agent.gui.listHarnesses@10.0": dump(listGuiHarnessesResponseSchemaV100),
  "agent.gui.listHarnesses@10.1": dump(listGuiHarnessesResponseSchema),
  "agent.list@1.0": dump(listAgentsResponseSchemaV10),
  "agent.list@2.0": dump(listAgentsResponseSchemaV20),
  "agent.list@3.0": dump(listAgentsResponseSchemaV30),
  "agent.list@4.0": dump(listAgentsResponseSchemaV40),
  "agent.list@5.0": dump(listAgentsResponseSchemaV50),
  "agent.list@6.0": dump(listAgentsResponseSchemaV60),
  "agent.list@7.0": dump(listAgentsResponseSchemaV70),
  "agent.list@9.0": dump(listAgentsResponseSchemaV90),
  // Host 1.4.2 shipped 9.1 and host 1.5.1 shipped 10.0.
  // Keep both responses frozen when the live agent row grows.
  "agent.list@9.1": dump(listAgentsResponseSchemaV91),
  "agent.list@9.2": dump(listAgentsResponseSchemaV92),
  "agent.list@10.0": dump(listAgentsResponseSchemaV100),
  "agent.list@10.1": dump(listAgentsResponseSchemaV101),
  "agent.list@10.2": dump(listAgentsResponseSchemaV102),
  "agent.list@10.3": dump(listAgentsResponseSchemaV103),
  "agent.list@10.4": dump(listAgentsResponseSchema),
  "providers.list@1.0": dump(providersListResponseSchemaV10),
  "providers.list@2.0": dump(providersListResponseSchemaV20),
  "providers.list@3.0": dump(providersListResponseSchemaV30),
  "providers.list@4.0": dump(providersListResponseSchemaV40),
  "providers.list@5.0": dump(providersListResponseSchemaV50),
  "providers.list@6.0": dump(providersListResponseSchemaV60),
  // The dump walks every nested profile, capability and native-result leaf.
  // All retain this line's published shape: freeze a shared leaf before growing
  // it on the current line (`*V70Preimage` is the precedent), rather than
  // regenerating a released snapshot to green.
  "providers.list@7.0": dump(providersListResponseSchemaV70),
  // Both 8.0 and 9.0 are released. Their capability rows retain the published
  // four-key preimage; 9.0 derives from the frozen 9.1 state without autoJudge.
  // Additions to the current provider state must not change either dump.
  "providers.list@8.0": dump(providersListResponseSchemaV80),
  "providers.list@9.0": dump(providersListResponseSchemaV90),
  // 9.1 froze when 9.2 opened for the login-capability markers. It is RELEASED
  // - the published host `host-v1.3.2-staging.39.g3a73077` advertises it - so
  // it names its own frozen schema and must not regenerate.
  "providers.list@9.1": dump(providersListResponseSchemaV91),
  // The 1.5.0 tags shipped 9.2. Preserve its schema.
  "providers.list@9.2": dump(providersListResponseSchemaV92),
  "providers.list@10.0": dump(providersListResponseSchemaV100Preimage),
  "providers.list@10.1": dump(providersListResponseSchemaV101Preimage),
  "providers.list@10.2": dump(providersListResponseSchemaV102Preimage),
  // Kilo's published 10.3 remains frozen at its original MCP result/error shape.
  "providers.list@10.3": dump(providersListResponseSchemaV103Preimage),
  "providers.list@10.4": dump(providersListResponseSchemaV104Preimage),
  "providers.list@10.5": dump(providersListResponseSchemaV105Preimage),
  "providers.list@10.6": dump(providersListResponseSchemaV106Preimage),
  "providers.list@10.7": dump(providersListResponseSchemaV107Preimage),
  // 10.8 froze when credential projections opened 10.9. Dump the released
  // preimage, so generation cannot copy the current credential-bearing shape.
  "providers.list@10.8": dump(providersListResponseSchemaV108Preimage),
  "providers.list@10.9": dump(providersListResponseSchemaV109Preimage),
  "providers.list@10.10": dump(providersListResponseSchemaV1010Preimage),
  "providers.list@10.11": dump(providersListResponseSchemaV1011Preimage),
  "providers.list@10.12": dump(providersListResponseSchemaV1012Preimage),
  "providers.list@10.13": dump(providersListResponseSchemaV1013Preimage),
  "providers.list@10.14": dump(providersListResponseSchemaV1014Preimage),
  "providers.list@10.15": dump(providersListResponseSchemaV1015Preimage),
  "providers.list@10.16": dump(providersListResponseSchemaV1016Preimage),
  "providers.list@10.17": dump(providersListResponseSchemaV1017Preimage),
  "providers.list@10.18": dump(providersListResponseSchemaV1018Preimage),
  "providers.usePackVersion@1.0": dump(providersUsePackVersionResponseSchemaV10),
  "providers.usePackVersion@1.1": dump(providersUsePackVersionResponseSchema),
  // Three snapshots cover providers.list requests through 10.18. Versions
  // 1.0–6.0 share `providersListRequestSchemaBeforeV70`, v7.0..v10.15 bind
  // `providersListRequestSchema`, and v10.16..v10.18 share
  // `providersListRequestSchemaV1016`, whose `native` arms carry `account`.
  // The persisted guiHarnessIdSchema also occurs in chat settings. These
  // methods can be unsupported, so RELEASED_FLOOR alone cannot guard them.
  "epic.getChatRunSettings@4.2": dump(getChatRunSettingsResponseSchemaV42),
  "epic.getChatRunSettingsBatch@2.2": dump(
    getChatRunSettingsBatchResponseSchemaV22,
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
