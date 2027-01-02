import { describe, expect, it } from "vitest";
import {
  computeMovePlan,
  type MoveDirection,
} from "@traycer/protocol/environment/move-plan";
import {
  computeEffectiveSettingsSnapshotHash,
  type HostEffectiveDeclarativeSettings,
  type HostEffectiveSettingsSnapshot,
} from "@traycer/protocol/host/environment/effective-settings-contracts";
import {
  EnvironmentCloudError,
  EnvironmentTransportError,
  SETTINGS_REFUSED_MESSAGE,
  type EnvironmentCloud,
  type EnvironmentTransportAnswer,
  type EnvironmentTransportRequest,
} from "../environment-cloud";
import {
  OnePlanMoveAcceptanceAmbiguousError,
  OnePlanMovePlacedElsewhereError,
  OnePlanMovePlanStaleError,
  readOnePlanMovePlan,
  recordOnePlanMoveAcceptance,
  type OnePlanMovePlan,
  type OnePlanMoveTarget,
} from "../one-plan-move";

const HOST_ID = "8f0c2a4e-5b1d-4c3e-9a7f-1e2d3c4b5a60";
const PLAN_ID = "11111111-1111-4111-8111-111111111111";
const ACCEPTANCE_ID = "22222222-2222-4222-8222-222222222222";
const ATTEMPT_ID = "33333333-3333-4333-8333-333333333333";
const TEAM_ID = "44444444-4444-4444-8444-444444444444";
const TARGET_TEAM_ID = "55555555-5555-4555-8555-555555555555";

function makeDeclarative(
  overrides: Partial<HostEffectiveDeclarativeSettings>,
): HostEffectiveDeclarativeSettings {
  return {
    providerEnabled: { claude: true, codex: true, antigravity: true },
    cliSelections: {},
    providerOptions: {},
    autoJudge: {},
    variables: {},
    providerEnvOverrides: {},
    shell: null,
    mcpServers: [],
    skills: [],
    modelProviders: [],
    ...overrides,
  };
}

function makeSnapshot(
  overrides: Partial<HostEffectiveDeclarativeSettings>,
  binding: {
    readonly bindingKind: HostEffectiveSettingsSnapshot["bindingKind"];
    readonly environmentId: string | null;
    readonly teamId: string | null;
  },
): HostEffectiveSettingsSnapshot {
  const declarative = makeDeclarative(overrides);
  return {
    hostId: HOST_ID,
    hostOs: "macos",
    bindingKind: binding.bindingKind,
    environmentId: binding.environmentId,
    teamId: binding.teamId,
    sharingGeneration: 2,
    environmentRevision: binding.environmentId === null ? null : "4",
    overrideRevision: "1",
    snapshotHash: computeEffectiveSettingsSnapshotHash(declarative),
    declarative,
    telemetry: {
      detectedVersions: {},
      accountLabels: {},
      probedAt: 1_700_000_000_000,
    },
  };
}

function buildPlanFixture(input: {
  readonly direction: MoveDirection;
  readonly sourceSnapshot: HostEffectiveSettingsSnapshot | null;
  readonly targetTeamId: string | null;
}): OnePlanMovePlan {
  const computed = computeMovePlan(
    input.sourceSnapshot,
    input.direction === "personal_to_local" ||
      input.direction === "team_to_local"
      ? null
      : {
          kind:
            input.direction === "local_to_team" ||
            input.direction === "personal_to_team" ||
            input.direction === "team_to_team"
              ? "team"
              : "personal",
          environmentId:
            input.targetTeamId === null ? "env-personal" : "env-team-dest",
          label: input.targetTeamId === null ? "Personal" : "Platform",
          teamId: input.targetTeamId,
          revision: "7",
          hostCount: 1,
          items: [],
        },
    {
      direction: input.direction,
      hostId: HOST_ID,
      hostName: "Studio Mac",
      sourceHostOs: "macos",
      sourceEnvironmentId:
        input.sourceSnapshot?.environmentId ??
        (input.direction === "team_to_local" ? "env-team-src" : null),
      sourceEnvironmentLabel: input.direction.startsWith("team_")
        ? "Core Team"
        : null,
      sourceTeamId:
        input.sourceSnapshot?.teamId ??
        (input.direction === "team_to_local" ? TEAM_ID : null),
      isThisHost: true,
      sourceOnline: input.sourceSnapshot !== null,
      skills: { before: [], after: [] },
    },
  );
  return {
    planId: PLAN_ID,
    planHash: computed.planHash,
    direction: computed.direction,
    targetEnvironmentId: computed.targetEnvironmentId,
    targetTeamId: computed.targetTeamId,
    firstMoveToPersonal: computed.firstMoveToPersonal,
    rows: computed.rows,
    summary: computed.summary,
    destRevision: computed.targetEnvironmentId === null ? null : "7",
    overrideRevision: "1",
    sharingGeneration: 2,
    sourceSnapshotHash: computed.sourceSnapshotHash,
  };
}

function fakeCloud(
  responder: (
    request: EnvironmentTransportRequest,
  ) => EnvironmentTransportAnswer | Promise<EnvironmentTransportAnswer>,
): {
  readonly cloud: EnvironmentCloud;
  readonly requests: EnvironmentTransportRequest[];
} {
  const requests: EnvironmentTransportRequest[] = [];
  const cloud: EnvironmentCloud = {
    authnBaseUrl: "https://authn.test",
    bearer: { kind: "cloud", getBearerToken: () => "bearer-token" },
    onOriginSignIn: () => true,
    transport: async (request) => {
      requests.push(request);
      return responder(request);
    },
  };
  return { cloud, requests };
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Expected a JSON object body");
  }
  return Object.fromEntries(Object.entries(value));
}

describe("one-plan-move authn client", () => {
  it("readOnePlanMovePlan posts target to api/v3/hosts/:hostId/move-plan and parses OnePlanMovePlan", async () => {
    const snapshot = makeSnapshot(
      { variables: { FOO: "bar" } },
      { bindingKind: "local", environmentId: null, teamId: null },
    );
    const plan = buildPlanFixture({
      direction: "local_to_personal",
      sourceSnapshot: snapshot,
      targetTeamId: null,
    });
    const target: OnePlanMoveTarget = {
      direction: "local_to_personal",
      targetEnvironmentId: null,
      targetTeamId: null,
      sourceSnapshot: snapshot,
      activeTurns: 0,
      isThisHost: true,
    };
    const { cloud, requests } = fakeCloud(() => ({
      status: 200,
      text: JSON.stringify(plan),
    }));

    const parsed = await readOnePlanMovePlan(cloud, "host/with space", target);

    expect(parsed).toEqual(plan);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("POST");
    expect(requests[0]?.url).toBe(
      "https://authn.test/api/v3/hosts/host%2Fwith%20space/move-plan",
    );
    expect(requests[0]?.body).toEqual(target);
  });

  it("readOnePlanMovePlan rejects malformed 200 payloads as unavailable", async () => {
    const snapshot = makeSnapshot(
      {},
      { bindingKind: "local", environmentId: null, teamId: null },
    );
    const { cloud } = fakeCloud(() => ({
      status: 200,
      text: JSON.stringify({ planId: "not-a-uuid" }),
    }));

    await expect(
      readOnePlanMovePlan(cloud, HOST_ID, {
        direction: "local_to_personal",
        targetEnvironmentId: null,
        targetTeamId: null,
        sourceSnapshot: snapshot,
        isThisHost: false,
      }),
    ).rejects.toMatchObject({ kind: "unavailable" });
  });

  it("readOnePlanMovePlan leaves out rows of a kind it doesn't know and refuses a broken known row", async () => {
    const snapshot = makeSnapshot(
      { variables: { FOO: "bar" } },
      { bindingKind: "local", environmentId: null, teamId: null },
    );
    const plan = buildPlanFixture({
      direction: "local_to_personal",
      sourceSnapshot: snapshot,
      targetTeamId: null,
    });
    const target: OnePlanMoveTarget = {
      direction: "local_to_personal",
      targetEnvironmentId: null,
      targetTeamId: null,
      sourceSnapshot: snapshot,
      isThisHost: true,
    };
    const readRows = (rows: readonly unknown[]): Promise<OnePlanMovePlan> => {
      const { cloud } = fakeCloud(() => ({
        status: 200,
        text: JSON.stringify({ ...plan, rows }),
      }));
      return readOnePlanMovePlan(cloud, HOST_ID, target);
    };

    const parsed = await readRows([
      { ...plan.rows[0], id: "unknown", settingKind: "machine_skill" },
      ...plan.rows,
    ]);

    expect(parsed.rows).toEqual(plan.rows);
    await expect(
      readRows([{ ...plan.rows[0], label: undefined }]),
    ).rejects.toMatchObject({ kind: "unavailable" });
  });

  it.each([
    ["local_to_personal", null, "local", null, null],
    ["personal_to_local", "keep-personal", "personal", "env-personal", null],
    ["local_to_team", null, "local", null, null],
    ["personal_to_team", null, "personal", "env-personal", null],
    ["team_to_local", null, "team", "env-team-src", TEAM_ID],
    ["team_to_team", null, "team", "env-team-src", TEAM_ID],
    ["team_to_personal", null, "team", "env-team-src", TEAM_ID],
  ] as const)(
    "recordOnePlanMoveAcceptance on %s sends expected fields, profileMode=%s, omits commitNow when false, and never sends operations",
    async (direction, profileMode, bindingKind, sourceEnvId, sourceTeamId) => {
      const targetTeamId =
        direction === "local_to_team" ||
        direction === "personal_to_team" ||
        direction === "team_to_team"
          ? TARGET_TEAM_ID
          : null;
      const snapshot = makeSnapshot(
        { variables: { API_BASE: "https://api.example" } },
        { bindingKind, environmentId: sourceEnvId, teamId: sourceTeamId },
      );
      const plan = buildPlanFixture({
        direction,
        sourceSnapshot: snapshot,
        targetTeamId,
      });
      const target: OnePlanMoveTarget = {
        direction,
        targetEnvironmentId: null,
        targetTeamId,
        sourceSnapshot: snapshot,
        activeTurns: 2,
        isThisHost: true,
      };
      const expectedAnswer = {
        acceptanceId: ACCEPTANCE_ID,
        expiresAt: "2026-12-18T00:10:00.000Z",
        planHash: plan.planHash,
        requiresExecutableWrite: false,
        commit: null,
      };
      const { cloud, requests } = fakeCloud(() => ({
        status: 201,
        text: JSON.stringify(expectedAnswer),
      }));

      const acceptance = await recordOnePlanMoveAcceptance(cloud, HOST_ID, {
        target,
        plan,
        attemptId: ATTEMPT_ID,
        hostVersion: "1.6.0",
        profileMode,
        commitNow: false,
      });

      expect(acceptance).toEqual(expectedAnswer);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.method).toBe("POST");
      expect(requests[0]?.url).toBe(
        `https://authn.test/api/v3/hosts/${HOST_ID}/move-acceptances`,
      );
      const sentBody = asRecord(requests[0]?.body);
      expect(sentBody).toEqual({
        direction,
        targetEnvironmentId: null,
        targetTeamId,
        sourceSnapshot: snapshot,
        activeTurns: 2,
        isThisHost: true,
        expectedPlanHash: plan.planHash,
        expectedDestRevision: plan.destRevision,
        expectedOverrideRevision: plan.overrideRevision,
        expectedSharingGeneration: plan.sharingGeneration,
        attemptId: ATTEMPT_ID,
        hostVersion: "1.6.0",
        profileMode,
      });
      expect(Object.hasOwn(sentBody, "commitNow")).toBe(false);
      expect(Object.hasOwn(sentBody, "operations")).toBe(false);
    },
  );

  it("includes commitNow: true for offline team_to_local with sourceSnapshot: null and parses returned commit", async () => {
    const plan = buildPlanFixture({
      direction: "team_to_local",
      sourceSnapshot: null,
      targetTeamId: null,
    });
    const target: OnePlanMoveTarget = {
      direction: "team_to_local",
      targetEnvironmentId: null,
      targetTeamId: null,
      sourceSnapshot: null,
      isThisHost: false,
    };
    const commitAnswer = {
      acceptanceId: ACCEPTANCE_ID,
      expiresAt: "2026-12-18T00:10:00.000Z",
      planHash: plan.planHash,
      requiresExecutableWrite: false,
      commit: {
        acceptanceId: ACCEPTANCE_ID,
        direction: "team_to_local" as const,
        environmentId: null,
        targetEnvironmentId: null,
        teamId: null,
        sharingGeneration: 3,
        destRevision: null,
        overrideRevision: "2",
        credentialHandoff: null,
        profileMode: null,
        hostOperations: [],
      },
    };
    const { cloud, requests } = fakeCloud(() => ({
      status: 201,
      text: JSON.stringify(commitAnswer),
    }));

    const acceptance = await recordOnePlanMoveAcceptance(cloud, HOST_ID, {
      target,
      plan,
      attemptId: ATTEMPT_ID,
      hostVersion: "unknown",
      profileMode: null,
      commitNow: true,
    });

    expect(acceptance).toEqual(commitAnswer);
    const sentBody = asRecord(requests[0]?.body);
    expect(sentBody.commitNow).toBe(true);
    expect(sentBody.sourceSnapshot).toBeNull();
    expect(sentBody.profileMode).toBeNull();
    expect(Object.hasOwn(sentBody, "operations")).toBe(false);
  });

  it("surfaces OnePlanMoveAcceptanceAmbiguousError on commitNow malformed 201 and absent/inconsistent commit, while preserving non-claim behavior", async () => {
    const plan = buildPlanFixture({
      direction: "team_to_local",
      sourceSnapshot: null,
      targetTeamId: null,
    });
    const claimTarget: OnePlanMoveTarget = {
      direction: "team_to_local",
      targetEnvironmentId: null,
      targetTeamId: null,
      sourceSnapshot: null,
      isThisHost: false,
    };
    const validCommit = {
      acceptanceId: ACCEPTANCE_ID,
      direction: "team_to_local" as const,
      environmentId: null,
      targetEnvironmentId: null,
      teamId: null,
      sharingGeneration: plan.sharingGeneration + 1,
      destRevision: null,
      overrideRevision: "2",
      credentialHandoff: null,
      profileMode: null,
      hostOperations: [],
    };
    const validEnvelope = {
      acceptanceId: ACCEPTANCE_ID,
      expiresAt: "2026-12-18T00:10:00.000Z",
      planHash: plan.planHash,
      requiresExecutableWrite: false,
      commit: validCommit,
    };

    const malformedWithValidId = fakeCloud(() => ({
      status: 201,
      text: JSON.stringify({ acceptanceId: ACCEPTANCE_ID, broken: true }),
    })).cloud;
    const errWithId = await recordOnePlanMoveAcceptance(
      malformedWithValidId,
      HOST_ID,
      {
        target: claimTarget,
        plan,
        attemptId: ATTEMPT_ID,
        hostVersion: "unknown",
        profileMode: null,
        commitNow: true,
      },
    ).catch((error: unknown) => error);
    expect(errWithId).toBeInstanceOf(OnePlanMoveAcceptanceAmbiguousError);
    if (errWithId instanceof OnePlanMoveAcceptanceAmbiguousError) {
      expect(errWithId.kind).toBe("unavailable");
      expect(errWithId.acceptanceId).toBe(ACCEPTANCE_ID);
    }

    const malformedWithoutValidId = fakeCloud(() => ({
      status: 201,
      text: JSON.stringify({ acceptanceId: "not-a-uuid", broken: true }),
    })).cloud;
    const errWithoutId = await recordOnePlanMoveAcceptance(
      malformedWithoutValidId,
      HOST_ID,
      {
        target: claimTarget,
        plan,
        attemptId: ATTEMPT_ID,
        hostVersion: "unknown",
        profileMode: null,
        commitNow: true,
      },
    ).catch((error: unknown) => error);
    expect(errWithoutId).toBeInstanceOf(OnePlanMoveAcceptanceAmbiguousError);
    if (errWithoutId instanceof OnePlanMoveAcceptanceAmbiguousError) {
      expect(errWithoutId.acceptanceId).toBeNull();
    }

    const ambiguousPayloads: readonly Record<string, unknown>[] = [
      { ...validEnvelope, commit: null },
      {
        ...validEnvelope,
        commit: {
          ...validCommit,
          acceptanceId: "99999999-9999-4999-8999-999999999999",
        },
      },
      {
        ...validEnvelope,
        commit: { ...validCommit, direction: "team_to_personal" },
      },
      {
        ...validEnvelope,
        commit: { ...validCommit, sharingGeneration: plan.sharingGeneration },
      },
      {
        ...validEnvelope,
        commit: { ...validCommit, environmentId: "env-team-src" },
      },
      {
        ...validEnvelope,
        commit: { ...validCommit, teamId: TEAM_ID },
      },
    ];
    for (const payload of ambiguousPayloads) {
      const cloud = fakeCloud(() => ({
        status: 201,
        text: JSON.stringify(payload),
      })).cloud;
      const err = await recordOnePlanMoveAcceptance(cloud, HOST_ID, {
        target: claimTarget,
        plan,
        attemptId: ATTEMPT_ID,
        hostVersion: "unknown",
        profileMode: null,
        commitNow: true,
      }).catch((error: unknown) => error);
      expect(err).toBeInstanceOf(OnePlanMoveAcceptanceAmbiguousError);
      if (err instanceof OnePlanMoveAcceptanceAmbiguousError) {
        expect(err.acceptanceId).toBe(ACCEPTANCE_ID);
      }
    }

    // Known 409 stale/placed refusals remain intact even with commitNow: true.
    const claimStaleCloud = fakeCloud(() => ({
      status: 409,
      text: JSON.stringify({ code: "E_MOVE_PLAN_STALE" }),
    })).cloud;
    const claimStaleErr = await recordOnePlanMoveAcceptance(
      claimStaleCloud,
      HOST_ID,
      {
        target: claimTarget,
        plan,
        attemptId: ATTEMPT_ID,
        hostVersion: "unknown",
        profileMode: null,
        commitNow: true,
      },
    ).catch((error: unknown) => error);
    expect(claimStaleErr).toBeInstanceOf(OnePlanMovePlanStaleError);
    expect(claimStaleErr).not.toBeInstanceOf(
      OnePlanMoveAcceptanceAmbiguousError,
    );

    // Non-claim control (commitNow: false): malformed 201 stays plain unavailable.
    const liveSnapshot = makeSnapshot(
      {},
      { bindingKind: "team", environmentId: "env-team-src", teamId: TEAM_ID },
    );
    const livePlan = buildPlanFixture({
      direction: "team_to_local",
      sourceSnapshot: liveSnapshot,
      targetTeamId: null,
    });
    const nonClaimErr = await recordOnePlanMoveAcceptance(
      malformedWithValidId,
      HOST_ID,
      {
        target: {
          direction: "team_to_local",
          targetEnvironmentId: null,
          targetTeamId: null,
          sourceSnapshot: liveSnapshot,
          isThisHost: false,
        },
        plan: livePlan,
        attemptId: ATTEMPT_ID,
        hostVersion: "1.6.0",
        profileMode: null,
        commitNow: false,
      },
    ).catch((error: unknown) => error);
    expect(nonClaimErr).toBeInstanceOf(EnvironmentCloudError);
    expect(nonClaimErr).not.toBeInstanceOf(OnePlanMoveAcceptanceAmbiguousError);
  });

  it("limits ambiguous transport and gateway failures to dispatched commitNow claims", async () => {
    const plan = buildPlanFixture({
      direction: "team_to_local",
      sourceSnapshot: null,
      targetTeamId: null,
    });
    const target: OnePlanMoveTarget = {
      direction: "team_to_local",
      targetEnvironmentId: null,
      targetTeamId: null,
      sourceSnapshot: null,
      isThisHost: false,
    };
    const { cloud, requests } = fakeCloud(() => {
      throw new Error("The response was lost after dispatch.");
    });
    const request = {
      target,
      plan,
      attemptId: ATTEMPT_ID,
      hostVersion: "unknown",
      profileMode: null,
      commitNow: true,
    };
    await expect(
      recordOnePlanMoveAcceptance(cloud, HOST_ID, request),
    ).rejects.toMatchObject({
      name: "OnePlanMoveAcceptanceAmbiguousError",
      acceptanceId: null,
    });
    expect(requests).toHaveLength(1);

    const noBearerCloud: EnvironmentCloud = {
      ...cloud,
      bearer: { kind: "cloud", getBearerToken: () => null },
    };
    await expect(
      recordOnePlanMoveAcceptance(noBearerCloud, HOST_ID, request),
    ).rejects.toMatchObject({ kind: "no_response" });
    expect(requests).toHaveLength(1);
    await expect(
      recordOnePlanMoveAcceptance(cloud, HOST_ID, {
        ...request,
        commitNow: false,
      }),
    ).rejects.toBeInstanceOf(EnvironmentTransportError);

    const gateway = fakeCloud(() => ({
      status: 504,
      text: JSON.stringify({ acceptanceId: ACCEPTANCE_ID }),
    }));
    await expect(
      recordOnePlanMoveAcceptance(gateway.cloud, HOST_ID, request),
    ).rejects.toMatchObject({
      name: "OnePlanMoveAcceptanceAmbiguousError",
      acceptanceId: null,
    });
    expect(gateway.requests).toHaveLength(1);
    await expect(
      recordOnePlanMoveAcceptance(gateway.cloud, HOST_ID, {
        ...request,
        commitNow: false,
      }),
    ).rejects.toMatchObject({
      name: "EnvironmentCloudError",
      kind: "unavailable",
    });

    const refusal = fakeCloud(() => ({ status: 403, text: "{}" }));
    await expect(
      recordOnePlanMoveAcceptance(refusal.cloud, HOST_ID, request),
    ).rejects.toMatchObject({ kind: "forbidden" });
  });

  it("maps 409 E_MOVE_PLAN_STALE to OnePlanMovePlanStaleError and other errors to EnvironmentCloudError", async () => {
    const snapshot = makeSnapshot(
      {},
      { bindingKind: "local", environmentId: null, teamId: null },
    );
    const plan = buildPlanFixture({
      direction: "local_to_personal",
      sourceSnapshot: snapshot,
      targetTeamId: null,
    });
    const target: OnePlanMoveTarget = {
      direction: "local_to_personal",
      targetEnvironmentId: null,
      targetTeamId: null,
      sourceSnapshot: snapshot,
      isThisHost: true,
    };

    const staleCloud = fakeCloud(() => ({
      status: 409,
      text: JSON.stringify({ code: "E_MOVE_PLAN_STALE" }),
    })).cloud;

    const staleErr = await recordOnePlanMoveAcceptance(staleCloud, HOST_ID, {
      target,
      plan,
      attemptId: ATTEMPT_ID,
      hostVersion: "1.6.0",
      profileMode: null,
      commitNow: false,
    }).catch((error: unknown) => error);
    expect(staleErr).toBeInstanceOf(OnePlanMovePlanStaleError);
    expect(staleErr).toBeInstanceOf(EnvironmentCloudError);

    const planStaleErr = await readOnePlanMovePlan(
      staleCloud,
      HOST_ID,
      target,
    ).catch((error: unknown) => error);
    expect(planStaleErr).toBeInstanceOf(OnePlanMovePlanStaleError);

    const conflictCloud = fakeCloud(() => ({
      status: 409,
      text: JSON.stringify({ code: "move_acceptance_conflict" }),
    })).cloud;
    const conflictErr = await recordOnePlanMoveAcceptance(
      conflictCloud,
      HOST_ID,
      {
        target,
        plan,
        attemptId: ATTEMPT_ID,
        hostVersion: "1.6.0",
        profileMode: null,
        commitNow: false,
      },
    ).catch((error: unknown) => error);
    expect(conflictErr).toBeInstanceOf(EnvironmentCloudError);
    expect(conflictErr).not.toBeInstanceOf(OnePlanMovePlanStaleError);
    expect(conflictErr).not.toBeInstanceOf(OnePlanMovePlacedElsewhereError);
  });

  it("maps a 409 that says the computer moved, and an expired acceptance as stale", async () => {
    const snapshot = makeSnapshot(
      {},
      { bindingKind: "local", environmentId: null, teamId: null },
    );
    const plan = buildPlanFixture({
      direction: "local_to_personal",
      sourceSnapshot: snapshot,
      targetTeamId: null,
    });
    const target: OnePlanMoveTarget = {
      direction: "local_to_personal",
      targetEnvironmentId: null,
      targetTeamId: null,
      sourceSnapshot: snapshot,
      isThisHost: true,
    };
    const readCode = async (code: string): Promise<unknown> => {
      const { cloud } = fakeCloud(() => ({
        status: 409,
        text: JSON.stringify({ code }),
      }));
      return readOnePlanMovePlan(cloud, HOST_ID, target).catch(
        (error: unknown) => error,
      );
    };

    for (const code of ["move_direction_mismatch", "move_target_is_source"]) {
      const placed = await readCode(code);
      expect(placed).toBeInstanceOf(OnePlanMovePlacedElsewhereError);
      expect(placed).not.toBeInstanceOf(OnePlanMovePlanStaleError);
      if (placed instanceof OnePlanMovePlacedElsewhereError) {
        expect(placed.message).toBe(SETTINGS_REFUSED_MESSAGE);
        expect(placed.sourceEnvironmentId).toBeNull();
      }
    }

    const { cloud } = fakeCloud(() => ({
      status: 409,
      text: JSON.stringify({ code: "move_acceptance_expired" }),
    }));
    const expired = await recordOnePlanMoveAcceptance(cloud, HOST_ID, {
      target,
      plan,
      attemptId: ATTEMPT_ID,
      hostVersion: "1.6.0",
      profileMode: null,
      commitNow: false,
    }).catch((error: unknown) => error);
    expect(expired).toBeInstanceOf(OnePlanMovePlanStaleError);
    expect(expired).not.toBeInstanceOf(OnePlanMovePlacedElsewhereError);
  });
});
