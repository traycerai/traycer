import { readSignInEnvironments } from "../../internal/sign-in-environments";
import {
  user31Bytes,
  directory,
} from "@traycer/protocol/environment/__tests__/multi-environment-fixtures";
import { authenticatedUser31Schema } from "@traycer/protocol/environment/multi-environment";
import { LegacyTeamHost } from "./legacy-team-host";
import { buildHostUseCommand } from "../../commands/host-use";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  readCredentialsFile,
  writeCredentialsFile,
} from "@traycer/protocol/config/credentials";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import { environmentStatusResponseSchemaV13 } from "@traycer/protocol/host/environment-schemas";
import {
  environmentMoveOutcomeAnswerSchema,
  environmentMovePlanResponseSchemaV20,
  environmentMoveStageRequestSchema,
  environmentMoveStageResponseSchema,
} from "@traycer/protocol/host/environment/move-contracts";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";
import type { HostPidMetadata } from "../pid-metadata";
import type { HealthProbeOptions } from "../../service/health-probe";
import {
  HostRpcError,
  HostTransportFailureError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  HOST_OWNERSHIP_UNCONFIRMED_MESSAGE,
  UNWORDED_MINT_REFUSAL_MESSAGE,
} from "../../internal/host-door-words";

// Command suites mock `maybeProvisionCredential` to test their wiring.
//
// The decision it makes is a two-part gate - did this run START anything,
// and can we mint for it - and the second half deliberately does NOT trust
// the pre-flight's verdict. The pre-flight runs before a stage + install
// that can take minutes, and the credentials file moves in BOTH directions
// across that window: a concurrent `traycer login` in another terminal
// invalidates an `unauthenticated` verdict exactly as a concurrent sign-out
// invalidates a `signed-in` one. So the auth is re-read at probe time and
// the pre-flight's verdict survives only as the thing that decides what a
// still-missing credential MEANS.
//
// `resolveHostAuth` and `provisionInstalledHostCredential` are mocked: the
// real ones read the operator's actual `~/.traycer` credentials and open a
// WebSocket to a host. The probe's own internals have their own suite in
// `credential-provisioning.test.ts`.

const mocks = vi.hoisted(() => ({
  resolveHostAuthMock: vi.fn(),
  provisionInstalledHostCredentialMock: vi.fn(),
  openCliHostSessionMock: vi.fn(),
  forgetCliTeamHostTokenMock: vi.fn(),
  callHostRpcMock: vi.fn(),
  callHostRpcAtResolvedEndpointMock: vi.fn(),
  resolveEndpointMock: vi.fn(),
  readHostOwnershipMock: vi.fn(),
  readClaimableHostOwnershipMock: vi.fn(),
  /** The wait each budgeted directory read was given, in order. */
  ownerReadWaits: [] as number[],
  readHostPidMetadataMock: vi.fn(),
  probeHostHealthMock: vi.fn(),
  readStopIntentMock: vi.fn(),
  replacementMetadata: null as HostPidMetadata | null,
  credentialsPath: "",
  enrollmentRecordPath: "",
  mintTeamInstallTokenMock: vi.fn(),
  legacyHost: null as LegacyTeamHost | null,
  validateIdentityMock: vi.fn(),
  createStoreBackedRevalidatorMock: vi.fn(),
  revalidateCurrentContextMock: vi.fn(),
  refreshOutcome: "rotated" as "rotated" | "rejected" | "network-error",
  refreshedToken: "refreshed-bearer",
  /** Set by a case that signs in inline; otherwise the device flow is the real one. */
  deviceAuthMock: vi.fn(),
}));

vi.mock("../../auth/login-flow", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../auth/login-flow")>();
  return {
    ...actual,
    runDeviceAuthFlow: (
      ...callArgs: Parameters<typeof actual.runDeviceAuthFlow>
    ) =>
      mocks.deviceAuthMock.getMockImplementation() === undefined
        ? actual.runDeviceAuthFlow(...callArgs)
        : mocks.deviceAuthMock(...callArgs),
  };
});

vi.mock("../../internal/host-auth", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../internal/host-auth")>();
  return { ...actual, resolveHostAuth: mocks.resolveHostAuthMock };
});

vi.mock("../../internal/cli-host-tokens", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../internal/cli-host-tokens")>();
  return {
    ...actual,
    openCliHostSession: (
      ...callArgs: Parameters<typeof actual.openCliHostSession>
    ) => mocks.openCliHostSessionMock(...callArgs),
    forgetCliTeamHostToken: (
      ...callArgs: Parameters<typeof actual.forgetCliTeamHostToken>
    ) => mocks.forgetCliTeamHostTokenMock(...callArgs),
  };
});

vi.mock("../../../../shared/auth/auth-validation", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../../shared/auth/auth-validation")
    >();
  return {
    ...actual,
    validateAuthTokenIdentityAccessOnly: mocks.validateIdentityMock,
  };
});

vi.mock("../../store/credentials-store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../store/credentials-store")>();
  return {
    ...actual,
    createStoreBackedRevalidator: (
      ...args: Parameters<typeof actual.createStoreBackedRevalidator>
    ) => mocks.createStoreBackedRevalidatorMock(...args),
  };
});

vi.mock("../pid-metadata", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../pid-metadata")>();
  return {
    ...actual,
    readHostPidMetadata: (
      ...callArgs: Parameters<typeof actual.readHostPidMetadata>
    ) => mocks.readHostPidMetadataMock(...callArgs),
  };
});

vi.mock("../../service/health-probe", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../service/health-probe")>();
  return {
    ...actual,
    probeHostHealth: (...callArgs: Parameters<typeof actual.probeHostHealth>) =>
      mocks.probeHostHealthMock(...callArgs),
  };
});

// The stop record is the machine's own file; each case states what it holds.
vi.mock("../stop-intent", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../stop-intent")>();
  return {
    ...actual,
    readStopIntent: (...callArgs: Parameters<typeof actual.readStopIntent>) =>
      mocks.readStopIntentMock(...callArgs),
  };
});

vi.mock("../credential-provisioning", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../credential-provisioning")>();
  return {
    ...actual,
    provisionInstalledHostCredential:
      mocks.provisionInstalledHostCredentialMock,
  };
});

// Keep the network out while exercising the real team selection and give
// logic in install-auth.ts.
vi.mock("../../internal/host-rpc", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../internal/host-rpc")>();
  return {
    ...actual,
    resolveEndpoint: (...callArgs: Parameters<typeof actual.resolveEndpoint>) =>
      mocks.resolveEndpointMock(...callArgs),
    callHostRpcAtResolvedEndpoint: (
      ...callArgs: Parameters<typeof actual.callHostRpcAtResolvedEndpoint>
    ) =>
      mocks.legacyHost === null
        ? mocks.callHostRpcAtResolvedEndpointMock(...callArgs)
        : mocks.legacyHost.request(callArgs[0], callArgs[1], callArgs[4]),
    callHostRpcWithDispatch: (
      ...callArgs: Parameters<typeof actual.callHostRpcWithDispatch>
    ) =>
      mocks.legacyHost === null
        ? mocks.callHostRpcMock(callArgs[0], callArgs[1])
        : mocks.legacyHost.request(...callArgs),
    callHostRpc: (...callArgs: Parameters<typeof actual.callHostRpc>) =>
      mocks.callHostRpcMock(...callArgs),
  };
});

// Redirect the real credentials mutation store to this suite's private file.
vi.mock("../../store/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/paths")>();
  return {
    ...actual,
    cliCredentialsPath: () => mocks.credentialsPath,
    hostEnrollmentRecordPath: () => mocks.enrollmentRecordPath,
  };
});

// The token's mint is authn's; the command suites run the real mint against a
// stubbed answer, and this suite pins what the attended install decides.
vi.mock(
  "@traycer-clients/shared/host-client/team-computer-install",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/team-computer-install")
      >();
    return {
      ...actual,
      mintTeamComputerInstallTokenViaHttp: (
        ...callArgs: Parameters<
          typeof actual.mintTeamComputerInstallTokenViaHttp
        >
      ) => mocks.mintTeamInstallTokenMock(...callArgs),
    };
  },
);

vi.mock(
  "@traycer-clients/shared/host-client/host-ownership",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-ownership")
      >();
    return {
      ...actual,
      readHostOwnershipViaHttp: (
        authnBaseUrl: string,
        bearerToken: string,
        hostId: string,
      ) => mocks.readHostOwnershipMock(authnBaseUrl, bearerToken, hostId),
      readClaimableHostOwnershipViaHttp: (
        authnBaseUrl: string,
        bearerToken: string,
        hostId: string,
      ) =>
        mocks.readClaimableHostOwnershipMock(authnBaseUrl, bearerToken, hostId),
      readHostOwnershipWithin: (
        authnBaseUrl: string,
        bearerToken: string,
        hostId: string,
        timeoutMs: number,
      ) => {
        mocks.ownerReadWaits.push(timeoutMs);
        return mocks.readHostOwnershipMock(authnBaseUrl, bearerToken, hostId);
      },
    };
  },
);

import {
  beginAttendedTeamInstall,
  completeTeamInstall,
  confirmClaimedHostCredential,
  maybeProvisionCredential,
  provisionRunningHostCredential,
  warnIfTeamInstallSignInRemains,
} from "../install-auth";
import type {
  HostInstallAuthPreflight,
  TeamInstallAuthSession,
} from "../install-auth";
import type { HostCredentialProvisionOutcome } from "../credential-provisioning";
import type { CommandContext } from "../../runner/runner";
import {
  TEAM_TRANSFER_DISCLOSURE,
  TEAM_TRANSFER_DISCLOSURE_VERSION,
} from "@traycer/protocol/host/environment/team-transfer-disclosure";
import { CLI_ERROR_CODES, CliError } from "../../runner/errors";
import type { StopIntent } from "../stop-intent";
import { createAuthenticatedUserFixture } from "../../../../shared/test-fixtures/authenticated-user";

const credentialsRoot = mkdtempSync(join(tmpdir(), "team-install-auth-test-"));
let caseCredentialsRoot = "";
const TEST_HOST_ID = "00000000-0000-4000-8000-000000000001";
const TEST_TEAM_ID = "00000000-0000-4000-8000-000000000002";
const TEST_OTHER_TEAM_ID = "00000000-0000-4000-8000-000000000003";
const TEST_EXACT_TEAM_ID = "00000000-0000-4000-8000-000000000006";
const TEST_SLUG_TEAM_ID = "00000000-0000-4000-8000-000000000007";
const TEST_OTHER_OWNER_TEAM_ID = "00000000-0000-4000-8000-000000000008";
const teamEnvironment = {
  environmentId: "environment-acme",
  ownerKind: "organization",
  ownerId: TEST_TEAM_ID,
  roomId: "room-acme",
  label: "Acme",
  effectiveRole: "admin",
  kind: "team",
  hostCount: 0,
  providerHandle: "acme",
} as const;
const collidingLabelEnvironment = {
  ...teamEnvironment,
  environmentId: "environment-label-collision",
  ownerId: TEST_OTHER_TEAM_ID,
  roomId: "room-label-collision",
  label: "acme",
  providerHandle: "other-team",
} as const;
const personalEnvironment = {
  environmentId: "environment-personal",
  ownerKind: "user",
  ownerId: "member-1",
  roomId: "room-personal",
  label: "Personal",
} as const;
const teamBinding = {
  hostId: TEST_HOST_ID,
  environment: teamEnvironment,
  explicit: true,
  enrolledByUserId: "member-1",
  canUnbind: true,
  sharingGeneration: 2,
};
/** What a give returns: the computer's binding, named as the sign-in names the team. */
const servedBinding = {
  ...teamBinding,
  environment: { ...teamEnvironment, label: "acme" },
};
const personalBinding = {
  hostId: TEST_HOST_ID,
  environment: personalEnvironment,
  explicit: false,
  enrolledByUserId: null,
  canUnbind: false,
};

const MOVE_ATTEMPT_ID = "00000000-0000-4000-8000-000000000004";
const MOVE_ACCEPTANCE_ID = "00000000-0000-4000-8000-000000000005";
const MOVE_PLAN_HASH = "a".repeat(64);
const MOVE_DISCLOSURE_HASH = "b".repeat(64);
const TRANSFER_LINE =
  "The team transfer could not be confirmed. Check this computer in the app before trying again.";
const RESTARTING_LINE = "Restarting Traycer on this computer to run as acme…";
const RECOVERING_NOTE =
  "host authorization not confirmed (the host is still recovering) - run `traycer host doctor` to see how to fix it";
const SERVING_ENDING = { human: "This computer belongs to acme.", exitCode: 0 };
const PENDING_ENDING = {
  human: `This computer belongs to acme.\n${RECOVERING_NOTE}`,
  exitCode: 0,
};
const TRANSFER_ENDING = { human: TRANSFER_LINE, exitCode: 1 };
/**
 * How long a give re-reads a directory that does not answer, once every
 * 250 ms. No read starts once the budget is spent.
 */
const OWNER_READ_BUDGET_MS = 30_000;
const OWNER_READS_THROUGH_BUDGET = OWNER_READ_BUDGET_MS / 250;
const REPLACEMENT_ENDPOINT = {
  hostId: TEST_HOST_ID,
  websocketUrl: "ws://127.0.0.1:2/rpc",
};

function movePlan() {
  return environmentMovePlanResponseSchemaV20.parse({
    planHash: MOVE_PLAN_HASH,
    planRevision: 3,
    hostVersion: "1.2.3",
    disclosureVersion: TEAM_TRANSFER_DISCLOSURE_VERSION,
    rows: {
      moves: [],
      staysOnThisComputer: [],
      alreadyInPersonal: [],
      differsMasked: [],
    },
    guideDiffers: false,
    personalHoldsSecrets: false,
  });
}

function movedTarget(params: unknown): {
  readonly environmentId: string;
  readonly teamId: string;
} {
  const { target } = environmentMoveStageRequestSchema.parse(params);
  if (target.kind !== "team")
    throw new Error("the host call named no team target");
  return { environmentId: target.environmentId, teamId: target.teamId };
}

function moveStage(params: unknown) {
  const target = movedTarget(params);
  return environmentMoveStageResponseSchema.parse({
    evidence: {
      attemptId: MOVE_ATTEMPT_ID,
      planHash: MOVE_PLAN_HASH,
      planRevision: 3,
      hostVersion: "1.2.3",
      itemCount: 0,
      keyChoices: [],
      sourceHostId: TEST_HOST_ID,
      sharingGeneration: 1,
      targetKind: "team",
      environmentId: target.environmentId,
      teamId: target.teamId,
      disclosureVersion: TEAM_TRANSFER_DISCLOSURE_VERSION,
    },
    authorization: { disclosureHash: MOVE_DISCLOSURE_HASH },
  });
}

function moveOutcome(state: "running" | "done") {
  return environmentMoveOutcomeAnswerSchema.parse({
    state,
    attemptId: MOVE_ATTEMPT_ID,
    acceptanceId: MOVE_ACCEPTANCE_ID,
  });
}

function moveStatus(move: unknown) {
  return environmentStatusResponseSchemaV13.parse({
    principal: null,
    reachability: "connected",
    bindingGeneration: 1,
    desiredRevision: null,
    receivedRevision: null,
    appliedRevision: null,
    receiptAgeMs: 0,
    items: [],
    pendingUploads: [],
    setup: null,
    remoteAccess: "off",
    move,
  });
}

let runningChatFacts: { activeTurns: number | null; terminals: number | null } =
  { activeTurns: 0, terminals: 0 };

function defaultMoveHostReply(
  method: string,
  params: unknown,
): Promise<unknown> {
  switch (method) {
    case "environment.move.plan":
      return Promise.resolve(movePlan());
    case "environment.move.stage":
      return Promise.resolve(moveStage(params));
    case "environment.move.start":
      return Promise.resolve(moveOutcome("running"));
    case "environment.status":
      return Promise.resolve(moveStatus(moveOutcome("done")));
    case "environment.host.read":
      return Promise.resolve(teamBinding);
    case "environment.previewLocalFacts":
      return Promise.resolve(runningChatFacts);
    default:
      return Promise.reject(new Error(`unexpected host RPC ${method}`));
  }
}

function lostStartReply(): HostTransportFailureError {
  return new HostTransportFailureError({
    code: "RPC_ERROR",
    message: "WebSocket closed before the response arrived",
    requestId: "team-start-lost-response",
    method: "environment.move.start",
    fatalDetails: null,
  });
}

/** The computer takes the give and restarts before `start`'s reply is sent. */
function moveHostReplyLosingStart(
  method: string,
  params: unknown,
): Promise<unknown> {
  return method === "environment.move.start"
    ? Promise.reject(lostStartReply())
    : defaultMoveHostReply(method, params);
}

function hostCalls(method: string): readonly (readonly unknown[])[] {
  return mocks.callHostRpcAtResolvedEndpointMock.mock.calls.filter(
    ([called]) => called === method,
  );
}

const NEEDS_PERSON_START = {
  state: "needs_person",
  attemptId: MOVE_ATTEMPT_ID,
  acceptanceId: MOVE_ACCEPTANCE_ID,
  reason: "move_acceptance_conflict",
} as const;
const NOT_FOUND_START = environmentMoveOutcomeAnswerSchema.parse({
  state: "not_found",
  attemptId: MOVE_ATTEMPT_ID,
});
const NOT_GIVEN_LINE =
  "This computer was not given to acme. Run the command again.";

function hostAnsweringStartWith(outcome: unknown) {
  return (method: string, params: unknown): Promise<unknown> =>
    method === "environment.move.start"
      ? Promise.resolve(outcome)
      : defaultMoveHostReply(method, params);
}

const PERSONAL_OWNER = { kind: "user", id: "member-1" } as const;
const TEAM_OWNER = { kind: "team", id: TEST_TEAM_ID, name: "Acme" } as const;
const DIRECTORY_UNREACHABLE = {
  kind: "network-error",
} satisfies HostOwnershipResult;

/** A row that names another team: no give to Acme is confirmed by it. */
const OTHER_TEAMS_ROW = {
  kind: "ok",
  host: {
    hostId: TEST_HOST_ID,
    owner: { kind: "team", id: TEST_OTHER_OWNER_TEAM_ID, name: "Other" },
    kind: "personal",
    sharingGeneration: 2,
    environmentId: null,
  },
} satisfies HostOwnershipResult;

const PLANNED_TEAM = {
  target: {
    kind: "team",
    environmentId: "environment-acme",
    teamId: TEST_TEAM_ID,
  },
  personal: null,
};

function hostOwnershipAt(
  owner: HostOwnerPrincipal,
  kind: "personal" | "sandbox",
  sharingGeneration: number | null,
): HostOwnershipResult {
  return {
    kind: "ok",
    host: {
      hostId: TEST_HOST_ID,
      owner,
      kind,
      sharingGeneration,
      environmentId: null,
    },
  };
}

/** A person's computer at generation 1; a team's after one give, at 2. */
function hostOwnership(
  owner: HostOwnerPrincipal,
  kind: "personal" | "sandbox",
): HostOwnershipResult {
  return hostOwnershipAt(
    owner,
    kind,
    owner.kind === "team" ? 2 : kind === "personal" ? 1 : null,
  );
}

const MEMBERS_PATH = "/api/v3/environments/environment-acme/members";
const MEMBERS_URL = `https://authn.test${MEMBERS_PATH}`;
const VIEWER_SENTENCE =
  "Only admins and editors of this team can add a computer.";

function jsonAnswer(status: number, body: unknown): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    }),
  );
}

/** The team's members read, as the account service sends it for the reader's own seat. */
function seatAnswer(role: string | null): Promise<Response> {
  return jsonAnswer(200, {
    members: [],
    viewer: {
      membershipId: "seat-1",
      effectiveRole: role,
      legacyRoleNoticeSeenAt: null,
      legacyMembers: [],
    },
  });
}

function acceptanceAccepted(): Promise<Response> {
  return jsonAnswer(201, { acceptanceId: MOVE_ACCEPTANCE_ID });
}

function stubFetchByUrl(
  members: () => Promise<Response>,
  acceptance: () => Promise<Response>,
): void {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input) =>
      String(input).endsWith(MEMBERS_PATH) ? members() : acceptance(),
    ),
  );
}

function stubSeatRead(members: () => Promise<Response>): void {
  stubFetchByUrl(members, acceptanceAccepted);
}

function membersReads(): readonly Parameters<typeof fetch>[] {
  return vi
    .mocked(fetch)
    .mock.calls.filter(([url]) => String(url).endsWith(MEMBERS_PATH));
}

function bearersSent(): readonly (string | null)[] {
  return vi
    .mocked(fetch)
    .mock.calls.map(([, init]) =>
      new Headers(init?.headers).get("authorization"),
    );
}

function writeEnrollmentRecord(contents: string): void {
  mkdirSync(join(caseCredentialsRoot, "identity"), { recursive: true });
  writeFileSync(mocks.enrollmentRecordPath, contents);
}

afterAll(() => {
  rmSync(credentialsRoot, { recursive: true, force: true });
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (caseCredentialsRoot !== "") {
    rmSync(caseCredentialsRoot, { recursive: true, force: true });
    caseCredentialsRoot = "";
  }
});

/** What `host use acme` prints and exits with, whether it returns or throws. */
async function hostUseEnding(): Promise<{
  readonly human: string | null;
  readonly exitCode: number;
}> {
  try {
    const { human, exitCode } = await buildHostUseCommand("acme")(fakeCtx());
    return { human, exitCode };
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    return { human: error.message, exitCode: error.exitCode };
  }
}

function stopIntent(
  reason: StopIntent["reason"],
  requestedAtMs: number,
): StopIntent {
  return {
    v: 1,
    requestedAt: new Date(requestedAtMs).toISOString(),
    requestedByPid: 4242,
    reason,
  };
}

async function writeStoredCredentialsOf(
  userId: string,
  token: string,
): Promise<void> {
  await writeCredentialsFile(
    mocks.credentialsPath,
    {
      token,
      refreshToken: `${token}-refresh`,
      savedAt: "2026-11-10T00:00:00.000Z",
      user: { id: userId, email: `${userId}@example.test`, name: "Member" },
    },
    0,
  );
}

/** A sign-in of the person every give in this suite begins as. */
function writeStoredCredentials(token: string): Promise<void> {
  return writeStoredCredentialsOf("member-1", token);
}

async function prepareTeamGive(token: string): Promise<void> {
  await writeStoredCredentials(token);
  mocks.resolveHostAuthMock.mockResolvedValue({
    token,
    authnBaseUrl: "https://authn.test",
    userId: "member-1",
  });
}

function fakeCtx(): CommandContext {
  return {
    runtime: {
      json: false,
      quiet: false,
      noProgress: false,
      noBootstrap: false,
      nonInteractive: false,
      environment: "production",
      logger: {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
      },
    },
    output: {
      progress: vi.fn(),
      human: vi.fn(),
      humanRequired: vi.fn(),
      emitResult: vi.fn(),
      emitError: vi.fn(),
    },
    progress: vi.fn(),
  };
}

function signedIn(): HostInstallAuthPreflight {
  return { state: "signed-in", reason: null };
}

function unauthenticated(): HostInstallAuthPreflight {
  return { state: "unauthenticated", reason: "noninteractive-cannot-prompt" };
}

function storedAuth(): {
  readonly token: string;
  readonly authnBaseUrl: string;
  readonly userId: string;
} {
  return {
    token: "stored-bearer",
    authnBaseUrl: "https://authn.test",
    // The person the sign-in lists: a stored sign-in of any other user is never sent.
    userId: "member-1",
  };
}

function signInUser(input: {
  readonly userId?: string;
  readonly personalEnvironmentId: string | null;
  readonly teams: readonly {
    readonly teamId: string;
    readonly environmentId: string;
    readonly slug: string | null;
  }[];
}): AuthenticatedUser {
  const base = createAuthenticatedUserFixture(undefined);
  return {
    ...base,
    user: { ...base.user, id: input.userId ?? "member-1" },
    environments: {
      personal: input.personalEnvironmentId,
      teams: input.teams.map(({ teamId, environmentId }) => ({
        teamId,
        environmentId,
      })),
    },
    teamSubscriptions: input.teams
      .filter((team) => team.slug !== null)
      .map(
        ({ teamId, slug }) =>
          ({
            team: { id: teamId, slug },
          }) as AuthenticatedUser["teamSubscriptions"][number],
      ),
  };
}

function defaultSignInUser(): AuthenticatedUser {
  return signInUser({
    personalEnvironmentId: "environment-personal",
    teams: [
      {
        teamId: TEST_TEAM_ID,
        environmentId: teamEnvironment.environmentId,
        slug: "acme",
      },
      {
        teamId: TEST_OTHER_TEAM_ID,
        environmentId: collidingLabelEnvironment.environmentId,
        slug: "other-team",
      },
    ],
  });
}

function hostPidMetadata(overrides: Partial<HostPidMetadata>): HostPidMetadata {
  return {
    pid: 4100,
    hostId: TEST_HOST_ID,
    version: "1.0.0",
    websocketUrl: "ws://127.0.0.1:1/rpc",
    startedAt: "2026-11-10T00:00:00.000Z",
    processStartIdentity: null,
    processStartIdentityRead: "absent",
    layer0: null,
    layer0Slot: null,
    ...overrides,
  };
}

describe("install auth helpers", () => {
  async function withInlineSignIn<T>(
    token: string,
    userId: string,
    run: () => Promise<T>,
  ): Promise<T> {
    const ttyBefore = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
    Object.defineProperty(process.stdout, "isTTY", {
      value: true,
      configurable: true,
    });
    mocks.deviceAuthMock.mockResolvedValue({
      token,
      user: { id: userId, email: "member@example.test", name: "Member" },
    });
    try {
      return await run();
    } finally {
      mocks.deviceAuthMock.mockReset();
      if (ttyBefore === undefined)
        Reflect.deleteProperty(process.stdout, "isTTY");
      else Object.defineProperty(process.stdout, "isTTY", ttyBefore);
    }
  }

  beforeEach(async () => {
    vi.resetAllMocks();
    mocks.forgetCliTeamHostTokenMock.mockResolvedValue(undefined);
    mocks.ownerReadWaits = [];
    mocks.readStopIntentMock.mockResolvedValue(null);
    mocks.legacyHost = null;
    mocks.refreshOutcome = "rotated";
    mocks.refreshedToken = "refreshed-bearer";
    mocks.resolveEndpointMock.mockResolvedValue({
      hostId: TEST_HOST_ID,
      websocketUrl: "ws://127.0.0.1:1/rpc",
    });
    mocks.readHostPidMetadataMock.mockResolvedValue({
      pid: 4100,
      hostId: TEST_HOST_ID,
      version: "1.0.0",
      websocketUrl: "ws://127.0.0.1:1/rpc",
      startedAt: "2026-11-10T00:00:00.000Z",
      processStartIdentity: null,
      processStartIdentityRead: "absent",
      layer0: null,
      layer0Slot: null,
    });
    mocks.replacementMetadata = {
      pid: 4101,
      hostId: TEST_HOST_ID,
      version: "1.0.0",
      websocketUrl: "ws://127.0.0.1:2/rpc",
      startedAt: "2026-11-10T00:00:01.000Z",
      processStartIdentity: null,
      processStartIdentityRead: "absent",
      layer0: null,
      layer0Slot: null,
    };
    mocks.probeHostHealthMock.mockImplementation(
      async (options: HealthProbeOptions) => {
        if (
          options.checkReadiness === null ||
          mocks.replacementMetadata === null
        )
          return { healthy: false, detail: "replacement host not ready" };
        const ready = await options.checkReadiness(
          mocks.replacementMetadata,
          10_000,
        );
        return {
          healthy: ready,
          detail: ready
            ? "replacement host ready"
            : "replacement host not ready",
        };
      },
    );
    caseCredentialsRoot = mkdtempSync(join(credentialsRoot, "case-"));
    mocks.credentialsPath = join(caseCredentialsRoot, "cli", "credentials");
    mocks.enrollmentRecordPath = join(
      caseCredentialsRoot,
      "identity",
      "enrollment.json",
    );
    runningChatFacts = { activeTurns: 0, terminals: 0 };
    mocks.callHostRpcAtResolvedEndpointMock.mockImplementation(
      defaultMoveHostReply,
    );
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(
        async () =>
          new Response(JSON.stringify({ acceptanceId: MOVE_ACCEPTANCE_ID }), {
            status: 201,
            headers: { "content-type": "application/json" },
          }),
      ),
    );
    await prepareTeamGive("stored-bearer");
    mocks.mintTeamInstallTokenMock.mockResolvedValue({
      kind: "ok",
      token: "team-install-secret",
      environmentId: "environment-acme",
      expiresAt: 1_800_000_000,
    });
    mocks.validateIdentityMock.mockResolvedValue({
      kind: "valid",
      user: defaultSignInUser(),
    });
    mocks.createStoreBackedRevalidatorMock.mockImplementation(
      (args: {
        readonly lease: {
          getBearerToken(): string;
          rotate(token: string): void;
        };
      }) => {
        mocks.revalidateCurrentContextMock.mockImplementation(async () => {
          if (mocks.refreshOutcome === "rotated") {
            args.lease.rotate(mocks.refreshedToken);
          }
          return mocks.refreshOutcome;
        });
        return {
          revalidateCurrentContext: mocks.revalidateCurrentContextMock,
          // The file holds no other sign-in than the one the command read.
          adoptStoredSignIn: async () => undefined,
          // The token session's refresh: the scripted outcome, as the rotation's result.
          rotateSignIn: async () => {
            const refused = args.lease.getBearerToken();
            const outcome = await mocks.revalidateCurrentContextMock();
            if (outcome === "rotated")
              return {
                outcome,
                installed: mocks.refreshedToken,
                refused: null,
                accepted: mocks.refreshedToken,
              };
            if (outcome === "rejected")
              return { outcome, installed: null, refused, accepted: null };
            return { outcome, installed: null, refused: null, accepted: null };
          },
        };
      },
    );
    mocks.readHostOwnershipMock.mockResolvedValue(
      hostOwnership({ kind: "user", id: "member-1" }, "personal"),
    );
    mocks.readClaimableHostOwnershipMock.mockResolvedValue({
      kind: "not-found",
    });
    mocks.provisionInstalledHostCredentialMock.mockResolvedValue({
      kind: "active",
      minted: true,
    });
  });

  it.each(["team/acme", "acme", "environment-acme"])(
    "mints by the resolved team's environment id when no enrollment record exists (typed as %s)",
    async (typed) => {
      const result = await beginAttendedTeamInstall(fakeCtx(), typed);

      expect(result).toEqual({
        kind: "enrol",
        session: { preflight: signedIn(), inlineSignIn: null },
        slug: "acme",
        token: "team-install-secret",
        environmentId: "environment-acme",
      });
      expect(mocks.mintTeamInstallTokenMock).toHaveBeenCalledWith(
        "https://authn.test",
        "stored-bearer",
        "environment-acme",
      );
    },
  );

  it("mints with the inline sign-in after the same person's stored token changes", async () => {
    const inlineToken = "inline-token-A";
    const storedToken = "stored-token-B";
    mocks.resolveHostAuthMock.mockResolvedValueOnce(null).mockResolvedValue({
      token: storedToken,
      authnBaseUrl: "https://authn.test",
      userId: "member-1",
    });

    const result = await withInlineSignIn(inlineToken, "member-1", () =>
      beginAttendedTeamInstall(fakeCtx(), "acme"),
    );

    expect(result).toMatchObject({
      kind: "enrol",
      session: {
        inlineSignIn: { token: inlineToken, userId: "member-1" },
      },
    });
    expect(mocks.mintTeamInstallTokenMock.mock.calls).toEqual([
      [expect.any(String), inlineToken, "environment-acme"],
    ]);
  });

  it("does not mint when another person's stored sign-in read the team list after inline sign-in", async () => {
    mocks.resolveHostAuthMock.mockResolvedValueOnce(null).mockResolvedValue({
      token: "other-person-token",
      authnBaseUrl: "https://authn.test",
      userId: "member-2",
    });
    mocks.validateIdentityMock.mockResolvedValue({
      kind: "valid",
      user: signInUser({
        userId: "member-2",
        personalEnvironmentId: "environment-personal",
        teams: [
          {
            teamId: TEST_TEAM_ID,
            environmentId: teamEnvironment.environmentId,
            slug: "acme",
          },
        ],
      }),
    });

    const ended = await withInlineSignIn("inline-token-A", "member-1", () =>
      beginAttendedTeamInstall(fakeCtx(), "acme").then(
        () => null,
        (caught: unknown) => caught,
      ),
    );

    expect(ended).toMatchObject({
      code: CLI_ERROR_CODES.FORBIDDEN,
      message: UNWORDED_MINT_REFUSAL_MESSAGE,
    });
    expect(mocks.mintTeamInstallTokenMock).not.toHaveBeenCalled();
  });

  // Retry with the stored sign-in. Give sign-in advice only if authn
  // refuses that credential too.
  describe("a team mint that authn refuses the sign-in sent", () => {
    const refreshedUser = (): {
      readonly kind: "valid";
      readonly user: AuthenticatedUser;
    } => ({
      kind: "valid",
      user: defaultSignInUser(),
    });

    /** The store holds `token` once the judge has refused the refreshed sign-in. */
    const storedAfterJudge = (token: string): void => {
      mocks.resolveHostAuthMock.mockImplementation(async () => ({
        token:
          mocks.validateIdentityMock.mock.calls.length >= 3
            ? token
            : "stored-bearer",
        authnBaseUrl: "https://authn.test",
        userId: "member-1",
      }));
    };

    it("(a) is asked once more with the refreshed sign-in, and enrols without sign-in advice", async () => {
      // The environments read takes the stored sign-in; the next read finds it
      // past its end; the refreshed one is taken.
      mocks.validateIdentityMock
        .mockResolvedValueOnce(refreshedUser())
        .mockResolvedValueOnce({ kind: "rejected" })
        .mockResolvedValue(refreshedUser());
      mocks.mintTeamInstallTokenMock.mockImplementation(
        async (_base: string, token: string) =>
          token === "refreshed-bearer"
            ? {
                kind: "ok",
                token: "team-install-secret",
                environmentId: "environment-acme",
                expiresAt: 1_800_000_000,
              }
            : { kind: "unauthorized" },
      );

      const result = await beginAttendedTeamInstall(fakeCtx(), "acme");

      expect(result).toMatchObject({ kind: "enrol", slug: "acme" });
      expect(
        mocks.mintTeamInstallTokenMock.mock.calls.map((call) => call[1]),
      ).toEqual(["stored-bearer", "refreshed-bearer"]);
    });

    it("(c) ends with the sign-in advice when authn refuses the stored sign-in after the refresh too", async () => {
      mocks.validateIdentityMock
        .mockResolvedValueOnce(refreshedUser())
        .mockResolvedValue({ kind: "rejected" });
      mocks.mintTeamInstallTokenMock.mockResolvedValue({
        kind: "unauthorized",
      });
      // The store holds, at the ending, the very sign-in authn refused.
      storedAfterJudge("refreshed-bearer");

      await expect(beginAttendedTeamInstall(fakeCtx(), "acme")).rejects.toThrow(
        /traycer login/,
      );
    });

    it("authn accepts the stored sign-in and the retry's mint answers 401 again: no sign-in advice", async () => {
      // The environments read, then the judge: authn takes the stored sign-in.
      mocks.validateIdentityMock.mockResolvedValue(refreshedUser());
      mocks.mintTeamInstallTokenMock.mockResolvedValue({
        kind: "unauthorized",
      });

      const ended = await beginAttendedTeamInstall(fakeCtx(), "acme").then(
        () => null,
        (caught: unknown) => caught,
      );

      expect(ended).toMatchObject({ code: CLI_ERROR_CODES.FORBIDDEN });
      expect(String((ended as Error).message)).not.toContain("traycer login");
      expect(mocks.mintTeamInstallTokenMock).toHaveBeenCalledTimes(2);
    });

    it("a different sign-in saved between the retry and its answer: no sign-in advice", async () => {
      // authn refuses the stored sign-in after the refresh, but by the time
      // the advice would print, the store holds another one.
      mocks.validateIdentityMock
        .mockResolvedValueOnce(refreshedUser())
        .mockResolvedValue({ kind: "rejected" });
      mocks.mintTeamInstallTokenMock.mockResolvedValue({
        kind: "unauthorized",
      });
      storedAfterJudge("saved-by-another-process");

      const ended = await beginAttendedTeamInstall(fakeCtx(), "acme").then(
        () => null,
        (caught: unknown) => caught,
      );

      expect(ended).not.toBeNull();
      expect(String((ended as Error).message)).not.toContain("traycer login");
    });

    it("a sign-in this command made inline is asked as it is, never refreshed: a 401 ends with the stored-credential line, as at 45829027", async () => {
      const inlineToken = "inline-sign-in";
      const ttyBefore = Object.getOwnPropertyDescriptor(
        process.stdout,
        "isTTY",
      );
      Object.defineProperty(process.stdout, "isTTY", {
        value: true,
        configurable: true,
      });
      try {
        mocks.deviceAuthMock.mockResolvedValue({
          token: inlineToken,
          user: { id: "member-1", email: "a@b.c", name: "A" },
        });
        // The preflight finds nothing stored; once the device flow ran, the
        // store holds the inline sign-in.
        let reads = 0;
        mocks.resolveHostAuthMock.mockImplementation(async () => {
          reads += 1;
          return reads === 1
            ? null
            : {
                token: inlineToken,
                authnBaseUrl: "https://authn.test",
                userId: "member-1",
              };
        });
        mocks.validateIdentityMock.mockResolvedValue(refreshedUser());
        mocks.mintTeamInstallTokenMock.mockResolvedValue({
          kind: "unauthorized",
        });

        const ended = await beginAttendedTeamInstall(fakeCtx(), "acme").then(
          () => null,
          (caught: unknown) => caught,
        );

        expect(ended).toMatchObject({ code: CLI_ERROR_CODES.AUTH_REJECTED });
        expect(String((ended as Error).message)).toContain(
          "The stored credential was rejected",
        );
        expect(
          mocks.mintTeamInstallTokenMock.mock.calls.map((call) => call[1]),
        ).toEqual([inlineToken]);
        expect(mocks.revalidateCurrentContextMock).not.toHaveBeenCalled();
      } finally {
        mocks.deviceAuthMock.mockReset();
        if (ttyBefore === undefined)
          Reflect.deleteProperty(process.stdout, "isTTY");
        else Object.defineProperty(process.stdout, "isTTY", ttyBefore);
      }
    });

    it("keeps its refused line for a 403 (guard)", async () => {
      mocks.mintTeamInstallTokenMock.mockResolvedValue({
        kind: "refused",
        status: 403,
        code: "not_a_member",
      });

      await expect(
        beginAttendedTeamInstall(fakeCtx(), "acme"),
      ).rejects.toMatchObject({ code: CLI_ERROR_CODES.FORBIDDEN });
      expect(mocks.mintTeamInstallTokenMock).toHaveBeenCalledTimes(1);
    });
  });

  // Only the issuer can advise signing in again.
  describe("only the person whose sign-in listed the team acts", () => {
    const OTHER_PERSON = {
      token: "other-person-bearer",
      authnBaseUrl: "https://authn.test",
      userId: "member-2",
    };
    const identityAsksWith = (): string[] =>
      mocks.validateIdentityMock.mock.calls.map((call) => String(call[1]));
    const validUser = (): {
      readonly kind: "valid";
      readonly user: AuthenticatedUser;
    } => ({ kind: "valid", user: defaultSignInUser() });
    /** The store holds A until authn has been asked about a sign-in; then another person's B. */
    const otherPersonSavedAfterTheIdentityAsk = (): void => {
      mocks.resolveHostAuthMock.mockImplementation(async () =>
        mocks.validateIdentityMock.mock.calls.length >= 1
          ? OTHER_PERSON
          : storedAuth(),
      );
    };
    const endedWith = (run: Promise<unknown>): Promise<unknown> =>
      run.then(
        () => null,
        (caught: unknown) => caught,
      );
    // The team transfer's own line.
    const OWNERSHIP_LINE = {
      code: CLI_ERROR_CODES.CLOUD_UNREACHABLE,
      message: HOST_OWNERSHIP_UNCONFIRMED_MESSAGE,
    };
    // Every non-advice ending of the install is the unworded refusal.
    const UNWORDED_REFUSAL = {
      code: CLI_ERROR_CODES.FORBIDDEN,
      message: UNWORDED_MINT_REFUSAL_MESSAGE,
    };

    it("authn takes A, then another person's B is saved before the mint: B is never sent, nothing is minted, and the install ends with the unworded refusal, an empty message", async () => {
      mocks.validateIdentityMock.mockResolvedValue(validUser());
      otherPersonSavedAfterTheIdentityAsk();

      const ended = await endedWith(
        beginAttendedTeamInstall(fakeCtx(), "acme"),
      );

      expect(ended).toMatchObject(UNWORDED_REFUSAL);
      expect(mocks.mintTeamInstallTokenMock).not.toHaveBeenCalled();
      expect(identityAsksWith()).not.toContain(OTHER_PERSON.token);
      expect(bearersSent()).toEqual([]);
    });

    it("authn takes A, then another person's B is saved on a computer with an enrollment record: B's sign-in is never sent, the directory is not read, and the give goes on", async () => {
      writeEnrollmentRecord(JSON.stringify({ hostId: TEST_HOST_ID }));
      mocks.validateIdentityMock.mockResolvedValue(validUser());
      otherPersonSavedAfterTheIdentityAsk();

      await expect(
        beginAttendedTeamInstall(fakeCtx(), "acme"),
      ).resolves.toEqual({
        kind: "give",
        session: { preflight: signedIn(), inlineSignIn: null },
      });

      expect(bearersSent()).toEqual([]);
      expect(mocks.readHostOwnershipMock).not.toHaveBeenCalled();
    });

    it("A is refused and another person's B is saved before the final read: no sign-in advice, B is never sent, nothing is minted", async () => {
      mocks.validateIdentityMock.mockResolvedValue({ kind: "rejected" });
      otherPersonSavedAfterTheIdentityAsk();

      const ended = await endedWith(
        beginAttendedTeamInstall(fakeCtx(), "acme"),
      );

      expect(ended).toMatchObject(UNWORDED_REFUSAL);
      expect(String((ended as Error).message)).not.toContain("traycer login");
      expect(mocks.mintTeamInstallTokenMock).not.toHaveBeenCalled();
      expect(identityAsksWith()).not.toContain(OTHER_PERSON.token);
    });

    it("A rotates to B (the same person), B is refused, and a save restores A before the final read: no advice for A; A is judged once more and, still undecided, the install ends with the ownership line", async () => {
      mocks.validateIdentityMock.mockResolvedValue({ kind: "rejected" });
      // The store holds A at every read: never the refused refresh's sign-in.
      mocks.resolveHostAuthMock.mockImplementation(async () => storedAuth());

      const ended = await endedWith(
        beginAttendedTeamInstall(fakeCtx(), "acme"),
      );

      expect(ended).toMatchObject(UNWORDED_REFUSAL);
      expect(String((ended as Error).message)).not.toContain("traycer login");
      expect(
        identityAsksWith().filter((token) => token === "stored-bearer"),
      ).toHaveLength(2);
      expect(mocks.mintTeamInstallTokenMock).not.toHaveBeenCalled();
    });

    it("an inline sign-in refused with a 401 while a sibling's sign-in of the same person is stored: the refused-mint ending, never sign-in advice, never a refresh", async () => {
      const inlineToken = "inline-sign-in";
      const ttyBefore = Object.getOwnPropertyDescriptor(
        process.stdout,
        "isTTY",
      );
      Object.defineProperty(process.stdout, "isTTY", {
        value: true,
        configurable: true,
      });
      try {
        mocks.deviceAuthMock.mockResolvedValue({
          token: inlineToken,
          user: { id: "member-1", email: "a@b.c", name: "A" },
        });
        let reads = 0;
        mocks.resolveHostAuthMock.mockImplementation(async () => {
          reads += 1;
          return reads === 1
            ? null
            : {
                token: "sibling-sign-in",
                authnBaseUrl: "https://authn.test",
                userId: "member-1",
              };
        });
        mocks.validateIdentityMock.mockResolvedValue(validUser());
        mocks.mintTeamInstallTokenMock.mockResolvedValue({
          kind: "unauthorized",
        });

        const ended = await endedWith(
          beginAttendedTeamInstall(fakeCtx(), "acme"),
        );

        expect(ended).toMatchObject({ code: CLI_ERROR_CODES.FORBIDDEN });
        expect(String((ended as Error).message)).not.toContain("traycer login");
        expect(
          mocks.mintTeamInstallTokenMock.mock.calls.map((call) => call[1]),
        ).toEqual([inlineToken]);
        expect(mocks.revalidateCurrentContextMock).not.toHaveBeenCalled();
      } finally {
        mocks.deviceAuthMock.mockReset();
        if (ttyBefore === undefined)
          Reflect.deleteProperty(process.stdout, "isTTY");
        else Object.defineProperty(process.stdout, "isTTY", ttyBefore);
      }
    });

    it("the team transfer's directory read is fenced the same way: another person's B saved after the team was listed is never sent", async () => {
      mocks.validateIdentityMock.mockResolvedValue(validUser());
      otherPersonSavedAfterTheIdentityAsk();

      const ended = await endedWith(
        completeTeamInstall(
          "acme",
          { preflight: signedIn(), inlineSignIn: null },
          vi.fn(),
        ),
      );

      expect(ended).toMatchObject(OWNERSHIP_LINE);
      expect(mocks.readHostOwnershipMock).not.toHaveBeenCalled();
      expect(identityAsksWith()).not.toContain(OTHER_PERSON.token);
    });
  });

  it("takes the give path without minting when the enrollment record is present", async () => {
    mkdirSync(join(caseCredentialsRoot, "identity"), { recursive: true });
    writeFileSync(mocks.enrollmentRecordPath, "registered");

    await expect(beginAttendedTeamInstall(fakeCtx(), "acme")).resolves.toEqual({
      kind: "give",
      session: { preflight: signedIn(), inlineSignIn: null },
    });
    expect(mocks.mintTeamInstallTokenMock).not.toHaveBeenCalled();
  });

  it("takes the give path without minting when the enrollment record cannot be read", async () => {
    writeFileSync(join(caseCredentialsRoot, "identity"), "blocks-directory");

    await expect(beginAttendedTeamInstall(fakeCtx(), "acme")).resolves.toEqual({
      kind: "give",
      session: { preflight: signedIn(), inlineSignIn: null },
    });
    expect(mocks.mintTeamInstallTokenMock).not.toHaveBeenCalled();
  });

  describe("a Viewer of the team adds no computer to it", () => {
    const NO_WRITE = {
      code: CLI_ERROR_CODES.ENVIRONMENT_SEAT_WITHOUT_WRITE,
      message: VIEWER_SENTENCE,
      exitCode: 1,
    };
    const SESSION: TeamInstallAuthSession = {
      preflight: signedIn(),
      inlineSignIn: null,
    };

    /** The directory shows the person's own computer, then the team's once it is given. */
    function directoryShowsTheGive(): void {
      mocks.readHostOwnershipMock
        .mockResolvedValueOnce(hostOwnership(PERSONAL_OWNER, "personal"))
        .mockResolvedValue(hostOwnershipAt(TEAM_OWNER, "personal", 2));
    }

    describe("host use, on the person's own computer", () => {
      it.each([null, "viewer"])(
        "ends with the sentence and sends nothing to the computer when the account service sends %s",
        async (role) => {
          const ctx = fakeCtx();
          stubSeatRead(() => seatAnswer(role));

          await expect(buildHostUseCommand("acme")(ctx)).rejects.toMatchObject(
            NO_WRITE,
          );

          expect(
            mocks.callHostRpcAtResolvedEndpointMock,
          ).not.toHaveBeenCalled();
          expect(ctx.progress).not.toHaveBeenCalled();
          expect(
            vi
              .mocked(fetch)
              .mock.calls.map(([url, init]) => [
                String(url),
                new Headers(init?.headers).get("authorization"),
              ]),
          ).toEqual([[MEMBERS_URL, "Bearer stored-bearer"]]);
        },
      );

      it.each(["admin", "editor"])(
        "gives the computer to the team for %s, reading the role before the plan is sent",
        async (role) => {
          stubSeatRead(() => seatAnswer(role));
          directoryShowsTheGive();

          await expect(hostUseEnding()).resolves.toEqual(SERVING_ENDING);

          expect(hostCalls("environment.move.stage")).toHaveLength(1);
          expect(vi.mocked(fetch).mock.invocationCallOrder[0]).toBeLessThan(
            mocks.callHostRpcAtResolvedEndpointMock.mock
              .invocationCallOrder[0] ?? -Infinity,
          );
        },
      );

      it("gives the computer as before when the role read cannot be reached", async () => {
        stubSeatRead(() => Promise.reject(new TypeError("network down")));
        directoryShowsTheGive();

        await expect(hostUseEnding()).resolves.toEqual(SERVING_ENDING);

        expect(hostCalls("environment.move.stage")).toHaveLength(1);
      });

      it("leaves the give to the account service when the role read says admin and the acceptance is then refused", async () => {
        stubFetchByUrl(
          () => seatAnswer("admin"),
          () => jsonAnswer(404, { code: "environment_not_found" }),
        );

        await expect(hostUseEnding()).resolves.toEqual(TRANSFER_ENDING);

        expect(membersReads()).toHaveLength(1);
        expect(hostCalls("environment.move.stage")).toHaveLength(1);
        expect(hostCalls("environment.move.start")).toEqual([]);
      });

      it.each([
        {
          where: "the computer is already this team's",
          arrange: () =>
            mocks.readHostOwnershipMock.mockResolvedValue(
              hostOwnershipAt(TEAM_OWNER, "personal", 2),
            ),
          ending: SERVING_ENDING,
        },
        {
          where: "the computer is another team's",
          arrange: () =>
            mocks.readHostOwnershipMock.mockResolvedValue(OTHER_TEAMS_ROW),
          ending: {
            human:
              "Claim this computer from its current team before adding it to another.",
            exitCode: 1,
          },
        },
        {
          where: "the computer is a sandbox",
          arrange: () =>
            mocks.readHostOwnershipMock.mockResolvedValue(
              hostOwnership(PERSONAL_OWNER, "sandbox"),
            ),
          ending: {
            human:
              "Run this command on the computer you want to add, rather than a sandbox.",
            exitCode: 1,
          },
        },
        {
          where: "the computer is not registered to the person",
          arrange: () =>
            mocks.readHostOwnershipMock.mockResolvedValue({
              kind: "not-found",
            }),
          ending: {
            human:
              "This computer is not registered to you. Run `traycer login` as its owner.",
            exitCode: 1,
          },
        },
        {
          where: "the person belongs to no team by that slug",
          arrange: () =>
            mocks.validateIdentityMock.mockResolvedValue({
              kind: "valid",
              user: signInUser({ personalEnvironmentId: null, teams: [] }),
            }),
          ending: {
            human:
              "Enter the slug of a team you belong to, as shown in its dashboard address.",
            exitCode: 1,
          },
        },
      ])(
        "keeps today's ending without reading the role when $where",
        async ({ arrange, ending }) => {
          stubSeatRead(() => seatAnswer("viewer"));
          arrange();

          await expect(hostUseEnding()).resolves.toEqual(ending);

          expect(membersReads()).toEqual([]);
        },
      );

      it("ends a give an install or ensure takes after its install work with the sentence, and sends nothing to the computer", async () => {
        stubSeatRead(() => seatAnswer("viewer"));

        await expect(
          completeTeamInstall("acme", SESSION, vi.fn()),
        ).rejects.toMatchObject(NO_WRITE);

        expect(mocks.callHostRpcAtResolvedEndpointMock).not.toHaveBeenCalled();
      });
    });

    describe("an install on a computer with no enrollment record", () => {
      it.each([null, "viewer"])(
        "ends with the sentence and mints nothing when the account service sends %s",
        async (role) => {
          stubSeatRead(() => seatAnswer(role));

          await expect(
            beginAttendedTeamInstall(fakeCtx(), "acme"),
          ).rejects.toMatchObject(NO_WRITE);

          expect(mocks.mintTeamInstallTokenMock).not.toHaveBeenCalled();
        },
      );

      it.each(["admin", "editor"])(
        "enrols for %s, reading the role before the mint",
        async (role) => {
          stubSeatRead(() => seatAnswer(role));

          await expect(
            beginAttendedTeamInstall(fakeCtx(), "acme"),
          ).resolves.toEqual({
            kind: "enrol",
            session: SESSION,
            slug: "acme",
            token: "team-install-secret",
            environmentId: "environment-acme",
          });

          expect(mocks.mintTeamInstallTokenMock).toHaveBeenCalledTimes(1);
          expect(vi.mocked(fetch).mock.invocationCallOrder[0]).toBeLessThan(
            mocks.mintTeamInstallTokenMock.mock.invocationCallOrder[0] ??
              -Infinity,
          );
        },
      );

      it("mints as before when the role read cannot be reached", async () => {
        stubSeatRead(() => Promise.reject(new TypeError("network down")));

        await expect(
          beginAttendedTeamInstall(fakeCtx(), "acme"),
        ).resolves.toMatchObject({ kind: "enrol" });

        expect(mocks.mintTeamInstallTokenMock).toHaveBeenCalledTimes(1);
      });

      it("ends with the unworded refusal when the role read says admin and the mint is then refused", async () => {
        stubSeatRead(() => seatAnswer("admin"));
        mocks.mintTeamInstallTokenMock.mockResolvedValue({
          kind: "refused",
          status: 404,
          code: "environment_not_found",
        });

        await expect(
          beginAttendedTeamInstall(fakeCtx(), "acme"),
        ).rejects.toMatchObject({
          code: CLI_ERROR_CODES.FORBIDDEN,
          message: UNWORDED_MINT_REFUSAL_MESSAGE,
        });
      });

      it("reads the role with the sign-in this command made, and still says the sign-in stays", async () => {
        const inlineToken = "inline-token-A";
        await writeStoredCredentials(inlineToken);
        mocks.resolveHostAuthMock
          .mockResolvedValueOnce(null)
          .mockResolvedValue({
            token: inlineToken,
            authnBaseUrl: "https://authn.test",
            userId: "member-1",
          });
        stubSeatRead(() => seatAnswer("viewer"));
        const ctx = fakeCtx();

        await withInlineSignIn(inlineToken, "member-1", () =>
          expect(beginAttendedTeamInstall(ctx, "acme")).rejects.toMatchObject(
            NO_WRITE,
          ),
        );

        expect(
          membersReads().map(([, init]) =>
            new Headers(init?.headers).get("authorization"),
          ),
        ).toEqual([`Bearer ${inlineToken}`]);
        expect(mocks.mintTeamInstallTokenMock).not.toHaveBeenCalled();
        expect(ctx.output.humanRequired).toHaveBeenLastCalledWith(
          "Your sign-in stays on this computer. Run `traycer logout` to remove it.",
        );
      });
    });

    describe("an install on a computer with an enrollment record", () => {
      const GIVE = { kind: "give", session: SESSION };

      it("ends with the sentence when the directory names the computer as the person's own", async () => {
        writeEnrollmentRecord(JSON.stringify({ hostId: TEST_HOST_ID }));
        stubSeatRead(() => seatAnswer("viewer"));

        await expect(
          beginAttendedTeamInstall(fakeCtx(), "acme"),
        ).rejects.toMatchObject(NO_WRITE);

        expect(mocks.readHostOwnershipMock).toHaveBeenCalledExactlyOnceWith(
          "https://authn.test",
          "stored-bearer",
          TEST_HOST_ID,
        );
        expect(mocks.callHostRpcAtResolvedEndpointMock).not.toHaveBeenCalled();
      });

      it.each([
        {
          answer: "names the computer as this team's",
          read: hostOwnershipAt(TEAM_OWNER, "personal", 2),
        },
        {
          answer: "names the computer as another team's",
          read: OTHER_TEAMS_ROW,
        },
        {
          answer: "names the computer as a sandbox",
          read: hostOwnership(PERSONAL_OWNER, "sandbox"),
        },
        { answer: "does not list the computer", read: { kind: "not-found" } },
        { answer: "cannot be reached", read: DIRECTORY_UNREACHABLE },
      ])(
        "keeps the give for a Viewer when the directory $answer",
        async ({ read }) => {
          writeEnrollmentRecord(JSON.stringify({ hostId: TEST_HOST_ID }));
          stubSeatRead(() => seatAnswer("viewer"));
          mocks.readHostOwnershipMock.mockResolvedValue(read);

          await expect(
            beginAttendedTeamInstall(fakeCtx(), "acme"),
          ).resolves.toEqual(GIVE);
        },
      );

      it("keeps the give for a Viewer when the enrollment record cannot be parsed, and reads no directory", async () => {
        writeEnrollmentRecord("registered");
        stubSeatRead(() => seatAnswer("viewer"));

        await expect(
          beginAttendedTeamInstall(fakeCtx(), "acme"),
        ).resolves.toEqual(GIVE);

        expect(mocks.readHostOwnershipMock).not.toHaveBeenCalled();
      });

      it.each([
        { answer: "names an Admin", members: () => seatAnswer("admin") },
        {
          answer: "cannot be reached",
          members: () => Promise.reject(new TypeError("network down")),
        },
      ])(
        "keeps the give on a readable enrollment record, and reads no directory, when the role read $answer",
        async ({ members }) => {
          writeEnrollmentRecord(JSON.stringify({ hostId: TEST_HOST_ID }));
          stubSeatRead(members);

          await expect(
            beginAttendedTeamInstall(fakeCtx(), "acme"),
          ).resolves.toEqual(GIVE);

          expect(mocks.readHostOwnershipMock).not.toHaveBeenCalled();
        },
      );
    });
  });

  it("prints the disclosure once, after the plan and before the give stages, then one restart line", async () => {
    const order: string[] = [];
    const progress = vi.fn(
      (info: { readonly stage: string; readonly message: string | null }) => {
        order.push(`progress:${info.message ?? ""}`);
        expect(info.stage).toBe("host-team");
      },
    );
    mocks.callHostRpcAtResolvedEndpointMock.mockImplementation(
      (method: string, params: unknown) => {
        order.push(method);
        return defaultMoveHostReply(method, params);
      },
    );
    mocks.readHostOwnershipMock
      .mockResolvedValueOnce(
        hostOwnership({ kind: "user", id: "member-1" }, "personal"),
      )
      .mockResolvedValueOnce(
        hostOwnership(
          { kind: "team", id: TEST_TEAM_ID, name: "Acme" },
          "personal",
        ),
      )
      .mockResolvedValueOnce(
        hostOwnership(
          { kind: "team", id: TEST_TEAM_ID, name: "Acme" },
          "personal",
        ),
      );

    await expect(
      completeTeamInstall(
        "acme",
        { preflight: signedIn(), inlineSignIn: null },
        progress,
      ),
    ).resolves.toEqual(servedBinding);

    expect(order).toEqual([
      "environment.move.plan",
      "environment.previewLocalFacts",
      ...TEAM_TRANSFER_DISCLOSURE.map((line) => `progress:${line}`),
      `progress:${RESTARTING_LINE}`,
      "environment.move.stage",
      "environment.move.start",
      "environment.status",
      "environment.host.read",
    ]);
    expect(
      vi
        .mocked(fetch)
        .mock.calls.map(([url, init]) => [String(url), init?.method]),
    ).toEqual([
      [MEMBERS_URL, undefined],
      [
        `https://authn.test/api/v3/hosts/${TEST_HOST_ID}/move-acceptances`,
        "POST",
      ],
    ]);
    expect(mocks.probeHostHealthMock).toHaveBeenCalledTimes(1);
    expect(mocks.readClaimableHostOwnershipMock).not.toHaveBeenCalled();
  });

  it.each([
    {
      label: "chats running",
      facts: { activeTurns: 3, terminals: 1 },
      lines: ["3 agents are running and will stop."],
    },
    {
      label: "a count the computer cannot read",
      facts: { activeTurns: null, terminals: null },
      lines: ["Running agents will stop."],
    },
    {
      label: "nothing running",
      facts: { activeTurns: 0, terminals: 0 },
      lines: [],
    },
  ])(
    "with $label, says after the disclosure which chats will stop",
    async ({ facts, lines }) => {
      runningChatFacts = facts;
      const progress = vi.fn<CommandContext["progress"]>();
      mocks.readHostOwnershipMock
        .mockResolvedValueOnce(
          hostOwnership({ kind: "user", id: "member-1" }, "personal"),
        )
        .mockResolvedValueOnce(
          hostOwnership(
            { kind: "team", id: TEST_TEAM_ID, name: "Acme" },
            "personal",
          ),
        );

      await expect(
        completeTeamInstall(
          "acme",
          { preflight: signedIn(), inlineSignIn: null },
          progress,
        ),
      ).resolves.toEqual(servedBinding);

      expect(progress.mock.calls.map(([info]) => info.message)).toEqual([
        ...TEAM_TRANSFER_DISCLOSURE,
        ...lines,
        RESTARTING_LINE,
      ]);
      expect(
        hostCalls("environment.previewLocalFacts").map(([, params]) => params),
      ).toEqual([
        { environmentId: "environment-acme", subject: { kind: "computer" } },
      ]);
    },
  );

  it("the CLI does not send a team target to a host that cannot transfer", async () => {
    const legacyHost = new LegacyTeamHost();
    mocks.legacyHost = legacyHost;
    const ctx = fakeCtx();

    await expect(buildHostUseCommand("acme")(ctx)).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_INCOMPATIBLE,
      message: expect.stringContaining("traycer host update"),
    });
    expect(ctx.progress).not.toHaveBeenCalled();
    expect(legacyHost.requests).toEqual([]);
    expect(mocks.callHostRpcAtResolvedEndpointMock).not.toHaveBeenCalled();
    expect(mocks.readHostOwnershipMock).toHaveBeenCalledTimes(1);
  });

  it("offers Production from a later sign-in page without replacing the original team Default", async () => {
    const owner = { kind: "team", teamId: TEST_TEAM_ID };
    const original = { ...directory.authorized[0], owner };
    const production = {
      ...original,
      environmentId: "env_00000000000000000000000002",
      name: "Production",
      isDefault: false,
      role: "editor",
      orderKey: "b",
      capabilities: ["read", "moveComputerIn"],
    };
    const user = signInUser({
      personalEnvironmentId: null,
      teams: [
        {
          teamId: TEST_TEAM_ID,
          environmentId: original.environmentId,
          slug: "acme",
        },
      ],
    });
    const owners = [{ ...directory.owners[0], owner }];
    mocks.validateIdentityMock.mockResolvedValue({
      kind: "valid",
      scopedMethods: new Map([
        ["scoped.directory.list", { major: 1, minor: 0 }],
      ]),
      user: {
        ...user,
        environments: {
          ...user.environments,
          directory: { owners, authorized: [original], nextCursor: "more" },
        },
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () =>
        Response.json({
          owners,
          authorized: [production],
          nextCursor: null,
        }),
      ),
    );
    const selection = await readSignInEnvironments(() => {
      throw new Error("no sign in");
    });
    expect(
      selection.environments.map((item) => [item.environmentId, item.label]),
    ).toEqual([
      [original.environmentId, "acme"],
      [production.environmentId, "acme / Production"],
    ]);
  });

  it("host use selects the original team Default without paging through a failed restart", async () => {
    const actual = await vi.importActual<
      typeof import("../../../../shared/auth/auth-validation")
    >("../../../../shared/auth/auth-validation");
    mocks.validateIdentityMock.mockImplementation(
      actual.validateAuthTokenIdentityAccessOnly,
    );
    const base = authenticatedUser31Schema.parse(JSON.parse(user31Bytes));
    const owner = { kind: "team", teamId: TEST_TEAM_ID };
    const { userId } = storedAuth();
    const identity = authenticatedUser31Schema.parse({
      ...base,
      actingAs: null,
      user: { ...base.user, id: userId },
      teamSubscriptions: [
        {
          ...base.userSubscription,
          teamID: TEST_TEAM_ID,
          userID: userId,
          hasActiveBundle: false,
          totalPlanCredits: 0,
          bundleSummary: {
            bundleTotal: 0,
            bundleConsumed: 0,
            bundleRemaining: 0,
          },
          team: {
            id: TEST_TEAM_ID,
            slug: "acme",
            privacyMode: false,
            avatarUrl: null,
            createdAt: base.user.createdAt,
            updatedAt: base.user.updatedAt,
          },
        },
      ],
      environments: {
        personal: null,
        teams: [
          {
            teamId: TEST_TEAM_ID,
            environmentId: teamEnvironment.environmentId,
          },
        ],
        directory: {
          owners: [{ ...directory.owners[0], owner }],
          authorized: [
            {
              ...directory.authorized[0],
              owner,
              isDefault: false,
              name: "Sibling",
            },
          ],
          nextCursor: "stale",
        },
      },
    });
    const reads: string[] = [];
    stubSeatRead(() => seatAnswer("admin"));
    const other = fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input, init) => {
        const path = new URL(String(input)).pathname;
        if (path === "/api/v3/user/negotiated") {
          reads.push(path);
          if (reads.length > 1) return new Response(null, { status: 503 });
          return Response.json(identity, {
            headers: {
              "x-traycer-user-record-version": "3.1",
              "x-traycer-scoped-methods": "scoped.directory.list@1.0",
            },
          });
        }
        if (path === "/api/v3/environments/directory") {
          reads.push(path);
          return new Response(null, { status: 409 });
        }
        return other(input, init);
      }),
    );
    mocks.readHostOwnershipMock
      .mockResolvedValueOnce(hostOwnership(PERSONAL_OWNER, "personal"))
      .mockResolvedValueOnce(hostOwnershipAt(TEAM_OWNER, "personal", 2));
    await expect(buildHostUseCommand("acme")(fakeCtx())).resolves.toMatchObject(
      { data: { binding: servedBinding } },
    );
    expect(reads).toEqual(["/api/v3/user/negotiated"]);
    expect(
      hostCalls("environment.previewLocalFacts").map(([, params]) => params),
    ).toEqual([
      {
        environmentId: teamEnvironment.environmentId,
        subject: { kind: "computer" },
      },
    ]);
  });

  it("reports the team transfer through host use progress", async () => {
    const progress = vi.fn<CommandContext["progress"]>();
    const ctx: CommandContext = { ...fakeCtx(), progress };
    mocks.readHostOwnershipMock
      .mockResolvedValueOnce(
        hostOwnership({ kind: "user", id: "member-1" }, "personal"),
      )
      .mockResolvedValueOnce(
        hostOwnership(
          { kind: "team", id: TEST_TEAM_ID, name: "Acme" },
          "personal",
        ),
      );

    await expect(buildHostUseCommand("acme")(ctx)).resolves.toMatchObject({
      data: { binding: servedBinding },
      human: "This computer belongs to acme.",
    });

    expect(progress).toHaveBeenCalledWith({
      stage: "host-team",
      message: "Restarting Traycer on this computer to run as acme…",
      percent: null,
      bytes: null,
      totalBytes: null,
      workUnits: null,
    });
    expect(progress).toHaveBeenCalledTimes(TEAM_TRANSFER_DISCLOSURE.length + 1);
    const disclosureMessages = progress.mock.calls
      .map(([info]) => info.message)
      .filter((message) =>
        TEAM_TRANSFER_DISCLOSURE.some((disclosure) => disclosure === message),
      );
    expect(disclosureMessages).toEqual([...TEAM_TRANSFER_DISCLOSURE]);
  });

  it("ends a first give the row names as the team's, still recovering, when the computer is not back within the wait", async () => {
    mocks.readHostOwnershipMock
      .mockResolvedValueOnce(hostOwnership(PERSONAL_OWNER, "personal"))
      .mockResolvedValueOnce(hostOwnershipAt(TEAM_OWNER, "personal", 2));
    mocks.probeHostHealthMock.mockResolvedValueOnce({
      healthy: false,
      detail: "replacement host remains held",
    });

    await expect(buildHostUseCommand("acme")(fakeCtx())).resolves.toEqual({
      data: { binding: null, recoveryPending: true },
      ...PENDING_ENDING,
    });

    expect(hostCalls("environment.move.start")).toHaveLength(1);
    expect(mocks.readHostOwnershipMock).toHaveBeenCalledTimes(2);
  });

  it("plans the transfer to the team the sign-in lists under the typed slug", async () => {
    const token = "pre-existing-token";
    await prepareTeamGive(token);
    mocks.readHostOwnershipMock
      .mockResolvedValueOnce(
        hostOwnership({ kind: "user", id: "member-1" }, "personal"),
      )
      .mockResolvedValueOnce(
        hostOwnership(
          { kind: "team", id: TEST_TEAM_ID, name: "Acme" },
          "personal",
        ),
      );

    await expect(
      completeTeamInstall(
        "acme",
        { preflight: signedIn(), inlineSignIn: null },
        vi.fn(),
      ),
    ).resolves.toEqual(servedBinding);

    expect(mocks.validateIdentityMock).toHaveBeenCalledTimes(1);
    expect(mocks.callHostRpcMock).not.toHaveBeenCalled();
    expect(hostCalls("environment.move.plan")).toHaveLength(1);
    expect(hostCalls("environment.move.plan")[0][1]).toEqual(PLANNED_TEAM);
    expect((await readCredentialsFile(mocks.credentialsPath))?.token).toBe(
      token,
    );
  });

  it("plans the transfer to the team a typed environment id names", async () => {
    await prepareTeamGive("pre-existing-token");
    mocks.readHostOwnershipMock
      .mockResolvedValueOnce(
        hostOwnership({ kind: "user", id: "member-1" }, "personal"),
      )
      .mockResolvedValueOnce(
        hostOwnership(
          { kind: "team", id: TEST_TEAM_ID, name: "Acme" },
          "personal",
        ),
      );

    await expect(
      completeTeamInstall(
        teamEnvironment.environmentId,
        { preflight: signedIn(), inlineSignIn: null },
        vi.fn(),
      ),
    ).resolves.toEqual(servedBinding);

    expect(mocks.validateIdentityMock).toHaveBeenCalledTimes(1);
    expect(hostCalls("environment.move.plan")[0][1]).toEqual(PLANNED_TEAM);
  });

  it("prefers an exact environment id over another team's colliding slug", async () => {
    await prepareTeamGive("pre-existing-token");
    const user = signInUser({
      personalEnvironmentId: null,
      teams: [
        {
          teamId: TEST_EXACT_TEAM_ID,
          environmentId: "shared-selector",
          slug: "exact-id-team",
        },
        {
          teamId: TEST_SLUG_TEAM_ID,
          environmentId: "environment-slug-match",
          slug: "shared-selector",
        },
      ],
    });
    mocks.validateIdentityMock.mockResolvedValue({ kind: "valid", user });
    mocks.callHostRpcAtResolvedEndpointMock.mockImplementation(
      (method: string, params: unknown) =>
        method === "environment.host.read"
          ? Promise.resolve({
              ...teamBinding,
              environment: {
                ...teamEnvironment,
                environmentId: "shared-selector",
                ownerId: TEST_EXACT_TEAM_ID,
                label: "exact-id-team",
              },
            })
          : defaultMoveHostReply(method, params),
    );
    mocks.readHostOwnershipMock
      .mockResolvedValueOnce(
        hostOwnership({ kind: "user", id: "member-1" }, "personal"),
      )
      .mockResolvedValueOnce(
        hostOwnership(
          { kind: "team", id: TEST_EXACT_TEAM_ID, name: "Exact ID" },
          "personal",
        ),
      );

    await completeTeamInstall(
      "shared-selector",
      { preflight: signedIn(), inlineSignIn: null },
      vi.fn(),
    );

    expect(hostCalls("environment.move.plan")[0][1]).toEqual({
      target: {
        kind: "team",
        environmentId: "shared-selector",
        teamId: TEST_EXACT_TEAM_ID,
      },
      personal: null,
    });
    expect(mocks.callHostRpcMock).not.toHaveBeenCalled();
  });

  it("asks for a team slug while the sign-in has no environments yet", async () => {
    mocks.validateIdentityMock.mockResolvedValue({
      kind: "valid",
      user: signInUser({ personalEnvironmentId: null, teams: [] }),
    });

    await expect(buildHostUseCommand("acme")(fakeCtx())).rejects.toMatchObject({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message:
        "Enter the slug of a team you belong to, as shown in its dashboard address.",
      exitCode: 1,
    });
    expect(mocks.resolveEndpointMock).not.toHaveBeenCalled();
    expect(mocks.callHostRpcMock).not.toHaveBeenCalled();
    expect(mocks.callHostRpcAtResolvedEndpointMock).not.toHaveBeenCalled();
  });

  it("gives the selected team before clearing an inline-created sign-in", async () => {
    const token = "inline-team-token";
    await prepareTeamGive(token);
    const credentialsAtOwnerChecks: (string | null)[] = [];
    mocks.readHostOwnershipMock
      .mockImplementationOnce(async () => {
        credentialsAtOwnerChecks.push(
          (await readCredentialsFile(mocks.credentialsPath))?.token ?? null,
        );
        return hostOwnership({ kind: "user", id: "member-1" }, "personal");
      })
      .mockImplementationOnce(async () => {
        credentialsAtOwnerChecks.push(
          (await readCredentialsFile(mocks.credentialsPath))?.token ?? null,
        );
        return hostOwnership(
          { kind: "team", id: TEST_TEAM_ID, name: "Acme" },
          "personal",
        );
      });

    await completeTeamInstall(
      "team/acme",
      {
        preflight: { state: "signed-in-inline", reason: null },
        inlineSignIn: { token, userId: "member-1" },
      },
      vi.fn(),
    );

    expect(mocks.callHostRpcMock).not.toHaveBeenCalled();
    expect(mocks.validateIdentityMock).toHaveBeenCalledTimes(1);
    expect(
      mocks.callHostRpcAtResolvedEndpointMock.mock.calls.map(
        ([method]) => method,
      ),
    ).toEqual([
      "environment.move.plan",
      "environment.previewLocalFacts",
      "environment.move.stage",
      "environment.move.start",
      "environment.status",
      "environment.host.read",
    ]);
    expect(hostCalls("environment.move.plan")[0][1]).toEqual(PLANNED_TEAM);
    expect(mocks.readHostOwnershipMock).toHaveBeenCalledTimes(2);
    expect(mocks.readHostOwnershipMock).toHaveBeenNthCalledWith(
      1,
      "https://authn.test",
      token,
      TEST_HOST_ID,
    );
    expect(mocks.readHostOwnershipMock).toHaveBeenNthCalledWith(
      2,
      "https://authn.test",
      token,
      TEST_HOST_ID,
    );
    const ownershipReads = mocks.readHostOwnershipMock.mock.invocationCallOrder;
    const identityReads = mocks.validateIdentityMock.mock.invocationCallOrder;
    const hostCallOrder =
      mocks.callHostRpcAtResolvedEndpointMock.mock.invocationCallOrder;
    expect(identityReads[0]).toBeLessThan(ownershipReads[0] ?? Infinity);
    expect(ownershipReads[0]).toBeLessThan(hostCallOrder[0] ?? Infinity);
    expect(ownershipReads[1]).toBeGreaterThan(hostCallOrder.at(-1) ?? Infinity);
    expect(credentialsAtOwnerChecks).toEqual([token, token]);
    expect(await readCredentialsFile(mocks.credentialsPath)).toBeNull();
  });

  it("keeps the inline-created sign-in when the team transfer fails", async () => {
    const token = "inline-team-token";
    await prepareTeamGive(token);
    mocks.callHostRpcAtResolvedEndpointMock.mockRejectedValueOnce(
      new Error("transfer failed"),
    );

    await expect(
      completeTeamInstall(
        "acme",
        {
          preflight: { state: "signed-in-inline", reason: null },
          inlineSignIn: { token, userId: "member-1" },
        },
        vi.fn(),
      ),
    ).rejects.toThrow();

    expect((await readCredentialsFile(mocks.credentialsPath))?.token).toBe(
      token,
    );
  });

  it("follows a start whose reply was lost on the poll and confirms it once the restarted host answers", async () => {
    let notifyReadStarted: () => void = () => undefined;
    let resolveRead: (binding: typeof teamBinding) => void = () => {
      throw new Error("replacement read was not held");
    };
    const readStarted = new Promise<void>((resolve) => {
      notifyReadStarted = resolve;
    });
    const hostRead = new Promise<typeof teamBinding>((resolve) => {
      resolveRead = resolve;
    });
    mocks.callHostRpcAtResolvedEndpointMock.mockImplementation(
      async (method: string, params: unknown) => {
        if (method === "environment.move.start") throw lostStartReply();
        if (method === "environment.host.read") {
          notifyReadStarted();
          return await hostRead;
        }
        return await defaultMoveHostReply(method, params);
      },
    );
    mocks.readHostOwnershipMock
      .mockResolvedValueOnce(
        hostOwnership({ kind: "user", id: "member-1" }, "personal"),
      )
      .mockResolvedValueOnce(
        hostOwnership(
          { kind: "team", id: TEST_TEAM_ID, name: "Acme" },
          "personal",
        ),
      )
      .mockResolvedValueOnce(
        hostOwnership(
          { kind: "team", id: TEST_TEAM_ID, name: "Acme" },
          "personal",
        ),
      );

    const operation = completeTeamInstall(
      "acme",
      { preflight: signedIn(), inlineSignIn: null },
      vi.fn(),
    );
    await readStarted;
    let settled = false;
    void operation.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    expect(settled).toBe(false);
    resolveRead(teamBinding);
    await expect(operation).resolves.toEqual(servedBinding);

    expect(mocks.callHostRpcMock).not.toHaveBeenCalled();
    expect(mocks.validateIdentityMock).toHaveBeenCalledTimes(1);
    expect(hostCalls("environment.move.start")).toHaveLength(1);
    expect(
      [
        ...hostCalls("environment.status"),
        ...hostCalls("environment.host.read"),
      ].map(([, , endpoint]) => endpoint),
    ).toEqual([REPLACEMENT_ENDPOINT, REPLACEMENT_ENDPOINT]);
    expect(mocks.readHostOwnershipMock).toHaveBeenCalledTimes(3);
    expect(mocks.probeHostHealthMock).toHaveBeenCalledTimes(1);
  });

  it("preserves a known team-transfer refusal instead of confirming around it", async () => {
    mocks.callHostRpcAtResolvedEndpointMock.mockImplementation(
      (method: string, params: unknown) =>
        method === "environment.move.stage"
          ? Promise.reject(
              new HostRpcError({
                code: "E_ENVIRONMENT_NOT_A_MEMBER",
                message: "internal refusal details are discarded by the CLI",
                requestId: "team-stage-refused",
                method: "environment.move.stage",
                fatalDetails: null,
              }),
            )
          : defaultMoveHostReply(method, params),
    );

    await expect(
      completeTeamInstall(
        "acme",
        { preflight: signedIn(), inlineSignIn: null },
        vi.fn(),
      ),
    ).rejects.toMatchObject({
      code: "E_ENVIRONMENT_NOT_A_MEMBER",
      message: "Join the team before adding this computer.",
      exitCode: 1,
    });

    expect(
      mocks.callHostRpcAtResolvedEndpointMock.mock.calls.map(
        ([method]) => method,
      ),
    ).toEqual([
      "environment.move.plan",
      "environment.previewLocalFacts",
      "environment.move.stage",
    ]);
    expect(mocks.readHostOwnershipMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    { state: "needs_person", outcome: NEEDS_PERSON_START },
    { state: "not_found", outcome: NOT_FOUND_START },
  ])(
    "ends with the not-given line, and does not wait, when the computer answers the start $state and the directory still names the person",
    async ({ outcome }) => {
      const sourceOwner = hostOwnershipAt(PERSONAL_OWNER, "personal", 1);
      const ownerAnswers: HostOwnershipResult[] = [];
      mocks.readHostOwnershipMock.mockImplementation(async () => {
        ownerAnswers.push(sourceOwner);
        return sourceOwner;
      });
      mocks.callHostRpcAtResolvedEndpointMock.mockImplementation(
        hostAnsweringStartWith(outcome),
      );

      await expect(
        completeTeamInstall(
          "acme",
          { preflight: signedIn(), inlineSignIn: null },
          vi.fn(),
        ),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_NOT_GIVEN,
        message: NOT_GIVEN_LINE,
        exitCode: 1,
      });

      expect(mocks.probeHostHealthMock).not.toHaveBeenCalled();
      expect(ownerAnswers).toEqual([sourceOwner, sourceOwner]);
    },
  );

  it.each([
    { answer: "unauthorized", read: { kind: "unauthorized" } },
    { answer: "not-found", read: { kind: "not-found" } },
    {
      answer: "the team at another generation than this give's",
      read: hostOwnershipAt(TEAM_OWNER, "personal", 3),
    },
  ])(
    "keeps the transfer line when the computer refuses the start and the directory then answers $answer",
    async ({ read }) => {
      mocks.readHostOwnershipMock
        .mockResolvedValueOnce(hostOwnership(PERSONAL_OWNER, "personal"))
        .mockResolvedValueOnce(read);
      mocks.callHostRpcAtResolvedEndpointMock.mockImplementation(
        hostAnsweringStartWith(NEEDS_PERSON_START),
      );

      await expect(
        completeTeamInstall(
          "acme",
          { preflight: signedIn(), inlineSignIn: null },
          vi.fn(),
        ),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
        message: TRANSFER_LINE,
        exitCode: 1,
      });

      expect(mocks.readHostOwnershipMock).toHaveBeenCalledTimes(2);
    },
  );

  it("keeps the transfer line when the computer refuses the start and the directory cannot be read for its whole budget", async () => {
    vi.useFakeTimers();
    mocks.callHostRpcAtResolvedEndpointMock.mockImplementation(
      hostAnsweringStartWith(NEEDS_PERSON_START),
    );
    const outageStarted = Promise.withResolvers<void>();
    let reads = 0;
    mocks.readHostOwnershipMock.mockImplementation(async () => {
      reads += 1;
      if (reads === 1) return hostOwnership(PERSONAL_OWNER, "personal");
      outageStarted.resolve();
      return DIRECTORY_UNREACHABLE;
    });

    const command = hostUseEnding();
    try {
      await outageStarted.promise;
      await vi.advanceTimersByTimeAsync(OWNER_READ_BUDGET_MS);

      await expect(command).resolves.toEqual(TRANSFER_ENDING);
      expect(reads).toBe(1 + OWNER_READS_THROUGH_BUDGET);
    } finally {
      await command.catch(() => undefined);
      vi.useRealTimers();
    }
  });

  it("ends with the not-given line when the start's reply is lost, the status then reports the attempt needs_person, and the directory still names the person", async () => {
    mocks.callHostRpcAtResolvedEndpointMock.mockImplementation(
      (method: string, params: unknown) =>
        method === "environment.status"
          ? Promise.resolve(moveStatus(NEEDS_PERSON_START))
          : moveHostReplyLosingStart(method, params),
    );
    mocks.readHostOwnershipMock.mockResolvedValue(
      hostOwnership(PERSONAL_OWNER, "personal"),
    );

    await expect(hostUseEnding()).resolves.toEqual({
      human: NOT_GIVEN_LINE,
      exitCode: 1,
    });

    expect(hostCalls("environment.status")).toHaveLength(1);
    expect(hostCalls("environment.host.read")).toHaveLength(0);
  });

  it.each([
    {
      start: "is answered needs_person",
      hostReply: hostAnsweringStartWith(NEEDS_PERSON_START),
    },
    { start: "loses its reply", hostReply: moveHostReplyLosingStart },
  ])(
    "keeps the transfer line for a give the directory confirmed and a claim then undid, when its start $start and the status reports needs_person",
    async ({ hostReply }) => {
      mocks.callHostRpcAtResolvedEndpointMock.mockImplementation(
        (method: string, params: unknown) =>
          method === "environment.status"
            ? Promise.resolve(moveStatus(NEEDS_PERSON_START))
            : hostReply(method, params),
      );
      mocks.readHostOwnershipMock
        .mockResolvedValueOnce(hostOwnership(PERSONAL_OWNER, "personal"))
        .mockResolvedValueOnce(hostOwnershipAt(TEAM_OWNER, "personal", 2))
        // A claim adds one to the generation the give left.
        .mockResolvedValueOnce(hostOwnershipAt(PERSONAL_OWNER, "personal", 3));

      await expect(hostUseEnding()).resolves.toEqual(TRANSFER_ENDING);

      expect(mocks.readHostOwnershipMock).toHaveBeenCalledTimes(3);
    },
  );

  // The start answers running, so the settle's read is this give's first. The
  // give is from generation 1 and lands at 2.
  it.each([
    {
      row: "the person at the generation the give started from",
      settled: hostOwnershipAt(PERSONAL_OWNER, "personal", 1),
      ending: { human: NOT_GIVEN_LINE, exitCode: 1 },
    },
    {
      row: "another team at the generation the give would have landed at",
      settled: OTHER_TEAMS_ROW,
      ending: { human: NOT_GIVEN_LINE, exitCode: 1 },
    },
    {
      row: "the person at a generation past the give's, as a claim of a give that landed leaves it",
      settled: hostOwnershipAt(PERSONAL_OWNER, "personal", 3),
      ending: TRANSFER_ENDING,
    },
    {
      row: "the person with no generation",
      settled: hostOwnershipAt(PERSONAL_OWNER, "personal", null),
      ending: TRANSFER_ENDING,
    },
  ])(
    "ends a started give whose status reports needs_person by the row the directory then answers: $row",
    async ({ settled, ending }) => {
      mocks.callHostRpcAtResolvedEndpointMock.mockImplementation(
        (method: string, params: unknown) =>
          method === "environment.status"
            ? Promise.resolve(moveStatus(NEEDS_PERSON_START))
            : defaultMoveHostReply(method, params),
      );
      mocks.readHostOwnershipMock
        .mockResolvedValueOnce(hostOwnership(PERSONAL_OWNER, "personal"))
        .mockResolvedValueOnce(settled);

      await expect(hostUseEnding()).resolves.toEqual(ending);

      expect(mocks.readHostOwnershipMock).toHaveBeenCalledTimes(2);
    },
  );

  it("ends with the transfer line when the authoritative owner read names another team", async () => {
    mocks.readHostOwnershipMock
      .mockResolvedValueOnce(
        hostOwnership({ kind: "user", id: "member-1" }, "personal"),
      )
      .mockResolvedValueOnce(
        hostOwnership(
          { kind: "team", id: TEST_OTHER_OWNER_TEAM_ID, name: "Other" },
          "personal",
        ),
      );

    await expect(
      completeTeamInstall(
        "acme",
        { preflight: signedIn(), inlineSignIn: null },
        vi.fn(),
      ),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
      message: TRANSFER_LINE,
      exitCode: 1,
    });

    expect(hostCalls("environment.move.start")).toHaveLength(1);
    expect(mocks.readHostOwnershipMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      start: "is answered",
      hostReply: defaultMoveHostReply,
      answered: [hostOwnership(PERSONAL_OWNER, "personal")],
    },
    {
      start: "loses its reply, and the one read that follows it fails",
      hostReply: moveHostReplyLosingStart,
      answered: [
        hostOwnership(PERSONAL_OWNER, "personal"),
        DIRECTORY_UNREACHABLE,
      ],
    },
  ])(
    "after a start that $start, re-reads a directory that does not answer once the computer is back, and accepts the team it then names",
    async ({ hostReply, answered }) => {
      vi.useFakeTimers();
      const outageAfterTheWait = Promise.withResolvers<void>();
      mocks.callHostRpcAtResolvedEndpointMock.mockImplementation(hostReply);
      let reads = 0;
      mocks.readHostOwnershipMock.mockImplementation(async () => {
        const answer = answered[reads];
        reads += 1;
        if (answer !== undefined) return answer;
        if (reads === answered.length + 1) {
          outageAfterTheWait.resolve();
          return DIRECTORY_UNREACHABLE;
        }
        return hostOwnershipAt(TEAM_OWNER, "personal", 2);
      });

      const command = hostUseEnding();
      try {
        await outageAfterTheWait.promise;
        expect(hostCalls("environment.host.read")).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(250);

        await expect(command).resolves.toEqual(SERVING_ENDING);
        expect(reads).toBe(answered.length + 2);
        expect(hostCalls("environment.move.start")).toHaveLength(1);
      } finally {
        await command.catch(() => undefined);
        vi.useRealTimers();
      }
    },
  );

  it("ends with the transfer line when the restarted host never answers as the team's", async () => {
    mocks.callHostRpcAtResolvedEndpointMock.mockImplementation(
      (method: string, params: unknown) =>
        method === "environment.host.read"
          ? Promise.resolve(personalBinding)
          : defaultMoveHostReply(method, params),
    );

    await expect(
      completeTeamInstall(
        "acme",
        { preflight: signedIn(), inlineSignIn: null },
        vi.fn(),
      ),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
      message: TRANSFER_LINE,
      exitCode: 1,
    });

    expect(hostCalls("environment.move.start")).toHaveLength(1);
    expect(mocks.probeHostHealthMock).toHaveBeenCalledTimes(1);
    expect(mocks.readHostOwnershipMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    { metadata: null, reason: "the restarted host publishes no metadata" },
    {
      metadata: hostPidMetadata({
        hostId: "00000000-0000-4000-8000-000000000009",
      }),
      reason: "the published metadata names a different host",
    },
  ])("ends with the transfer line when $reason", async ({ metadata }) => {
    mocks.replacementMetadata = metadata;

    await expect(
      completeTeamInstall(
        "acme",
        { preflight: signedIn(), inlineSignIn: null },
        vi.fn(),
      ),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
      message: TRANSFER_LINE,
      exitCode: 1,
    });

    expect(
      mocks.callHostRpcAtResolvedEndpointMock.mock.calls.map(
        ([method]) => method,
      ),
    ).toEqual([
      "environment.move.plan",
      "environment.previewLocalFacts",
      "environment.move.stage",
      "environment.move.start",
    ]);
    expect(mocks.probeHostHealthMock).toHaveBeenCalledTimes(1);
    expect(mocks.readHostOwnershipMock).toHaveBeenCalledTimes(2);
  });

  it("confirms the give with the same person's newer sign-in, and keeps it, when one replaces the inline token during owner confirmation", async () => {
    const token = "inline-team-token";
    const replacement = "concurrent-login-token";
    const session: TeamInstallAuthSession = {
      preflight: { state: "signed-in-inline", reason: null },
      inlineSignIn: { token, userId: "member-1" },
    };
    await prepareTeamGive(token);
    mocks.readHostOwnershipMock
      .mockResolvedValueOnce(hostOwnership(PERSONAL_OWNER, "personal"))
      .mockImplementationOnce(async () => {
        await writeStoredCredentials(replacement);
        return hostOwnership(TEAM_OWNER, "personal");
      });

    await expect(
      completeTeamInstall("acme", session, vi.fn()),
    ).resolves.toEqual(servedBinding);

    expect((await readCredentialsFile(mocks.credentialsPath))?.token).toBe(
      replacement,
    );

    const ctx = fakeCtx();
    await warnIfTeamInstallSignInRemains(ctx, session);
    expect(ctx.output.humanRequired).toHaveBeenCalledExactlyOnceWith(
      "Your sign-in could still be on this computer. Run `traycer logout` to remove it.",
    );
  });

  it("does not warn when the command-created sign-in is no longer stored", async () => {
    rmSync(mocks.credentialsPath, { force: true });
    const ctx = fakeCtx();
    const session: TeamInstallAuthSession = {
      preflight: { state: "signed-in-inline", reason: null },
      inlineSignIn: { token: "inline-team-token", userId: "member-1" },
    };

    await warnIfTeamInstallSignInRemains(ctx, session);

    expect(ctx.output.humanRequired).not.toHaveBeenCalled();
  });

  it("keeps the inline-created sign-in when the registry does not confirm the team owner after the transfer", async () => {
    const token = "inline-team-token";
    await prepareTeamGive(token);

    await expect(
      completeTeamInstall(
        "acme",
        {
          preflight: { state: "signed-in-inline", reason: null },
          inlineSignIn: { token, userId: "member-1" },
        },
        vi.fn(),
      ),
    ).rejects.toMatchObject({
      code: "E_HOST_REQUEST_OUTCOME_UNKNOWN",
      message: TRANSFER_LINE,
    });

    expect((await readCredentialsFile(mocks.credentialsPath))?.token).toBe(
      token,
    );
  });

  it("accepts an existing same-team owner plus explicit binding without changing the stored sign-in", async () => {
    const token = "pre-existing-token";
    await prepareTeamGive(token);
    mocks.callHostRpcAtResolvedEndpointMock.mockResolvedValue(teamBinding);
    mocks.readHostOwnershipMock.mockResolvedValue(
      hostOwnership(
        { kind: "team", id: TEST_TEAM_ID, name: "Acme" },
        "personal",
      ),
    );

    const binding = await completeTeamInstall(
      "acme",
      {
        preflight: { state: "signed-in", reason: null },
        inlineSignIn: null,
      },
      vi.fn(),
    );

    expect(binding).toEqual(servedBinding);
    expect(
      mocks.callHostRpcAtResolvedEndpointMock.mock.calls.map(
        ([method]) => method,
      ),
    ).toEqual(["environment.host.read"]);
    expect(mocks.readHostOwnershipMock).toHaveBeenCalledTimes(2);
    expect(mocks.readClaimableHostOwnershipMock).not.toHaveBeenCalled();
    expect((await readCredentialsFile(mocks.credentialsPath))?.token).toBe(
      token,
    );
  });

  it("waits for the selected team binding on an immediate repeat while the host still reports the prior binding", async () => {
    const token = "pre-existing-token";
    await prepareTeamGive(token);
    const staleBinding = {
      ...teamBinding,
      environment: {
        ...teamEnvironment,
        environmentId: "old-team-environment",
      },
      sharingGeneration: 1,
    };
    const replacementEntered = Promise.withResolvers<void>();
    const replacementReady = Promise.withResolvers<void>();
    mocks.readHostOwnershipMock.mockResolvedValue(
      hostOwnership(
        { kind: "team", id: TEST_TEAM_ID, name: "Acme" },
        "personal",
      ),
    );
    let hostReads = 0;
    mocks.callHostRpcAtResolvedEndpointMock.mockImplementation(
      async (method: string) => {
        if (method !== "environment.host.read")
          throw new Error(`unexpected host RPC ${method}`);
        hostReads += 1;
        if (hostReads === 1) return teamBinding;
        if (hostReads === 2) return staleBinding;
        replacementEntered.resolve();
        await replacementReady.promise;
        return teamBinding;
      },
    );

    await expect(
      completeTeamInstall(
        "acme",
        { preflight: signedIn(), inlineSignIn: null },
        vi.fn(),
      ),
    ).resolves.toEqual(servedBinding);

    let settled = false;
    const operation = completeTeamInstall(
      "acme",
      { preflight: signedIn(), inlineSignIn: null },
      vi.fn(),
    ).then((binding) => {
      settled = true;
      return binding;
    });
    await replacementEntered.promise;
    expect(settled).toBe(false);
    expect(hostReads).toBe(3);
    replacementReady.resolve();
    await expect(operation).resolves.toEqual(servedBinding);
    expect(settled).toBe(true);
  });

  it("tells a sign-in whose directory does not list this computer to sign in as its owner, and stages nothing", async () => {
    mocks.readHostOwnershipMock.mockResolvedValue({ kind: "not-found" });

    await expect(buildHostUseCommand("acme")(fakeCtx())).rejects.toMatchObject({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message:
        "This computer is not registered to you. Run `traycer login` as its owner.",
      exitCode: 1,
    });

    expect(mocks.callHostRpcAtResolvedEndpointMock).not.toHaveBeenCalled();
    expect(mocks.readHostOwnershipMock).toHaveBeenCalledTimes(1);
    expect(
      mocks.readClaimableHostOwnershipMock,
    ).toHaveBeenCalledExactlyOnceWith(
      "https://authn.test",
      "stored-bearer",
      TEST_HOST_ID,
    );
  });

  it("tells the account that gave a computer another team now holds to claim it back first, and stages nothing", async () => {
    mocks.readHostOwnershipMock.mockResolvedValue({ kind: "not-found" });
    mocks.readClaimableHostOwnershipMock.mockResolvedValue(OTHER_TEAMS_ROW);

    await expect(buildHostUseCommand("acme")(fakeCtx())).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_IN_ANOTHER_TEAM,
      message:
        "This computer belongs to another team. Run `traycer host claim` to take it back, then give it again.",
      exitCode: 1,
    });

    expect(mocks.callHostRpcAtResolvedEndpointMock).not.toHaveBeenCalled();
  });

  it.each([
    { answer: "cannot be read", read: DIRECTORY_UNREACHABLE },
    { answer: "refuses the sign-in", read: { kind: "unauthorized" } },
    {
      answer: "names a person",
      read: hostOwnership(PERSONAL_OWNER, "personal"),
    },
    {
      answer: "names the team being given to",
      read: hostOwnershipAt(TEAM_OWNER, "personal", 2),
    },
  ])(
    "keeps the not-registered line when the claim read $answer",
    async ({ read }) => {
      mocks.readHostOwnershipMock.mockResolvedValue({ kind: "not-found" });
      mocks.readClaimableHostOwnershipMock.mockResolvedValue(read);

      await expect(
        buildHostUseCommand("acme")(fakeCtx()),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.INVALID_ARGUMENT,
        message:
          "This computer is not registered to you. Run `traycer login` as its owner.",
        exitCode: 1,
      });

      expect(mocks.callHostRpcAtResolvedEndpointMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      label:
        "the row named this give after a lost start reply and the computer names no generation",
      hostReply: moveHostReplyLosingStart,
      computerGeneration: null,
      answered: [
        hostOwnership(PERSONAL_OWNER, "personal"),
        hostOwnershipAt(TEAM_OWNER, "personal", 2),
      ],
      ends: "as the team's",
      ending: SERVING_ENDING,
    },
    {
      label:
        "no row named the give and the computer names this give's generation",
      hostReply: defaultMoveHostReply,
      computerGeneration: 2,
      answered: [hostOwnership(PERSONAL_OWNER, "personal")],
      ends: "as the team's",
      ending: SERVING_ENDING,
    },
    {
      label: "no row named the give and the computer names no generation",
      hostReply: defaultMoveHostReply,
      computerGeneration: null,
      answered: [hostOwnership(PERSONAL_OWNER, "personal")],
      ends: "with the transfer line",
      ending: TRANSFER_ENDING,
    },
  ])(
    "when $label, and it returns serving the team, a directory unreachable for its whole budget ends $ends",
    async ({ hostReply, computerGeneration, answered, ending }) => {
      vi.useFakeTimers();
      const outageStarted = Promise.withResolvers<void>();
      mocks.callHostRpcAtResolvedEndpointMock.mockImplementation(
        (method: string, params: unknown) =>
          method === "environment.host.read"
            ? Promise.resolve({
                ...teamBinding,
                sharingGeneration: computerGeneration,
              })
            : hostReply(method, params),
      );
      let reads = 0;
      mocks.readHostOwnershipMock.mockImplementation(async () => {
        const answer = answered[reads];
        reads += 1;
        if (answer !== undefined) return answer;
        outageStarted.resolve();
        return DIRECTORY_UNREACHABLE;
      });

      const command = hostUseEnding();
      try {
        await outageStarted.promise;
        await vi.advanceTimersByTimeAsync(OWNER_READ_BUDGET_MS);

        await expect(command).resolves.toEqual(ending);
        expect(hostCalls("environment.host.read")).toHaveLength(1);
        expect(reads).toBe(answered.length + OWNER_READS_THROUGH_BUDGET);
      } finally {
        await command.catch(() => undefined);
        vi.useRealTimers();
      }
    },
  );

  it.each([
    {
      label: "this give's generation",
      rowGeneration: 2,
      ends: "as the team's",
      ending: SERVING_ENDING,
    },
    {
      label: "another generation",
      rowGeneration: 3,
      ends: "with the transfer line",
      ending: TRANSFER_ENDING,
    },
  ])(
    "when the returned computer names no generation and the row names $label, ends $ends",
    async ({ rowGeneration, ending }) => {
      mocks.callHostRpcAtResolvedEndpointMock.mockImplementation(
        (method: string, params: unknown) =>
          method === "environment.host.read"
            ? Promise.resolve({ ...teamBinding, sharingGeneration: null })
            : defaultMoveHostReply(method, params),
      );
      mocks.readHostOwnershipMock
        .mockResolvedValueOnce(hostOwnership(PERSONAL_OWNER, "personal"))
        .mockResolvedValue(
          hostOwnershipAt(TEAM_OWNER, "personal", rowGeneration),
        );

      await expect(hostUseEnding()).resolves.toEqual(ending);

      expect(mocks.readHostOwnershipMock).toHaveBeenCalledTimes(2);
    },
  );

  it("ends with the transfer line, without asking the directory again, when the computer returns at a generation above this give's", async () => {
    mocks.callHostRpcAtResolvedEndpointMock.mockImplementation(
      (method: string, params: unknown) =>
        method === "environment.host.read"
          ? Promise.resolve({ ...teamBinding, sharingGeneration: 3 })
          : defaultMoveHostReply(method, params),
    );
    // A directory still naming this give does not make a later tenure its own.
    mocks.readHostOwnershipMock
      .mockResolvedValueOnce(hostOwnership(PERSONAL_OWNER, "personal"))
      .mockResolvedValue(hostOwnershipAt(TEAM_OWNER, "personal", 2));

    await expect(hostUseEnding()).resolves.toEqual(TRANSFER_ENDING);

    expect(mocks.probeHostHealthMock).toHaveBeenCalledTimes(1);
    expect(mocks.readHostOwnershipMock).toHaveBeenCalledTimes(1);
  });

  it("waits for the process that replaces the one a give was sent to, which answers as the team a claim took it from until it restarts", async () => {
    const givenTo = hostPidMetadata({});
    let transferred = false;
    mocks.probeHostHealthMock.mockImplementation(
      async (options: HealthProbeOptions) => {
        if (
          options.checkReadiness === null ||
          mocks.replacementMetadata === null
        )
          throw new Error("the give waited on no replacement host");
        // Asked first while the process that took the give is still the one
        // published: the transfer has not reached the directory yet.
        if (await options.checkReadiness(givenTo, 10_000))
          return { healthy: true, detail: "the given process answered" };
        transferred = true;
        const ready = await options.checkReadiness(
          mocks.replacementMetadata,
          10_000,
        );
        return { healthy: ready, detail: "replacement host asked" };
      },
    );
    mocks.callHostRpcAtResolvedEndpointMock.mockImplementation(
      (method: string, params: unknown, endpoint: { websocketUrl: string }) => {
        if (endpoint.websocketUrl !== givenTo.websocketUrl)
          return defaultMoveHostReply(method, params);
        if (method === "environment.status")
          return Promise.resolve(moveStatus(moveOutcome("running")));
        // Its saved answer from the tenure the claim ended: the team, and no
        // generation.
        if (method === "environment.host.read")
          return Promise.resolve({ ...teamBinding, sharingGeneration: null });
        return defaultMoveHostReply(method, params);
      },
    );
    mocks.readHostOwnershipMock.mockImplementation(() =>
      Promise.resolve(
        hostOwnership(transferred ? TEAM_OWNER : PERSONAL_OWNER, "personal"),
      ),
    );

    await expect(hostUseEnding()).resolves.toEqual(SERVING_ENDING);

    expect(
      hostCalls("environment.host.read").map(([, , endpoint]) => endpoint),
    ).toEqual([REPLACEMENT_ENDPOINT]);
  });

  it.each([
    { record: "cannot be read", published: null },
    {
      record: "names another computer",
      published: hostPidMetadata({
        hostId: "00000000-0000-4000-8000-00000000000f",
      }),
    },
  ])(
    "asks the process that replaces the one a give was sent to at the same address when the process record $record before the give",
    async ({ published }) => {
      mocks.readHostPidMetadataMock.mockResolvedValue(published);
      const givenTo = hostPidMetadata({});
      const replacement = hostPidMetadata({
        pid: 4101,
        startedAt: "2026-11-10T00:00:01.000Z",
      });
      let restarted = false;
      mocks.probeHostHealthMock.mockImplementation(
        async (options: HealthProbeOptions) => {
          if (options.checkReadiness === null)
            throw new Error("the give waited on no host");
          if (await options.checkReadiness(givenTo, 10_000))
            return { healthy: true, detail: "the given process answered" };
          restarted = true;
          const ready = await options.checkReadiness(replacement, 10_000);
          return { healthy: ready, detail: "replacement host asked" };
        },
      );
      mocks.callHostRpcAtResolvedEndpointMock.mockImplementation(
        (method: string, params: unknown) => {
          if (restarted) return defaultMoveHostReply(method, params);
          if (method === "environment.status")
            return Promise.resolve(moveStatus(moveOutcome("running")));
          if (method === "environment.host.read")
            return Promise.resolve(personalBinding);
          return defaultMoveHostReply(method, params);
        },
      );
      mocks.readHostOwnershipMock.mockImplementation(() =>
        Promise.resolve(
          hostOwnership(restarted ? TEAM_OWNER : PERSONAL_OWNER, "personal"),
        ),
      );

      await expect(hostUseEnding()).resolves.toEqual(SERVING_ENDING);

      expect(hostCalls("environment.host.read")).toHaveLength(2);
    },
  );

  it("waits for the computer to serve the row's generation on a repeat give while it still names an older one", async () => {
    mocks.readHostOwnershipMock.mockResolvedValue(
      hostOwnershipAt(TEAM_OWNER, "personal", 2),
    );
    mocks.callHostRpcAtResolvedEndpointMock
      .mockResolvedValueOnce({ ...teamBinding, sharingGeneration: 1 })
      .mockResolvedValueOnce(teamBinding);

    await expect(hostUseEnding()).resolves.toEqual(SERVING_ENDING);

    expect(
      mocks.callHostRpcAtResolvedEndpointMock.mock.calls.map(
        ([method, , endpoint]) => [method, endpoint],
      ),
    ).toEqual([
      [
        "environment.host.read",
        { hostId: TEST_HOST_ID, websocketUrl: "ws://127.0.0.1:1/rpc" },
      ],
      ["environment.host.read", REPLACEMENT_ENDPOINT],
    ]);
    expect(mocks.probeHostHealthMock).toHaveBeenCalledTimes(1);
    expect(mocks.readHostOwnershipMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    { reason: "stop", effect: "ends", outageReads: 1 },
    { reason: "uninstall", effect: "ends", outageReads: 1 },
    {
      reason: "restart",
      effect: "does not end",
      outageReads: OWNER_READS_THROUGH_BUDGET,
    },
  ] as const)(
    "a $reason requested while a give the cloud named waits for its computer $effect the re-reads of an unreachable directory",
    async ({ reason, outageReads }) => {
      vi.useFakeTimers();
      const outageStarted = Promise.withResolvers<void>();
      mocks.callHostRpcAtResolvedEndpointMock.mockImplementation(
        moveHostReplyLosingStart,
      );
      mocks.probeHostHealthMock.mockImplementation(async () => {
        vi.setSystemTime(Date.now() + 1_000);
        mocks.readStopIntentMock.mockResolvedValue(
          stopIntent(reason, Date.now()),
        );
        return { healthy: false, detail: "the computer was stopped" };
      });
      const answered = [
        hostOwnership(PERSONAL_OWNER, "personal"),
        hostOwnershipAt(TEAM_OWNER, "personal", 2),
      ];
      let reads = 0;
      mocks.readHostOwnershipMock.mockImplementation(async () => {
        const answer = answered[reads];
        reads += 1;
        if (answer !== undefined) return answer;
        outageStarted.resolve();
        return DIRECTORY_UNREACHABLE;
      });

      const command = hostUseEnding();
      try {
        await outageStarted.promise;
        await vi.advanceTimersByTimeAsync(OWNER_READ_BUDGET_MS);

        await expect(command).resolves.toEqual(PENDING_ENDING);
        expect(reads).toBe(answered.length + outageReads);
      } finally {
        await command.catch(() => undefined);
        vi.useRealTimers();
      }
    },
  );

  it.each([
    {
      label: "names its generation and a stop came after the command started",
      rowGeneration: 2,
      stopAfterStartMs: 1_000,
      outageReads: 1,
      ends: "as the team's, still recovering, at the first read that fails",
      ending: PENDING_ENDING,
    },
    {
      label: "names its generation and a stop predates the command",
      rowGeneration: 2,
      stopAfterStartMs: -60_000,
      outageReads: OWNER_READS_THROUGH_BUDGET,
      ends: "as the team's, still recovering, once the budget is spent",
      ending: PENDING_ENDING,
    },
    {
      label: "names no generation and a stop came after the command started",
      rowGeneration: null,
      stopAfterStartMs: 1_000,
      outageReads: OWNER_READS_THROUGH_BUDGET,
      ends: "with the transfer line once the budget is spent",
      ending: TRANSFER_ENDING,
    },
  ])(
    "a repeat give whose computer is not back, when the row $label and the directory then cannot be reached, ends $ends",
    async ({ rowGeneration, stopAfterStartMs, outageReads, ending }) => {
      vi.useFakeTimers();
      const outageStarted = Promise.withResolvers<void>();
      mocks.replacementMetadata = null;
      mocks.callHostRpcAtResolvedEndpointMock.mockRejectedValue(
        new Error("connection refused"),
      );
      mocks.readStopIntentMock.mockResolvedValue(
        stopIntent("stop", Date.now() + stopAfterStartMs),
      );
      let reads = 0;
      mocks.readHostOwnershipMock.mockImplementation(async () => {
        reads += 1;
        if (reads === 1)
          return hostOwnershipAt(TEAM_OWNER, "personal", rowGeneration);
        outageStarted.resolve();
        return DIRECTORY_UNREACHABLE;
      });

      const command = hostUseEnding();
      try {
        await outageStarted.promise;
        await vi.advanceTimersByTimeAsync(OWNER_READ_BUDGET_MS);

        await expect(command).resolves.toEqual(ending);
        expect(reads).toBe(1 + outageReads);
      } finally {
        await command.catch(() => undefined);
        vi.useRealTimers();
      }
    },
  );

  it.each([
    {
      label: "does not answer once and then names the team at its generation",
      rowGeneration: 2,
      stopRequested: false,
      outageReads: 1,
      reads: 3,
      ends: "as the team's",
      ending: SERVING_ENDING,
    },
    {
      label:
        "named the team at a generation and then cannot be reached for its whole budget",
      rowGeneration: 2,
      stopRequested: false,
      outageReads: OWNER_READS_THROUGH_BUDGET,
      reads: 1 + OWNER_READS_THROUGH_BUDGET,
      ends: "as the team's",
      ending: SERVING_ENDING,
    },
    {
      label:
        "named the team at no generation and then cannot be reached for its whole budget",
      rowGeneration: null,
      stopRequested: false,
      outageReads: OWNER_READS_THROUGH_BUDGET,
      reads: 1 + OWNER_READS_THROUGH_BUDGET,
      ends: "with the transfer line",
      ending: TRANSFER_ENDING,
    },
    {
      label:
        "named the team at a generation and then cannot be reached, and a stop is requested meanwhile",
      rowGeneration: 2,
      stopRequested: true,
      outageReads: OWNER_READS_THROUGH_BUDGET,
      reads: 2,
      ends: "as the team's at the first read that fails",
      ending: SERVING_ENDING,
    },
  ])(
    "a repeat give whose computer serves the team, when the directory $label, ends $ends",
    async ({
      rowGeneration,
      stopRequested,
      outageReads,
      reads: expectedReads,
      ending,
    }) => {
      vi.useFakeTimers();
      const outageStarted = Promise.withResolvers<void>();
      mocks.callHostRpcAtResolvedEndpointMock.mockResolvedValue(teamBinding);
      if (stopRequested)
        mocks.readStopIntentMock.mockResolvedValue(
          stopIntent("stop", Date.now() + 1_000),
        );
      const row = hostOwnershipAt(TEAM_OWNER, "personal", rowGeneration);
      let reads = 0;
      mocks.readHostOwnershipMock.mockImplementation(async () => {
        reads += 1;
        if (reads === 1 || reads > 1 + outageReads) return row;
        outageStarted.resolve();
        return DIRECTORY_UNREACHABLE;
      });

      const command = hostUseEnding();
      try {
        await outageStarted.promise;
        await vi.advanceTimersByTimeAsync(OWNER_READ_BUDGET_MS);

        await expect(command).resolves.toEqual(ending);
        expect(reads).toBe(expectedReads);
        expect(mocks.probeHostHealthMock).not.toHaveBeenCalled();
      } finally {
        await command.catch(() => undefined);
        vi.useRealTimers();
      }
    },
  );

  it.each([
    { first: null, again: 2, ends: "as the team's", ending: SERVING_ENDING },
    { first: 2, again: null, ends: "as the team's", ending: SERVING_ENDING },
    {
      first: 2,
      again: 3,
      ends: "with the transfer line",
      ending: TRANSFER_ENDING,
    },
    {
      first: null,
      again: 3,
      ends: "with the transfer line",
      ending: TRANSFER_ENDING,
    },
  ])(
    "a repeat give whose computer serves the team at generation 2, when the directory names generation $first and then $again, ends $ends",
    async ({ first, again, ending }) => {
      mocks.callHostRpcAtResolvedEndpointMock.mockResolvedValue(teamBinding);
      mocks.readHostOwnershipMock
        .mockResolvedValueOnce(hostOwnershipAt(TEAM_OWNER, "personal", first))
        .mockResolvedValueOnce(hostOwnershipAt(TEAM_OWNER, "personal", again));

      await expect(hostUseEnding()).resolves.toEqual(ending);

      expect(mocks.readHostOwnershipMock).toHaveBeenCalledTimes(2);
    },
  );

  it.each([
    {
      give: "a first give the row named after a lost start reply",
      staleFirstAnswer: false,
      hostReply: moveHostReplyLosingStart,
      answered: [
        hostOwnership(PERSONAL_OWNER, "personal"),
        hostOwnershipAt(TEAM_OWNER, "personal", 2),
      ],
      ends: "as the team's, still recovering",
      ending: PENDING_ENDING,
    },
    {
      give: "a first give nothing has named yet",
      staleFirstAnswer: false,
      hostReply: defaultMoveHostReply,
      answered: [hostOwnership(PERSONAL_OWNER, "personal")],
      ends: "with the transfer line",
      ending: TRANSFER_ENDING,
    },
    {
      give: "a repeat give the row named",
      staleFirstAnswer: true,
      hostReply: defaultMoveHostReply,
      answered: [hostOwnershipAt(TEAM_OWNER, "personal", 2)],
      ends: "as the team's, still recovering",
      ending: PENDING_ENDING,
    },
  ])(
    "$give ends $ends when another account's sign-in is saved during the wait: the computer is asked nothing more and the directory is not read again",
    async ({ staleFirstAnswer, hostReply, answered, ending }) => {
      mocks.callHostRpcAtResolvedEndpointMock.mockImplementation(hostReply);
      // The process asked before the wait still names the tenure before this give.
      if (staleFirstAnswer)
        mocks.callHostRpcAtResolvedEndpointMock.mockResolvedValueOnce({
          ...teamBinding,
          sharingGeneration: 1,
        });
      for (const answer of answered)
        mocks.readHostOwnershipMock.mockResolvedValueOnce(answer);
      mocks.probeHostHealthMock.mockImplementation(
        async (options: HealthProbeOptions) => {
          await writeStoredCredentialsOf("member-2", "other-account-token");
          const healthy =
            options.checkReadiness !== null &&
            mocks.replacementMetadata !== null &&
            (await options.checkReadiness(mocks.replacementMetadata, 10_000));
          return { healthy, detail: "the wait for the computer ended" };
        },
      );

      await expect(hostUseEnding()).resolves.toEqual(ending);

      expect(mocks.probeHostHealthMock).toHaveBeenCalledTimes(1);
      expect(hostCalls("environment.status")).toHaveLength(0);
      expect(hostCalls("environment.host.read")).toHaveLength(
        staleFirstAnswer ? 1 : 0,
      );
      expect(mocks.readHostOwnershipMock).toHaveBeenCalledTimes(
        answered.length,
      );
    },
  );

  it.each([
    {
      give: "a repeat give the row named, whose computer serves the team",
      firstRow: hostOwnershipAt(TEAM_OWNER, "personal", 2),
      computer: teamBinding,
      afterTheChange: OTHER_TEAMS_ROW,
      ends: "as the team's",
      ending: SERVING_ENDING,
    },
    {
      give: "a repeat give the row named, whose computer is not back",
      firstRow: hostOwnershipAt(TEAM_OWNER, "personal", 2),
      computer: null,
      afterTheChange: OTHER_TEAMS_ROW,
      ends: "as the team's, still recovering",
      ending: PENDING_ENDING,
    },
    {
      give: "a first give no row named, whose computer returned at the give's generation",
      firstRow: hostOwnership(PERSONAL_OWNER, "personal"),
      computer: teamBinding,
      afterTheChange: OTHER_TEAMS_ROW,
      ends: "as the team's",
      ending: SERVING_ENDING,
    },
    {
      give: "a first give no row named, whose computer returned naming no generation",
      firstRow: hostOwnership(PERSONAL_OWNER, "personal"),
      computer: { ...teamBinding, sharingGeneration: null },
      afterTheChange: hostOwnershipAt(TEAM_OWNER, "personal", 2),
      ends: "with the transfer line",
      ending: TRANSFER_ENDING,
    },
  ])(
    "$give ends $ends when another account's sign-in is saved while the directory is read: that read's answer does not count",
    async ({ firstRow, computer, afterTheChange, ending }) => {
      if (computer === null) mocks.replacementMetadata = null;
      mocks.callHostRpcAtResolvedEndpointMock.mockImplementation(
        (method: string, params: unknown) =>
          method !== "environment.host.read"
            ? defaultMoveHostReply(method, params)
            : computer === null
              ? Promise.reject(new Error("connection refused"))
              : Promise.resolve(computer),
      );
      mocks.readHostOwnershipMock
        .mockResolvedValueOnce(firstRow)
        .mockImplementationOnce(async () => {
          await writeStoredCredentialsOf("member-2", "other-account-token");
          // Were it counted, this answer would end its row another way.
          return afterTheChange;
        });

      await expect(hostUseEnding()).resolves.toEqual(ending);

      expect(mocks.readHostOwnershipMock).toHaveBeenCalledTimes(2);
    },
  );

  it.each([
    {
      read: "the row read after a lost start reply",
      arrange: () => {
        mocks.callHostRpcAtResolvedEndpointMock.mockImplementation(
          moveHostReplyLosingStart,
        );
        mocks.readHostOwnershipMock.mockResolvedValueOnce(
          hostOwnership(PERSONAL_OWNER, "personal"),
        );
      },
      ends: "with the transfer line",
      ending: TRANSFER_ENDING,
    },
    {
      read: "a repeat give's first read of the directory",
      arrange: () => undefined,
      ends: "with the ownership line",
      ending: { human: HOST_OWNERSHIP_UNCONFIRMED_MESSAGE, exitCode: 1 },
    },
  ])(
    "$read does not count when another account's sign-in is saved while it is made, though it names the team: the give ends $ends",
    async ({ arrange, ending }) => {
      arrange();
      mocks.readHostOwnershipMock.mockImplementationOnce(async () => {
        await writeStoredCredentialsOf("member-2", "other-account-token");
        return hostOwnershipAt(TEAM_OWNER, "personal", 2);
      });

      await expect(hostUseEnding()).resolves.toEqual(ending);

      expect(hostCalls("environment.host.read")).toHaveLength(0);
    },
  );

  it.each([
    {
      asked: "before the wait",
      staleFirstAnswer: false,
      hostReads: 1,
    },
    {
      asked: "during the wait",
      staleFirstAnswer: true,
      hostReads: 2,
    },
  ])(
    "a repeat give the row named ends as the team's, still recovering, when another account's sign-in is saved while the computer is asked $asked: its answer as the team's does not count",
    async ({ staleFirstAnswer, hostReads }) => {
      mocks.readHostOwnershipMock.mockResolvedValue(
        hostOwnershipAt(TEAM_OWNER, "personal", 2),
      );
      mocks.callHostRpcAtResolvedEndpointMock.mockImplementation(async () => {
        await writeStoredCredentialsOf("member-2", "other-account-token");
        return teamBinding;
      });
      // The process asked before the wait still names the tenure before this give.
      if (staleFirstAnswer)
        mocks.callHostRpcAtResolvedEndpointMock.mockResolvedValueOnce({
          ...teamBinding,
          sharingGeneration: 1,
        });

      await expect(hostUseEnding()).resolves.toEqual(PENDING_ENDING);

      expect(hostCalls("environment.host.read")).toHaveLength(hostReads);
      expect(mocks.readHostOwnershipMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    {
      start: "is answered",
      reply: () => Promise.resolve(moveOutcome("running")),
    },
    {
      start: "loses its reply",
      reply: () => Promise.reject(lostStartReply()),
    },
  ])(
    "goes on to the computer serving the team when the same person's token is refreshed by another command while a start that $start is sent",
    async ({ reply }) => {
      mocks.callHostRpcAtResolvedEndpointMock.mockImplementation(
        async (method: string, params: unknown) => {
          if (method !== "environment.move.start")
            return defaultMoveHostReply(method, params);
          await writeStoredCredentials("refreshed-by-another-command");
          return reply();
        },
      );
      mocks.readHostOwnershipMock.mockImplementation(async () =>
        hostCalls("environment.host.read").length === 0
          ? hostOwnership(PERSONAL_OWNER, "personal")
          : hostOwnershipAt(TEAM_OWNER, "personal", 2),
      );

      await expect(hostUseEnding()).resolves.toEqual(SERVING_ENDING);

      expect(mocks.probeHostHealthMock).toHaveBeenCalledTimes(1);
      expect(mocks.readHostOwnershipMock.mock.calls.at(-1)).toEqual([
        "https://authn.test",
        "refreshed-by-another-command",
        TEST_HOST_ID,
      ]);
    },
  );

  it("reads the directory with the same person's refreshed sign-in, and lets its answer decide, when their token is replaced during the give", async () => {
    mocks.callHostRpcAtResolvedEndpointMock.mockImplementation(async () => {
      await writeStoredCredentials("refreshed-by-another-command");
      return teamBinding;
    });
    mocks.readHostOwnershipMock.mockResolvedValue(
      hostOwnershipAt(TEAM_OWNER, "personal", 2),
    );

    await expect(hostUseEnding()).resolves.toEqual(SERVING_ENDING);

    expect(mocks.readHostOwnershipMock.mock.calls).toEqual([
      ["https://authn.test", "stored-bearer", TEST_HOST_ID],
      ["https://authn.test", "refreshed-by-another-command", TEST_HOST_ID],
    ]);
  });

  it("ends a repeat give with the transfer line, and waits for nothing, when the computer already names a generation above the row's", async () => {
    mocks.readHostOwnershipMock.mockResolvedValue(
      hostOwnershipAt(TEAM_OWNER, "personal", 2),
    );
    // Asked again it would not answer, and the row would still name the give.
    mocks.callHostRpcAtResolvedEndpointMock
      .mockResolvedValueOnce({ ...teamBinding, sharingGeneration: 3 })
      .mockRejectedValue(new Error("connection refused"));

    await expect(hostUseEnding()).resolves.toEqual(TRANSFER_ENDING);

    expect(mocks.probeHostHealthMock).not.toHaveBeenCalled();
    expect(mocks.readHostOwnershipMock).toHaveBeenCalledTimes(1);
  });

  it("ends with the transfer line, and waits for nothing, when the row read after a lost start reply already names a generation above this give's", async () => {
    mocks.callHostRpcAtResolvedEndpointMock.mockImplementation(
      (method: string, params: unknown) =>
        method === "environment.host.read"
          ? Promise.resolve({ ...teamBinding, sharingGeneration: null })
          : moveHostReplyLosingStart(method, params),
    );
    // A computer and a later row that name no generation would agree with anything.
    mocks.readHostOwnershipMock
      .mockResolvedValueOnce(hostOwnership(PERSONAL_OWNER, "personal"))
      .mockResolvedValueOnce(hostOwnershipAt(TEAM_OWNER, "personal", 3))
      .mockResolvedValue(hostOwnershipAt(TEAM_OWNER, "personal", null));

    await expect(hostUseEnding()).resolves.toEqual(TRANSFER_ENDING);

    expect(mocks.probeHostHealthMock).not.toHaveBeenCalled();
    expect(mocks.readHostOwnershipMock).toHaveBeenCalledTimes(2);
  });

  it("gives each re-read of an unreachable directory no longer than is left of the budget", async () => {
    vi.useFakeTimers();
    const outageStarted = Promise.withResolvers<void>();
    mocks.callHostRpcAtResolvedEndpointMock.mockResolvedValue(teamBinding);
    mocks.readHostOwnershipMock
      .mockResolvedValueOnce(hostOwnershipAt(TEAM_OWNER, "personal", 2))
      .mockImplementation(async () => {
        outageStarted.resolve();
        return DIRECTORY_UNREACHABLE;
      });

    const command = hostUseEnding();
    try {
      await outageStarted.promise;
      await vi.advanceTimersByTimeAsync(OWNER_READ_BUDGET_MS);

      await expect(command).resolves.toEqual(SERVING_ENDING);
      expect(mocks.ownerReadWaits).toHaveLength(OWNER_READS_THROUGH_BUDGET);
      expect(mocks.ownerReadWaits[0]).toBe(10_000);
      expect(mocks.ownerReadWaits.slice(-3)).toEqual([750, 500, 250]);
    } finally {
      await command.catch(() => undefined);
      vi.useRealTimers();
    }
  });

  it("ends a repeat give whose computer serves the team as the team's when the directory refuses the sign-in at the re-read, as it does when the directory does not answer", async () => {
    mocks.callHostRpcAtResolvedEndpointMock.mockResolvedValue(teamBinding);
    mocks.readHostOwnershipMock
      .mockResolvedValueOnce(hostOwnershipAt(TEAM_OWNER, "personal", 2))
      .mockResolvedValueOnce({ kind: "unauthorized" });

    await expect(hostUseEnding()).resolves.toEqual(SERVING_ENDING);

    expect(mocks.readHostOwnershipMock).toHaveBeenCalledTimes(2);
  });

  it("ends a repeat give whose computer is not back as the team's, still recovering, when the directory refuses the sign-in at the re-read: only an answer about the computer replaces what the first read named", async () => {
    mocks.replacementMetadata = null;
    mocks.callHostRpcAtResolvedEndpointMock.mockRejectedValue(
      new Error("connection refused"),
    );
    mocks.readHostOwnershipMock
      .mockResolvedValueOnce(hostOwnershipAt(TEAM_OWNER, "personal", 2))
      .mockResolvedValueOnce({ kind: "unauthorized" });

    await expect(hostUseEnding()).resolves.toEqual(PENDING_ENDING);

    expect(mocks.readHostOwnershipMock).toHaveBeenCalledTimes(2);
  });

  it("reads an unreachable directory again after the computer answers the start needs_person, and ends a give the row then names as the team's, still recovering", async () => {
    vi.useFakeTimers();
    mocks.callHostRpcAtResolvedEndpointMock.mockImplementation(
      (method: string, params: unknown) =>
        method === "environment.move.start"
          ? Promise.resolve(NEEDS_PERSON_START)
          : method === "environment.status"
            ? Promise.resolve(moveStatus(NEEDS_PERSON_START))
            : defaultMoveHostReply(method, params),
    );
    const outageStarted = Promise.withResolvers<void>();
    let reads = 0;
    mocks.readHostOwnershipMock.mockImplementation(async () => {
      reads += 1;
      if (reads === 1) return hostOwnership(PERSONAL_OWNER, "personal");
      if (reads === 2) {
        outageStarted.resolve();
        return DIRECTORY_UNREACHABLE;
      }
      return hostOwnershipAt(TEAM_OWNER, "personal", 2);
    });

    const command = hostUseEnding();
    try {
      await outageStarted.promise;
      await vi.advanceTimersByTimeAsync(250);

      await expect(command).resolves.toEqual(PENDING_ENDING);
      expect(reads).toBe(4);
      expect(hostCalls("environment.host.read")).toHaveLength(0);
    } finally {
      await command.catch(() => undefined);
      vi.useRealTimers();
    }
  });

  it("names the team by the sign-in's slug on the served line and on the still-recovering line, whatever label the computer's binding carries", async () => {
    const savedCopy = {
      ...teamBinding,
      environment: { ...teamEnvironment, label: "Acme Inc (saved copy)" },
    };
    mocks.readHostOwnershipMock.mockResolvedValue(
      hostOwnershipAt(TEAM_OWNER, "personal", 2),
    );
    mocks.callHostRpcAtResolvedEndpointMock.mockResolvedValue(savedCopy);
    const session = { preflight: signedIn(), inlineSignIn: null };

    const served = await hostUseEnding();
    const servedByInstall = await completeTeamInstall("acme", session, vi.fn());

    mocks.callHostRpcAtResolvedEndpointMock.mockResolvedValue(personalBinding);
    const pending = await hostUseEnding();
    const pendingByInstall = await completeTeamInstall(
      "acme",
      session,
      vi.fn(),
    ).catch((error: unknown) => error);

    expect(served).toEqual(SERVING_ENDING);
    expect(pending).toEqual(PENDING_ENDING);
    expect(servedByInstall).toEqual({
      ...savedCopy,
      environment: { ...savedCopy.environment, label: "acme" },
    });
    expect(pendingByInstall).toMatchObject({
      label: "acme",
      message: RECOVERING_NOTE,
    });
  });

  it("ends a repeat give as the team's, still recovering, when the computer refuses the sign-in and the row names the team at its generation", async () => {
    mocks.readHostOwnershipMock.mockResolvedValue(
      hostOwnershipAt(TEAM_OWNER, "personal", 2),
    );
    mocks.callHostRpcAtResolvedEndpointMock.mockRejectedValue(
      new HostRpcError({
        code: "UNAUTHORIZED",
        message: "the computer refused this sign-in",
        requestId: "repeat-give-refused",
        method: "environment.host.read",
        fatalDetails: null,
      }),
    );

    await expect(hostUseEnding()).resolves.toEqual(PENDING_ENDING);

    expect(hostCalls("environment.host.read")).toHaveLength(2);
    expect(mocks.probeHostHealthMock).toHaveBeenCalledTimes(1);
    expect(mocks.readHostOwnershipMock).toHaveBeenCalledTimes(2);
  });

  it("refuses a sandbox host before attempting a team transfer", async () => {
    mocks.readHostOwnershipMock.mockResolvedValue(
      hostOwnership({ kind: "user", id: "member-1" }, "sandbox"),
    );

    await expect(
      completeTeamInstall(
        "acme",
        {
          preflight: { state: "signed-in", reason: null },
          inlineSignIn: null,
        },
        vi.fn(),
      ),
    ).rejects.toMatchObject({ code: CLI_ERROR_CODES.HOST_IS_SANDBOX });
  });

  it("refuses a computer already owned by another team", async () => {
    mocks.readHostOwnershipMock.mockResolvedValue(
      hostOwnership(
        { kind: "team", id: TEST_OTHER_OWNER_TEAM_ID, name: "Other" },
        "personal",
      ),
    );

    await expect(
      completeTeamInstall(
        "acme",
        {
          preflight: { state: "signed-in", reason: null },
          inlineSignIn: null,
        },
        vi.fn(),
      ),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_IN_ANOTHER_TEAM,
      message:
        "Claim this computer from its current team before adding it to another.",
    });
  });

  it("returns null without reading credentials when nothing was started", async () => {
    // `"none"` is the one gate independent of auth state - it covers the
    // no-op ensure and the bytes-only install alike. Reading credentials
    // here would be pointless work, and probing would dial a host this run
    // never touched.
    const result = await maybeProvisionCredential(
      fakeCtx(),
      "none",
      signedIn(),
    );

    expect(result).toBeNull();
    expect(mocks.resolveHostAuthMock).not.toHaveBeenCalled();
    expect(mocks.provisionInstalledHostCredentialMock).not.toHaveBeenCalled();
  });

  it("probes when credentials appeared after an unauthenticated pre-flight", async () => {
    // A login during the download can supply credentials for the new host.
    mocks.resolveHostAuthMock.mockResolvedValue(storedAuth());
    const outcome: HostCredentialProvisionOutcome = {
      kind: "active",
      minted: true,
    };
    mocks.provisionInstalledHostCredentialMock.mockResolvedValue(outcome);

    const result = await maybeProvisionCredential(
      fakeCtx(),
      "install",
      unauthenticated(),
    );

    expect(result).toEqual(outcome);
    expect(mocks.provisionInstalledHostCredentialMock).toHaveBeenCalledTimes(1);
  });

  it("stays silent when the pre-flight was unauthenticated and credentials are still absent", async () => {
    // Nothing changed across the install, so there is nothing new to say -
    // the pre-flight already warned. In particular this must NOT claim
    // `unauthorized`, which tells the operator their sign-in went bad.
    mocks.resolveHostAuthMock.mockResolvedValue(null);

    const result = await maybeProvisionCredential(
      fakeCtx(),
      "install",
      unauthenticated(),
    );

    expect(result).toBeNull();
    expect(mocks.provisionInstalledHostCredentialMock).not.toHaveBeenCalled();
  });

  it("reports unauthorized when a signed-in pre-flight's credentials disappeared", async () => {
    // A concurrent sign-out (or a corrupted file) between the pre-flight and
    // the probe. Returning null would print a summary claiming a signed-in
    // user with no provisioning attempt at all, while the just-started host
    // cannot serve work.
    mocks.resolveHostAuthMock.mockResolvedValue(null);

    const result = await maybeProvisionCredential(
      fakeCtx(),
      "install",
      signedIn(),
    );

    expect(result).toEqual<HostCredentialProvisionOutcome>({
      kind: "unauthorized",
    });
    expect(mocks.provisionInstalledHostCredentialMock).not.toHaveBeenCalled();
  });

  it("treats an unreadable stored sign-in as signed out and keeps its diagnostic at debug level", async () => {
    const diagnostic =
      "stored-credentials-marker path=/private/test/credentials body=distinctive";
    const baseCtx = fakeCtx();
    const warn = vi.fn();
    const debug = vi.fn();
    const ctx = {
      ...baseCtx,
      runtime: {
        ...baseCtx.runtime,
        logger: { ...baseCtx.runtime.logger, warn, debug },
      },
    };
    mocks.resolveHostAuthMock.mockRejectedValue(new Error(diagnostic));

    const result = await maybeProvisionCredential(ctx, "start", null);

    expect(result).toBeNull();
    expect(mocks.provisionInstalledHostCredentialMock).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      "Host install could not read the stored credentials; treating as signed out",
      { environment: "production", stage: "provision", kind: "error" },
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain(diagnostic);
    expect(JSON.stringify(debug.mock.calls)).toContain(diagnostic);
  });

  it("maps a thrown probe to an error outcome and keeps its diagnostic at debug level", async () => {
    // The probe runs AFTER the bytes are swapped and the service started, so
    // an escape would report a completed command as a failed one.
    const diagnostic =
      "credential-probe-marker path=/private/test/credentials body=distinctive";
    const baseCtx = fakeCtx();
    const warn = vi.fn();
    const debug = vi.fn();
    const ctx = {
      ...baseCtx,
      runtime: {
        ...baseCtx.runtime,
        logger: { ...baseCtx.runtime.logger, warn, debug },
      },
    };
    mocks.resolveHostAuthMock.mockResolvedValue(storedAuth());
    mocks.provisionInstalledHostCredentialMock.mockRejectedValue(
      new Error(diagnostic),
    );

    const result = await maybeProvisionCredential(ctx, "start", signedIn());

    expect(result).toEqual<HostCredentialProvisionOutcome>({
      kind: "error",
      message: diagnostic,
    });
    expect(warn).toHaveBeenCalledWith(
      "Host credential provisioning threw; the command itself was unaffected",
      { kind: "error" },
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain(diagnostic);
    expect(JSON.stringify(debug.mock.calls)).toContain(diagnostic);
  });

  it("routes login's running-host follow-up through the provisioning probe", async () => {
    const context = fakeCtx();
    const auth = storedAuth();
    const outcome: HostCredentialProvisionOutcome = {
      kind: "active",
      minted: true,
    };
    mocks.readHostPidMetadataMock.mockResolvedValue(
      hostPidMetadata({ pid: process.pid }),
    );
    mocks.resolveHostAuthMock.mockResolvedValue(auth);
    mocks.provisionInstalledHostCredentialMock.mockResolvedValue(outcome);

    const result = await provisionRunningHostCredential(context);

    expect(result).toEqual(outcome);
    expect(mocks.provisionInstalledHostCredentialMock).toHaveBeenCalledTimes(1);
    expect(mocks.provisionInstalledHostCredentialMock).toHaveBeenCalledWith(
      expect.objectContaining({
        environment: context.runtime.environment,
        auth,
        deadlineMs: 30_000,
      }),
    );
    expect(context.progress).toHaveBeenCalledWith(
      expect.objectContaining({
        stage: "host-credential",
        message: "authorizing the running host...",
      }),
    );
  });

  it.each(["unavailable", "rejected"] as const)(
    "keeps invited claim confirmation independent when the ordinary grant is %s",
    async (grantFailure) => {
      const auth = storedAuth();
      const handoff = {
        endpoint: {
          hostId: TEST_HOST_ID,
          websocketUrl: "ws://127.0.0.1:1/rpc",
        },
        beforeRelease: hostPidMetadata({ pid: 4100 }),
        allowCurrentProcess: false,
        claimantUserId: auth.userId,
        endedGeneration: 1,
      };
      const outcome: HostCredentialProvisionOutcome = {
        kind: "active",
        minted: false,
      };
      mocks.resolveHostAuthMock.mockResolvedValue(auth);
      mocks.provisionInstalledHostCredentialMock.mockResolvedValue(outcome);
      if (grantFailure === "unavailable") {
        mocks.openCliHostSessionMock.mockResolvedValue({
          kind: "failed",
          failure: { kind: "unavailable", detail: "authn unavailable" },
        });
      } else {
        mocks.openCliHostSessionMock.mockRejectedValue(
          new Error("session grant rejected"),
        );
      }

      const result = await confirmClaimedHostCredential(fakeCtx(), handoff);

      expect(result).toEqual(outcome);
      expect(mocks.openCliHostSessionMock).toHaveBeenCalledTimes(1);
      expect(mocks.provisionInstalledHostCredentialMock).toHaveBeenCalledTimes(
        1,
      );
      expect(mocks.provisionInstalledHostCredentialMock).toHaveBeenCalledWith(
        expect.objectContaining({ auth, afterClaim: handoff }),
      );
    },
  );

  it("continues claim confirmation when the saved host token cannot be discarded", async () => {
    const auth = storedAuth();
    const handoff = {
      endpoint: {
        hostId: TEST_HOST_ID,
        websocketUrl: "ws://127.0.0.1:1/rpc",
      },
      beforeRelease: hostPidMetadata({ pid: 4100 }),
      allowCurrentProcess: false,
      claimantUserId: auth.userId,
      endedGeneration: 1,
    };
    const outcome: HostCredentialProvisionOutcome = {
      kind: "active",
      minted: false,
    };
    mocks.resolveHostAuthMock.mockResolvedValue(auth);
    mocks.forgetCliTeamHostTokenMock.mockRejectedValue(
      new Error("token file busy"),
    );
    mocks.provisionInstalledHostCredentialMock.mockResolvedValue(outcome);

    await expect(
      confirmClaimedHostCredential(fakeCtx(), handoff),
    ).resolves.toEqual(outcome);
    expect(mocks.forgetCliTeamHostTokenMock).toHaveBeenCalledTimes(2);
    expect(mocks.forgetCliTeamHostTokenMock).toHaveBeenNthCalledWith(
      1,
      auth.userId,
      TEST_HOST_ID,
      1,
      2_000,
    );
    expect(mocks.forgetCliTeamHostTokenMock).toHaveBeenNthCalledWith(
      2,
      auth.userId,
      TEST_HOST_ID,
      1,
      2_000,
    );
  });

  it("starts host confirmation while the first token discard waits for its lock", async () => {
    const auth = storedAuth();
    const handoff = {
      endpoint: {
        hostId: TEST_HOST_ID,
        websocketUrl: "ws://127.0.0.1:1/rpc",
      },
      beforeRelease: hostPidMetadata({ pid: 4100 }),
      allowCurrentProcess: false,
      claimantUserId: auth.userId,
      endedGeneration: 1,
    };
    const outcome: HostCredentialProvisionOutcome = {
      kind: "active",
      minted: false,
    };
    const discard = Promise.withResolvers<void>();
    const claimState = { settled: false };
    mocks.resolveHostAuthMock.mockResolvedValue(auth);
    mocks.forgetCliTeamHostTokenMock
      .mockReturnValueOnce(discard.promise)
      .mockResolvedValue(undefined);
    mocks.provisionInstalledHostCredentialMock.mockResolvedValue(outcome);
    mocks.openCliHostSessionMock.mockResolvedValue({
      kind: "failed",
      failure: { kind: "unavailable", detail: "authn unavailable" },
    });

    const claim = confirmClaimedHostCredential(fakeCtx(), handoff).then(
      (result) => {
        claimState.settled = true;
        return result;
      },
    );
    await vi.waitFor(() => {
      expect(mocks.forgetCliTeamHostTokenMock).toHaveBeenCalledTimes(1);
      expect(mocks.provisionInstalledHostCredentialMock).toHaveBeenCalledTimes(
        1,
      );
    });
    expect(claimState.settled).toBe(false);

    discard.resolve();
    await expect(claim).resolves.toEqual(outcome);
    expect(mocks.forgetCliTeamHostTokenMock).toHaveBeenCalledTimes(2);
    expect(mocks.forgetCliTeamHostTokenMock).toHaveBeenNthCalledWith(
      1,
      auth.userId,
      TEST_HOST_ID,
      1,
      2_000,
    );
    expect(mocks.forgetCliTeamHostTokenMock).toHaveBeenNthCalledWith(
      2,
      auth.userId,
      TEST_HOST_ID,
      1,
      2_000,
    );
  });

  it("returns invited claim confirmation by the shared deadline while a grant stays held", async () => {
    vi.useFakeTimers();
    const commandStartedAt = Date.now();
    const auth = storedAuth();
    const handoff = {
      endpoint: {
        hostId: TEST_HOST_ID,
        websocketUrl: "ws://127.0.0.1:1/rpc",
      },
      beforeRelease: hostPidMetadata({ pid: 4100 }),
      allowCurrentProcess: false,
      claimantUserId: auth.userId,
      endedGeneration: 1,
    };
    const outcome: HostCredentialProvisionOutcome = {
      kind: "active",
      minted: false,
    };
    const probe = Promise.withResolvers<HostCredentialProvisionOutcome>();
    const grant = Promise.withResolvers<{
      kind: "failed";
      failure: { kind: "unavailable"; detail: string };
    }>();
    const observedGrant: { signal: AbortSignal | null } = { signal: null };
    mocks.resolveHostAuthMock.mockResolvedValue(auth);
    mocks.provisionInstalledHostCredentialMock.mockReturnValue(probe.promise);
    mocks.openCliHostSessionMock.mockImplementation(
      (
        _auth: unknown,
        _hostId: unknown,
        _fresh: unknown,
        signal: AbortSignal,
      ) => {
        observedGrant.signal = signal;
        return grant.promise;
      },
    );

    const claim = confirmClaimedHostCredential(fakeCtx(), handoff).then(
      (result) => ({ result, elapsedMs: Date.now() - commandStartedAt }),
    );
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.provisionInstalledHostCredentialMock).toHaveBeenCalledTimes(
        1,
      );

      await vi.advanceTimersByTimeAsync(8_000);
      probe.resolve(outcome);
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.openCliHostSessionMock).toHaveBeenCalledTimes(1);

      const byDeadline = Promise.race([
        claim,
        new Promise<string>((resolve) => {
          setTimeout(() => resolve("claim exceeded its deadline"), 22_001);
        }),
      ]);
      await vi.advanceTimersByTimeAsync(22_001);
      expect(await byDeadline).toEqual({ result: outcome, elapsedMs: 30_000 });
      expect(observedGrant.signal?.aborted).toBe(true);
    } finally {
      probe.resolve(outcome);
      grant.resolve({
        kind: "failed",
        failure: { kind: "unavailable", detail: "released by test" },
      });
      await claim;
      vi.useRealTimers();
    }
  });

  it.each([
    { kind: "unreachable" },
    { kind: "not-adopted" },
    { kind: "mint-unavailable" },
    { kind: "team-unavailable" },
  ] satisfies HostCredentialProvisionOutcome[])(
    "reports a claim whose probe ends $kind as recovery-pending, drops the team's pass before and after the probe, and caches no grant",
    async (probed) => {
      const auth = storedAuth();
      const handoff = {
        endpoint: {
          hostId: TEST_HOST_ID,
          websocketUrl: "ws://127.0.0.1:1/rpc",
        },
        beforeRelease: hostPidMetadata({ pid: 4100 }),
        allowCurrentProcess: false,
        claimantUserId: auth.userId,
        endedGeneration: 1,
      };
      mocks.resolveHostAuthMock.mockResolvedValue(auth);
      mocks.provisionInstalledHostCredentialMock.mockResolvedValueOnce(probed);

      await expect(
        confirmClaimedHostCredential(fakeCtx(), handoff),
      ).resolves.toEqual({ kind: "recovery-pending" });

      expect(
        mocks.provisionInstalledHostCredentialMock.mock.calls.map(
          ([options]) => [options.afterClaim, options.deadlineMs],
        ),
      ).toEqual([[handoff, 30_000]]);
      expect(mocks.openCliHostSessionMock).not.toHaveBeenCalled();
      expect(mocks.forgetCliTeamHostTokenMock.mock.calls).toEqual([
        [auth.userId, TEST_HOST_ID, 1, 2_000],
        [auth.userId, TEST_HOST_ID, 1, 2_000],
      ]);
      const [probeOrder] =
        mocks.provisionInstalledHostCredentialMock.mock.invocationCallOrder;
      const [discardBefore, discardAfter] =
        mocks.forgetCliTeamHostTokenMock.mock.invocationCallOrder;
      expect(discardBefore).toBeLessThan(probeOrder);
      expect(discardAfter).toBeGreaterThan(probeOrder);
    },
  );

  describe("a sign-in environment read that cannot reach authn", () => {
    const commands = [
      {
        name: "host use",
        run: () => buildHostUseCommand("acme")(fakeCtx()),
      },
      {
        name: "host install --team and host ensure --team",
        run: () =>
          completeTeamInstall(
            "acme",
            {
              preflight: { state: "signed-in", reason: null },
              inlineSignIn: null,
            },
            vi.fn<CommandContext["progress"]>(),
          ),
      },
    ];
    const reads = [
      {
        name: "the first read",
        stage: (): void => {
          mocks.validateIdentityMock.mockResolvedValue({
            kind: "network-error",
          });
        },
      },
      {
        name: "the refresh",
        stage: (): void => {
          mocks.validateIdentityMock.mockResolvedValueOnce({
            kind: "rejected",
          });
          mocks.refreshOutcome = "network-error";
        },
      },
      {
        name: "the read after a refresh",
        stage: (): void => {
          mocks.validateIdentityMock
            .mockResolvedValueOnce({ kind: "rejected" })
            .mockResolvedValueOnce({ kind: "network-error" });
        },
      },
    ];

    it.each(
      commands.flatMap((command) =>
        reads.map((read) => ({
          command,
          read,
          name: `${command.name}, ${read.name}`,
        })),
      ),
    )(
      "prints whoami's authn line, keeping its code and exit, for $name",
      async ({ command, read }) => {
        read.stage();

        await expect(command.run()).rejects.toMatchObject({
          code: CLI_ERROR_CODES.CLOUD_UNREACHABLE,
          message: "Could not reach the authn service; check your network.",
          exitCode: 1,
        });
        expect(mocks.callHostRpcAtResolvedEndpointMock).not.toHaveBeenCalled();
      },
    );
  });
});
