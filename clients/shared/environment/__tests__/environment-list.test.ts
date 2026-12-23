import { expect, it } from "vitest";
import {
  readEnvironmentList,
  readSettingsEnvironmentList,
} from "../environment-list";
import type { EnvironmentCloud } from "../environment-cloud";
import type { EnvironmentDescriptor } from "@traycer/protocol/host/environment/contracts";

it.each([
  { body: { count: 300 }, expected: 300 },
  {
    body: { hosts: [{ purgePending: false }, { purgePending: true }] },
    expected: 1,
  },
])(
  "joins the host count and organization label to a team row ($expected)",
  async ({ body, expected }) => {
    const cloud: EnvironmentCloud = {
      authnBaseUrl: "https://authn.example/",
      bearer: { kind: "cloud", getBearerToken: () => "test-token" },
      onOriginSignIn: () => true,
      transport: async ({ url }) => {
        if (url.endsWith("/api/v3/environments/team-a/hosts?view=count")) {
          return {
            status: 200,
            text: JSON.stringify(body),
          };
        }
        if (url.endsWith("/api/v3/environments/team-a/members")) {
          return {
            status: 200,
            text: JSON.stringify({ viewer: { effectiveRole: "admin" } }),
          };
        }
        throw new Error("Unexpected environment read");
      },
    };
    const directory: readonly EnvironmentDescriptor[] = [
      {
        environmentId: "team-a",
        ownerKind: "organization",
        ownerId: "org-a",
        roomId: "room-a",
        label: "Acme",
      },
    ];
    const failedRows: string[] = [];

    const environments = await readEnvironmentList(
      cloud,
      directory,
      [{ id: "org-a", slug: "acme" }],
      (environmentId, facts) => failedRows.push(`${environmentId}:${facts}`),
    );

    expect(environments).toMatchObject([
      {
        environmentId: "team-a",
        label: "Acme",
        kind: "team",
        hostCount: expected,
      },
    ]);
    expect(failedRows).toEqual([]);
  },
);

const team: EnvironmentDescriptor = {
  environmentId: "team-a",
  ownerKind: "organization",
  ownerId: "org-a",
  roomId: "room-a",
  label: "Acme",
};
const accountTeams = [{ id: "org-a", slug: "acme" }];
function summaryFixture(status: number, body: object) {
  const requested: string[] = [];
  const cloud: EnvironmentCloud = {
    authnBaseUrl: "https://authn.example/",
    bearer: { kind: "cloud", getBearerToken: () => "test-token" },
    onOriginSignIn: () => true,
    transport: async ({ url }) => {
      requested.push(new URL(url).pathname);
      if (url.endsWith("/settings-summary"))
        return { status, text: JSON.stringify(body) };
      if (url.endsWith("/hosts?view=count"))
        return { status: 200, text: '{"count":7}' };
      return { status: 200, text: '{"viewer":{"effectiveRole":"editor"}}' };
    },
  };
  return { cloud, requested };
}

it("uses one summary and never admits an unlisted team or a removed seat", async () => {
  const row = {
    environmentId: "team-a",
    hostCount: 0,
    effectiveRole: "viewer",
    memberCount: 2,
  };
  const { cloud, requested } = summaryFixture(200, {
    version: 1,
    summaries: [row, { ...row, environmentId: "outside" }],
  });
  const rows = await readSettingsEnvironmentList(
    cloud,
    [team, { ...team, environmentId: "removed" }],
    accountTeams,
    () => {
      throw Error("unexpected legacy read");
    },
  );
  expect(rows).toEqual([
    { ...team, ...row, kind: "team", providerHandle: "acme" },
  ]);
  expect(requested).toEqual(["/api/v3/environments/me/settings-summary"]);
});

it.each([401, 403, 500, 200])(
  "does not fan out after a failed or malformed batch (%i)",
  async (status) => {
    const { cloud, requested } = summaryFixture(status, {});
    await expect(
      readSettingsEnvironmentList(cloud, [team], accountTeams, () => {}),
    ).rejects.toThrow();
    expect(requested).toHaveLength(1);
  },
);

it("uses the compatible count and seat paths on a server without the route", async () => {
  const { cloud, requested } = summaryFixture(404, { error: "Not Found" });
  expect(
    await readSettingsEnvironmentList(cloud, [team], accountTeams, () => {}),
  ).toMatchObject([{ effectiveRole: "editor", hostCount: 7 }]);
  expect(requested).toHaveLength(3);
});
