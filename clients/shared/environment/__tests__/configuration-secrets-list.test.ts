import { afterEach, describe, expect, it, vi } from "vitest";
import {
  listSecrets,
  replaceSecretValue,
  verifySecret,
} from "../configuration-secrets";
import { listSecrets as listSecretAccess } from "../configuration-secrets-broker";
import { sendSettings } from "../environment-cloud";
import { createEnvironmentCloud } from "./environment-cloud-test-support";

const SECRET_ID = "30000000-0000-4000-8000-000000000001";
const AT = Date.UTC(2026, 9, 24, 9, 30);

const ROW = {
  id: SECRET_ID,
  name: "STRIPE_KEY",
  kind: "api_key",
  protocol: "https",
  hosts: ["api.stripe.com"],
  currentVersionId: "version-1",
  updatedAt: AT,
};

const TARGET = {
  target: "host" as const,
  hostId: "host-a",
  hostName: "dev-box",
  state: "requested" as const,
  at: AT,
  failedAt: null,
};

const REMOVAL = {
  outcome: "cleanup_requested" as const,
  revokedAt: AT,
  destroyedAt: null,
  targets: [TARGET],
};

const SHAPES = [
  {
    server: "a server that trims the list",
    row: { ...ROW, currentVersionCreatedAt: AT },
    removal: { ...REMOVAL, targetCounts: { requested: 1, confirmed: 2 } },
    accessRow: { id: SECRET_ID, accessMode: "fixed" as const },
    accessRest: {},
  },
  {
    server: "an older server",
    row: { ...ROW, heldBy: [] },
    removal: REMOVAL,
    accessRow: { id: SECRET_ID, accessMode: "fixed" as const, heldBy: [] },
    accessRest: { removed: [] },
  },
];

afterEach(() => {
  vi.restoreAllMocks();
});

function answerWith(body: unknown): string[] {
  const urls: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
    urls.push(input instanceof Request ? input.url : input.toString());
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
  });
  return urls;
}

describe("the app's secrets reads", () => {
  it("asks the list and the access read without what the page doesn't draw", async () => {
    const urls = answerWith({ secrets: [], removed: [] });
    const cloud = createEnvironmentCloud("test-bearer");

    await listSecrets(cloud, "team-a", null);
    await listSecretAccess(cloud, "team-a");

    expect(urls).toEqual([
      "https://authn.example.test/api/v3/environments/team-a/secrets?include=access,cleanup_failure,computers,version_dates&omit=holders,removal_targets",
      "https://authn.example.test/api/v3/environments/team-a/secrets?include=access&omit=holders,removed",
    ]);
  });

  it("reads a row whose access mode this app doesn't know as naming no access, beside the others", async () => {
    const access = { destinationPatterns: [], accessRevision: 1 };
    answerWith({
      secrets: [
        { ...ROW, ...access, accessMode: "a-later-mode" },
        { ...ROW, ...access, id: "other-id", accessMode: "fixed" },
      ],
      removed: [],
    });

    const list = await listSecrets(
      createEnvironmentCloud("test-bearer"),
      "team-a",
      null,
    );

    expect(list.secrets.map((secret) => secret.access)).toEqual([
      undefined,
      { ...access, accessMode: "fixed" },
    ]);
  });

  it("carries what computers get of each secret, and keeps the list when it can't read which received one", async () => {
    const receivedByComputers = [
      { hostId: "host-1", name: "studio", current: true },
    ];
    answerWith({
      secrets: [
        { ...ROW, computerRelease: "released", receivedByComputers },
        { ...ROW, computerRelease: "a_later_reason", receivedByComputers: 1 },
        ROW,
      ],
      removed: [],
    });

    const list = await listSecrets(
      createEnvironmentCloud("test-bearer"),
      "team-a",
      null,
    );

    expect(
      list.secrets.map((secret) => [
        secret.computerRelease,
        secret.receivedByComputers,
      ]),
    ).toEqual([
      ["released", receivedByComputers],
      ["withheld", undefined],
      [undefined, undefined],
    ]);
  });

  it.each(SHAPES)(
    "reads the list and the access rows from $server",
    async ({ row, removal, accessRow, accessRest }) => {
      const cloud = createEnvironmentCloud("test-bearer");
      answerWith({
        secrets: [row],
        removed: [{ id: "removed-1", name: "OLD_KEY", removal }],
      });
      const list = await listSecrets(cloud, "team-a", null);

      expect(list.secrets[0]?.currentVersionCreatedAt).toBe(
        "currentVersionCreatedAt" in row ? AT : undefined,
      );
      expect(list.removed[0]?.removal).toEqual(removal);

      vi.restoreAllMocks();
      answerWith({ secrets: [accessRow], ...accessRest });
      await expect(listSecretAccess(cloud, "team-a")).resolves.toEqual({
        secrets: [{ id: SECRET_ID, accessMode: "fixed" }],
      });
    },
  );
});

describe("a secrets request that got no answer", () => {
  const cloud = createEnvironmentCloud("test-bearer");

  it.each([
    {
      request: "a read",
      send: () => listSecrets(cloud, "team-a", null),
      line: "Couldn't check. Try again.",
    },
    {
      request: "a change",
      send: () =>
        replaceSecretValue(cloud, "team-a", {
          environmentId: "team-a",
          secretId: SECRET_ID,
          value: "secret-value",
          expectedVersionId: "version-1",
        }),
      line: "Couldn't confirm this change. Try again.",
    },
    {
      request: "a Verify",
      send: () =>
        verifySecret(cloud, "team-a", {
          environmentId: "team-a",
          target: "secret",
          secretId: SECRET_ID,
        }),
      line: "Couldn't check. Try again.",
    },
    {
      request: "a settings change",
      send: () => sendSettings(cloud, "PUT", "api/v3/anything", {}),
      line: "Connect to manage settings.",
    },
  ])("says what $request left unknown", async ({ send, line }) => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("lost"));

    await expect(send()).rejects.toMatchObject({ message: line });
  });

  it("says to connect only where nothing was sent", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");

    await expect(
      listSecrets(createEnvironmentCloud(null), "team-a", null),
    ).rejects.toMatchObject({ message: "Connect to manage secrets." });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
