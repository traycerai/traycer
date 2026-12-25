import { afterEach, describe, expect, it } from "vitest";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";

import { readHostOwner } from "@/lib/host/host-owner";
import {
  installHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";

afterEach(() => {
  resetHostConnectionRegistryForTest();
});

describe("readHostOwner", () => {
  it("answers a person's computer, a team's with its id, and not known for one not listed", () => {
    installHostDirectoryRows([
      sandboxHostEntry("personal", null),
      sandboxHostEntry("shared", { id: "team-1", name: "Team" }),
    ]);

    expect(readHostOwner("personal")).toEqual({
      kind: "user",
      id: AUTHENTICATED_USER_FIXTURE_ID,
    });
    expect(readHostOwner("shared")).toMatchObject({
      kind: "team",
      id: "team-1",
    });
    expect(readHostOwner("unlisted")).toBeNull();
  });
});
