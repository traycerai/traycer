import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { epicGrantAccessUpgradeV12ToV13 } from "@traycer/protocol/host/epic/contracts";
import {
  grantEpicAccessRequestSchema,
  grantEpicAccessResponseSchema,
  grantEpicAccessResponseSchemaV13,
  batchUpdateEpicRolesRequestSchema,
  batchUpdateEpicRolesResponseSchema,
  revokeEpicCollaboratorRequestSchema,
  revokeEpicCollaboratorResponseSchema,
  listEpicCollaboratorsResponseSchema,
  listEpicCollaboratorsResponseSchemaPre11,
} from "@traycer/protocol/host/epic/unary-schemas";

/**
 * Verifies that the three collaborator mutation contracts in hostRpcRegistry
 * use the correct canonical schemas: at 1.2 the grant/batchUpdate/
 * revokeCollaborator responses are the same instance as
 * listEpicCollaboratorsResponseSchema (the list a client caches), and at 1.0
 * the hand-frozen released list, the same instance as
 * `epic.listCollaborators@1.0` answers.
 */
describe("epic collaborator mutation schemas", () => {
  it("epic.grantAccess uses grantEpicAccessRequestSchema", () => {
    const contract =
      hostRpcRegistry["epic.grantAccess"][1].versions[0].contract;
    expect(contract.requestSchema).toBe(grantEpicAccessRequestSchema);
  });

  it("epic.grantAccess@1.2 response is listEpicCollaboratorsResponseSchema", () => {
    const contract =
      hostRpcRegistry["epic.grantAccess"][1].versions[2].contract;
    expect(contract.responseSchema).toBe(listEpicCollaboratorsResponseSchema);
    expect(contract.responseSchema).toBe(grantEpicAccessResponseSchema);
  });

  it("epic.grantAccess@1.0 response is the frozen released list", () => {
    const contract =
      hostRpcRegistry["epic.grantAccess"][1].versions[0].contract;
    expect(contract.responseSchema).toBe(
      listEpicCollaboratorsResponseSchemaPre11,
    );
    expect(contract.responseSchema).toBe(
      hostRpcRegistry["epic.listCollaborators"][1].versions[0].contract
        .responseSchema,
    );
  });

  it("epic.batchUpdateRoles uses batchUpdateEpicRolesRequestSchema", () => {
    const contract =
      hostRpcRegistry["epic.batchUpdateRoles"][1].versions[0].contract;
    expect(contract.requestSchema).toBe(batchUpdateEpicRolesRequestSchema);
  });

  it("epic.batchUpdateRoles@1.2 response is listEpicCollaboratorsResponseSchema", () => {
    const contract =
      hostRpcRegistry["epic.batchUpdateRoles"][1].versions[2].contract;
    expect(contract.responseSchema).toBe(listEpicCollaboratorsResponseSchema);
    expect(contract.responseSchema).toBe(batchUpdateEpicRolesResponseSchema);
  });

  it("epic.batchUpdateRoles@1.0 response is the frozen released list", () => {
    const contract =
      hostRpcRegistry["epic.batchUpdateRoles"][1].versions[0].contract;
    expect(contract.responseSchema).toBe(
      listEpicCollaboratorsResponseSchemaPre11,
    );
    expect(contract.responseSchema).toBe(
      hostRpcRegistry["epic.listCollaborators"][1].versions[0].contract
        .responseSchema,
    );
  });

  it("epic.revokeCollaborator uses revokeEpicCollaboratorRequestSchema", () => {
    const contract =
      hostRpcRegistry["epic.revokeCollaborator"][1].versions[0].contract;
    expect(contract.requestSchema).toBe(revokeEpicCollaboratorRequestSchema);
  });

  it("epic.revokeCollaborator@1.2 response is listEpicCollaboratorsResponseSchema", () => {
    const contract =
      hostRpcRegistry["epic.revokeCollaborator"][1].versions[2].contract;
    expect(contract.responseSchema).toBe(listEpicCollaboratorsResponseSchema);
    expect(contract.responseSchema).toBe(revokeEpicCollaboratorResponseSchema);
  });

  it("epic.revokeCollaborator@1.0 response is the frozen released list", () => {
    const contract =
      hostRpcRegistry["epic.revokeCollaborator"][1].versions[0].contract;
    expect(contract.responseSchema).toBe(
      listEpicCollaboratorsResponseSchemaPre11,
    );
    expect(contract.responseSchema).toBe(
      hostRpcRegistry["epic.listCollaborators"][1].versions[0].contract
        .responseSchema,
    );
  });

  it.each([
    "epic.listCollaborators",
    "epic.grantAccess",
    "epic.batchUpdateRoles",
    "epic.revokeCollaborator",
  ] as const)(
    "%s@1.2 accepts the prior reply without inventing availability",
    (method) => {
      const previousReply = {
        collaborators: [
          {
            role: "owner",
            accessType: "organization",
            environmentId: "environment-owner",
            grantedAt: 1,
            grantedBy: "user-owner",
            team: {
              teamId: "team-owner",
              teamName: "team-owner",
              teamMembers: [],
            },
          },
        ],
        collaboratorsAvailable: true,
      };

      const parsed =
        hostRpcRegistry[method][1].versions[2].contract.responseSchema.parse(
          previousReply,
        );

      expect(parsed.collaborators[0]?.team).toEqual(
        previousReply.collaborators[0].team,
      );
      expect(parsed.collaborators[0]?.team).not.toHaveProperty(
        "teamMembersAvailable",
      );
    },
  );

  it.each([
    "epic.listCollaborators",
    "epic.grantAccess",
    "epic.batchUpdateRoles",
    "epic.revokeCollaborator",
  ] as const)(
    "%s@1.1 strips the 1.2 team member availability field",
    (method) => {
      const newerReply = {
        collaborators: [
          {
            role: "owner",
            accessType: "organization",
            environmentId: "environment-owner",
            grantedAt: 1,
            grantedBy: "user-owner",
            team: {
              teamId: "team-owner",
              teamName: "team-owner",
              teamMembers: [],
              teamMembersAvailable: true,
            },
          },
        ],
        collaboratorsAvailable: true,
      };

      const parsed =
        hostRpcRegistry[method][1].versions[1].contract.responseSchema.parse(
          newerReply,
        );

      expect(parsed.collaborators[0]?.team).toEqual({
        teamId: "team-owner",
        teamName: "team-owner",
        teamMembers: [],
      });
    },
  );

  it.each([
    ["true", true],
    ["false", false],
  ] as const)(
    "1.2 preserves teamMembersAvailable=%s on all collaborator RPCs",
    (_label, available) => {
      const reply = {
        collaborators: [
          {
            role: "owner",
            accessType: "organization",
            environmentId: "environment-owner",
            grantedAt: 1,
            grantedBy: "user-owner",
            team: {
              teamId: "team-owner",
              teamName: "team-owner",
              teamMembers: [],
              teamMembersAvailable: available,
            },
          },
        ],
        collaboratorsAvailable: true,
      };

      for (const method of [
        "epic.listCollaborators",
        "epic.grantAccess",
        "epic.batchUpdateRoles",
        "epic.revokeCollaborator",
      ] as const) {
        const parsed =
          hostRpcRegistry[method][1].versions[2].contract.responseSchema.parse(
            reply,
          );
        expect(parsed.collaborators[0]?.team?.teamMembersAvailable).toBe(
          available,
        );
      }
    },
  );

  it("advertises 1.3 as the latest epic.grantAccess minor using grantEpicAccessResponseSchemaV13", () => {
    const line = hostRpcRegistry["epic.grantAccess"][1];
    expect(line.latestMinor).toBe(3);
    expect(line.versions[3].contract.responseSchema).toBe(
      grantEpicAccessResponseSchemaV13,
    );
  });

  it("keeps missedInviteIndices on 1.3, strips it on 1.2, and rejects negative or fractional indices", () => {
    const reply = {
      collaborators: [],
      collaboratorsAvailable: true,
      missedInviteIndices: [0, 2],
    };
    const schema13 =
      hostRpcRegistry["epic.grantAccess"][1].versions[3].contract
        .responseSchema;
    const schema12 =
      hostRpcRegistry["epic.grantAccess"][1].versions[2].contract
        .responseSchema;

    const parsed13 = schema13.parse(reply);
    expect(parsed13.missedInviteIndices).toEqual([0, 2]);

    expect(schema12.parse(reply)).toStrictEqual({
      collaborators: [],
      collaboratorsAvailable: true,
    });

    expect(
      schema13.safeParse({
        collaborators: [],
        collaboratorsAvailable: true,
        missedInviteIndices: [-1],
      }).success,
    ).toBe(false);
    expect(
      schema13.safeParse({
        collaborators: [],
        collaboratorsAvailable: true,
        missedInviteIndices: [1.5],
      }).success,
    ).toBe(false);
  });

  it("upgrades a 1.2 grant response to 1.3 without inventing missedInviteIndices", () => {
    const upgraded = epicGrantAccessUpgradeV12ToV13.upgradeResponse({
      collaborators: [],
      collaboratorsAvailable: true,
    });
    expect(upgraded).toStrictEqual({
      collaborators: [],
      collaboratorsAvailable: true,
    });
  });
});
