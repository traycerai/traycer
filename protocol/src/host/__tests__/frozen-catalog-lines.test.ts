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
  listGuiHarnessesResponseSchemaV101,
  listGuiHarnessesResponseSchema,
} from "@traycer/protocol/host/agent/gui/unary-schemas";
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
  providersListResponseSchemaV108Preimage,
  providersListResponseSchemaV109Preimage,
  providersListResponseSchemaV1010Preimage,
  providersListResponseSchemaV1011Preimage,
  providersListResponseSchemaV1012Preimage,
  providersListResponseSchemaV100Preimage,
  providersListResponseSchemaV101Preimage,
  providersListResponseSchemaV102Preimage,
  providersListResponseSchemaV103Preimage,
  providersListResponseSchemaV104Preimage,
  providersListResponseSchemaV105Preimage,
  providersListResponseSchemaV106Preimage,
  providersListResponseSchemaV107Preimage,
  providersUsePackVersionResponseSchema,
  providersUsePackVersionResponseSchemaV10,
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
  // Versions 2.1–6.0 share the hand-frozen guiHarnessOptionBaseShapeV70.
  // Pinning just the id would let the rest of the row grow.
  "agent.gui.listHarnesses@7.0": listGuiHarnessesResponseSchemaV70,
  // 7.1 froze when 8.0 opened for Reasonix - a released 7.0 forbids ANY minor
  // of major 7 from growing the id enum (`versioned-rpc.ts` refuses it), so
  // 7.1 could not absorb the id even though no tag has shipped 7.1 itself.
  "agent.gui.listHarnesses@7.1": listGuiHarnessesResponseSchemaV71,
  // cli-v1.3.0 shipped 8.0 with twenty ids.
  "agent.gui.listHarnesses@8.0": listGuiHarnessesResponseSchemaV80,
  "agent.gui.listHarnesses@9.0": listGuiHarnessesResponseSchemaV90,
  // 9.1 excludes judgeDefaultModel.
  "agent.gui.listHarnesses@9.1": listGuiHarnessesResponseSchemaV91,
  // 1.5.0 shipped 9.2.
  "agent.gui.listHarnesses@9.2": listGuiHarnessesResponseSchemaV92,
  // host-v1.5.1 shipped 10.0.
  "agent.gui.listHarnesses@10.0": listGuiHarnessesResponseSchemaV100,
  "agent.gui.listHarnesses@10.1": listGuiHarnessesResponseSchemaV101,
  // Keep live response aliases keyed to the version introducing that
  // shape. providers.usePackVersion 1.2 shares the 1.1 response.
  "agent.gui.listHarnesses@10.2": listGuiHarnessesResponseSchema,
  "agent.list@1.0": listAgentsResponseSchemaV10,
  "agent.list@2.0": listAgentsResponseSchemaV20,
  "agent.list@3.0": listAgentsResponseSchemaV30,
  "agent.list@4.0": listAgentsResponseSchemaV40,
  "agent.list@5.0": listAgentsResponseSchemaV50,
  "agent.list@6.0": listAgentsResponseSchemaV60,
  // The v1.2.0 tags shipped 7.0.
  "agent.list@7.0": listAgentsResponseSchemaV70,
  // host-v1.3.0 registered only 1.0–8.0. Preserve the pre-session bytes
  // under reserved V90 even though major 9 was unreleased when the session
  // facet landed. The canonical alias belongs to the head.
  "agent.list@9.0": listAgentsResponseSchemaV90,
  // 9.1 froze when 9.2 opened to put `archived` on the row. It is RELEASED
  // (`host-v1.4.2` registers `agent.list@9.1`), so it names its own frozen
  // schema and must not regenerate.
  "agent.list@9.1": listAgentsResponseSchemaV91,
  // 1.5.0 shipped 9.1. Keep the 9.2 pre-commandcode shape.
  "agent.list@9.2": listAgentsResponseSchemaV92,
  // 10.0 froze when 10.1 opened to put the run tuple on the row. It is
  // RELEASED (`host-v1.5.1` registers `agent.list@10.0`), so it names its own
  // frozen schema and must not regenerate.
  "agent.list@10.0": listAgentsResponseSchemaV100,
  "agent.list@10.1": listAgentsResponseSchemaV101,
  "agent.list@10.2": listAgentsResponseSchemaV102,
  "agent.list@10.3": listAgentsResponseSchemaV103,
  "agent.list@10.4": listAgentsResponseSchema,
  "providers.list@1.0": providersListResponseSchemaV10,
  "providers.list@2.0": providersListResponseSchemaV20,
  "providers.list@3.0": providersListResponseSchemaV30,
  "providers.list@4.0": providersListResponseSchemaV40,
  "providers.list@5.0": providersListResponseSchemaV50,
  "providers.list@6.0": providersListResponseSchemaV60,
  // Keep V70 frozen even though the enablement fields that prompted the
  // freeze were removed. The response must match what peers received.
  "providers.list@7.0": providersListResponseSchemaV70,
  // The current registry line has its own binding. Released rows below retain
  // their preimages independently of additions to that current line.
  //
  // What that red means depends on whether the line has SHIPPED, and the two
  // answers are opposites - read this before reaching for either:
  //
  //  - RELEASED: peers in the field already speak it, so the RESPONSE it serves
  //    is fixed forever. Freeze the line that stopped being head under reserved
  //    `VNN` names, open the next one against live, and do NOT regenerate. That
  //    is what v7.0 above records.
  //
  //    One carve-out, and it is a row in this very list. A REQUEST row whose
  //    contract BINDS the live schema has nothing to freeze, so it is
  //    regenerated instead - `providers.list@7.0 request` already has been,
  //    twice, for `reasonix` and `antigravity`. That is safe for the reason the
  //    response side is not: a request travels client to host, and a client
  //    only ever names a provider the host itself just reported, so a new id
  //    cannot reach an older host's decoder. Growth in the other direction has
  //    no such argument, which is why the rule above is about responses. See
  //    `providersListRequestSchema`, whose docblock records that v7.0 binds it.
  //  - UNRELEASED: no peer can have negotiated it, so there is no contract to
  //    break, and additive growth regenerates this fixture. `enabled` and
  //    `launchCommand` on `providerProfileSchema` both did exactly that, and
  //    `launchCommand`'s comment says so at the field.
  //
  // **A line is RELEASED when a HOST that advertises it has been published** -
  // not when a tag contains the commit that opened it. Check it with
  // `gh release list --repo traycerai/traycer-internal` INCLUDING prereleases,
  // and read the release's uploaded `protocol-surface.json`, which states the
  // canonical version and the exact response shape that host serves.
  //
  // The repo in that command is load-bearing, not decoration. Hosts are
  // published from the INTERNAL repo; run it against THIS one and the newest
  // host you can see is `host-v1.3.1`, which is the very answer the discredited
  // tag recipe below gave. A reader who omits the flag reaches the wrong
  // conclusion while believing they followed the rule.
  //
  // That wording is this precise because the older recipe here - "it appears in
  // a non-rc `host-v*`/`cli-v*`/`desktop-v*` tag at or above
  // `support-floor.json`", confirmed with
  // `git show <newest non-rc tag>:protocol/src/host/registry.ts` - returned the
  // WRONG ANSWER for `providers.list@9.1` and licensed widening it in place.
  // Every clause of it was true; it just asked about tags. The published host
  // `host-v1.3.2-staging.39.g3a73077` advertises 9.1, carries no matching tag
  // (`git ls-remote --tags origin | grep staging` is empty), and is not an rc.
  //
  // Note that the compat gate's own baseline discovery
  // (`protocol/scripts/compat/resolve-baselines.ts`) matches that same tag
  // pattern, so it could not have caught this either and cannot catch the next
  // one. Until that is reconciled, a staging-only line is guarded by THIS file
  // and by the reader
  // - which is why the rule above is stated here rather than left implied.
  //
  // So the red is a PROMPT to check release status, not a verdict on its own.
  //
  // There is no `providers.list@7.1` row because there is no such line: the
  // enablement pair was its entire delta over 7.0 and both were removed. This
  // list and the snapshot's key set are held equal below, so deleting a row
  // here without deleting the fixture (or the reverse) fails rather than
  // silently narrowing what is guarded.
  // Four freezes here as well: 8.0 froze when 9.0 opened, 9.0 froze at the
  // pre-`autoJudge` state when 9.1 opened, 9.1 froze at the pre-marker login
  // capability when 9.2 opened, and 9.2 froze when `commandcode` opened 10.0.
  // None of those dumps was changed BY its freeze.
  //
  // 9.0 and 9.1 DID move once, wrongly, and that is worth keeping rather than
  // tidying away. An earlier revision of this comment licensed it: "Major 9 is
  // unreleased: no tag contains the commit that opened 9.1, release candidates
  // INCLUDED, and the newest non-rc OSS tag (`host-v1.3.1`) registers
  // `providers.list` only to 8.0." Every clause of that was true and the
  // conclusion was false, because it asked the wrong question. A line is
  // released when a HOST that advertises it has been published, not when an OSS
  // tag contains the commit that opened it: the host release
  // `host-v1.3.2-staging.39.g3a73077` is published and not a draft, and its
  // uploaded `protocol-surface.json` advertises `providers.list` canonical 9.1.
  // So 9.0 and 9.1 were both already in users' hands, `providerCliStateSchemaV*`
  // reached the LIVE capability by reference, and adding two keys to that
  // capability silently widened two released lines - which this snapshot then
  // recorded as the new truth instead of refusing.
  //
  // Read the release status off published host releases (prereleases included),
  // and treat a frozen alias that points at a live nested schema as unfrozen
  // whatever its own docblock says. 8.0 is the worked example of getting it
  // right: `providerCliStateBaseShapeV80` was re-pointed at the hand-frozen
  // four-key `providerLoginCapabilitySchemaV70`, so it stayed byte-identical
  // through the same change that moved the other two.
  "providers.list@8.0": providersListResponseSchemaV80,
  "providers.list@9.0": providersListResponseSchemaV90,
  "providers.list@9.1": providersListResponseSchemaV91,
  // 1.5.0 shipped 9.2.
  "providers.list@9.2": providersListResponseSchemaV92,
  // A published line keeps its preimage even after a later line opens. Shared
  // nested leaves must be frozen before the current provider state grows.
  // 10.0 retains pre-remedy MCP rows, notices and applyRemedy scopes.
  "providers.list@10.0": providersListResponseSchemaV100Preimage,
  // 10.1 excludes macosRequirement.
  "providers.list@10.1": providersListResponseSchemaV101Preimage,
  // 10.2 excludes MCP origin, coverage and decidedBy.
  "providers.list@10.2": providersListResponseSchemaV102Preimage,
  // Kilo's published 10.3 retains its MCP result and error values.
  "providers.list@10.3": providersListResponseSchemaV103Preimage,
  // 10.4 keeps the two-key envelope.
  "providers.list@10.4": providersListResponseSchemaV104Preimage,
  "providers.list@10.5": providersListResponseSchemaV105Preimage,
  "providers.list@10.6": providersListResponseSchemaV106Preimage,
  "providers.list@10.7": providersListResponseSchemaV107Preimage,
  // Keep the released 10.8 shape byte-identical.
  "providers.list@10.8": providersListResponseSchemaV108Preimage,
  "providers.list@10.9": providersListResponseSchemaV109Preimage,
  "providers.list@10.10": providersListResponseSchemaV1010Preimage,
  "providers.list@10.11": providersListResponseSchemaV1011Preimage,
  "providers.list@10.12": providersListResponseSchemaV1012Preimage,
  "providers.list@10.13": providersListResponseSchemaV1013Preimage,
  "providers.list@10.14": providersListResponseSchemaV1014Preimage,
  "providers.list@10.15": providersListResponseSchemaV1015Preimage,
  "providers.list@10.16": providersListResponseSchemaV1016Preimage,
  "providers.list@10.17": providersListResponseSchemaV1017Preimage,
  "providers.list@10.18": providersListResponseSchemaV1018Preimage,
  // 1.0 keeps three failure codes. macos-ineligible requires 1.1.
  "providers.usePackVersion@1.0": providersUsePackVersionResponseSchemaV10,
  "providers.usePackVersion@1.1": providersUsePackVersionResponseSchema,
  // Persisted harness enum lines that start at epoch 5's single installed minor.
  "epic.getChatRunSettings@4.2": getChatRunSettingsResponseSchemaV42,
  "epic.getChatRunSettingsBatch@2.2": getChatRunSettingsBatchResponseSchemaV22,
  "providers.list@1.0..6.0 request": providersListRequestSchemaBeforeV70,
  "providers.list@7.0 request": providersListRequestSchema,
  "providers.list@10.16..10.18 request": providersListRequestSchemaV1016,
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
