import { describe, expect, it } from "vitest";
import type {
  EnvironmentCloud,
  EnvironmentTransportRequest,
} from "../environment-cloud";
import {
  PERSONAL_FOR_MOVE_MAX_ITEMS,
  readPersonalForMove,
} from "../personal-for-move";

const ME_PATH = "api/v3/environments/me";
const ITEMS_PATH = "api/v3/environments/env-me/items";
const SECRETS_PATH = "api/v3/environments/env-me/secrets";
const PROFILE_RECORDS_PATH = "api/v3/environments/env-me/profile-records";

interface Personal {
  readonly me: { readonly status: number; readonly body: unknown };
  readonly rows: Readonly<Record<string, readonly unknown[]>>;
  readonly secrets: readonly unknown[];
  readonly profileRecords?: { readonly status: number; readonly body: unknown };
}

function personalCloud(personal: Personal): {
  readonly cloud: EnvironmentCloud;
  readonly requested: string[];
  readonly secretQueries: string[];
} {
  const requested: string[] = [];
  const secretQueries: string[] = [];
  const cloud: EnvironmentCloud = {
    authnBaseUrl: "https://authn.test",
    bearer: { kind: "cloud", getBearerToken: () => "bearer" },
    onOriginSignIn: () => true,
    transport: async (request: EnvironmentTransportRequest) => {
      const url = new URL(request.url);
      const path = url.pathname.replace(/^\//u, "");
      requested.push(path);
      if (path === ME_PATH)
        return {
          status: personal.me.status,
          text: JSON.stringify(personal.me.body),
        };
      if (path === ITEMS_PATH) {
        const kind = url.searchParams.get("kind") ?? "";
        const items = personal.rows[kind] ?? [];
        return { status: 200, text: JSON.stringify({ items }) };
      }
      if (path === SECRETS_PATH) {
        secretQueries.push(url.search);
        return {
          status: 200,
          text: JSON.stringify({ secrets: personal.secrets, removed: [] }),
        };
      }
      if (path === PROFILE_RECORDS_PATH) {
        return personal.profileRecords === undefined
          ? { status: 404, text: "{}" }
          : {
              status: personal.profileRecords.status,
              text: JSON.stringify(personal.profileRecords.body),
            };
      }
      return { status: 404, text: "{}" };
    },
  };
  return { cloud, requested, secretQueries };
}

function row(kind: string, key: string, value: unknown): unknown {
  return {
    kind,
    key,
    os: null,
    value,
    revision: 4,
    updatedAt: 1_700_000_000_000,
    writtenBy: { source: "app", hostId: "host-1", hostName: "Rae's Mac" },
  };
}

const SECRET_ROW = {
  id: "secret-1",
  name: "GITHUB_TOKEN",
  kind: "env",
  protocol: "env",
  hosts: [],
  currentVersionId: "version-1",
  updatedAt: 1_700_000_000_000,
};

const FOUND_ME = { status: 200, body: { environmentId: "env-me" } };

describe("readPersonalForMove", () => {
  it("keeps ordinary Personal rows for comparison and excludes auto policy and local skills", async () => {
    const { cloud } = personalCloud({
      me: FOUND_ME,
      rows: {
        variable: [row("variable", "NODE_ENV", "production")],
        shell: [row("shell", "zsh", { path: "/bin/zsh" })],
        auto_policy: [row("auto_policy", "default", { mode: "auto" })],
        skill: [
          row("skill", "/home/u/.claude/skills/review", {
            providerId: "claude-code",
            name: "review",
          }),
        ],
      },
      secrets: [SECRET_ROW],
    });

    await expect(readPersonalForMove(cloud)).resolves.toEqual({
      environmentId: "env-me",
      comparison: {
        personal: {
          items: [
            {
              kind: "variable",
              key: "NODE_ENV",
              os: null,
              value: "production",
            },
            {
              kind: "shell",
              key: "zsh",
              os: null,
              value: { path: "/bin/zsh" },
            },
          ],
          holdsSecrets: true,
        },
      },
    });
  });

  it("says Personal holds no secret when the shorter list is empty", async () => {
    const { cloud, secretQueries } = personalCloud({
      me: FOUND_ME,
      rows: {},
      secrets: [],
    });

    await expect(readPersonalForMove(cloud)).resolves.toEqual({
      environmentId: "env-me",
      comparison: { personal: { items: [], holdsSecrets: false } },
    });
    expect(secretQueries).toEqual(["?view=connector"]);
  });

  it("names the Personal that /me answered, not one read from the environment list", async () => {
    const { cloud } = personalCloud({
      me: FOUND_ME,
      rows: {},
      secrets: [],
    });

    const read = await readPersonalForMove(cloud);

    expect(read?.environmentId).toBe("env-me");
  });

  it("passes only live Personal provider keys to the move plan", async () => {
    const { cloud, requested } = personalCloud({
      me: FOUND_ME,
      rows: {},
      secrets: [],
      profileRecords: {
        status: 200,
        body: {
          enabled: true,
          environmentRevision: "9",
          records: [],
          removed: [],
          aliases: [],
          providerKeys: [
            {
              profileId: "openrouter-profile",
              providerId: "openrouter",
              state: "live",
              signInNumber: "1",
              recordRevision: "3",
              personIntentNumber: "0",
              removedAt: null,
            },
            {
              profileId: "cursor-profile",
              providerId: "cursor",
              state: "removed",
              signInNumber: "1",
              recordRevision: "4",
              personIntentNumber: "1",
              removedAt: 1_700_000_000_000,
            },
          ],
        },
      },
    });

    await expect(readPersonalForMove(cloud)).resolves.toEqual({
      environmentId: "env-me",
      comparison: {
        personal: { items: [], holdsSecrets: false },
        providerKeysInUse: ["openrouter"],
      },
    });
    expect(requested).toContain(PROFILE_RECORDS_PATH);
  });

  it("is null, and reads no item, when Personal cannot be found on the sign-in", async () => {
    const { cloud, requested } = personalCloud({
      me: { status: 401, body: { error: "unauthorized" } },
      rows: { variable: [row("variable", "NODE_ENV", "production")] },
      secrets: [],
    });

    await expect(readPersonalForMove(cloud)).resolves.toBeNull();
    expect(requested).toEqual([ME_PATH]);
  });

  it("is null, not a Personal without secrets, when the secret list fails", async () => {
    const { cloud } = personalCloud({ me: FOUND_ME, rows: {}, secrets: [] });
    const failing: EnvironmentCloud = {
      ...cloud,
      transport: async (request) =>
        new URL(request.url).pathname.endsWith("/secrets")
          ? { status: 503, text: "{}" }
          : cloud.transport(request),
    };

    await expect(readPersonalForMove(failing)).resolves.toBeNull();
  });

  it("is null when Personal holds more rows than the requests carry", async () => {
    const variables = Array.from(
      { length: PERSONAL_FOR_MOVE_MAX_ITEMS + 1 },
      (_, index) => row("variable", `VAR_${String(index)}`, "x"),
    );
    const { cloud } = personalCloud({
      me: FOUND_ME,
      rows: { variable: variables },
      secrets: [],
    });

    await expect(readPersonalForMove(cloud)).resolves.toBeNull();
  });
});
