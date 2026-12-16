import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { validateVersionedRpcRegistry } from "@traycer/protocol/framework/index";
import {
  upgradeRequestToVersion,
  upgradeResponseToVersion,
} from "@traycer/protocol/framework/versioned-rpc";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  decodeResponsePayload,
  decodeResponsePayloadWithContext,
  prepareRequestPayload,
} from "@traycer/protocol/host-transport/remote/rpc-codec";
import {
  environmentConfigurationA2aScreeningPolicyGetV10,
  environmentConfigurationA2aScreeningPolicyPutV10,
  ENVIRONMENT_A2A_SCREENING_GUIDE_MAX_BYTES,
  environmentConfigurationRevisionV10,
  environmentConfigurationGuideGetUpgradeV10ToV11,
  environmentConfigurationGuideGetV10,
  environmentConfigurationGuideGetV11,
  environmentConfigurationGuideResetV10,
  environmentConfigurationGuideSetV10,
  environmentConfigurationItemsDeleteV10,
  environmentConfigurationItemsPutV10,
  environmentConfigurationItemsV10,
  environmentConfigurationMcpServersDeleteV10,
  environmentConfigurationMcpServersSetEnabledV10,
  environmentConfigurationMcpServersListV10,
  environmentConfigurationMcpServersPutUpgradeV10ToV11,
  environmentConfigurationMcpServersPutV10,
  environmentConfigurationMcpServersPutV11,
  environmentConfigurationPolicyPutV10,
  environmentConfigurationSkillsListV10,
  environmentConfigurationSkillsListV11,
  environmentConfigurationSkillsRemoveV10,
  environmentConfigurationSkillsRestoreBundledV10,
  environmentConfigurationSkillsSearchV10,
  environmentConfigurationSkillsSetPolicyV10,
  environmentConfigurationSkillsImportV10,
  environmentConfigurationSkillsSetProvidersV10,
  environmentConfigurationSkillsStateV10,
  environmentConfigurationSkillsUpdateV10,
  environmentBuiltInSkillsListV10,
  environmentBuiltInSkillsReadV10,
  environmentBuiltInSkillsReadV11,
  environmentConfigurationSkillsUploadV10,
  environmentHistoryV10,
  environmentPlansListV10,
  environmentPlansListV11,
  environmentPlansUnlinkV11,
  environmentPlansUnlinkPreviewV10,
  environmentPlansUnlinkV10,
  ENVIRONMENT_POLICY_MAX_BYTES,
  ENVIRONMENT_SKILL_ARCHIVE_MAX_BYTES,
} from "@traycer/protocol/host/environment/configuration-contracts";
import {
  environmentHostBindV10,
  environmentHostBindV11,
  environmentHostListV10,
  environmentHostListV11,
  environmentHostReadV10,
  environmentHostReadV11,
  environmentListUpgradeV10ToV11,
  environmentListV10,
  environmentListV11,
  environmentEffectiveRoleSchema,
  environmentMemberRoleSchema,
  grantedEnvironmentRole,
  grantedTeamMemberRole,
  environmentMembersInviteV10,
  environmentMembersNoticeSeenV10,
  environmentInvitationsAcceptV10,
  environmentInvitationsListV10,
  environmentMembersSeatsV10,
  environmentMembersRemovePreviewV10,
  environmentMembersRemoveV10,
  environmentMembersSetRoleV10,
  environmentMembersV10,
  environmentPreviewLocalFactsV10,
  type EnvironmentMembersResponseV11,
} from "@traycer/protocol/host/environment/contracts";
import {
  environmentMoveAcceptV10,
  environmentMoveItemChoiceKey,
  environmentMovePlanUpgradeV10ToV11,
  environmentMovePlanUpgradeV11ToV12,
  environmentMovePlanV10,
  environmentMovePlanV11,
  environmentMovePlanV12,
  environmentMoveStageV10,
  environmentMoveStartV10,
  environmentMoveOutcomeV10,
  environmentMoveStopPreviewUpgradeV10ToV11,
  environmentMoveStopPreviewV10,
  environmentMoveStopPreviewV11,
  environmentMoveStopV10,
} from "@traycer/protocol/host/environment/move-contracts";
import { ENVIRONMENT_REDESIGN_RPC_METHODS } from "@traycer/protocol/host/environment/redesign-rpc-methods";

const PERSONAL = {
  environmentId: "env_01J0000000000000000000001",
  ownerKind: "user",
  ownerId: "user-1",
  roomId: "b".repeat(64),
  label: "Personal",
};

const TEAM = {
  environmentId: "env_01J0000000000000000000002",
  ownerKind: "organization",
  ownerId: "team-1",
  roomId: "a".repeat(64),
  label: "acme",
};

describe("environment.list protocol contract", () => {
  it("parses an empty request and a list of personal and team environments", () => {
    expect(environmentListV10.requestSchema.parse({})).toEqual({});
    const response = { environments: [PERSONAL, TEAM] };
    expect(environmentListV10.responseSchema.parse(response)).toEqual(response);
  });

  it("rejects an unknown owner kind, a missing room, or a bare array root", () => {
    const { roomId: _roomId, ...noRoom } = TEAM;
    for (const bad of [
      { environments: [{ ...TEAM, ownerKind: "bot" }] },
      { environments: [noRoom] },
      [PERSONAL],
    ]) {
      expect(environmentListV10.responseSchema.safeParse(bad).success).toBe(
        false,
      );
    }
  });

  it("registers off the released floor with unsupported degrade", () => {
    expect(() =>
      validateVersionedRpcRegistry({
        "environment.list": hostRpcRegistry["environment.list"],
      }),
    ).not.toThrow();
    expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain("environment.list");
    const entry = hostRpcRegistry["environment.list"];
    expect(entry.degrade).toEqual({ kind: "unsupported" });
    expect(entry[1].latestMinor).toBe(1);
    expect(entry[1].versions[0].contract).toBe(environmentListV10);
    expect(entry[1].versions[1].contract).toBe(environmentListV11);
    expect(entry[1].versions[1].upgradeFromPreviousVersion).toBe(
      environmentListUpgradeV10ToV11,
    );
  });
});

describe("retired team provider profile methods", () => {
  it("does not register retired provider profile calls on the real host registry", () => {
    for (const method of [
      "environment.providers.list",
      "environment.providers.signOutProfile",
      "environment.providers.removeProfile",
      "environment.providers.renameProfile",
    ]) {
      expect(Object.hasOwn(hostRpcRegistry, method)).toBe(false);
    }
  });
});

describe("environment.host.read / .bind / .list protocol contracts", () => {
  it("answer the host id, its environment and whether the binding is explicit", () => {
    const unbound = {
      hostId: "host-1",
      environment: PERSONAL,
      explicit: false,
      enrolledByUserId: null,
      canUnbind: false,
    };
    const bound = {
      hostId: "host-1",
      environment: TEAM,
      explicit: true,
      enrolledByUserId: "user-1",
      canUnbind: true,
    };
    expect(environmentHostReadV10.requestSchema.parse({})).toEqual({});
    expect(environmentHostReadV10.responseSchema.parse(unbound)).toEqual(
      unbound,
    );
    expect(
      environmentHostBindV10.requestSchema.parse({
        environmentId: TEAM.environmentId,
      }),
    ).toEqual({ environmentId: TEAM.environmentId });
    expect(environmentHostBindV10.responseSchema.parse(bound)).toEqual(bound);
  });

  it("rejects a bind without an environment and a binding missing a field", () => {
    expect(environmentHostBindV10.requestSchema.safeParse({}).success).toBe(
      false,
    );
    expect(
      environmentHostBindV10.requestSchema.safeParse({ environmentId: "" })
        .success,
    ).toBe(false);
    const full = {
      hostId: "host-1",
      environment: PERSONAL,
      explicit: false,
      enrolledByUserId: null,
      canUnbind: false,
    };
    for (const key of ["explicit", "enrolledByUserId", "canUnbind"] as const) {
      const { [key]: _dropped, ...partial } = full;
      expect(
        environmentHostReadV10.responseSchema.safeParse(partial).success,
      ).toBe(false);
    }
    expect(
      environmentHostReadV10.responseSchema.safeParse({
        ...full,
        enrolledByUserId: "",
      }).success,
    ).toBe(false);
  });

  it("round-trips both read versions and upgrades an old host with an explicit null", () => {
    const legacyResponse = environmentHostReadV10.responseSchema.parse({
      hostId: "host-1",
      environment: TEAM,
      explicit: true,
      enrolledByUserId: "user-1",
      canUnbind: true,
    });
    const upgraded = decodeResponsePayload(
      hostRpcRegistry["environment.host.read"],
      { major: 1, minor: 1 },
      { major: 1, minor: 0 },
      legacyResponse,
      "request-1",
      "environment.host.read",
    );
    const newHostResponse = environmentHostReadV11.responseSchema.parse({
      ...legacyResponse,
      sharingGeneration: 12,
    });
    const decodedNewHostResponse = decodeResponsePayload(
      hostRpcRegistry["environment.host.read"],
      { major: 1, minor: 0 },
      { major: 1, minor: 1 },
      newHostResponse,
      "request-2",
      "environment.host.read",
    );
    const decodedNewHostForNewClient = decodeResponsePayload(
      hostRpcRegistry["environment.host.read"],
      { major: 1, minor: 1 },
      { major: 1, minor: 1 },
      newHostResponse,
      "request-3",
      "environment.host.read",
    );
    const legacyClientResponse = environmentHostReadV10.responseSchema.parse(
      decodedNewHostResponse,
    );

    expect({
      upgraded,
      decodedNewHostAtNewClient: decodedNewHostForNewClient,
      decodedNewHostAtOldClient: legacyClientResponse,
      rejectedMissingGeneration:
        environmentHostReadV11.responseSchema.safeParse(legacyResponse).success,
      rejectedNegativeGeneration:
        environmentHostReadV11.responseSchema.safeParse({
          ...legacyResponse,
          sharingGeneration: -1,
        }).success,
      acceptedNullGeneration: environmentHostReadV11.responseSchema.safeParse({
        ...legacyResponse,
        sharingGeneration: null,
      }).success,
    }).toEqual({
      upgraded: { ...legacyResponse, sharingGeneration: null },
      decodedNewHostAtNewClient: {
        ...legacyResponse,
        sharingGeneration: 12,
      },
      decodedNewHostAtOldClient: legacyResponse,
      rejectedMissingGeneration: false,
      rejectedNegativeGeneration: false,
      acceptedNullGeneration: true,
    });
  });

  it("keeps both bind minors wire compatible while advertising team transfer on 1.1", () => {
    const method = "environment.host.bind";
    const registry = hostRpcRegistry[method];
    validateVersionedRpcRegistry({ [method]: registry });
    const params = { environmentId: TEAM.environmentId };
    const binding = {
      hostId: "host-1",
      environment: TEAM,
      explicit: true,
      enrolledByUserId: null,
      canUnbind: true,
    };
    for (const minor of [0, 1]) {
      const version = { major: 1, minor };
      const prepared = prepareRequestPayload(
        registry,
        { major: 1, minor: 1 },
        version,
        params,
        "bind-request",
        method,
      );
      expect(prepared).toEqual({
        onWireVersion: version,
        onWirePayload: params,
      });
      expect(
        decodeResponsePayload(
          registry,
          { major: 1, minor: 1 },
          version,
          binding,
          "bind-request",
          method,
        ),
      ).toEqual(binding);
    }
    expect(environmentHostBindV11.requestSchema).toBe(
      environmentHostBindV10.requestSchema,
    );
    expect(environmentHostBindV11.responseSchema).toBe(
      environmentHostBindV10.responseSchema,
    );
  });

  it("register off the released floor with unsupported degrade", () => {
    for (const [method, contract] of [
      ["environment.host.read", environmentHostReadV10],
      ["environment.host.bind", environmentHostBindV10],
      ["environment.host.list", environmentHostListV10],
      ["environment.members", environmentMembersV10],
    ] as const) {
      expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(method);
      const entry = hostRpcRegistry[method];
      expect(entry.degrade).toEqual({ kind: "unsupported" });
      expect(entry[1].versions[0].contract).toBe(contract);
    }
    expect(hostRpcRegistry["environment.host.read"][1].latestMinor).toBe(1);
    expect(hostRpcRegistry["environment.host.bind"][1].latestMinor).toBe(1);
    expect(hostRpcRegistry["environment.host.list"][1].latestMinor).toBe(2);
    expect(hostRpcRegistry["environment.members"][1].latestMinor).toBe(2);
  });
});

describe("environment.host.list protocol contract", () => {
  it("parses an environment id and every host bound to it", () => {
    expect(
      environmentHostListV10.requestSchema.parse({
        environmentId: TEAM.environmentId,
      }),
    ).toEqual({ environmentId: TEAM.environmentId });
    const response = {
      hosts: [
        {
          hostId: "host-1",
          hostLabel: "studio",
          hostPlatform: "darwin-arm64",
          enrolledByUserId: "user-1",
          kind: "personal",
          boundAt: 1_700_000_000_000,
        },
        {
          hostId: "host-2",
          hostLabel: null,
          hostPlatform: null,
          enrolledByUserId: "user-2",
          kind: "sandbox",
          boundAt: 1_700_000_000_001,
        },
      ],
    };
    expect(environmentHostListV10.responseSchema.parse(response)).toEqual(
      response,
    );
  });

  it("rejects a request without an environment, a host without its enroller or kind, a kind it does not know, or a bare array root", () => {
    expect(environmentHostListV10.requestSchema.safeParse({}).success).toBe(
      false,
    );
    const host = {
      hostId: "host-1",
      hostLabel: null,
      hostPlatform: null,
      enrolledByUserId: "user-1",
      kind: "personal",
      boundAt: 1,
    };
    const { enrolledByUserId: _enrolledBy, ...noEnroller } = host;
    const { kind: _kind, ...noKind } = host;
    for (const bad of [
      { hosts: [noEnroller] },
      { hosts: [noKind] },
      { hosts: [{ ...host, kind: "laptop" }] },
      [host],
    ]) {
      expect(environmentHostListV10.responseSchema.safeParse(bad).success).toBe(
        false,
      );
    }
  });
});

describe("environment.members protocol contract", () => {
  it("parses a first-page request, a cursor, and a page of members with a next cursor", () => {
    for (const request of [
      { environmentId: TEAM.environmentId, cursor: null },
      { environmentId: TEAM.environmentId, cursor: "user-2" },
    ]) {
      expect(environmentMembersV10.requestSchema.parse(request)).toEqual(
        request,
      );
    }
    const response = {
      members: [
        { userId: "user-1", displayName: "Ada", avatarUrl: "https://a/1.png" },
        { userId: "user-2", displayName: null, avatarUrl: null },
      ],
      nextCursor: "user-2",
    };
    expect(environmentMembersV10.responseSchema.parse(response)).toEqual(
      response,
    );
  });

  it("rejects a request without a cursor, a member without a user id, an empty name, an empty next cursor, or a bare array root", () => {
    expect(
      environmentMembersV10.requestSchema.safeParse({
        environmentId: TEAM.environmentId,
      }).success,
    ).toBe(false);
    const member = { userId: "user-1", displayName: "Ada", avatarUrl: null };
    const { userId: _userId, ...noUser } = member;
    for (const bad of [
      { members: [noUser], nextCursor: null },
      { members: [{ ...member, displayName: "" }], nextCursor: null },
      { members: [member], nextCursor: "" },
      [member],
    ]) {
      expect(environmentMembersV10.responseSchema.safeParse(bad).success).toBe(
        false,
      );
    }
  });
});

/**
 * Viewer remains a team seat role in both the decodable and granted
 * vocabularies. Values outside the vocabulary still resolve to no role.
 */
describe("the viewer role decodes and is granted", () => {
  it("parses viewer in the environment's effective-role and member-role enums", () => {
    expect(environmentEffectiveRoleSchema.parse("viewer")).toBe("viewer");
    expect(environmentMemberRoleSchema.parse("viewer")).toBe("viewer");
  });

  it("resolves viewer roles and leaves unknown roles ungranted", () => {
    const team = environmentListV11.responseSchema.parse({
      environments: [
        {
          ...TEAM,
          effectiveRole: "viewer",
          kind: "team",
          hostCount: 1,
          providerHandle: "acme",
        },
      ],
    }).environments[0];
    expect(grantedEnvironmentRole(team.effectiveRole)).toBe("viewer");
    expect(grantedEnvironmentRole("editor")).toBe("editor");
    expect(grantedEnvironmentRole("superuser")).toBeNull();
    expect(grantedTeamMemberRole("viewer")).toBe("viewer");
    expect(grantedTeamMemberRole("admin")).toBe("admin");
    expect(grantedTeamMemberRole("superuser")).toBeNull();
  });
});

describe("environment.list@1.1, environment.host.list@1.1 and environment.members@1.1 upgrade from @1.0 through the registry", () => {
  const ONE_ZERO = { major: 1, minor: 0 } as const;
  const ONE_ONE = { major: 1, minor: 1 } as const;
  const ONE_TWO = { major: 1, minor: 2 } as const;

  it("upgrades environment.list: a user-owned environment is the caller's own personal one, any other is a team they only view", () => {
    const response = environmentListV10.responseSchema.parse({
      environments: [PERSONAL, TEAM],
    });
    const upgraded = upgradeResponseToVersion(
      hostRpcRegistry["environment.list"],
      ONE_ZERO,
      ONE_ONE,
      response,
    );
    expect(upgraded).toEqual({
      environments: [
        {
          ...PERSONAL,
          effectiveRole: "owner",
          kind: "personal",
          hostCount: 0,
          providerHandle: null,
        },
        {
          ...TEAM,
          effectiveRole: "viewer",
          kind: "team",
          hostCount: 0,
          providerHandle: null,
        },
      ],
    });
    expect(
      upgraded.environments.map((environment) =>
        grantedEnvironmentRole(environment.effectiveRole),
      ),
    ).toEqual(["owner", "viewer"]);
    // The upgraded answer is a valid @1.1 answer, and the request is untouched.
    expect(environmentListV11.responseSchema.parse(upgraded)).toEqual(upgraded);
    expect(
      upgradeRequestToVersion(
        hostRpcRegistry["environment.list"],
        ONE_ZERO,
        ONE_ONE,
        environmentListV10.requestSchema.parse({}),
      ),
    ).toEqual({});
    expect(environmentListUpgradeV10ToV11.to).toEqual(ONE_ONE);
  });

  it("parses an @1.1 environment with its role, kind, host count and provider handle, and rejects a role it does not know", () => {
    const team = {
      ...TEAM,
      effectiveRole: "admin",
      kind: "team",
      hostCount: 3,
      providerHandle: "acme",
    };
    expect(
      environmentListV11.responseSchema.parse({ environments: [team] }),
    ).toEqual({ environments: [team] });
    for (const bad of [
      { ...team, effectiveRole: "superuser" },
      { ...team, kind: "group" },
      { ...team, hostCount: -1 },
      { ...team, providerHandle: "" },
    ]) {
      expect(
        environmentListV11.responseSchema.safeParse({ environments: [bad] })
          .success,
      ).toBe(false);
    }
  });

  it("upgrades environment.host.list: every host is not known to be reachable, never reported, with no apply states", () => {
    const host = {
      hostId: "host-1",
      hostLabel: "studio",
      hostPlatform: "darwin-arm64",
      enrolledByUserId: "user-1",
      kind: "personal",
      boundAt: 1_700_000_000_000,
    };
    const response = environmentHostListV10.responseSchema.parse({
      hosts: [host],
    });
    const upgraded = upgradeResponseToVersion(
      hostRpcRegistry["environment.host.list"],
      ONE_ZERO,
      ONE_ONE,
      response,
    );
    expect(upgraded).toEqual({
      hosts: [{ ...host, reachable: false, lastReportedAt: null, applied: [] }],
    });
    const request = environmentHostListV10.requestSchema.parse({
      environmentId: TEAM.environmentId,
    });
    expect(
      upgradeRequestToVersion(
        hostRpcRegistry["environment.host.list"],
        ONE_ZERO,
        ONE_ONE,
        request,
      ),
    ).toEqual(request);
  });

  it("upgrades environment.host.list@1.1 to @1.2: every host has not said whether it has a Local row", () => {
    const host = {
      hostId: "host-1",
      hostLabel: "studio",
      hostPlatform: "darwin-arm64",
      enrolledByUserId: "user-1",
      kind: "personal",
      boundAt: 1_700_000_000_000,
      reachable: true,
      lastReportedAt: 1_700_000_000_000,
      applied: [],
    };
    const response = environmentHostListV11.responseSchema.parse({
      hosts: [host, { ...host, hostId: "host-2" }],
    });
    expect(
      upgradeResponseToVersion(
        hostRpcRegistry["environment.host.list"],
        ONE_ONE,
        ONE_TWO,
        response,
      ),
    ).toEqual({
      hosts: [
        { ...host, hasLocalRow: null },
        { ...host, hostId: "host-2", hasLocalRow: null },
      ],
    });
  });

  it("keeps hasLocalRow on an @1.2 host, and a @1.1 caller's reparse drops it", () => {
    const v11 =
      hostRpcRegistry["environment.host.list"][1].versions[1].contract;
    const v12 =
      hostRpcRegistry["environment.host.list"][1].versions[2].contract;
    const host = {
      hostId: "host-1",
      hostLabel: "studio",
      hostPlatform: "darwin-arm64",
      enrolledByUserId: "user-1",
      kind: "personal",
      boundAt: 1_700_000_000_000,
      reachable: true,
      lastReportedAt: 1_700_000_000_000,
      applied: [],
    };
    const answer = { hosts: [{ ...host, hasLocalRow: true }] };
    expect(v12.responseSchema.parse(answer)).toEqual(answer);
    expect(v11.responseSchema.parse(answer)).toEqual({ hosts: [host] });
  });

  it("parses an @1.1 host with null enroller and bind time, which @1.0 rejects, and rejects an unknown apply state", () => {
    const v10 =
      hostRpcRegistry["environment.host.list"][1].versions[0].contract;
    const v11 =
      hostRpcRegistry["environment.host.list"][1].versions[1].contract;
    const host = {
      hostId: "host-1",
      hostLabel: null,
      hostPlatform: null,
      enrolledByUserId: null,
      kind: "personal",
      boundAt: null,
      reachable: true,
      lastReportedAt: 1_700_000_000_000,
      applied: [
        {
          itemKey: "variable:A:B",
          state: "not_applied",
          reason: "permission_denied",
          at: 1,
        },
      ],
    };
    expect(v11.responseSchema.parse({ hosts: [host] })).toEqual({
      hosts: [host],
    });
    expect(v10.responseSchema.safeParse({ hosts: [host] }).success).toBe(false);
    expect(
      v11.responseSchema.safeParse({
        hosts: [
          { ...host, applied: [{ ...host.applied[0], state: "exploded" }] },
        ],
      }).success,
    ).toBe(false);
  });

  it("upgrades environment.members: each member is the least role with no plan or invitation, and the page has no notice", () => {
    const response = environmentMembersV10.responseSchema.parse({
      members: [
        { userId: "user-1", displayName: "Ada", avatarUrl: null },
        { userId: "user-2", displayName: null, avatarUrl: "https://a/2.png" },
      ],
      nextCursor: "user-2",
    });
    const upgraded = upgradeResponseToVersion(
      hostRpcRegistry["environment.members"],
      ONE_ZERO,
      ONE_ONE,
      response,
    );
    expect(upgraded).toEqual({
      members: response.members.map((member) => ({
        ...member,
        effectiveRole: "viewer",
        linkedPlan: false,
        inviteState: null,
        invitedAddress: null,
      })),
      nextCursor: "user-2",
      legacyRoleNoticeSeenAt: null,
      legacyMembers: [],
    });
    expect(
      upgraded.members.map((member) =>
        grantedTeamMemberRole(member.effectiveRole),
      ),
    ).toEqual(["viewer", "viewer"]);
  });

  it("upgrades an environment.members@1.1 page to @1.2 with each member's email null, and parses an @1.2 email", () => {
    const v11Page: EnvironmentMembersResponseV11 = {
      members: [
        {
          userId: "user-1",
          displayName: "Ada",
          avatarUrl: null,
          effectiveRole: "admin",
          linkedPlan: false,
          inviteState: "accepted",
          invitedAddress: null,
        },
      ],
      nextCursor: null,
      legacyRoleNoticeSeenAt: 1_700_000_000_000,
      legacyMembers: ["Grace"],
    };
    const upgraded = upgradeResponseToVersion(
      hostRpcRegistry["environment.members"],
      ONE_ONE,
      ONE_TWO,
      v11Page,
    );
    expect(upgraded).toEqual({
      ...v11Page,
      members: [{ ...v11Page.members[0], email: null }],
    });

    const v12 = hostRpcRegistry["environment.members"][1].versions[2].contract;
    const withEmail = {
      ...v11Page,
      members: [{ ...v11Page.members[0], email: "ada@example.com" }],
    };
    expect(v12.responseSchema.parse(withEmail)).toEqual(withEmail);
    expect(
      v12.responseSchema.safeParse({
        ...v11Page,
        members: [{ ...v11Page.members[0], email: "" }],
      }).success,
    ).toBe(false);
  });

  it("parses an @1.1 member carrying an invitation and rejects a role or invite state it does not know", () => {
    const v11 = hostRpcRegistry["environment.members"][1].versions[1].contract;
    const member = {
      userId: "user-1",
      displayName: null,
      avatarUrl: null,
      effectiveRole: "editor",
      linkedPlan: true,
      inviteState: "pending",
      invitedAddress: "ada@example.com",
    };
    const page = {
      members: [member],
      nextCursor: null,
      legacyRoleNoticeSeenAt: 1_700_000_000_000,
      legacyMembers: ["Grace"],
    };
    expect(v11.responseSchema.parse(page)).toEqual(page);
    for (const bad of [
      { ...member, effectiveRole: "owner" },
      { ...member, inviteState: "expired" },
      { ...member, invitedAddress: "" },
    ]) {
      expect(
        v11.responseSchema.safeParse({ ...page, members: [bad] }).success,
      ).toBe(false);
    }
  });
});

interface RedesignWireCase {
  readonly method: keyof typeof ENVIRONMENT_REDESIGN_RPC_METHODS;
  readonly contract: {
    readonly requestSchema: z.ZodType;
    readonly responseSchema: z.ZodType;
  };
  readonly request: unknown;
  readonly badRequest: unknown;
  readonly response: unknown;
  readonly badResponse: unknown;
}

const MOVE_ROW = {
  kind: "variable",
  key: "API_BASE",
  os: null,
  label: "API_BASE",
  detail: null,
};
const ITEM_ADDRESS = {
  environmentId: TEAM.environmentId,
  kind: "variable",
  key: "API_BASE",
  os: "any",
  revision: 3,
};

const STAGED_MOVE = {
  evidence: {
    attemptId: "123e4567-e89b-42d3-a456-426614174000",
    planHash: "a".repeat(64),
    planRevision: 2,
    hostVersion: "1.4.0",
    itemCount: 1,
    keyChoices: [{ key: "API_BASE", choice: "stays" }],
    sourceHostId: "223e4567-e89b-42d3-a456-426614174000",
    sharingGeneration: 1,
    targetKind: "personal",
    environmentId: PERSONAL.environmentId,
    disclosureVersion: 1,
  },
  authorization: { manifestHash: "b".repeat(64) },
};
const MOVE_ACCEPTANCE_ID = "323e4567-e89b-42d3-a456-426614174000";

/** "# hi" in standard base64: the bytes of a built-in's SKILL.md. */
const SKILL_MD_BASE64 = "IyBoaQ==";

const REDESIGN_WIRE_CASES: readonly RedesignWireCase[] = [
  {
    method: "environment.configuration.revision",
    contract: environmentConfigurationRevisionV10,
    request: { environmentId: TEAM.environmentId },
    badRequest: { environmentId: "" },
    response: { revision: "9007199254740993" },
    badResponse: { revision: 15 },
  },
  {
    method: "environment.move.plan",
    contract: environmentMovePlanV10,
    request: {},
    badRequest: "plan",
    response: {
      planHash: "h1",
      planRevision: 2,
      hostVersion: "1.4.0",
      disclosureVersion: 1,
      rows: {
        moves: [MOVE_ROW],
        staysOnThisComputer: [],
        alreadyInPersonal: [],
        differsMasked: [],
        looksLikeAKey: [],
      },
    },
    badResponse: {
      planHash: "h1",
      planRevision: 2,
      hostVersion: "1.4.0",
      disclosureVersion: 1,
      rows: { moves: [MOVE_ROW] },
    },
  },
  {
    method: "environment.move.accept",
    contract: environmentMoveAcceptV10,
    request: {
      planHash: "h1",
      keyChoices: [{ key: "item:variable:TOKEN", choice: "stays" }],
    },
    badRequest: {
      planHash: "h1",
      keyChoices: [{ key: "TOKEN", choice: "sell" }],
    },
    response: { outcome: "accepted", attemptId: "a1", consentId: "c1" },
    badResponse: { outcome: "accepted", attemptId: "a1" },
  },
  {
    method: "environment.move.stage",
    contract: environmentMoveStageV10,
    request: {
      target: { kind: "personal", environmentId: PERSONAL.environmentId },
      keyChoices: [{ key: "API_BASE", choice: "stays" }],
      personal: {
        items: [
          {
            kind: "variable",
            key: "API_BASE",
            os: null,
            value: "https://api.example.com",
          },
        ],
        holdsSecrets: false,
      },
    },
    badRequest: {
      target: { kind: "personal", environmentId: PERSONAL.environmentId },
      keyChoices: [{ key: "API_BASE", choice: "moves" }],
      personal: { items: [], holdsSecrets: false },
    },
    response: STAGED_MOVE,
    badResponse: {
      ...STAGED_MOVE,
      authorization: { manifestHash: "not-a-sha256-hash" },
    },
  },
  {
    method: "environment.move.start",
    contract: environmentMoveStartV10,
    request: {
      attemptId: STAGED_MOVE.evidence.attemptId,
      planHash: STAGED_MOVE.evidence.planHash,
      acceptanceId: MOVE_ACCEPTANCE_ID,
    },
    badRequest: {
      attemptId: STAGED_MOVE.evidence.attemptId,
      planHash: STAGED_MOVE.evidence.planHash,
      acceptanceId: "not-a-uuid",
    },
    response: {
      state: "running",
      attemptId: STAGED_MOVE.evidence.attemptId,
      acceptanceId: MOVE_ACCEPTANCE_ID,
    },
    badResponse: {
      state: "retry",
      attemptId: STAGED_MOVE.evidence.attemptId,
      acceptanceId: MOVE_ACCEPTANCE_ID,
    },
  },
  {
    method: "environment.move.outcome",
    contract: environmentMoveOutcomeV10,
    request: { attemptId: "ended-attempt" },
    badRequest: { attemptId: "" },
    response: { state: "not_found", attemptId: "ended-attempt" },
    badResponse: { state: "not_found", attemptId: "" },
  },
  {
    method: "environment.move.stopPreview",
    contract: environmentMoveStopPreviewV10,
    request: {},
    badRequest: 7,
    response: {
      managed: [MOVE_ROW],
      needsChoice: [{ row: MOVE_ROW, reason: "edited_here" }],
    },
    badResponse: {
      managed: [],
      needsChoice: [{ row: MOVE_ROW, reason: "forgotten" }],
    },
  },
  {
    method: "environment.move.stop",
    contract: environmentMoveStopV10,
    request: {
      choices: [{ kind: "variable", key: "TOKEN", choice: "keep_locally" }],
    },
    badRequest: {
      choices: [{ kind: "variable", key: "TOKEN", choice: "burn" }],
    },
    response: { outcome: "stopped" },
    badResponse: { outcome: "gone" },
  },
  {
    method: "environment.configuration.items",
    contract: environmentConfigurationItemsV10,
    request: { environmentId: TEAM.environmentId },
    badRequest: { environmentId: "" },
    response: {
      items: [
        {
          kind: "variable",
          key: "API_BASE",
          os: "any",
          value: "https://api.example.com",
          revision: 3,
          updatedAt: 1_700_000_000_000,
          writtenBy: { source: "live", hostId: null, hostName: null },
        },
      ],
    },
    badResponse: {
      items: [
        {
          kind: "variable",
          key: "API_BASE",
          os: "any",
          value: "x",
          updatedAt: 1,
          writtenBy: { source: "live", hostId: null, hostName: null },
        },
      ],
    },
  },
  {
    method: "environment.configuration.items.put",
    contract: environmentConfigurationItemsPutV10,
    request: { ...ITEM_ADDRESS, value: { url: "https://a" }, revision: null },
    badRequest: { ...ITEM_ADDRESS, revision: null },
    response: { outcome: "saved", revision: 4 },
    badResponse: { outcome: "merged" },
  },
  {
    method: "environment.configuration.items.delete",
    contract: environmentConfigurationItemsDeleteV10,
    request: ITEM_ADDRESS,
    badRequest: { ...ITEM_ADDRESS, os: "plan9" },
    response: { outcome: "conflict", current: null },
    badResponse: { outcome: "conflict" },
  },
  {
    method: "environment.configuration.mcpServers.put",
    contract: environmentConfigurationMcpServersPutV10,
    request: {
      environmentId: TEAM.environmentId,
      serverId: null,
      name: "docs",
      transport: "http",
      url: "https://mcp.example.com",
      command: null,
      args: [],
      env: ["DOCS_TOKEN"],
      toolToggles: { claude: { search: true } },
      credential: { kind: "pat", pat: "ghp_x" },
    },
    badRequest: {
      environmentId: TEAM.environmentId,
      serverId: null,
      name: "docs",
      transport: "websocket",
      url: null,
      command: null,
      args: [],
      env: [],
      toolToggles: {},
      credential: { kind: "unchanged" },
    },
    response: { outcome: "refused", reason: "invalid_body" },
    badResponse: { outcome: "saved" },
  },
  {
    method: "environment.configuration.mcpServers.list",
    contract: environmentConfigurationMcpServersListV10,
    request: { environmentId: TEAM.environmentId },
    badRequest: {},
    response: {
      servers: [
        {
          serverId: "3f1c0d1e-0000-4000-8000-000000000001",
          name: "docs",
          transport: "http",
          url: "https://mcp.example.com",
          command: null,
          args: [],
          env: [],
          credential: {
            kind: "secret",
            secretId: "secret-1",
            secretName: "DOCS_TOKEN",
            owned: false,
          },
          item: {
            key: "docs",
            revision: 4,
            toolToggles: { claude: { search: false } },
            offFor: ["codex"],
          },
        },
        {
          serverId: "3f1c0d1e-0000-4000-8000-000000000002",
          name: "local",
          transport: "stdio",
          url: null,
          command: "npx",
          args: ["-y", "server"],
          env: [],
          credential: {
            kind: "none",
            secretId: null,
            secretName: null,
            owned: false,
          },
          item: null,
        },
      ],
    },
    badResponse: { servers: [{ serverId: "s", name: "docs" }] },
  },
  {
    method: "environment.configuration.mcpServers.delete",
    contract: environmentConfigurationMcpServersDeleteV10,
    request: { environmentId: TEAM.environmentId, serverId: "s-1" },
    badRequest: { environmentId: TEAM.environmentId, serverId: "" },
    response: { outcome: "saved", reason: null },
    badResponse: { outcome: "not_served", reason: null },
  },
  {
    method: "environment.configuration.mcpServers.setEnabled",
    contract: environmentConfigurationMcpServersSetEnabledV10,
    request: {
      environmentId: TEAM.environmentId,
      serverId: "s-1",
      enabled: false,
    },
    badRequest: { environmentId: TEAM.environmentId, serverId: "s-1" },
    response: { outcome: "saved", reason: null },
    badResponse: { outcome: "not_served", reason: null },
  },
  {
    method: "environment.configuration.skills.list",
    contract: environmentConfigurationSkillsListV10,
    request: { environmentId: TEAM.environmentId },
    badRequest: { environmentId: "" },
    response: {
      outcome: "listed",
      revision: null,
      skills: [
        {
          name: "release-notes",
          description: null,
          origin: "room",
          edited: false,
          offFor: ["codex"],
        },
      ],
    },
    badResponse: { outcome: "listed", skills: [] },
  },
  {
    method: "environment.configuration.skills.remove",
    contract: environmentConfigurationSkillsRemoveV10,
    request: { environmentId: TEAM.environmentId, name: "release-notes" },
    badRequest: { environmentId: TEAM.environmentId, name: "" },
    response: { outcome: "refused", reason: "not_found" },
    badResponse: { outcome: "saved", reason: null },
  },
  {
    method: "environment.configuration.skills.setProviders",
    contract: environmentConfigurationSkillsSetProvidersV10,
    request: {
      environmentId: TEAM.environmentId,
      name: "release-notes",
      offFor: ["codex"],
      revision: null,
    },
    badRequest: {
      environmentId: TEAM.environmentId,
      name: "release-notes",
      offFor: "codex",
      revision: null,
    },
    response: { outcome: "stale", revision: "abc123", reason: null },
    badResponse: { outcome: "saved", reason: null },
  },
  {
    method: "environment.configuration.skills.setPolicy",
    contract: environmentConfigurationSkillsSetPolicyV10,
    request: {
      environmentId: TEAM.environmentId,
      name: "release-notes",
      policy: "frozen",
      revision: null,
    },
    badRequest: {
      environmentId: TEAM.environmentId,
      name: "release-notes",
      policy: "pinned",
      revision: null,
    },
    response: {
      outcome: "refused",
      revision: "abc123",
      reason: "policies_unreadable",
    },
    badResponse: { outcome: "saved", reason: null },
  },
  {
    method: "environment.configuration.skills.update",
    contract: environmentConfigurationSkillsUpdateV10,
    request: {
      environmentId: TEAM.environmentId,
      name: "release-notes",
      confirm: true,
    },
    badRequest: { environmentId: TEAM.environmentId, name: "release-notes" },
    response: { outcome: "refused", reason: "has_edits" },
    badResponse: { outcome: "refused", reason: "too_large" },
  },
  {
    method: "environment.configuration.skills.state",
    contract: environmentConfigurationSkillsStateV10,
    request: { environmentId: TEAM.environmentId, refresh: true },
    badRequest: { environmentId: TEAM.environmentId },
    response: {
      outcome: "listed",
      skills: [
        { name: "release-notes", version: "1.0.0", updateAvailable: true },
      ],
      deletedBundled: ["old-skill"],
    },
    badResponse: { outcome: "listed", skills: [] },
  },
  {
    method: "environment.configuration.skills.import",
    contract: environmentConfigurationSkillsImportV10,
    request: {
      step: "inspect",
      environmentId: TEAM.environmentId,
      source: "owner/repo",
    },
    badRequest: { step: "inspect", environmentId: TEAM.environmentId },
    response: {
      outcome: "inspected",
      token: "tok",
      commitSha: "a".repeat(40),
      candidates: [
        {
          name: "release-notes",
          description: null,
          relPath: "skills/release-notes",
          installed: false,
        },
      ],
    },
    badResponse: { outcome: "imported" },
  },
  {
    method: "environment.configuration.skills.search",
    contract: environmentConfigurationSkillsSearchV10,
    request: { query: "review", owner: null },
    badRequest: { query: "r", owner: null },
    response: {
      outcome: "found",
      skills: [
        {
          id: "acme/skills/review",
          name: "review",
          installs: 12,
          source: "acme/skills",
        },
      ],
    },
    badResponse: { outcome: "found", skills: [{ id: "acme/skills/review" }] },
  },
  {
    method: "environment.configuration.skills.restoreBundled",
    contract: environmentConfigurationSkillsRestoreBundledV10,
    request: { environmentId: TEAM.environmentId, name: "release-notes" },
    badRequest: { environmentId: TEAM.environmentId, name: "" },
    response: { outcome: "refused", reason: "not_deleted" },
    badResponse: { outcome: "saved", reason: null },
  },
  {
    method: "environment.configuration.skills.upload",
    contract: environmentConfigurationSkillsUploadV10,
    request: {
      environmentId: TEAM.environmentId,
      name: "lint-fix",
      archive: "H4sIAAAAAAAA",
    },
    badRequest: {
      environmentId: TEAM.environmentId,
      name: "lint-fix",
      archive: "not base64!",
    },
    response: { outcome: "not_served", reason: null },
    badResponse: { outcome: "elsewhere", reason: null },
  },
  {
    method: "environment.configuration.a2aScreeningPolicy.get",
    contract: environmentConfigurationA2aScreeningPolicyGetV10,
    request: { environmentId: TEAM.environmentId },
    badRequest: {},
    response: { mode: "auto", guide: "No customer data.", revision: "3" },
    badResponse: { mode: "manual", guide: null, revision: "3" },
  },
  {
    method: "environment.configuration.a2aScreeningPolicy.put",
    contract: environmentConfigurationA2aScreeningPolicyPutV10,
    request: {
      environmentId: TEAM.environmentId,
      revision: "3",
      change: { kind: "guide", guide: "No customer data." },
    },
    badRequest: {
      environmentId: TEAM.environmentId,
      revision: "03",
      change: { kind: "reset_guide" },
    },
    response: { outcome: "refused", reason: "team_only" },
    badResponse: { outcome: "refused", reason: "denied" },
  },
  {
    method: "environment.configuration.policy.put",
    contract: environmentConfigurationPolicyPutV10,
    request: {
      environmentId: TEAM.environmentId,
      body: "{}",
      policyVersion: "7",
    },
    badRequest: {
      environmentId: TEAM.environmentId,
      body: "{}",
      policyVersion: "07",
    },
    response: { outcome: "forbidden", reason: null },
    badResponse: { outcome: "forbidden", reason: "" },
  },
  {
    method: "environment.configuration.guide.get",
    contract: environmentConfigurationGuideGetV10,
    request: { environmentId: TEAM.environmentId },
    badRequest: {},
    response: { outcome: "ok", text: "Prefer small models.", revision: "r1" },
    badResponse: { outcome: "ok", text: "Prefer small models." },
  },
  {
    method: "environment.configuration.guide.set",
    contract: environmentConfigurationGuideSetV10,
    request: { environmentId: TEAM.environmentId, text: "t", revision: "r1" },
    badRequest: { environmentId: TEAM.environmentId, text: "t", revision: "" },
    response: { outcome: "conflict" },
    badResponse: { outcome: "ok" },
  },
  {
    method: "environment.configuration.guide.reset",
    contract: environmentConfigurationGuideResetV10,
    request: { environmentId: TEAM.environmentId },
    badRequest: { environmentId: "" },
    response: { outcome: "not_served" },
    badResponse: { outcome: "conflict" },
  },
  {
    method: "environment.builtInSkills.list",
    contract: environmentBuiltInSkillsListV10,
    request: { environmentId: TEAM.environmentId },
    badRequest: { environmentId: "" },
    response: {
      outcome: "listed",
      release: "1.4.0",
      skills: [{ name: "review", description: "Review a change." }],
    },
    badResponse: { outcome: "listed", skills: [] },
  },
  {
    method: "environment.builtInSkills.read",
    contract: environmentBuiltInSkillsReadV10,
    request: { environmentId: TEAM.environmentId, name: "review" },
    badRequest: { environmentId: TEAM.environmentId, name: "" },
    response: {
      outcome: "read",
      release: "1.4.0",
      files: [{ path: "SKILL.md", content: SKILL_MD_BASE64 }],
    },
    badResponse: {
      outcome: "read",
      release: "1.4.0",
      files: [{ path: "SKILL.md", content: "not base64!" }],
    },
  },
  {
    method: "environment.history",
    contract: environmentHistoryV10,
    request: { environmentId: TEAM.environmentId, subject: null },
    badRequest: {
      environmentId: TEAM.environmentId,
      subject: { kind: "variable" },
    },
    response: {
      entries: [
        {
          at: 1,
          actor: { label: "Ada", tombstoned: false },
          operation: "put",
          outcome: "saved",
        },
      ],
      readerScope: "own",
      hostStates: [],
    },
    badResponse: { entries: [], readerScope: "everything", hostStates: [] },
  },
  {
    method: "environment.plans.list",
    contract: environmentPlansListV10,
    request: { environmentId: TEAM.environmentId },
    badRequest: {},
    response: {
      plans: [
        {
          profileId: "p1",
          harness: "claude-code",
          status: "linked",
          linkedBy: { name: "Ada", you: true },
        },
      ],
    },
    badResponse: {
      plans: [
        {
          profileId: "p1",
          harness: "claude-code",
          status: "gone",
          linkedBy: null,
        },
      ],
    },
  },
  {
    method: "environment.plans.unlinkPreview",
    contract: environmentPlansUnlinkPreviewV10,
    request: { environmentId: TEAM.environmentId, profileId: "p1" },
    badRequest: { environmentId: TEAM.environmentId },
    response: { activeTurns: null, localHostId: null, keepsWorking: ["Docs"] },
    badResponse: { activeTurns: -1, localHostId: null, keepsWorking: [] },
  },
  {
    method: "environment.plans.unlink",
    contract: environmentPlansUnlinkV10,
    request: { environmentId: TEAM.environmentId, profileId: "p1" },
    badRequest: { environmentId: "", profileId: "p1" },
    response: { outcome: "not_linked" },
    badResponse: { outcome: "linked" },
  },
  {
    method: "environment.members.invite",
    contract: environmentMembersInviteV10,
    request: {
      environmentId: TEAM.environmentId,
      email: "a@b.co",
      role: "editor",
    },
    badRequest: {
      environmentId: TEAM.environmentId,
      email: "a@b.co",
      role: "owner",
    },
    response: { outcome: "sent", seatDelta: { used: 3, total: 5 } },
    badResponse: { outcome: "sent" },
  },
  {
    method: "environment.members.setRole",
    contract: environmentMembersSetRoleV10,
    request: {
      environmentId: TEAM.environmentId,
      userId: "u1",
      role: "viewer",
    },
    badRequest: {
      environmentId: TEAM.environmentId,
      userId: "",
      role: "viewer",
    },
    response: { outcome: "last_admin" },
    badResponse: { outcome: "demoted" },
  },
  {
    method: "environment.members.remove",
    contract: environmentMembersRemoveV10,
    request: { environmentId: TEAM.environmentId, userId: "u1" },
    badRequest: { environmentId: TEAM.environmentId },
    response: { outcome: "pending", receiptId: "r1" },
    badResponse: { outcome: "pending" },
  },
  {
    method: "environment.members.removePreview",
    contract: environmentMembersRemovePreviewV10,
    request: { environmentId: TEAM.environmentId, userId: "u1" },
    badRequest: { userId: "u1" },
    response: {
      activeTurns: 2,
      terminals: 1,
      localHostId: "host-1",
      sharedSignIns: ["GitHub"],
      paidSandboxes: [{ name: "build", startedBy: "Ada" }],
      linkedPlan: null,
    },
    badResponse: {
      activeTurns: null,
      terminals: null,
      localHostId: null,
      sharedSignIns: [],
      paidSandboxes: [{ name: "build" }],
      linkedPlan: null,
    },
  },
  {
    method: "environment.members.seats",
    contract: environmentMembersSeatsV10,
    request: { environmentId: TEAM.environmentId },
    badRequest: { environmentId: "" },
    response: { seats: { used: 4, total: 5 } },
    badResponse: { seats: { used: -1, total: 5 } },
  },
  {
    method: "environment.previewLocalFacts",
    contract: environmentPreviewLocalFactsV10,
    request: {
      environmentId: TEAM.environmentId,
      subject: { kind: "computer" },
    },
    badRequest: {
      environmentId: TEAM.environmentId,
      subject: { kind: "host" },
    },
    response: { activeTurns: 3, terminals: 1 },
    badResponse: { activeTurns: -1, terminals: null },
  },
  {
    method: "environment.invitations.list",
    contract: environmentInvitationsListV10,
    request: {},
    badRequest: "list",
    response: {
      invitations: [
        {
          environmentId: TEAM.environmentId,
          teamName: "Acme",
          role: "editor",
          paidPlan: true,
        },
      ],
    },
    badResponse: {
      invitations: [
        {
          environmentId: TEAM.environmentId,
          teamName: "Acme",
          role: "editor",
        },
      ],
    },
  },
  {
    method: "environment.invitations.accept",
    contract: environmentInvitationsAcceptV10,
    request: { environmentId: TEAM.environmentId },
    badRequest: { environmentId: "" },
    response: { outcome: "accepted" },
    badResponse: { outcome: "declined" },
  },
  {
    method: "environment.members.noticeSeen",
    contract: environmentMembersNoticeSeenV10,
    request: { environmentId: TEAM.environmentId },
    badRequest: { environmentId: "" },
    response: { outcome: "recorded" },
    badResponse: { outcome: "dismissed" },
  },
];

describe("the a2a screening guide bounds", () => {
  const put = environmentConfigurationA2aScreeningPolicyPutV10.requestSchema;
  const guideRequest = (guide: string) => ({
    environmentId: TEAM.environmentId,
    revision: "0",
    change: { kind: "guide", guide },
  });

  it("takes a guide of exactly the byte bound and refuses one byte more", () => {
    expect(
      put.safeParse(
        guideRequest("a".repeat(ENVIRONMENT_A2A_SCREENING_GUIDE_MAX_BYTES)),
      ).success,
    ).toBe(true);
    expect(
      put.safeParse(
        guideRequest("a".repeat(ENVIRONMENT_A2A_SCREENING_GUIDE_MAX_BYTES + 1)),
      ).success,
    ).toBe(false);
  });

  it("counts UTF-8 bytes, not characters", () => {
    const withinCharacters = "\u00e9".repeat(
      ENVIRONMENT_A2A_SCREENING_GUIDE_MAX_BYTES / 2 + 1,
    );
    expect(withinCharacters.length).toBeLessThan(
      ENVIRONMENT_A2A_SCREENING_GUIDE_MAX_BYTES,
    );
    expect(put.safeParse(guideRequest(withinCharacters)).success).toBe(false);
  });

  it.each([
    ["an empty guide", ""],
    ["a NUL", "a\u0000b"],
    ["a lone high surrogate", "a\uD83Db"],
    ["a lone low surrogate", "a\uDE00b"],
    ["a trailing lone high surrogate", "ab\uD83D"],
  ])("refuses %s", (_name, guide) => {
    expect(put.safeParse(guideRequest(guide)).success).toBe(false);
  });

  it("takes a paired surrogate", () => {
    expect(put.safeParse(guideRequest("ok \u{1F600}")).success).toBe(true);
  });
});

describe("the environments redesign's new @1.0 methods", () => {
  it.each(REDESIGN_WIRE_CASES.map((c) => [c.method, c] as const))(
    "%s is registered off the released floor with its current majors and frozen major 1",
    (_method, wire) => {
      expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(wire.method);
      const entry = hostRpcRegistry[wire.method];
      expect(entry.degrade).toEqual({ kind: "unsupported" });
      expect(Object.keys(entry).filter((key) => /^\d+$/.test(key))).toEqual(
        wire.method === "environment.move.plan" ? ["1", "2"] : ["1"],
      );
      expect(entry[1].latestMinor).toBe(
        wire.method === "environment.move.stopPreview" ||
          wire.method === "environment.move.stop"
          ? 3
          : wire.method === "environment.move.plan"
            ? 2
            : wire.method === "environment.configuration.mcpServers.put" ||
                wire.method === "environment.configuration.guide.get" ||
                wire.method === "environment.configuration.skills.list" ||
                wire.method === "environment.builtInSkills.read" ||
                wire.method === "environment.plans.list" ||
                wire.method === "environment.plans.unlink"
              ? 1
              : 0,
      );
      expect(entry[1].versions[0].contract).toBe(wire.contract);
      expect(entry[1].versions[0].upgradeFromPreviousVersion).toBeNull();
    },
  );

  it.each(REDESIGN_WIRE_CASES.map((c) => [c.method, c] as const))(
    "%s parses a valid request and response and rejects a malformed one of each",
    (_method, wire) => {
      expect(wire.contract.requestSchema.safeParse(wire.request).success).toBe(
        true,
      );
      expect(
        wire.contract.requestSchema.safeParse(wire.badRequest).success,
      ).toBe(false);
      expect(
        wire.contract.responseSchema.safeParse(wire.response).success,
      ).toBe(true);
      expect(
        wire.contract.responseSchema.safeParse(wire.badResponse).success,
      ).toBe(false);
    },
  );

  it("carries a held plan binding only on the negotiated 1.1 line", () => {
    const request = {
      environmentId: TEAM.environmentId,
      profileId: "p1",
      expectedBindingVersion: 7,
    };
    expect(environmentPlansUnlinkV11.requestSchema.parse(request)).toEqual(
      request,
    );
    expect(
      environmentPlansUnlinkV11.requestSchema.safeParse({
        environmentId: TEAM.environmentId,
        profileId: "p1",
      }).success,
    ).toBe(false);
    expect(environmentPlansUnlinkV10.requestSchema.parse(request)).toEqual({
      environmentId: TEAM.environmentId,
      profileId: "p1",
    });
    const answer = {
      plans: [
        {
          profileId: "p1",
          harness: "claude",
          status: "linked",
          linkedBy: null,
          bindingVersion: 7,
        },
      ],
    };
    expect(environmentPlansListV11.responseSchema.parse(answer)).toEqual(
      answer,
    );
    expect(environmentPlansListV10.responseSchema.parse(answer)).toEqual({
      plans: [
        {
          profileId: "p1",
          harness: "claude",
          status: "linked",
          linkedBy: null,
        },
      ],
    });
  });

  it("skills.state answers forbidden to a caller who may not refresh", () => {
    expect(
      environmentConfigurationSkillsStateV10.responseSchema.safeParse({
        outcome: "forbidden",
      }).success,
    ).toBe(true);
  });

  it("mcpServers.put@1.1 takes a picked secret and names the saved server; a 1.0 answer upgrades with no id", () => {
    const entry = hostRpcRegistry["environment.configuration.mcpServers.put"];
    expect(entry[1].versions[1].contract).toBe(
      environmentConfigurationMcpServersPutV11,
    );
    const picked = {
      environmentId: TEAM.environmentId,
      serverId: null,
      name: "docs",
      transport: "http",
      url: "https://mcp.example.com",
      command: null,
      args: [],
      env: [],
      toolToggles: {},
      offFor: ["codex"],
      credential: { kind: "secret", secretId: "secret-1" },
    };
    expect(
      environmentConfigurationMcpServersPutV11.requestSchema.safeParse(picked)
        .success,
    ).toBe(true);
    expect(
      environmentConfigurationMcpServersPutV10.requestSchema.safeParse(picked)
        .success,
    ).toBe(false);
    expect(
      environmentConfigurationMcpServersPutUpgradeV10ToV11.upgradeResponse({
        outcome: "saved",
        reason: null,
      }),
    ).toEqual({ outcome: "saved", reason: null, serverId: null });
    const released = {
      environmentId: TEAM.environmentId,
      serverId: null,
      name: "docs",
      transport: "http" as const,
      url: "https://mcp.example.com",
      command: null,
      args: [],
      env: [],
      toolToggles: {},
      credential: { kind: "none" as const },
    };
    expect(
      environmentConfigurationMcpServersPutUpgradeV10ToV11.upgradeRequest(
        released,
      ),
    ).toEqual({ ...released, offFor: [] });
  });

  it("registers every redesign method in the host registry, and none of them is missing from this table", () => {
    expect(REDESIGN_WIRE_CASES.map((wire) => wire.method).sort()).toEqual(
      Object.keys(ENVIRONMENT_REDESIGN_RPC_METHODS)
        .sort()
        .filter((method) => method !== "environment.review.record"),
    );
  });

  it("answers a move row with a name and never a value", () => {
    const leaky = { ...MOVE_ROW, value: "sk-live-123", secret: "sk-live-123" };
    const plan = environmentMovePlanV10.responseSchema.parse({
      planHash: "h1",
      planRevision: 0,
      hostVersion: "1.4.0",
      disclosureVersion: 1,
      rows: {
        moves: [leaky],
        staysOnThisComputer: [leaky],
        alreadyInPersonal: [leaky],
        differsMasked: [leaky],
        // No plan this host builds puts a row here, but the released schema
        // still declares the group, and a value is stripped out of a row in
        // it exactly as in every other.
        looksLikeAKey: [leaky],
      },
    });
    for (const rows of Object.values(plan.rows)) {
      expect(rows[0]).toEqual(MOVE_ROW);
    }
    const preview = environmentMoveStopPreviewV10.responseSchema.parse({
      managed: [leaky],
      needsChoice: [{ row: leaky, reason: "depended_on" }],
    });
    expect(preview.managed[0]).toEqual(MOVE_ROW);
    expect(preview.needsChoice[0].row).toEqual(MOVE_ROW);
  });

  it("opens environment.move.plan@1.1 with guideDiffers, which a @1.0 answer upgrades to false", () => {
    const line = hostRpcRegistry["environment.move.plan"][1];
    expect(line.versions[1].contract).toBe(environmentMovePlanV11);
    expect(line.versions[1].upgradeFromPreviousVersion).toBe(
      environmentMovePlanUpgradeV10ToV11,
    );
    const v10 = environmentMovePlanV10.responseSchema.parse({
      planHash: "h1",
      planRevision: 0,
      hostVersion: "1.39.0",
      disclosureVersion: 1,
      rows: {
        moves: [MOVE_ROW],
        staysOnThisComputer: [],
        alreadyInPersonal: [],
        differsMasked: [],
        looksLikeAKey: [],
      },
    });
    const upgraded = environmentMovePlanUpgradeV10ToV11.upgradeResponse(v10);
    expect(upgraded.guideDiffers).toBe(false);
    expect(upgraded.rows.moves).toEqual([MOVE_ROW]);
    expect(environmentMovePlanV11.responseSchema.parse(v10).guideDiffers).toBe(
      false,
    );
    expect(
      environmentMovePlanV11.responseSchema.parse({
        ...v10,
        guideDiffers: true,
      }).guideDiffers,
    ).toBe(true);
  });

  it("opens environment.move.plan@1.2 as the line's latest, upgrading a @1.1 answer with personalHoldsSecrets and itemChoices false", () => {
    const line = hostRpcRegistry["environment.move.plan"][1];
    expect(line.latestMinor).toBe(2);
    expect(line.versions[2].contract).toBe(environmentMovePlanV12);
    expect(line.versions[2].upgradeFromPreviousVersion).toBe(
      environmentMovePlanUpgradeV11ToV12,
    );
    const v11 = environmentMovePlanV11.responseSchema.parse({
      planHash: "h1",
      planRevision: 0,
      hostVersion: "1.39.0",
      disclosureVersion: 1,
      rows: {
        moves: [MOVE_ROW],
        staysOnThisComputer: [],
        alreadyInPersonal: [],
        differsMasked: [],
        looksLikeAKey: [],
      },
    });
    const upgraded = environmentMovePlanUpgradeV11ToV12.upgradeResponse(v11);
    expect(upgraded.personalHoldsSecrets).toBe(false);
    expect(upgraded.itemChoices).toBe(false);
    expect(upgraded.rows.moves).toEqual([MOVE_ROW]);
    const parsed = environmentMovePlanV12.responseSchema.parse(v11);
    expect(parsed.personalHoldsSecrets).toBe(false);
    expect(parsed.itemChoices).toBe(false);
    const answered = environmentMovePlanV12.responseSchema.parse({
      ...v11,
      personalHoldsSecrets: true,
      itemChoices: true,
    });
    expect(answered.personalHoldsSecrets).toBe(true);
    expect(answered.itemChoices).toBe(true);
  });

  it("sends a Moves row's choice under item:<kind>:<key>", () => {
    expect(environmentMoveItemChoiceKey("variable", "X")).toBe(
      "item:variable:X",
    );
    expect(
      environmentMoveItemChoiceKey("env_override", "claude-code:A_B"),
    ).toBe("item:env_override:claude-code:A_B");
  });

  it("opens environment.move.stopPreview@1.1 with origin and usedBy on each row that needs a choice", () => {
    const line = hostRpcRegistry["environment.move.stopPreview"][1];
    expect(line.versions[1].contract).toBe(environmentMoveStopPreviewV11);
    expect(line.versions[1].upgradeFromPreviousVersion).toBe(
      environmentMoveStopPreviewUpgradeV10ToV11,
    );
    const user = { ...MOVE_ROW, key: "WORK", label: "WORK" };
    const parsed = environmentMoveStopPreviewV11.responseSchema.parse({
      managed: [MOVE_ROW],
      needsChoice: [
        {
          row: MOVE_ROW,
          reason: "edited_here",
          origin: "from_this_computer",
          usedBy: [],
        },
        {
          row: MOVE_ROW,
          reason: "depended_on",
          origin: "depended_on",
          usedBy: [{ ...user, value: "sk-live-123" }],
        },
      ],
    });
    expect(parsed.needsChoice.map((entry) => entry.origin)).toEqual([
      "from_this_computer",
      "depended_on",
    ]);
    expect(parsed.needsChoice[1].usedBy).toEqual([user]);
    expect(
      environmentMoveStopPreviewV11.responseSchema.safeParse({
        managed: [],
        needsChoice: [{ row: MOVE_ROW, reason: "edited_here" }],
      }).success,
    ).toBe(false);
    expect(
      environmentMoveStopPreviewV11.responseSchema.safeParse({
        managed: [],
        needsChoice: [
          {
            row: MOVE_ROW,
            reason: "edited_here",
            origin: "forgotten",
            usedBy: [],
          },
        ],
      }).success,
    ).toBe(false);
  });

  it("upgrades a @1.0 stop preview answer: edited_here becomes changed_here, depended_on gets no usedBy", () => {
    const v10 = environmentMoveStopPreviewV10.responseSchema.parse({
      managed: [MOVE_ROW],
      needsChoice: [
        { row: MOVE_ROW, reason: "edited_here" },
        { row: MOVE_ROW, reason: "depended_on" },
      ],
    });

    const upgraded = upgradeResponseToVersion(
      hostRpcRegistry["environment.move.stopPreview"],
      { major: 1, minor: 0 },
      { major: 1, minor: 1 },
      v10,
    );

    expect(upgraded).toEqual({
      managed: [MOVE_ROW],
      needsChoice: [
        {
          row: MOVE_ROW,
          reason: "edited_here",
          origin: "changed_here",
          usedBy: [],
        },
        {
          row: MOVE_ROW,
          reason: "depended_on",
          origin: "depended_on",
          usedBy: [],
        },
      ],
    });
  });

  it("carries a value only on environment.configuration.items", () => {
    const item = {
      kind: "variable",
      key: "API_BASE",
      os: "any",
      value: { nested: ["x"] },
      revision: 1,
      updatedAt: 1,
      writtenBy: { source: "live", hostId: "h", hostName: "studio" },
    };
    expect(
      environmentConfigurationItemsV10.responseSchema.parse({ items: [item] })
        .items[0].value,
    ).toEqual({ nested: ["x"] });
    expect(
      environmentConfigurationItemsPutV10.responseSchema.parse({
        outcome: "saved",
        revision: 2,
        value: "leak",
      }),
    ).toEqual({ outcome: "saved", revision: 2 });
    expect(
      environmentConfigurationMcpServersPutV10.responseSchema.parse({
        outcome: "saved",
        reason: null,
        credential: { kind: "pat", pat: "ghp_x" },
      }),
    ).toEqual({ outcome: "saved", reason: null });
    expect(
      environmentPlansListV10.responseSchema.parse({
        plans: [
          {
            profileId: "p1",
            harness: "claude-code",
            status: "linked",
            linkedBy: null,
            token: "t0k3n",
          },
        ],
      }).plans[0],
    ).toEqual({
      profileId: "p1",
      harness: "claude-code",
      status: "linked",
      linkedBy: null,
    });
  });

  it("answers an item write with a conflict naming who moved the row, or nothing when the row is gone", () => {
    const conflict = {
      outcome: "conflict",
      current: {
        revision: 5,
        changedBy: "Grace",
        changedAt: 1_700_000_000_000,
      },
    };
    for (const contract of [
      environmentConfigurationItemsPutV10,
      environmentConfigurationItemsDeleteV10,
    ]) {
      expect(contract.responseSchema.parse(conflict)).toEqual(conflict);
      expect(
        contract.responseSchema.parse({ outcome: "saved", revision: null }),
      ).toEqual({ outcome: "saved", revision: null });
    }
  });

  it("answers not_served on the guide and skill methods, and only where the contract names it", () => {
    expect(
      environmentConfigurationGuideGetV10.responseSchema.parse({
        outcome: "not_served",
      }),
    ).toEqual({ outcome: "not_served" });
    expect(
      environmentConfigurationGuideSetV10.responseSchema.parse({
        outcome: "not_served",
      }),
    ).toEqual({ outcome: "not_served" });
    expect(
      environmentConfigurationGuideResetV10.responseSchema.parse({
        outcome: "not_served",
      }),
    ).toEqual({ outcome: "not_served" });
    expect(
      environmentConfigurationSkillsUploadV10.responseSchema.parse({
        outcome: "not_served",
        reason: null,
      }),
    ).toEqual({ outcome: "not_served", reason: null });
    for (const contract of [
      environmentBuiltInSkillsListV10,
      environmentBuiltInSkillsReadV10,
    ]) {
      expect(contract.responseSchema.parse({ outcome: "not_served" })).toEqual({
        outcome: "not_served",
      });
    }
    // The mcp-server and policy writes answer from authn and never name it.
    for (const contract of [
      environmentConfigurationMcpServersPutV10,
      environmentConfigurationPolicyPutV10,
    ]) {
      expect(
        contract.responseSchema.safeParse({
          outcome: "not_served",
          reason: null,
        }).success,
      ).toBe(false);
    }
  });

  it("answers a built-in read that finds no such built-in, and refuses a read with no or a badly sized release, files with no SKILL.md, or a path outside the skill's folder", () => {
    const read = environmentBuiltInSkillsReadV10.responseSchema;
    const file = (path: string) => ({ path, content: SKILL_MD_BASE64 });
    // Each refusal below is otherwise a valid read, so only its own fault refuses it.
    const answer = (fields: Record<string, unknown>) => ({
      outcome: "read",
      release: "1.4.0",
      files: [file("SKILL.md")],
      ...fields,
    });

    expect(read.parse({ outcome: "not_found" })).toEqual({
      outcome: "not_found",
    });
    expect(read.safeParse(answer({ release: undefined })).success).toBe(false);
    expect(read.safeParse(answer({ release: "" })).success).toBe(false);
    expect(read.safeParse(answer({ release: "r".repeat(256) })).success).toBe(
      true,
    );
    expect(read.safeParse(answer({ release: "r".repeat(257) })).success).toBe(
      false,
    );
    expect(read.safeParse(answer({ files: [file("notes.md")] })).success).toBe(
      false,
    );
    expect(
      read.safeParse(answer({ files: [file("SKILL.md"), file("../x")] }))
        .success,
    ).toBe(false);
  });

  it("answers history hostStates for a host that never reported with at: null and lastReportedAt: null, and never fills either in", () => {
    const unreported = {
      hostId: "host-2",
      hostName: "laptop",
      state: "waiting_resume",
      reason: null,
      at: null,
      lastReportedAt: null,
    };
    const reported = {
      hostId: "host-1",
      hostName: "studio",
      state: "not_applied",
      reason: "permission_denied",
      at: 1_700_000_000_000,
      lastReportedAt: 1_700_000_000_001,
    };
    const parsed = environmentHistoryV10.responseSchema.parse({
      entries: [],
      readerScope: "status_only",
      hostStates: [reported, unreported],
    });
    expect(parsed.hostStates).toEqual([reported, unreported]);
    expect(parsed.hostStates[1].at).toBeNull();
    expect(parsed.hostStates[1].lastReportedAt).toBeNull();
    // A null is not a missing key, and a negative time is still refused.
    const { at: _at, ...noAt } = unreported;
    for (const bad of [noAt, { ...unreported, at: -1 }]) {
      expect(
        environmentHistoryV10.responseSchema.safeParse({
          entries: [],
          readerScope: "full",
          hostStates: [bad],
        }).success,
      ).toBe(false);
    }
  });

  it("caps a skill archive at ENVIRONMENT_SKILL_ARCHIVE_MAX_BYTES of base64-decoded bytes", () => {
    const maxBase64Length =
      Math.ceil(ENVIRONMENT_SKILL_ARCHIVE_MAX_BYTES / 3) * 4;
    const at = (length: number) => ({
      environmentId: TEAM.environmentId,
      name: "skill",
      archive: "A".repeat(length),
    });
    expect(
      environmentConfigurationSkillsUploadV10.requestSchema.safeParse(
        at(maxBase64Length),
      ).success,
    ).toBe(true);
    expect(
      environmentConfigurationSkillsUploadV10.requestSchema.safeParse(
        at(maxBase64Length + 4),
      ).success,
    ).toBe(false);
  });

  it("caps a policy body at 64 KiB", () => {
    expect(ENVIRONMENT_POLICY_MAX_BYTES).toBe(64 * 1024);
    const at = (length: number) => ({
      environmentId: TEAM.environmentId,
      body: "x".repeat(length),
      policyVersion: null,
    });
    expect(
      environmentConfigurationPolicyPutV10.requestSchema.safeParse(
        at(ENVIRONMENT_POLICY_MAX_BYTES),
      ).success,
    ).toBe(true);
    expect(
      environmentConfigurationPolicyPutV10.requestSchema.safeParse(
        at(ENVIRONMENT_POLICY_MAX_BYTES + 1),
      ).success,
    ).toBe(false);
  });
});

describe("environment.configuration.guide.get@1.1", () => {
  const ONE_ZERO = { major: 1, minor: 0 } as const;
  const ONE_ONE = { major: 1, minor: 1 } as const;
  const line = hostRpcRegistry["environment.configuration.guide.get"][1];

  it("registers the @1.1 contract as the latest minor, gated on the caller's projection", () => {
    expect(line.latestMinor).toBe(1);
    expect(line.versions[1].contract).toBe(environmentConfigurationGuideGetV11);
    expect(line.versions[1].upgradeFromPreviousVersion).toBe(
      environmentConfigurationGuideGetUpgradeV10ToV11,
    );
    expect(line.versions[1].responseGrowthProjectionGated).toBe(true);
  });

  it("parses the unset arm with its revision, and rejects an unset arm without one or with an empty one", () => {
    expect(
      environmentConfigurationGuideGetV11.responseSchema.parse({
        outcome: "unset",
        revision: "r0",
      }),
    ).toEqual({ outcome: "unset", revision: "r0" });
    for (const bad of [
      { outcome: "unset" },
      { outcome: "unset", revision: "" },
      { outcome: "absent", revision: "r0" },
    ]) {
      expect(
        environmentConfigurationGuideGetV11.responseSchema.safeParse(bad)
          .success,
      ).toBe(false);
    }
  });

  it("does not parse the unset arm as an @1.0 answer", () => {
    expect(
      environmentConfigurationGuideGetV10.responseSchema.safeParse({
        outcome: "unset",
        revision: "r0",
      }).success,
    ).toBe(false);
  });

  it("upgrades an @1.0 answer and request unchanged", () => {
    const ok = environmentConfigurationGuideGetV10.responseSchema.parse({
      outcome: "ok",
      text: "Prefer small models.",
      revision: "r1",
    });
    expect(
      upgradeResponseToVersion(
        hostRpcRegistry["environment.configuration.guide.get"],
        ONE_ZERO,
        ONE_ONE,
        ok,
      ),
    ).toEqual(ok);
    const request = { environmentId: TEAM.environmentId };
    expect(
      upgradeRequestToVersion(
        hostRpcRegistry["environment.configuration.guide.get"],
        ONE_ZERO,
        ONE_ONE,
        request,
      ),
    ).toEqual(request);
  });
});

describe("environment.configuration.skills.list@1.1", () => {
  const ONE_ZERO = { major: 1, minor: 0 } as const;
  const ONE_ONE = { major: 1, minor: 1 } as const;
  const registry = hostRpcRegistry["environment.configuration.skills.list"];
  const row = {
    name: "release-notes",
    description: null,
    origin: "bundled" as const,
    edited: false,
    offFor: ["codex"],
  };

  it("parses an @1.1 answer with policy, version, update flag, upstream and the deleted built-ins", () => {
    const answer = {
      outcome: "listed",
      revision: null,
      policyRevision: "p1",
      skills: [
        {
          ...row,
          policy: "evolve",
          version: "1.2.3",
          updateAvailable: true,
          upstream: { source: "https://example.com/skills.git", ref: "main" },
        },
      ],
      deletedBundled: ["old-skill"],
    };
    expect(
      environmentConfigurationSkillsListV11.responseSchema.parse(answer),
    ).toEqual(answer);
    expect(
      environmentConfigurationSkillsListV11.responseSchema.safeParse({
        ...answer,
        skills: [{ ...row, policy: "auto-update" }],
      }).success,
    ).toBe(false);
  });

  it("upgrades an @1.0 answer: a bundled skill nobody edited follows upstream, any other evolves", () => {
    const answer = environmentConfigurationSkillsListV10.responseSchema.parse({
      outcome: "listed",
      revision: "r1",
      skills: [
        row,
        { ...row, name: "edited", edited: true },
        { ...row, name: "mine", origin: "room" },
      ],
    });
    expect(
      upgradeResponseToVersion(registry, ONE_ZERO, ONE_ONE, answer),
    ).toEqual({
      outcome: "listed",
      revision: "r1",
      policyRevision: null,
      skills: [
        {
          ...row,
          policy: "auto-update",
          version: null,
          updateAvailable: false,
          upstream: null,
        },
        {
          ...row,
          name: "edited",
          edited: true,
          policy: "evolve",
          version: null,
          updateAvailable: false,
          upstream: null,
        },
        {
          ...row,
          name: "mine",
          origin: "room",
          policy: "evolve",
          version: null,
          updateAvailable: false,
          upstream: null,
        },
      ],
      deletedBundled: [],
    });
  });

  it("keeps the @1.0 row schema frozen: it parses a bare row and drops the @1.1 fields", () => {
    const parsed = environmentConfigurationSkillsListV10.responseSchema.parse({
      outcome: "listed",
      revision: null,
      skills: [{ ...row, policy: "frozen" }],
    });
    expect(parsed).toEqual({
      outcome: "listed",
      revision: null,
      skills: [row],
    });
  });
});

describe("environment.builtInSkills.read@1.1", () => {
  const ONE_ZERO = { major: 1, minor: 0 } as const;
  const ONE_ONE = { major: 1, minor: 1 } as const;
  const method = "environment.builtInSkills.read";
  const registry = hostRpcRegistry[method];
  const request = {
    environmentId: TEAM.environmentId,
    name: "traycer-review",
  };
  const files = [{ path: "SKILL.md", content: SKILL_MD_BASE64 }];

  function decodeFromOlderComputer(answer: unknown): unknown {
    return decodeResponsePayloadWithContext(
      registry,
      ONE_ONE,
      ONE_ZERO,
      answer,
      "read-request",
      method,
      request,
      "host-1",
    );
  }

  it("answers the built-in's fixed id beside its release and files, and refuses a read without one", () => {
    const answer = {
      outcome: "read",
      id: "traycer-first-name",
      release: "1.4.0",
      files,
    };
    expect(
      environmentBuiltInSkillsReadV11.responseSchema.parse(answer),
    ).toEqual(answer);
    for (const bad of [
      { outcome: "read", release: "1.4.0", files },
      { ...answer, id: "" },
    ]) {
      expect(
        environmentBuiltInSkillsReadV11.responseSchema.safeParse(bad).success,
      ).toBe(false);
    }
  });

  it("gives an @1.0 computer's read the name asked for as its id", () => {
    const answer = environmentBuiltInSkillsReadV10.responseSchema.parse({
      outcome: "read",
      release: "1.4.0",
      files,
    });
    const upgraded = decodeFromOlderComputer(answer);
    expect(upgraded).toEqual({ ...answer, id: request.name });
    expect(
      environmentBuiltInSkillsReadV11.responseSchema.parse(upgraded),
    ).toEqual(upgraded);
  });

  it.each([{ outcome: "not_found" }, { outcome: "not_served" }])(
    "passes an @1.0 computer's $outcome answer through unchanged",
    (answer) => {
      expect(decodeFromOlderComputer(answer)).toEqual(answer);
    },
  );

  it("refuses to upgrade an @1.0 read when the request it answers is not known", () => {
    expect(() =>
      decodeResponsePayload(
        registry,
        ONE_ONE,
        ONE_ZERO,
        { outcome: "read", release: "1.4.0", files },
        "read-request",
        method,
      ),
    ).toThrow(/require the request/);
  });
});

describe("environment.configuration.skills.import@1.0 and skills.update's fetch_failed", () => {
  const importRegistry =
    hostRpcRegistry["environment.configuration.skills.import"][1].versions[0]
      .contract;

  it("parses the install step and rejects an empty name list", () => {
    const install = {
      step: "install",
      environmentId: TEAM.environmentId,
      token: "tok",
      names: ["release-notes"],
    };
    expect(importRegistry.requestSchema.parse(install)).toEqual(install);
    expect(
      importRegistry.requestSchema.safeParse({ ...install, names: [] }).success,
    ).toBe(false);
  });

  it.each([
    { outcome: "installed", names: ["release-notes"] },
    { outcome: "refused", reason: "bundled_name", name: "release-notes" },
    { outcome: "refused", reason: "expired", name: null },
    { outcome: "stale" },
    { outcome: "not_served" },
    { outcome: "forbidden" },
  ])("round-trips the $outcome answer", (answer) => {
    expect(importRegistry.responseSchema.parse(answer)).toEqual(answer);
  });

  it("rejects a refusal reason it does not know", () => {
    expect(
      importRegistry.responseSchema.safeParse({
        outcome: "refused",
        reason: "unknown_reason",
        name: null,
      }).success,
    ).toBe(false);
  });

  const inspected = (token: string, commitSha: string) => ({
    outcome: "inspected",
    token,
    commitSha,
    candidates: [],
  });
  const install = (token: string) => ({
    step: "install",
    environmentId: TEAM.environmentId,
    token,
    names: ["release-notes"],
  });

  it("takes a 128-character token on both ends and refuses 129", () => {
    const long = "t".repeat(128);
    expect(
      importRegistry.responseSchema.parse(inspected(long, "a".repeat(40))),
    ).toEqual(inspected(long, "a".repeat(40)));
    expect(importRegistry.requestSchema.parse(install(long))).toEqual(
      install(long),
    );
    const longer = "t".repeat(129);
    expect(
      importRegistry.responseSchema.safeParse(inspected(longer, "a".repeat(40)))
        .success,
    ).toBe(false);
    expect(
      importRegistry.requestSchema.safeParse(install(longer)).success,
    ).toBe(false);
  });

  it.each([
    ["39 characters", "a".repeat(39)],
    ["41 characters", "a".repeat(41)],
    ["uppercase hex", "A".repeat(40)],
    ["a non-hex character", `${"a".repeat(39)}g`],
  ])("refuses a commit of %s", (_, commitSha) => {
    expect(
      importRegistry.responseSchema.safeParse(inspected("tok", commitSha))
        .success,
    ).toBe(false);
  });

  it("parses fetch_failed as an update refusal", () => {
    const answer = { outcome: "refused", reason: "fetch_failed" };
    expect(
      environmentConfigurationSkillsUpdateV10.responseSchema.parse(answer),
    ).toEqual(answer);
  });
});
