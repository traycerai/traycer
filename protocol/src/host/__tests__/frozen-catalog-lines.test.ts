import { describe, expect, it } from "vitest";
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
} from "@traycer/protocol/host/agent/shared";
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
} from "@traycer/protocol/host/agent/gui/unary-schemas";
import {
  providersListRequestSchemaV1016,
  providersListResponseSchemaV1018Preimage,
  providersUsePackVersionResponseSchema,
} from "@traycer/protocol/host/provider-schemas";
import {
  getChatRunSettingsBatchResponseSchemaV22,
  getChatRunSettingsResponseSchemaV42,
} from "@traycer/protocol/host/epic/chat-records";
import { FROZEN_CATALOG_LINE_SNAPSHOTS } from "./__fixtures__/frozen-catalog-lines";
import { toCanonicalJsonSchema } from "@traycer/protocol/framework/json-schema-fingerprint";

/**
 * Defense-in-depth for the freeze discipline: frozen catalog response schemas
 * must not silently grow new harness/provider ids. The protocol-compat gate
 * catches released-line growth across tags; this test catches local drift of
 * the frozen zod exports in plain `bun run test` without tags.
 *
 * When intentionally freezing a new line (e.g. V30 before opening v4.0), add
 * the export here and regenerate:
 *   bun run protocol/scripts/compat/snapshot-frozen-catalog-lines.ts > \
 *     protocol/src/host/__tests__/__fixtures__/frozen-catalog-lines.ts
 */

function dump(schema: z.ZodType): unknown {
  return toCanonicalJsonSchema(schema, { unrepresentable: "any" });
}

const LIVE_FROZEN_EXPORTS = {
  "agent.gui.listHarnesses@1.0": listGuiHarnessesResponseSchemaV10,
  "agent.gui.listHarnesses@2.0": listGuiHarnessesResponseSchemaV20,
  "agent.gui.listHarnesses@2.1": listGuiHarnessesResponseSchemaV21,
  "agent.gui.listHarnesses@3.0": listGuiHarnessesResponseSchemaV30,
  "agent.gui.listHarnesses@4.0": listGuiHarnessesResponseSchemaV40,
  "agent.gui.listHarnesses@5.0": listGuiHarnessesResponseSchemaV50,
  "agent.gui.listHarnesses@6.0": listGuiHarnessesResponseSchemaV60,
  // v7.0 froze when v7.1 opened for the auth-aware enablement row fields.
  // Until then the 2.1-6.0 rows above pinned only the id over a LIVE body, so
  // they were half-frozen; they now share the hand-frozen
  // `guiHarnessOptionBaseShapeV70` and dump exactly as they did before.
  "agent.gui.listHarnesses@7.0": listGuiHarnessesResponseSchemaV70,
  // 7.1 froze when 8.0 opened for Reasonix - a released 7.0 forbids ANY minor
  // of major 7 from growing the id enum (`versioned-rpc.ts` refuses it), so
  // 7.1 could not absorb the id even though no tag has shipped 7.1 itself.
  "agent.gui.listHarnesses@7.1": listGuiHarnessesResponseSchemaV71,
  // Two freezes, one line apart. 8.0 froze when 9.0 opened for Antigravity
  // (`cli-v1.3.0` shipped 8.0 at the twenty-id row); 9.0 then froze when 9.1
  // opened for the `auto` permission mode and the `nativeAutoJudge` row field.
  // Both give the same response as when they were head - each names its frozen
  // schema now and its dump is unchanged, so neither row was regenerated.
  "agent.gui.listHarnesses@8.0": listGuiHarnessesResponseSchemaV80,
  "agent.gui.listHarnesses@9.0": listGuiHarnessesResponseSchemaV90,
  // 9.1 froze at the pre-`judgeDefaultModel` row when 9.2 opened, exactly as
  // 9.0 froze when 9.1 opened - its dump did not change from its freeze.
  "agent.gui.listHarnesses@9.1": listGuiHarnessesResponseSchemaV91,
  // 9.2 froze when `commandcode` opened 10.0 (`1.5.0` shipped 9.2); its dump
  // did not change by the freeze.
  "agent.gui.listHarnesses@9.2": listGuiHarnessesResponseSchemaV92,
  // 10.0 froze when the sandbox credential keys opened 10.1 (`host-v1.5.1`
  // shipped 10.0); its dump did not change by the freeze.
  "agent.gui.listHarnesses@10.0": listGuiHarnessesResponseSchemaV100,
  // The head line, holding 10.0's old job: it names the LIVE schema, so the
  // next attempt to grow the row fails here first.
  "agent.gui.listHarnesses@10.1": listGuiHarnessesResponseSchema,
  "agent.list@1.0": listAgentsResponseSchemaV10,
  "agent.list@2.0": listAgentsResponseSchemaV20,
  "agent.list@3.0": listAgentsResponseSchemaV30,
  "agent.list@4.0": listAgentsResponseSchemaV40,
  "agent.list@5.0": listAgentsResponseSchemaV50,
  "agent.list@6.0": listAgentsResponseSchemaV60,
  // v7.0 froze when the v1.2.0 tags shipped it. Until then it pointed at the
  // live schema and `agent.list` had NO head-line row here at all, so nothing
  // local could have caught the growth - only the tag-based gate.
  "agent.list@7.0": listAgentsResponseSchemaV70,
  // This row was the head line, pinned so the next growth attempt fails here
  // first - keyed at the head VERSION. It read `agent.list@8.0` while major 8
  // was head and was not re-keyed when major 9 opened against live, so it
  // pinned the MAJOR-9 head under a major-8 name until the row was re-keyed.
  //
  // `@9.0` is the shape this row held until the session facet landed. Major 9
  // was UNRELEASED then (`host-v1.3.0` registers `agent.list` 1.0 through 8.0
  // and no 9), so by the release-status rule spelled out on `providers.list@8.0`
  // below, growing it regenerated rather than froze - and the pre-facet
  // bytes are kept anyway, under the reserved `V90` name the head-contract
  // rule forced out when `@9.1` took the canonical alias. Nothing leaves the
  // fixture; the rows are simply named what they are.
  "agent.list@9.0": listAgentsResponseSchemaV90,
  // 9.1 froze when 9.2 opened to put `archived` on the row. It is RELEASED
  // (`host-v1.4.2` registers `agent.list@9.1`), so it names its own frozen
  // schema and must not regenerate.
  "agent.list@9.1": listAgentsResponseSchemaV91,
  // 9.2 froze when `commandcode` opened 10.0 (`1.5.0` shipped 9.1); its dump
  // did not change by the freeze.
  "agent.list@9.2": listAgentsResponseSchemaV92,
  // 10.0 froze when 10.1 opened to put the run tuple on the row. It is
  // RELEASED (`host-v1.5.1` registers `agent.list@10.0`), so it names its own
  // frozen schema and must not regenerate.
  "agent.list@10.0": listAgentsResponseSchemaV100,
  // 10.1 froze when 10.2 opened to put `reach` and `hostConnectivity` on the
  // row. Its dump did not change by the freeze.
  "agent.list@10.1": listAgentsResponseSchemaV101,
  // 10.2 froze when 10.3 opened for serviceTier; its dump did not change by
  // the freeze.
  "agent.list@10.2": listAgentsResponseSchemaV102,
  // 10.3 froze when 10.4 opened for the `screened` reach; its dump did not
  // change by the freeze.
  "agent.list@10.3": listAgentsResponseSchemaV103,
  // The head line. It dumps LIVE, so the next attempt to grow the agent
  // summary goes red on this line.
  "agent.list@10.4": listAgentsResponseSchema,
  // `providers.list` starts at 10.18 and `providers.usePackVersion` starts at
  // 1.2, the minors every peer that passes the compatibility epoch speaks.
  "providers.list@10.18": providersListResponseSchemaV1018Preimage,
  "providers.usePackVersion@1.2": providersUsePackVersionResponseSchema,
  // Persisted harness enum lines that start at epoch 5's single installed minor.
  "epic.getChatRunSettings@4.2": getChatRunSettingsResponseSchemaV42,
  "epic.getChatRunSettingsBatch@2.2": getChatRunSettingsBatchResponseSchemaV22,
  "providers.list@10.18..10.19 request": providersListRequestSchemaV1016,
} as const;

describe("frozen catalog line snapshots", () => {
  it("covers every live frozen export", () => {
    expect(Object.keys(LIVE_FROZEN_EXPORTS).sort()).toEqual(
      Object.keys(FROZEN_CATALOG_LINE_SNAPSHOTS.fixtures).sort(),
    );
  });

  Object.entries(LIVE_FROZEN_EXPORTS).forEach(([key, schema]) => {
    it(`${key} still serializes byte-identically to the committed snapshot`, () => {
      const current = dump(schema);
      const expected =
        FROZEN_CATALOG_LINE_SNAPSHOTS.fixtures[
          key as keyof typeof FROZEN_CATALOG_LINE_SNAPSHOTS.fixtures
        ];
      expect(current).toEqual(expected);
    });
  });
});
