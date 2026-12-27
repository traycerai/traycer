import { expect, it } from "vitest";
import {
  readConfigurationMembers,
  readConfigurationRemovalPreview,
} from "../configuration-members";
import type { EnvironmentCloud } from "../environment-cloud";

it("maps a member's identity and redacts a blank email", async () => {
  const cloud: EnvironmentCloud = {
    authnBaseUrl: "https://authn.example/",
    bearer: { kind: "cloud", getBearerToken: () => "test-token" },
    onOriginSignIn: () => true,
    transport: async () => ({
      status: 200,
      text: JSON.stringify({
        members: [
          {
            id: "seat-viewer",
            email: "",
            user: {
              id: "user-viewer",
              name: "View Only",
              avatarUrl: null,
            },
            effectiveRole: "editor",
            linkedPlan: false,
            inviteState: "accepted",
            invitedAddress: null,
          },
        ],
        viewer: {
          effectiveRole: "editor",
          legacyRoleNoticeSeenAt: null,
          legacyMembers: [],
        },
      }),
    }),
  };

  const answer = await readConfigurationMembers(cloud, "team-a", null, null);

  expect(answer.members).toMatchObject([
    {
      userId: "user-viewer",
      displayName: "View Only",
      avatarUrl: null,
      linkedPlan: false,
      inviteState: "accepted",
      invitedAddress: null,
      email: null,
    },
  ]);
});

it("finishes a cached cursor with every later seat in order, including invitations", async () => {
  const seats = Array.from({ length: 203 }, (_, index) => ({
    id: `seat-${String(index).padStart(3, "0")}`,
    email: "",
    user: null,
    effectiveRole: "viewer",
    linkedPlan: false,
    inviteState: "pending",
    invitedAddress: `invite-${index}@example.test`,
  }));
  const cloud: EnvironmentCloud = {
    authnBaseUrl: "https://authn.example/",
    bearer: { kind: "cloud", getBearerToken: () => "test-token" },
    onOriginSignIn: () => true,
    transport: async () => ({
      status: 200,
      text: JSON.stringify({
        members: seats.toReversed(),
        viewer: {
          effectiveRole: "admin",
          legacyRoleNoticeSeenAt: null,
          legacyMembers: [],
        },
      }),
    }),
  };
  const answer = await readConfigurationMembers(
    cloud,
    "team-a",
    "seat-099",
    null,
  );
  expect(answer.members.map((member) => member.userId)).toEqual(
    seats.slice(100).map((seat) => seat.id),
  );
  expect(answer.nextCursor).toBeNull();
});

function previewCloud(preview: object): {
  readonly cloud: EnvironmentCloud;
  readonly asked: { readonly path: string; readonly body: unknown }[];
} {
  const asked: { path: string; body: unknown }[] = [];
  const member = {
    id: "seat-priya",
    email: "priya@acme.test",
    user: { id: "user-priya", name: "Priya", avatarUrl: null },
    effectiveRole: "editor",
    linkedPlan: false,
    inviteState: "accepted",
    invitedAddress: null,
  };
  return {
    asked,
    cloud: {
      authnBaseUrl: "https://authn.example/",
      bearer: { kind: "cloud", getBearerToken: () => "test-token" },
      onOriginSignIn: () => true,
      transport: (request) => {
        const url = new URL(request.url);
        if (!url.pathname.endsWith("/removal-preview")) {
          return Promise.resolve({
            status: 200,
            text: JSON.stringify({
              members: [member],
              viewer: {
                effectiveRole: "admin",
                legacyRoleNoticeSeenAt: null,
                legacyMembers: [],
              },
            }),
          });
        }
        asked.push({
          path: `${url.pathname}${url.search}`,
          body: request.body,
        });
        return Promise.resolve({ status: 200, text: JSON.stringify(preview) });
      },
    },
  };
}

const studio = { hostId: "host-studio", name: "Studio" };
const laptop = { hostId: "host-laptop", name: null };

it("asks for a removal's computers in the query alone and keeps the member's own", async () => {
  const { cloud, asked } = previewCloud({
    sandboxesToRekey: 2,
    computers: {
      given: [
        { memberId: "seat-other", computers: [laptop], secretNames: ["OTHER"] },
        {
          memberId: "seat-priya",
          computers: [studio],
          secretNames: ["DATABASE_URL"],
        },
      ],
      giverUnknown: [laptop],
    },
  });
  expect(
    await readConfigurationRemovalPreview(cloud, "team-a", "user-priya"),
  ).toEqual({
    sandboxesToRekey: 2,
    computers: {
      given: [studio],
      secretNames: ["DATABASE_URL"],
      giverUnknown: [laptop],
    },
  });
  // An older authn refuses a body key it doesn't know.
  expect(asked).toEqual([
    {
      path: "/api/v3/environments/team-a/members/removal-preview?include=computers",
      body: { memberIds: ["seat-priya"] },
    },
  ]);
});

it.each([
  { from: "an older authn", preview: { sandboxesToRekey: 0 } },
  {
    from: "authn for someone who never joined",
    preview: {
      sandboxesToRekey: 0,
      computers: { given: [], giverUnknown: [laptop] },
    },
  },
])(
  "has no computers in a removal's preview from $from",
  async ({ preview }) => {
    const { cloud } = previewCloud(preview);
    expect(
      await readConfigurationRemovalPreview(cloud, "team-a", "user-priya"),
    ).toEqual({ sandboxesToRekey: 0, computers: null });
  },
);
