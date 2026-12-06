import type {
  EnvironmentDescriptor,
  EnvironmentDescriptorV11,
} from "@traycer/protocol/host/environment/contracts";
import type {
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";
import type {
  EnvironmentMovePlanRequestV20,
  EnvironmentMoveStageRequest,
  EnvironmentMoveStartRequest,
} from "@traycer/protocol/host/environment/move-contracts";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import {
  GIVE_ACCEPTANCE_ID,
  GIVE_ATTEMPT_ID,
  GIVE_PLAN,
  GIVE_TARGET,
  GIVE_TEAM_ID,
  giveMoveStatus,
  giveStageFixture,
} from "@/components/settings/panels/__tests__/team-give-test-support";
import {
  setTeamEnvironmentCloudOverride,
  teamHostBoundary,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";

export const PERSONAL: EnvironmentDescriptor = {
  environmentId: "env-personal",
  ownerKind: "user",
  ownerId: "user-me",
  roomId: "room-personal",
  label: "Personal",
};

export const TEAM: EnvironmentDescriptor = {
  environmentId: "env-team",
  ownerKind: "organization",
  ownerId: GIVE_TEAM_ID,
  roomId: "room-team",
  label: "Acme",
};

export function listedEnvironment(
  environment: EnvironmentDescriptor,
): EnvironmentDescriptorV11 {
  return {
    ...environment,
    effectiveRole: "owner",
    kind: environment.ownerKind === "user" ? "personal" : "team",
    hostCount: 0,
    providerHandle: null,
  };
}

export const PERSON_OWNER: HostOwnerPrincipal = { kind: "user", id: "user-me" };
export const TEAM_OWNER: HostOwnerPrincipal = {
  kind: "team",
  id: GIVE_TEAM_ID,
  name: "Acme",
};

export function ownershipResult(
  owner: HostOwnerPrincipal | undefined,
): HostOwnershipResult {
  return owner === undefined
    ? { kind: "network-error" }
    : {
        kind: "ok",
        host: {
          hostId: "host-a",
          owner,
          kind: "personal",
          remoteAccess: false,
          sharingGeneration: null,
          environmentId: null,
        },
      };
}

export const GIVE_STAGE = giveStageFixture({
  hostId: "host-a",
  environmentId: TEAM.environmentId,
  teamId: GIVE_TEAM_ID,
});

export interface GiveCalls {
  readonly plans: EnvironmentMovePlanRequestV20[];
  readonly stages: EnvironmentMoveStageRequest[];
  readonly starts: EnvironmentMoveStartRequest[];
}

export function giveCalls(): GiveCalls {
  return { plans: [], stages: [], starts: [] };
}

export function giveHostHandlers(
  calls: GiveCalls,
  events: string[],
): MockHandlerMap<HostRpcRegistry> {
  return {
    "environment.move.plan": (request) => {
      events.push("plan");
      calls.plans.push(request);
      return GIVE_PLAN;
    },
    "environment.move.stage": (request) => {
      events.push("stage");
      calls.stages.push(request);
      return GIVE_STAGE;
    },
    "environment.move.start": (request) => {
      events.push("start");
      calls.starts.push(request);
      return {
        state: "running",
        attemptId: GIVE_ATTEMPT_ID,
        acceptanceId: GIVE_ACCEPTANCE_ID,
      };
    },
    "environment.status": () => {
      events.push("status:done");
      return giveMoveStatus("done", GIVE_ATTEMPT_ID, GIVE_TARGET);
    },
    "environment.previewLocalFacts": () => ({ activeTurns: 0, terminals: 0 }),
  };
}

export function giveNegotiatedHostMethods(): void {
  recordNegotiatedHostManifest("host-a", {
    "environment.list": { major: 1, minor: 1 },
    "environment.status": { major: 1, minor: 3 },
    "environment.host.read": { major: 1, minor: 1 },
    "environment.move.plan": { major: 2, minor: 0 },
    "environment.move.stage": { major: 1, minor: 0 },
    "environment.move.start": { major: 1, minor: 0 },
    "environment.previewLocalFacts": { major: 1, minor: 0 },
    "environment.move.stopPreview": { major: 1, minor: 0 },
    "environment.move.stop": { major: 1, minor: 0 },
  });
}

export function installGiveAcceptanceTransport(
  isOriginSignIn: () => boolean,
  events: string[],
): EnvironmentTransportRequest[] {
  const auth = teamHostBoundary.auth;
  if (auth === null) throw new Error("The team auth fixture is unavailable");
  const cloud = auth.environmentCloud();
  const requests: EnvironmentTransportRequest[] = [];
  setTeamEnvironmentCloudOverride({
    ...cloud,
    onOriginSignIn: isOriginSignIn,
    transport: async (request): Promise<EnvironmentTransportAnswer> => {
      requests.push(request);
      if (
        request.method === "POST" &&
        new URL(request.url).pathname ===
          "/api/v3/hosts/host-a/move-acceptances"
      ) {
        events.push("acceptance");
        return {
          status: 201,
          text: JSON.stringify({ acceptanceId: GIVE_ACCEPTANCE_ID }),
        };
      }
      return cloud.transport(request);
    },
  });
  return requests;
}

export const GIVE_LINE =
  "Mac mini now belongs to Acme. Any Admin or Editor of the team can claim it as their own.";
