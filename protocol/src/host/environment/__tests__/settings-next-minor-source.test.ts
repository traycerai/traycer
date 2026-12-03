import { describe, expect, it } from "vitest";
import { z } from "zod";
import { withSettingsSaveProposalId } from "@traycer/protocol/host/environment/settings-save-proposal-id";
import {
  withSettingsShownCopy,
  withSettingsShownRows,
} from "@traycer/protocol/host/environment/settings-shown-copy";

// Older minors, and other contracts, hold the schema a next minor is built from.
describe("a settings method's next minor leaves the older schema as it was", () => {
  const cases = [
    ["withSettingsSaveProposalId", withSettingsSaveProposalId, "proposalId"],
    ["withSettingsShownCopy", withSettingsShownCopy, "shownCopy"],
    ["withSettingsShownRows", withSettingsShownRows, "shownRows"],
  ] as const;

  it.each(cases)("%s writes nothing on it", (_name, build, field) => {
    const older = z.object({ key: z.string() });
    const before = Reflect.ownKeys(older);

    const next = build(older);

    expect(Reflect.ownKeys(next._zod.def.shape)).toContain(field);
    expect(Reflect.ownKeys(older)).toEqual(before);
    expect(Reflect.ownKeys(older._zod.def.shape)).toEqual(["key"]);
  });
});
