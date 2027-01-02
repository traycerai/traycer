import type { SandboxListTransport } from "@traycer-clients/shared/host-client/sandbox-control";
import { type ListRead } from "@traycer/protocol/common/list-read";
import { invokeRunnerHost } from "./runner-host-invoke";
import {
  type SandboxSetupBuildCalls,
  type SandboxSetupBuildReturn,
} from "@traycer-clients/shared/platform/sandbox-setup-builds";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";
import type { TeamComputersResult } from "@traycer-clients/shared/host-client/team-computers";
import type { TeamComputerInstallTokenResult } from "@traycer-clients/shared/host-client/team-computer-install";
import type { TeamComputerReleaseResult } from "@traycer-clients/shared/host-client/team-computer-release";
import type { AutoPolicySaveResult } from "@traycer-clients/shared/host-client/auto-policy-save";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type {
  TaskEnvironmentAttachmentRequest,
  TaskEnvironmentAttachmentResult,
} from "@traycer-clients/shared/host-client/task-environment-attachment";
import type {
  TaskMoveCall,
  TaskMoveResult,
} from "@traycer-clients/shared/host-client/task-move";
import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import type { SandboxCatalogueReadinessRequest } from "@traycer/protocol/host/sandbox-control";
import { ipcRenderer } from "electron";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
  RunnerHostSync,
} from "../ipc-contracts/ipc-channels";
import type { AuthIdentityValidationResult } from "@traycer-clients/shared/auth/auth-validation-types";
import type {
  DeregisterHostFetchResult,
  DesktopHostListFetchResult,
  ListUserSessionsFetchResult,
  MintHostCredentialFetchResult,
  MintHostCredentialRequest,
  RetainedStepUpVerifyFetchResult,
  RevokeAllSessionsFetchResult,
  WhatsNewClaimFetchResult,
  WhatsNewRelease,
  RevokeUserSessionFetchResult,
  StepUpChallengeFetchResult,
  SandboxAutomationFetchResult,
  SandboxAutomationOpenFetchResult,
  SandboxBookingsFetchResult,
  SandboxBookingOffersFetchResult,
  SandboxCatalogueFetchResult,
  SandboxCostsFetchResult,
  SandboxCostFetchResult,
  SandboxFetchResult,
  SandboxCreateFetchResult,
  TraycerModelsFetchResult,
  SandboxAutomationOpenTarget,
  SandboxCreateRequest,
  SandboxDestroyGuard,
  SandboxPatchRequest,
  EnvironmentApiKeyReplaceRequest,
  EnvironmentApiKeyReplaceResult,
  EnvironmentProvidersFetchResult,
  SandboxGrantsFetchResult,
  TeamEnvironmentFetchResult,
  SandboxLifecycleVerb,
  SandboxListFetchResult,
  SandboxLifecycleVerbFetchResult,
  SandboxCancelWakeFetchResult,
  SandboxVerbFetchResult,
  SandboxVerbGesture,
  SandboxVersionPolicyFetchResult,
  UpdateHostVersionPolicyFetchResult,
  UpdateHostVersionPolicyInput,
  VoiceAnswerFetchResult,
  VoiceAnswerRequest,
  VoiceAvailabilityFetchResult,
  VoiceSessionEndFetchResult,
  VoiceSessionIndicator,
  VoiceSessionMintFetchResult,
  VoiceSessionMintRequest,
} from "../ipc-contracts/host-types";
import type {
  AccountCredentialDeletion,
  CredentialsMigrationOutcome,
  StoredAuthTokens,
  StoredCredentials,
  StoredCredentialsIdentity,
  TokenRotateResult,
  TokenStoreChange,
  SignInSaveResult,
  A2aReviewRequestResult,
  A2aReviewRoute,
  SkillsRequestResult,
  SkillsRoute,
} from "../ipc-contracts/auth-types";
import type {
  DesktopAuthSessionSetResult,
  DesktopAccountRetirement,
  DesktopAuthPresentation,
  DesktopAuthProjection,
  DesktopAuthSessionSnapshot,
  DesktopAuthVerificationRevoked,
  DesktopLocalAuthSessionExpected,
  DesktopLocalAuthSessionRestoreResult,
} from "../ipc-contracts/window-types";
import type { SoundtrackSetReadResult } from "../ipc-contracts/soundtrack-types";
import { subscribe, type Disposable, type Listener } from "./subscribe";
import {
  NO_ISSUED_HOST_TOKEN_ERA,
  type HostTokenBridgeChange,
  type HostTokenEraReply,
  type HostTokenAdoptReply,
  type HostTokenObtainReply,
  type HostTokenRenewReply,
  type HostTokenSnapshotReply,
  type HostTokensBridgeSurface,
} from "../ipc-contracts/host-token-types";
import {
  readSyncNullableNumberFor,
  readSyncNullableStringFor,
  readSyncNumberFor,
} from "./sync-bootstrap";

/**
 * Eagerly subscribe at module load so a cold-start browser-return deep link
 * that arrives before `AuthService.start()` installs its subscription is
 * captured and replayed to the first subscriber. The signal is payload-free
 * (device flow is the only login - the token arrives over the poll, not here),
 * so we only track that it fired. Mirrors the `localHostChange` replay-safety
 * pattern in `host-bridge.ts`.
 */
let authReturnSignalled = false;
const authCallbackHandlers = new Set<Listener<void>>();

ipcRenderer.on(RunnerHostEvent.authCallback, (): void => {
  // No live subscriber yet (cold-start deep link): cache the signal as a
  // one-time replay for the next subscriber. With live subscribers, deliver
  // straight through and drop any stale cache so a later subscriber doesn't
  // replay an already-handled return.
  if (authCallbackHandlers.size === 0) {
    authReturnSignalled = true;
    return;
  }
  authReturnSignalled = false;
  for (const handler of authCallbackHandlers) {
    handler();
  }
});

function subscribeAuthCallback(handler: Listener<void>): Disposable {
  authCallbackHandlers.add(handler);
  if (authReturnSignalled) {
    // Consume the cached signal so it replays exactly once, to the first
    // subscriber, and never to later ones.
    authReturnSignalled = false;
    handler();
  }
  return {
    dispose: () => {
      authCallbackHandlers.delete(handler);
    },
  };
}

export interface AuthBridgeSurface {
  validateAuthTokenIdentity(
    token: string,
    requestId: string,
  ): Promise<AuthIdentityValidationResult>;
  cancelAuthTokenValidation(requestId: string): Promise<void>;
  listRegisteredHosts(
    bearerToken: string,
    read: ListRead | "arrival" | void,
  ): Promise<DesktopHostListFetchResult>;
  listUserSessions(bearerToken: string): Promise<ListUserSessionsFetchResult>;
  revokeUserSession(
    bearerToken: string,
    familyId: string,
    useStepUpCredential: boolean,
  ): Promise<RevokeUserSessionFetchResult>;
  revokeAllSessions(bearerToken: string): Promise<RevokeAllSessionsFetchResult>;
  claimWhatsNew(
    bearerToken: string,
    release: WhatsNewRelease,
  ): Promise<WhatsNewClaimFetchResult>;
  mintHostCredential(
    bearerToken: string,
    request: MintHostCredentialRequest,
  ): Promise<MintHostCredentialFetchResult>;
  requestStepUpChallenge(
    bearerToken: string,
  ): Promise<StepUpChallengeFetchResult>;
  verifyStepUpChallenge(
    bearerToken: string,
    code: string,
  ): Promise<RetainedStepUpVerifyFetchResult>;
  updateHostVersionPolicy(
    bearerToken: string,
    hostId: string,
    input: UpdateHostVersionPolicyInput,
  ): Promise<UpdateHostVersionPolicyFetchResult>;
  readHostOwnership(
    bearer: string,
    hostId: string,
  ): Promise<HostOwnershipResult>;
  listTeamComputers(
    bearer: string,
    environmentId: string,
  ): Promise<TeamComputersResult>;
  mintTeamComputerInstallToken(
    bearerToken: string,
    environmentId: string,
  ): Promise<TeamComputerInstallTokenResult>;

  releaseTeamComputer(
    bearer: string,
    hostId: string,
    environmentId: string,
  ): Promise<TeamComputerReleaseResult>;

  deregisterHostFromAccount(
    bearerToken: string,
    hostId: string,
  ): Promise<DeregisterHostFetchResult>;
  readSoundtrackSet(): Promise<SoundtrackSetReadResult>;
  listSandboxSetupBuilds: SandboxSetupBuildCalls["listSandboxSetupBuilds"];
  readSandboxSetupBuildLog: SandboxSetupBuildCalls["readSandboxSetupBuildLog"];
  rebuildSandboxSetup: SandboxSetupBuildCalls["rebuildSandboxSetup"];
  cancelSandboxSetupBuild: SandboxSetupBuildCalls["cancelSandboxSetupBuild"];
  useSandboxSetupBuild: SandboxSetupBuildCalls["useSandboxSetupBuild"];
  readonly sandboxListTransport: SandboxListTransport;
  listSandboxes(
    bearerToken: string,
    read: ListRead | void,
  ): Promise<SandboxListFetchResult>;
  listEnvironments(bearerToken: string): Promise<EnvironmentDirectoryResult>;
  saveAutoPolicy(
    bearerToken: string,
    body: string,
  ): Promise<AutoPolicySaveResult>;
  attachTaskEnvironment(
    bearerToken: string,
    request: TaskEnvironmentAttachmentRequest,
  ): Promise<TaskEnvironmentAttachmentResult>;
  botConnectorSettings(
    bearerToken: string,
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult>;
  taskMove(bearerToken: string, call: TaskMoveCall): Promise<TaskMoveResult>;
  skillsRequest(
    bearerToken: string,
    route: SkillsRoute,
    body: object,
  ): Promise<SkillsRequestResult>;
  a2aReviewRequest(
    bearerToken: string,
    route: A2aReviewRoute,
    body: object,
  ): Promise<A2aReviewRequestResult>;
  getSandboxCosts(
    bearerToken: string,
    timezone: string | null,
  ): Promise<SandboxCostsFetchResult>;
  getSandboxCost(
    bearerToken: string,
    sandboxId: string,
    timezone: string | null,
  ): Promise<SandboxCostFetchResult>;
  getSandbox(
    bearerToken: string,
    sandboxId: string,
  ): Promise<SandboxFetchResult>;
  getSandboxBookings(
    bearerToken: string,
    environmentId: string,
  ): Promise<SandboxBookingsFetchResult>;
  getSandboxBookingOffers(
    bearerToken: string,
    environmentId: string,
  ): Promise<SandboxBookingOffersFetchResult>;
  getSandboxCatalogue(
    bearerToken: string,
    context: SandboxCatalogueReadinessRequest | null,
  ): Promise<SandboxCatalogueFetchResult>;
  getTraycerModels(bearerToken: string): Promise<TraycerModelsFetchResult>;
  getVoiceAvailability(
    bearerToken: string,
  ): Promise<VoiceAvailabilityFetchResult>;
  mintVoiceSession(
    bearerToken: string,
    request: VoiceSessionMintRequest,
  ): Promise<VoiceSessionMintFetchResult>;
  answerVoiceCard(
    bearerToken: string,
    voiceSessionId: string,
    request: VoiceAnswerRequest,
  ): Promise<VoiceAnswerFetchResult>;
  endVoiceSession(
    bearerToken: string,
    voiceSessionId: string,
  ): Promise<VoiceSessionEndFetchResult>;
  setVoiceSessionLive(live: boolean): Promise<void>;
  setVoiceSessionIndicator(indicator: VoiceSessionIndicator): Promise<void>;
  createSandbox(
    bearerToken: string,
    request: SandboxCreateRequest,
  ): Promise<SandboxCreateFetchResult>;
  destroySandbox(
    bearerToken: string,
    sandboxId: string,
    onlyIfIdle: SandboxDestroyGuard,
    answerOnceRecorded: boolean | void,
  ): Promise<SandboxVerbFetchResult>;
  patchSandbox(
    bearerToken: string,
    sandboxId: string,
    request: SandboxPatchRequest,
  ): Promise<SandboxVerbFetchResult>;
  updateSandboxVersionPolicy(
    bearerToken: string,
    sandboxId: string,
    input: UpdateHostVersionPolicyInput,
  ): Promise<SandboxVersionPolicyFetchResult>;
  keepSandbox(
    bearerToken: string,
    sandboxId: string,
  ): Promise<SandboxVerbFetchResult>;
  runSandboxVerb(
    bearerToken: string,
    sandboxId: string,
    verb: SandboxLifecycleVerb,
    gesture: SandboxVerbGesture | null,
    timeoutMs: number,
    waitForCapacity: boolean | void,
    answerOnceRecorded: boolean | void,
    force: boolean | void,
  ): Promise<SandboxLifecycleVerbFetchResult>;
  cancelSandboxWake(
    bearerToken: string,
    sandboxId: string,
    operationId: string,
  ): Promise<SandboxCancelWakeFetchResult>;
  getSandboxAutomation(
    bearerToken: string,
    environmentId: string | null,
  ): Promise<SandboxAutomationFetchResult>;
  openSandboxAutomation(
    bearerToken: string,
    target: SandboxAutomationOpenTarget | null,
  ): Promise<SandboxAutomationOpenFetchResult>;
  getSandboxGrants(
    bearerToken: string,
    environmentId: string | null,
    hostId: string,
  ): Promise<SandboxGrantsFetchResult>;
  /**
   * A team's environment id and an environment's provider counts, both from
   * authn with the user's bearer. See `host-client/sandbox-secrets.ts`.
   */
  getTeamEnvironment(
    bearerToken: string,
    teamId: string,
  ): Promise<TeamEnvironmentFetchResult>;
  replaceEnvironmentApiKey(
    bearerToken: string,
    request: EnvironmentApiKeyReplaceRequest,
  ): Promise<EnvironmentApiKeyReplaceResult>;
  getEnvironmentProviders(
    bearerToken: string,
    environmentId: string,
  ): Promise<EnvironmentProvidersFetchResult>;
  beginAuthAttempt(): void;
  onAuthCallback(handler: Listener<void>): Disposable;
}

export function buildAuthBridge(): AuthBridgeSurface {
  return {
    validateAuthTokenIdentity: (token, requestId) =>
      invokeRunnerHost(
        RunnerHostInvoke.validateAuthTokenIdentity,
        token,
        requestId,
      ) as Promise<AuthIdentityValidationResult>,

    cancelAuthTokenValidation: (requestId) =>
      invokeRunnerHost(
        RunnerHostInvoke.cancelAuthTokenValidation,
        requestId,
      ) as Promise<void>,

    listRegisteredHosts: (bearerToken, read) =>
      invokeRunnerHost(
        RunnerHostInvoke.listRegisteredHosts,
        bearerToken,
        read,
      ) as Promise<DesktopHostListFetchResult>,

    listUserSessions: (bearerToken) =>
      invokeRunnerHost(
        RunnerHostInvoke.listUserSessions,
        bearerToken,
      ) as Promise<ListUserSessionsFetchResult>,

    revokeUserSession: (bearerToken, familyId, useStepUpCredential) =>
      invokeRunnerHost(
        RunnerHostInvoke.revokeUserSession,
        bearerToken,
        familyId,
        useStepUpCredential,
      ) as Promise<RevokeUserSessionFetchResult>,

    revokeAllSessions: (bearerToken) =>
      invokeRunnerHost(
        RunnerHostInvoke.revokeAllSessions,
        bearerToken,
      ) as Promise<RevokeAllSessionsFetchResult>,

    claimWhatsNew: (bearerToken, release) =>
      invokeRunnerHost(
        RunnerHostInvoke.claimWhatsNew,
        bearerToken,
        release,
      ) as Promise<WhatsNewClaimFetchResult>,

    mintHostCredential: (bearerToken, request) =>
      invokeRunnerHost(
        RunnerHostInvoke.mintHostCredential,
        bearerToken,
        request,
      ) as Promise<MintHostCredentialFetchResult>,

    requestStepUpChallenge: (bearerToken) =>
      invokeRunnerHost(
        RunnerHostInvoke.requestStepUpChallenge,
        bearerToken,
      ) as Promise<StepUpChallengeFetchResult>,

    verifyStepUpChallenge: (bearerToken, code) =>
      invokeRunnerHost(
        RunnerHostInvoke.verifyStepUpChallenge,
        bearerToken,
        code,
      ) as Promise<RetainedStepUpVerifyFetchResult>,

    updateHostVersionPolicy: (bearerToken, hostId, input) =>
      invokeRunnerHost(
        RunnerHostInvoke.updateHostVersionPolicy,
        bearerToken,
        hostId,
        input,
      ) as Promise<UpdateHostVersionPolicyFetchResult>,

    readHostOwnership: (bearer, hostId) =>
      invokeRunnerHost(
        RunnerHostInvoke.readHostOwnership,
        bearer,
        hostId,
      ) as Promise<HostOwnershipResult>,
    listTeamComputers: (bearer, environmentId) =>
      invokeRunnerHost(
        RunnerHostInvoke.listTeamComputers,
        bearer,
        environmentId,
      ) as Promise<TeamComputersResult>,
    mintTeamComputerInstallToken: (bearerToken, environmentId) =>
      invokeRunnerHost(
        RunnerHostInvoke.mintTeamComputerInstallToken,
        bearerToken,
        environmentId,
      ) as Promise<TeamComputerInstallTokenResult>,
    releaseTeamComputer: (bearer, hostId, environmentId) =>
      invokeRunnerHost(
        RunnerHostInvoke.releaseTeamComputer,
        bearer,
        hostId,
        environmentId,
      ) as Promise<TeamComputerReleaseResult>,

    deregisterHostFromAccount: (bearerToken, hostId) =>
      invokeRunnerHost(
        RunnerHostInvoke.deregisterHostFromAccount,
        bearerToken,
        hostId,
      ) as Promise<DeregisterHostFetchResult>,

    readSoundtrackSet: () =>
      invokeRunnerHost(
        RunnerHostInvoke.readSoundtrackSet,
      ) as Promise<SoundtrackSetReadResult>,

    listSandboxSetupBuilds: (bearer, environmentId) =>
      invokeRunnerHost(
        RunnerHostInvoke.listSandboxSetupBuilds,
        bearer,
        environmentId,
      ) as SandboxSetupBuildReturn<"listSandboxSetupBuilds">,

    readSandboxSetupBuildLog: (bearer, environmentId, buildId, before) =>
      invokeRunnerHost(
        RunnerHostInvoke.readSandboxSetupBuildLog,
        bearer,
        environmentId,
        buildId,
        before,
      ) as SandboxSetupBuildReturn<"readSandboxSetupBuildLog">,

    rebuildSandboxSetup: (bearer, environmentId, approval) =>
      invokeRunnerHost(
        RunnerHostInvoke.rebuildSandboxSetup,
        bearer,
        environmentId,
        approval,
      ) as SandboxSetupBuildReturn<"rebuildSandboxSetup">,

    cancelSandboxSetupBuild: (bearer, environmentId, approval) =>
      invokeRunnerHost(
        RunnerHostInvoke.cancelSandboxSetupBuild,
        bearer,
        environmentId,
        approval,
      ) as SandboxSetupBuildReturn<"cancelSandboxSetupBuild">,

    useSandboxSetupBuild: (bearer, environmentId, buildId, turnOnCount) =>
      invokeRunnerHost(
        RunnerHostInvoke.useSandboxSetupBuild,
        bearer,
        environmentId,
        buildId,
        turnOnCount,
      ) as SandboxSetupBuildReturn<"useSandboxSetupBuild">,

    sandboxListTransport: {
      prepare: () => invokeRunnerHost(RunnerHostInvoke.prepareSandboxList),
      send: (id, request) =>
        invokeRunnerHost(RunnerHostInvoke.sendSandboxList, id, request),
      finish: (id, outcome, patch) =>
        invokeRunnerHost(
          RunnerHostInvoke.finishSandboxList,
          id,
          outcome,
          patch,
        ),
    },
    listSandboxes: (bearerToken, read) =>
      invokeRunnerHost(
        RunnerHostInvoke.listSandboxes,
        bearerToken,
        read,
      ) as Promise<SandboxListFetchResult>,

    listEnvironments: (bearerToken) =>
      invokeRunnerHost(
        RunnerHostInvoke.listEnvironments,
        bearerToken,
      ) as Promise<EnvironmentDirectoryResult>,

    saveAutoPolicy: (bearerToken, body) =>
      invokeRunnerHost(
        RunnerHostInvoke.saveAutoPolicy,
        bearerToken,
        body,
      ) as Promise<AutoPolicySaveResult>,

    attachTaskEnvironment: (bearerToken, request) =>
      invokeRunnerHost(
        RunnerHostInvoke.attachTaskEnvironment,
        bearerToken,
        request,
      ) as Promise<TaskEnvironmentAttachmentResult>,

    botConnectorSettings: (bearerToken, request) =>
      invokeRunnerHost(
        RunnerHostInvoke.botConnectorSettings,
        bearerToken,
        request,
      ) as Promise<BotConnectorSettingsResult>,
    taskMove: (bearerToken, call) =>
      invokeRunnerHost(
        RunnerHostInvoke.taskMove,
        bearerToken,
        call,
      ) as Promise<TaskMoveResult>,
    skillsRequest: (bearerToken, route, body) =>
      invokeRunnerHost(
        RunnerHostInvoke.skillsRequest,
        bearerToken,
        route,
        body,
      ) as Promise<SkillsRequestResult>,
    a2aReviewRequest: (bearerToken, route, body) =>
      invokeRunnerHost(
        RunnerHostInvoke.a2aReviewRequest,
        bearerToken,
        route,
        body,
      ) as Promise<A2aReviewRequestResult>,

    getSandboxCosts: (bearerToken, timezone) =>
      invokeRunnerHost(
        RunnerHostInvoke.getSandboxCosts,
        bearerToken,
        timezone,
      ) as Promise<SandboxCostsFetchResult>,

    getSandboxCost: (bearerToken, sandboxId, timezone) =>
      invokeRunnerHost(
        RunnerHostInvoke.getSandboxCost,
        bearerToken,
        sandboxId,
        timezone,
      ) as Promise<SandboxCostFetchResult>,

    getSandbox: (bearerToken, sandboxId) =>
      invokeRunnerHost(
        RunnerHostInvoke.getSandbox,
        bearerToken,
        sandboxId,
      ) as Promise<SandboxFetchResult>,

    getSandboxBookings: (bearerToken, environmentId) =>
      invokeRunnerHost(
        RunnerHostInvoke.getSandboxBookings,
        bearerToken,
        environmentId,
      ) as Promise<SandboxBookingsFetchResult>,
    getSandboxBookingOffers: (bearerToken, environmentId) =>
      invokeRunnerHost(
        RunnerHostInvoke.getSandboxBookingOffers,
        bearerToken,
        environmentId,
      ) as Promise<SandboxBookingOffersFetchResult>,
    getSandboxCatalogue: (bearerToken, context) =>
      invokeRunnerHost(
        RunnerHostInvoke.getSandboxCatalogue,
        bearerToken,
        context,
      ) as Promise<SandboxCatalogueFetchResult>,

    getVoiceAvailability: (bearerToken) =>
      invokeRunnerHost(
        RunnerHostInvoke.getVoiceAvailability,
        bearerToken,
      ) as Promise<VoiceAvailabilityFetchResult>,

    mintVoiceSession: (bearerToken, request) =>
      invokeRunnerHost(
        RunnerHostInvoke.mintVoiceSession,
        bearerToken,
        request,
      ) as Promise<VoiceSessionMintFetchResult>,

    answerVoiceCard: (bearerToken, voiceSessionId, request) =>
      invokeRunnerHost(
        RunnerHostInvoke.answerVoiceCard,
        bearerToken,
        voiceSessionId,
        request,
      ) as Promise<VoiceAnswerFetchResult>,

    endVoiceSession: (bearerToken, voiceSessionId) =>
      invokeRunnerHost(
        RunnerHostInvoke.endVoiceSession,
        bearerToken,
        voiceSessionId,
      ) as Promise<VoiceSessionEndFetchResult>,

    setVoiceSessionLive: (live) =>
      invokeRunnerHost(
        RunnerHostInvoke.setVoiceSessionLive,
        live,
      ) as Promise<void>,

    setVoiceSessionIndicator: (indicator) =>
      invokeRunnerHost(
        RunnerHostInvoke.setVoiceSessionIndicator,
        indicator,
      ) as Promise<void>,

    getTraycerModels: (bearerToken) =>
      invokeRunnerHost(
        RunnerHostInvoke.getTraycerModels,
        bearerToken,
      ) as Promise<TraycerModelsFetchResult>,

    createSandbox: (bearerToken, request) =>
      invokeRunnerHost(
        RunnerHostInvoke.createSandbox,
        bearerToken,
        request,
      ) as Promise<SandboxCreateFetchResult>,

    destroySandbox: (bearerToken, sandboxId, onlyIfIdle, answerOnceRecorded) =>
      invokeRunnerHost(
        RunnerHostInvoke.destroySandbox,
        bearerToken,
        sandboxId,
        onlyIfIdle,
        ...(answerOnceRecorded === true ? [true] : []),
      ) as Promise<SandboxVerbFetchResult>,

    patchSandbox: (bearerToken, sandboxId, request) =>
      invokeRunnerHost(
        RunnerHostInvoke.patchSandbox,
        bearerToken,
        sandboxId,
        request,
      ) as Promise<SandboxVerbFetchResult>,

    updateSandboxVersionPolicy: (bearerToken, sandboxId, input) =>
      invokeRunnerHost(
        RunnerHostInvoke.updateSandboxVersionPolicy,
        bearerToken,
        sandboxId,
        input,
      ) as Promise<SandboxVersionPolicyFetchResult>,

    keepSandbox: (bearerToken, sandboxId) =>
      invokeRunnerHost(
        RunnerHostInvoke.keepSandbox,
        bearerToken,
        sandboxId,
      ) as Promise<SandboxVerbFetchResult>,

    runSandboxVerb: (
      bearerToken,
      sandboxId,
      verb,
      gesture,
      timeoutMs,
      waitForCapacity,
      answerOnceRecorded,
      force,
    ) =>
      invokeRunnerHost(
        RunnerHostInvoke.runSandboxVerb,
        bearerToken,
        sandboxId,
        verb,
        gesture,
        timeoutMs,
        ...((verb === "suspend" || verb === "stop") && force === true
          ? [false, answerOnceRecorded === true, true]
          : answerOnceRecorded === true
            ? [waitForCapacity === true, true]
            : waitForCapacity === true
              ? [true]
              : []),
      ) as Promise<SandboxLifecycleVerbFetchResult>,

    cancelSandboxWake: (bearerToken, sandboxId, operationId) =>
      invokeRunnerHost<SandboxCancelWakeFetchResult>(
        RunnerHostInvoke.cancelSandboxWake,
        bearerToken,
        sandboxId,
        operationId,
      ),

    getSandboxAutomation: (bearerToken, environmentId) =>
      invokeRunnerHost(
        RunnerHostInvoke.getSandboxAutomation,
        bearerToken,
        environmentId,
      ) as Promise<SandboxAutomationFetchResult>,

    openSandboxAutomation: (bearerToken, target) =>
      invokeRunnerHost(
        RunnerHostInvoke.openSandboxAutomation,
        bearerToken,
        target,
      ) as Promise<SandboxAutomationOpenFetchResult>,

    getSandboxGrants: (bearerToken, environmentId, hostId) =>
      invokeRunnerHost(
        RunnerHostInvoke.getSandboxGrants,
        bearerToken,
        environmentId,
        hostId,
      ) as Promise<SandboxGrantsFetchResult>,

    getTeamEnvironment: (bearerToken, teamId) =>
      invokeRunnerHost(
        RunnerHostInvoke.getTeamEnvironment,
        bearerToken,
        teamId,
      ) as Promise<TeamEnvironmentFetchResult>,

    replaceEnvironmentApiKey: (bearerToken, request) =>
      invokeRunnerHost(
        RunnerHostInvoke.replaceEnvironmentApiKey,
        bearerToken,
        request,
      ) as Promise<EnvironmentApiKeyReplaceResult>,

    getEnvironmentProviders: (bearerToken, environmentId) =>
      invokeRunnerHost(
        RunnerHostInvoke.getEnvironmentProviders,
        bearerToken,
        environmentId,
      ) as Promise<EnvironmentProvidersFetchResult>,

    // Desktop does not dedupe browser-return signals on URL identity, so the
    // attempt-boundary hook is a renderer-local no-op. It still exists to
    // satisfy the shared `IRunnerHost` contract.
    beginAuthAttempt: () => undefined,

    onAuthCallback: (handler) => subscribeAuthCallback(handler),
  };
}

/**
 * Main's FileTokenStore spends refreshes under its file lock and reports
 * changes through its own watcher to renderer subscribers.
 */
export interface AuthTokenStoreBridgeSurface {
  readonly retiresAccountsInMain?: true;
  get(): Promise<StoredCredentials | null>;
  getSignInStorageLow(): Promise<boolean>;
  subscribeSignInStorageLow(handler: Listener<boolean>): Disposable;
  signIn(
    tokens: StoredAuthTokens,
    identity: StoredCredentialsIdentity,
  ): Promise<SignInSaveResult>;
  rotate(expected: {
    readonly userId: string;
    readonly token: string;
  }): Promise<TokenRotateResult>;
  delete(expectedToken: string | null | undefined): Promise<"kept" | void>;
  deleteIfToken(expectedToken: string): Promise<"deleted" | "kept">;
  deleteIfAccount(
    accountId: string,
    expectedToken: string | null | undefined,
  ): Promise<AccountCredentialDeletion>;
  cancelPendingSignIn?(
    accountId: string,
    pendingToken: string,
  ): Promise<AccountCredentialDeletion>;
  subscribe(handler: Listener<TokenStoreChange>): Disposable;
  migrateLegacyCredentials(
    legacy: StoredAuthTokens,
  ): Promise<CredentialsMigrationOutcome>;
}

export function buildAuthTokenStoreBridge(): AuthTokenStoreBridgeSurface {
  return {
    retiresAccountsInMain: true,
    subscribeSignInStorageLow: (handler) =>
      subscribe<{ readonly low: boolean }>(
        RunnerHostEvent.authSignInStorageLowChanged,
        (change) => handler(change.low),
      ),
    getSignInStorageLow: () =>
      invokeRunnerHost(
        RunnerHostInvoke.authTokenStoreGetSignInStorageLow,
      ) as Promise<boolean>,
    get: () =>
      invokeRunnerHost(
        RunnerHostInvoke.authTokenStoreGet,
      ) as Promise<StoredCredentials | null>,
    signIn: (tokens, identity) =>
      invokeRunnerHost(
        RunnerHostInvoke.authTokenStoreSignIn,
        tokens,
        identity,
      ) as Promise<SignInSaveResult>,
    rotate: (expected) =>
      invokeRunnerHost(
        RunnerHostInvoke.authTokenStoreRotate,
        expected,
      ) as Promise<TokenRotateResult>,
    delete: (expectedToken) =>
      invokeRunnerHost(
        RunnerHostInvoke.authTokenStoreDelete,
        expectedToken,
      ) as Promise<"kept" | void>,
    deleteIfToken: (expectedToken) =>
      invokeRunnerHost(
        RunnerHostInvoke.authTokenStoreDeleteIfToken,
        expectedToken,
      ) as Promise<"deleted" | "kept">,
    deleteIfAccount: (accountId, expectedToken) =>
      invokeRunnerHost(
        RunnerHostInvoke.authTokenStoreDeleteIfAccount,
        accountId,
        expectedToken,
      ) as Promise<AccountCredentialDeletion>,
    cancelPendingSignIn: (accountId, pendingToken) =>
      invokeRunnerHost(
        RunnerHostInvoke.authTokenStoreCancelPendingSignIn,
        accountId,
        pendingToken,
      ) as Promise<AccountCredentialDeletion>,
    subscribe: (handler) =>
      subscribe<TokenStoreChange>(
        RunnerHostEvent.authTokenStoreChange,
        handler,
      ),
    migrateLegacyCredentials: (legacy) =>
      invokeRunnerHost(
        RunnerHostInvoke.authTokenStoreMigrateLegacy,
        legacy,
      ) as Promise<CredentialsMigrationOutcome>,
  };
}

export function buildHostTokensBridge(): HostTokensBridgeSurface {
  return {
    era: (userId) =>
      readSyncNumberFor(
        RunnerHostSync.hostTokensEra,
        userId,
        NO_ISSUED_HOST_TOKEN_ERA,
      ),
    signIn: (userId) =>
      readSyncNullableStringFor(RunnerHostSync.hostTokensSignIn, userId),
    signInEndsAt: (userId) =>
      readSyncNullableNumberFor(RunnerHostSync.hostTokensSignInEndsAt, userId),
    obtain: (userId, hostId, fresh, expectedEra, owner, replaces) =>
      invokeRunnerHost(
        RunnerHostInvoke.hostTokensObtain,
        userId,
        hostId,
        fresh,
        expectedEra,
        owner,
        replaces,
      ) as Promise<HostTokenObtainReply>,
    renew: (userId, hostIds, expectedEra) =>
      invokeRunnerHost(
        RunnerHostInvoke.hostTokensRenew,
        userId,
        hostIds,
        expectedEra,
      ) as Promise<HostTokenRenewReply>,
    adopt: (userId, hostId, token, expectedEra, owner) =>
      invokeRunnerHost(
        RunnerHostInvoke.hostTokensAdopt,
        userId,
        hostId,
        token,
        expectedEra,
        owner,
      ) as Promise<HostTokenAdoptReply>,
    forgetUser: (userId) =>
      invokeRunnerHost(
        RunnerHostInvoke.hostTokensForgetUser,
        userId,
      ) as Promise<HostTokenEraReply>,
    snapshot: () =>
      invokeRunnerHost(
        RunnerHostInvoke.hostTokensSnapshot,
      ) as Promise<HostTokenSnapshotReply>,
    subscribe: (handler) =>
      subscribe<HostTokenBridgeChange>(
        RunnerHostEvent.hostTokensChange,
        handler,
      ),
  };
}

export interface AuthSessionBridgeSurface {
  get(): Promise<DesktopAuthProjection>;
  restoreLocal(
    expected: DesktopLocalAuthSessionExpected,
  ): Promise<DesktopLocalAuthSessionRestoreResult>;
  /**
   * Main verifies the bearer before adopting it, so a set can be REFUSED -
   * the renderer is told why rather than silently believing it landed.
   */
  set(
    snapshot: DesktopAuthSessionSnapshot,
  ): Promise<DesktopAuthSessionSetResult>;
  /**
   * Withdraws main's verification of the held session without replacing it -
   * the renderer's terminal verdict loss, which `set` cannot carry: the
   * nearest status it flattens to would sign sibling windows out.
   * `revocation` is passed on to the other windows (`onVerificationRevoked`).
   */
  revoke(rejectedToken: string, revocation: "user-epoch" | null): Promise<void>;
  onChange(handler: Listener<DesktopAuthSessionSnapshot>): Disposable;
  /**
   * The verdict-loss edge, fanned to every window - including the one that
   * raised it. Separate from `onChange` because main answers a revoke by
   * republishing the SAME snapshot, which every window's latch reads as an
   * echo; a sibling that only listens to `onChange` therefore never learns
   * its bearer was refused. Carries that bearer so each window fences the
   * demotion to the session it actually holds, and the revocation scope so a
   * "sign out everywhere" reaches every window as one.
   */
  onVerificationRevoked(
    handler: (rejectedToken: string, revocation: "user-epoch" | null) => void,
  ): Disposable;
  onPresentation(handler: Listener<DesktopAuthPresentation>): Disposable;
  onAccountRetired(handler: Listener<DesktopAccountRetirement>): Disposable;
}

export function buildAuthSessionBridge(): AuthSessionBridgeSurface {
  return {
    restoreLocal: (expected) =>
      invokeRunnerHost(
        RunnerHostInvoke.authSessionRestoreLocal,
        expected,
      ) as Promise<DesktopLocalAuthSessionRestoreResult>,
    get: () =>
      invokeRunnerHost(
        RunnerHostInvoke.authSessionGet,
      ) as Promise<DesktopAuthProjection>,
    set: (snapshot) =>
      invokeRunnerHost(
        RunnerHostInvoke.authSessionSet,
        snapshot,
      ) as Promise<DesktopAuthSessionSetResult>,
    revoke: (rejectedToken, revocation) =>
      invokeRunnerHost(
        RunnerHostInvoke.authSessionRevoke,
        rejectedToken,
        revocation,
      ) as Promise<void>,
    onChange: (handler) =>
      subscribe<DesktopAuthSessionSnapshot>(
        RunnerHostEvent.authSessionChange,
        handler,
      ),
    onVerificationRevoked: (handler) =>
      subscribe<DesktopAuthVerificationRevoked>(
        RunnerHostEvent.authVerificationRevoked,
        (revoked) => {
          handler(revoked.token, revoked.revocation);
        },
      ),
    onPresentation: (handler) =>
      subscribe<DesktopAuthPresentation>(
        RunnerHostEvent.authPresentation,
        handler,
      ),
    onAccountRetired: (handler) =>
      subscribe<DesktopAccountRetirement>(
        RunnerHostEvent.authAccountRetired,
        handler,
      ),
  };
}
