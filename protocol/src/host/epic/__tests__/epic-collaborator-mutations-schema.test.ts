import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import {
  grantEpicAccessRequestSchema,
  grantEpicAccessResponseSchema,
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
});
