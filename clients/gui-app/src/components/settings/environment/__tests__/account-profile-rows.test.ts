import { describe, expect, it } from "vitest";
import { accountProfileRows } from "@/components/settings/environment/account-profile-rows";
import { configurationItem } from "./team-configuration-test-support";
import { teamProviderProfile } from "./team-providers-test-support";

function profileItem(profileId: string) {
  return configurationItem({
    kind: "managed_profile",
    key: `claude:${profileId}`,
    value: {
      name: profileId,
      color: null,
      harnessId: "claude",
      accountIdentity: null,
      needsLink: false,
      enabled: true,
    },
  });
}

function listedRecord(profileId: string) {
  return teamProviderProfile({
    profileId,
    label: profileId,
    authStatus: "authenticated",
    personNotice: null,
    apiKeyConfigured: false,
  });
}

describe("accountProfileRows", () => {
  it("orders rows as the record list does, whatever order the items come in, with a row that has no record last", () => {
    const rows = accountProfileRows(
      [profileItem("no-record"), profileItem("prof-a"), profileItem("prof-b")],
      {
        providers: [
          {
            providerId: "claude-code",
            profiles: [listedRecord("prof-b"), listedRecord("prof-a")],
          },
        ],
        removedProfiles: [],
        accountAliases: [],
      },
    );

    expect(rows.map((row) => row.item.key)).toEqual([
      "claude:prof-b",
      "claude:prof-a",
      "claude:no-record",
    ]);
  });
});
