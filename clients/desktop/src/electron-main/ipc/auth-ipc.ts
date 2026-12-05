import {
  createSandboxSetupBuildCalls,
  sandboxSetupApprovalSchema,
} from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { readSandboxCostsForAccount } from "@traycer-clients/shared/host-client/sandbox-cost-list";
import { readHostOwnershipViaHttp } from "@traycer-clients/shared/host-client/host-ownership";
import type { HostToken } from "@traycer-clients/shared/auth/host-token-store";
import type {
  HostTokenMintOutcome,
  HostTokenRenewal,
} from "@traycer-clients/shared/auth/host-token-source";
import { readAccessTokenFamilyId } from "@traycer-clients/shared/auth/jwt-exp";
import { forgetHostTokensOnSignOut } from "@traycer-clients/shared/auth/host-token-sign-out";
import { startHostTokenRenewals } from "@traycer-clients/shared/auth/host-token-renewals";
import { listTeamComputersViaHttp } from "@traycer-clients/shared/host-client/team-computers";
import { mintTeamComputerInstallTokenViaHttp } from "@traycer-clients/shared/host-client/team-computer-install";
import { releaseTeamComputerViaHttp } from "@traycer-clients/shared/host-client/team-computer-release";
import { saveAutoPolicyViaHttp } from "@traycer-clients/shared/host-client/auto-policy-save";
import {
  attachTaskEnvironmentViaHttp,
  type TaskEnvironmentAttachmentRequest,
} from "@traycer-clients/shared/host-client/task-environment-attachment";
import { listEnvironmentsViaHttp } from "@traycer-clients/shared/host-client/environment-directory";
import {
  fetchTeamChatAutoArchiveViaHttp,
  parseTeamChatAutoArchiveSetRequest,
  putTeamChatAutoArchiveViaHttp,
  type TeamChatAutoArchiveWriteResult,
} from "@traycer-clients/shared/host-client/team-chat-auto-archive";
import { fetchEnvironmentTransport } from "@traycer-clients/shared/environment/environment-cloud";
import { sandboxCatalogueReadinessRequestSchema } from "@traycer/protocol/host/sandbox-control";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
  RunnerHostSync,
} from "../../ipc-contracts/ipc-channels";
import {
  NO_ISSUED_HOST_TOKEN_ERA,
  type HostTokenAdoptReply,
  type HostTokenEraReply,
  type HostTokenObtainOwner,
  type HostTokenObtainReply,
  type HostTokenRenewReply,
  type HostTokenSnapshotReply,
} from "../../ipc-contracts/host-token-types";
import {
  listUserSessionsViaHttp,
  mintHostCredentialViaHttp,
  requestStepUpChallengeViaHttp,
  revokeAllSessionsViaHttp,
  revokeUserSessionViaHttp,
  toRetainedStepUpVerifyResult,
  verifyStepUpChallengeViaHttp,
} from "@traycer-clients/shared/auth/devices-sessions-fetcher";
import { validateAuthTokenIdentityAccessOnly } from "@traycer-clients/shared/auth/auth-validation";
import { fetchRegisteredHostsUnpinned } from "@traycer-clients/shared/host-client/remote-fetcher";
import { applyHostKeyPins } from "@traycer-clients/shared/host-client/host-key-pin";
import { updateHostVersionPolicyViaHttp } from "@traycer-clients/shared/host-client/host-version-policy-fetcher";
import { deregisterHostViaHttp } from "@traycer-clients/shared/host-client/host-deregister-fetcher";
import {
  createSandboxViaHttp,
  destroySandboxViaHttp,
  fetchSandboxCatalogueViaHttp,
  fetchSandboxCostViaHttp,
  fetchTraycerModelsViaHttp,
  getSandboxAutomationViaHttp,
  keepSandboxViaHttp,
  listSandboxesViaHttp,
  openSandboxAutomationViaHttp,
  patchSandboxViaHttp,
  runSandboxVerbViaHttp,
  updateSandboxVersionPolicyViaHttp,
} from "@traycer-clients/shared/host-client/sandbox-control";
import {
  isVoiceName,
  voiceSessionsAvailabilityViaHttp,
  voiceSessionsEndViaHttp,
  voiceSessionsMintViaHttp,
  type VoiceSelectionPolicy,
  type VoiceSessionIndicator,
  type VoiceSessionMintRequest,
} from "@traycer-clients/shared/host-client/voice-sessions";
import { voiceLiveWindows } from "../windows/voice-live-windows";
import {
  decideSecretRequestViaHttp,
  replaceEnvironmentApiKeyViaHttp,
  fetchEnvironmentProvidersViaHttp,
  fetchSandboxGrantsViaHttp,
  fetchTeamEnvironmentViaHttp,
} from "@traycer-clients/shared/host-client/sandbox-secrets";
import {
  disconnectSlackAppViaHttp,
  fetchSlackAppManifestViaHttp,
  mintSlackAppInstallUrlViaHttp,
  readSlackAppViaHttp,
  registerSlackAppViaHttp,
  setSlackAppDmsViaHttp,
} from "@traycer-clients/shared/host-client/slack-app";
import {
  deleteBotViaHttp,
  updateBotReplyModeViaHttp,
  updateBotRunSettingsViaHttp,
} from "@traycer-clients/shared/host-client/bot-setup";
import { config } from "../../config";
import type {
  DesktopAuthSessionSetResult,
  DesktopAuthSessionSnapshot,
  DesktopAuthVerificationRevoked,
} from "../../ipc-contracts/window-types";
import { createDesktopBearerVerifier } from "../auth/bearer-verifier";
import {
  createCachedIapTokenProvider,
  resolveIapKeyFilePath,
} from "../auth/iap-proxy-token";
import { log } from "../app/logger";
import {
  assertNumber,
  assertNullableString,
  assertString,
  parseBotDeleteRequest,
  parseBotUpdateReplyModeRequest,
  parseBotUpdateRunSettingsRequest,
  parseDesktopAuthSession,
  parseMintHostCredentialRequest,
  parseRequiredId,
  parseSandboxAutomationEnvironmentId,
  parseSandboxAutomationOpenTarget,
  parseSandboxCreateRequest,
  parseSandboxLifecycleVerb,
  parseSandboxVerbGesture,
  parseSandboxPatchRequest,
  parseSecretRequestDecision,
  parseSlackAppBotId,
  parseSlackAppDmsRequest,
  parseSlackAppRegisterRequest,
  parseStoredAuthTokens,
  parseStoredCredentialsIdentity,
  parseTokenRotateExpected,
  parseUpdateHostVersionPolicyInput,
  readSenderWebContentsId,
} from "./ipc-parsers";
import type { RunnerIpcBridge } from "./runner-ipc-bridge";
import { processReleasedHosts } from "@traycer-clients/shared/host-transport/released-sign-on";
import { registerLocalAuthSessionRestore } from "./local-auth-session";

const STEP_UP_EXPIRY_SKEW_MS = 5_000;

interface RetainedStepUpCredential {
  readonly accessToken: string;
  readonly expiresAtMs: number;
}

function assertBoolean(
  value: unknown,
  context: string,
): asserts value is boolean {
  if (typeof value !== "boolean") {
    throw new Error(`${context} requires a boolean argument`);
  }
}

function hostIdsOf(value: unknown): readonly string[] {
  if (!Array.isArray(value))
    throw new Error("hostTokensRenew.hostIds requires an array argument");
  return value.map((hostId: unknown) => {
    assertString(hostId, "hostTokensRenew.hostIds[]");
    return hostId;
  });
}

function ownerOf(value: unknown, context: string): HostTokenObtainOwner {
  if (typeof value !== "object" || value === null)
    throw new Error(`${context} requires an object argument`);
  const observed: unknown = Reflect.get(value, "observed");
  if (observed !== null) assertString(observed, `${context}.observed`);
  return { observed };
}

function obtainOwnerOf(value: unknown): HostTokenObtainOwner | null {
  return value === null ? null : ownerOf(value, "hostTokensObtain.owner");
}

function hostTokenOf(value: unknown): HostToken {
  if (typeof value !== "object" || value === null)
    throw new Error("hostTokensAdopt.token requires an object argument");
  const token: unknown = Reflect.get(value, "token");
  const expiresAtMs: unknown = Reflect.get(value, "expiresAtMs");
  assertString(token, "hostTokensAdopt.token.token");
  assertNumber(expiresAtMs, "hostTokensAdopt.token.expiresAtMs");
  return { token, expiresAtMs };
}

/**
 * Main mints with its own verified copy of the sign-in, coalesced per person, host
 * and refresh, so no channel here carries a sign-in token.
 */
function registerHostTokensIpc(bridge: RunnerIpcBridge): void {
  const tokens = bridge.hostTokens;
  const readSignedInUser = async (): Promise<string | null> =>
    (await bridge.authTokenStore.get())?.user.id ?? null;
  let revision = 0;
  let observed: {
    readonly userId: string;
    readonly familyId: string | null;
  } | null = null;
  const observeSession = async (): Promise<void> => {
    const started = ++revision;
    const credentials = await bridge.authTokenStore.get();
    if (started !== revision) return;
    const previous = observed;
    observed =
      credentials === null
        ? null
        : {
            userId: credentials.user.id,
            familyId: readAccessTokenFamilyId(credentials.token),
          };
    if (
      previous !== null &&
      (previous.userId !== observed?.userId ||
        previous.familyId !== observed.familyId)
    )
      await tokens.forgetSession?.(previous.userId, previous.familyId);
  };
  // A window may ask before its refreshed sign-in reaches main: the ask then waits for
  // main's next sign-in change, one per person, a newer one answering the older
  // `already-current`. One from before a sign-out answers `superseded` and never mints.
  const waitingRenewals = new Map<string, () => void>();
  const renewOnNextSignIn = (
    userId: string,
    hostIds: readonly string[],
    era: number,
  ): Promise<HostTokenRenewal> =>
    new Promise((resolve) => {
      waitingRenewals.get(userId)?.();
      const onChange = (): void => {
        bridge.authSession.off("change", onChange);
        if (waitingRenewals.get(userId) === stop)
          waitingRenewals.delete(userId);
        if (tokens.era(userId) !== era) {
          resolve({ kind: "superseded" });
          return;
        }
        tokens.renew(userId, hostIds).then(resolve, () => {
          resolve({ kind: "already-current" });
        });
      };
      const stop = (): void => {
        bridge.authSession.off("change", onChange);
        if (waitingRenewals.get(userId) === stop)
          waitingRenewals.delete(userId);
        resolve({ kind: "already-current" });
      };
      bridge.authSession.on("change", onChange);
      waitingRenewals.set(userId, stop);
    });
  bridge.disposeFns.push(() => {
    for (const stop of Array.from(waitingRenewals.values())) stop();
  });
  // Main's streams (the jar, the local inventory, native capture) outlive
  // every window, so main renews their tokens itself.
  bridge.disposeFns.push(
    startHostTokenRenewals({
      tokens,
      userId: () => {
        const session = bridge.authSession.get();
        return session.verified ? (session.profile?.userId ?? null) : null;
      },
      localHostId: () => bridge.options.host.getSnapshot()?.hostId ?? null,
      onAuthChanged: (listener) => {
        bridge.authSession.on("change", listener);
        return () => {
          bridge.authSession.off("change", listener);
        };
      },
      onLocalHostChanged: (listener) => {
        bridge.options.host.on("change", listener);
        return () => {
          bridge.options.host.off("change", listener);
        };
      },
      onSystemResumed: (listener) => bridge.onSystemResumed(listener),
    }),
  );
  // Each handler compares the era a window names and starts the source's work in one
  // step, so nothing begun in an earlier era is kept.
  bridge.handleSync(RunnerHostSync.hostTokensEra, (_event, userId: unknown) => {
    assertString(userId, "hostTokensEra.userId");
    return tokens.era(userId);
  });
  bridge.handleSync(
    RunnerHostSync.hostTokensSignIn,
    (_event, userId: unknown) => {
      assertString(userId, "hostTokensSignIn.userId");
      return tokens.signInKey(userId);
    },
  );
  bridge.handleSync(
    RunnerHostSync.hostTokensSignInEndsAt,
    (_event, userId: unknown) => {
      assertString(userId, "hostTokensSignInEndsAt.userId");
      return tokens.signInEndsAt(userId);
    },
  );
  bridge.handleInvoke(
    RunnerHostInvoke.hostTokensObtain,
    async (
      _event,
      userId: unknown,
      hostId: unknown,
      fresh: unknown,
      expectedEra: unknown,
      owner: unknown,
      replaces: unknown,
    ): Promise<HostTokenObtainReply> => {
      assertString(userId, "hostTokensObtain.userId");
      assertString(hostId, "hostTokensObtain.hostId");
      assertBoolean(fresh, "hostTokensObtain.fresh");
      assertNumber(expectedEra, "hostTokensObtain.expectedEra");
      // Absent from a caller that held nothing to replace.
      const replacing = replaces === undefined ? null : replaces;
      if (replacing !== null)
        assertString(replacing, "hostTokensObtain.replaces");
      const asked = obtainOwnerOf(owner);
      // A renewal (fresh, no owner) of a token main has since replaced, by
      // its own renewal or another window's: the newer one is the answer, and
      // nothing is minted again for a token no longer held.
      const holding = tokens.current(userId, hostId);
      const replacedBy =
        fresh &&
        asked === null &&
        replacing !== null &&
        holding !== null &&
        holding.token !== replacing
          ? holding
          : null;
      // This ask's own: nothing else records under it.
      const mintOwner =
        asked === null ? null : { hostId, observed: asked.observed };
      let outcome: HostTokenMintOutcome;
      try {
        outcome =
          tokens.era(userId) !== expectedEra
            ? { kind: "superseded" }
            : replacedBy !== null
              ? { kind: "ok", token: replacedBy }
              : await tokens.obtain(
                  userId,
                  hostId,
                  fresh,
                  mintOwner === null
                    ? { signal: null, owner: null }
                    : {
                        signal: null,
                        owner: mintOwner,
                        // Main's own observation, read at the write.
                        observedNow: () =>
                          processReleasedHosts.currentInstance(hostId).observed,
                      },
                );
      } catch (cause) {
        // A mint main's source failed and recorded as unavailable (a token it
        // could not save): the window is told what main recorded, so an
        // earlier refusal stops standing there too. Any other throw rejects.
        if (
          mintOwner === null ||
          tokens.lastFailureOf(userId, mintOwner) !== "unavailable"
        )
          throw cause;
        return {
          outcome: { kind: "unavailable", detail: "host token not saved" },
          held: false,
          recorded: true,
          signIn: tokens.signInKey(userId),
          era: tokens.era(userId),
        };
      }
      // The window installs a token only if it is the one main holds now.
      const held =
        outcome.kind === "ok" &&
        tokens.current(userId, hostId)?.token === outcome.token.token;
      // A failure main's source did not keep, for a sign-in main no longer
      // holds or an era it has left, is not the window's to record either.
      const recorded =
        mintOwner !== null &&
        (outcome.kind === "ok" ||
          tokens.lastFailureOf(userId, mintOwner) === outcome.kind);
      return {
        outcome,
        held,
        recorded,
        signIn: tokens.signInKey(userId),
        era: tokens.era(userId),
      };
    },
  );
  bridge.handleInvoke(
    RunnerHostInvoke.hostTokensRenew,
    async (
      _event,
      userId: unknown,
      hostIds: unknown,
      expectedEra: unknown,
    ): Promise<HostTokenRenewReply> => {
      assertString(userId, "hostTokensRenew.userId");
      assertNumber(expectedEra, "hostTokensRenew.expectedEra");
      const wanted = hostIdsOf(hostIds);
      if (tokens.era(userId) !== expectedEra)
        return { renewal: { kind: "superseded" }, era: tokens.era(userId) };
      const renewal = await tokens.renew(userId, wanted);
      return {
        renewal:
          renewal.kind === "already-current"
            ? await renewOnNextSignIn(userId, wanted, expectedEra)
            : renewal,
        era: tokens.era(userId),
      };
    },
  );
  bridge.handleInvoke(
    RunnerHostInvoke.hostTokensAdopt,
    async (
      _event,
      userId: unknown,
      hostId: unknown,
      token: unknown,
      expectedEra: unknown,
      owner: unknown,
    ): Promise<HostTokenAdoptReply> => {
      assertString(userId, "hostTokensAdopt.userId");
      assertString(hostId, "hostTokensAdopt.hostId");
      assertNumber(expectedEra, "hostTokensAdopt.expectedEra");
      const { observed } = ownerOf(owner, "hostTokensAdopt.owner");
      // What main can know of the window's attempt: the host process it was
      // for, compared with the one main observes now, in the step that writes.
      // A host main never observes (reached only through the relay) reads
      // `null` on both sides for life, so there only the era and the order
      // apply. Whether the window retired the attempt for another reason main
      // cannot see; the token is still this person's for this process and era.
      const kept = await tokens.adopt(
        userId,
        hostId,
        hostTokenOf(token),
        expectedEra,
        () =>
          processReleasedHosts.currentInstance(hostId).observed === observed,
      );
      return { kept, era: tokens.era(userId) };
    },
  );
  bridge.handleInvoke(
    RunnerHostInvoke.hostTokensForgetUser,
    async (_event, userId: unknown): Promise<HostTokenEraReply> => {
      assertString(userId, "hostTokensForgetUser.userId");
      if (tokens.sessionScoped === true) {
        await observeSession().catch(() => undefined);
      } else {
        await tokens.forgetUser(userId);
      }
      return { era: tokens.era(userId) };
    },
  );
  // Only the person signed in here: a window may obtain nothing for anyone
  // else. Tokens and era are read in one step, after the table is read.
  bridge.handleInvoke(
    RunnerHostInvoke.hostTokensSnapshot,
    async (): Promise<HostTokenSnapshotReply> => {
      await tokens.whenLoaded();
      const userId = (await bridge.authTokenStore.get())?.user.id ?? null;
      if (userId === null)
        return { userId, era: NO_ISSUED_HOST_TOKEN_ERA, tokens: [] };
      return {
        userId,
        era: tokens.era(userId),
        tokens: Array.from(tokens.heldFor(userId), ([hostId, token]) => ({
          hostId,
          token,
        })),
      };
    },
  );
  bridge.disposeFns.push(
    tokens.subscribe(({ userId, hostId, replaced }) => {
      bridge.fanOut(RunnerHostEvent.hostTokensChange, {
        userId,
        hostId,
        token: tokens.current(userId, hostId),
        era: tokens.era(userId),
        replaced,
      });
    }),
  );
  if (tokens.sessionScoped === true && tokens.forgetSession !== undefined) {
    const stop = bridge.authTokenStore.subscribe(() => {
      void observeSession().catch(() => undefined);
    });
    bridge.disposeFns.push(() => {
      revision += 1;
      stop();
    });
    void observeSession().catch(() => undefined);
  } else {
    bridge.disposeFns.push(
      forgetHostTokensOnSignOut(
        {
          current: readSignedInUser,
          onChange: (listener) =>
            bridge.authTokenStore.subscribe((change) => {
              listener(change.present ? change.userId : null);
            }),
        },
        tokens,
      ),
    );
  }
}

/** The renderer's attachment request, checked field by field before it is sent. */
function attachmentRequestOf(value: unknown): TaskEnvironmentAttachmentRequest {
  if (typeof value !== "object" || value === null) {
    throw new Error(
      "attachTaskEnvironment.request requires an object argument",
    );
  }
  const taskId: unknown = Reflect.get(value, "taskId");
  const environmentId: unknown = Reflect.get(value, "environmentId");
  assertString(taskId, "attachTaskEnvironment.request.taskId");
  assertString(environmentId, "attachTaskEnvironment.request.environmentId");
  return { taskId, environmentId };
}

/** The renderer's mint request, checked field by field before it is sent. */
function voiceSessionMintRequestOf(value: unknown): VoiceSessionMintRequest {
  if (typeof value !== "object" || value === null) {
    throw new Error("mintVoiceSession.request requires an object argument");
  }
  const offerSdp: unknown = Reflect.get(value, "offerSdp");
  const input: unknown = Reflect.get(value, "input");
  assertString(offerSdp, "mintVoiceSession.request.offerSdp");
  assertString(input, "mintVoiceSession.request.input");
  // Absent reads as null: a renderer that names no voice sends none.
  const voice: unknown = Reflect.get(value, "voice") ?? null;
  const voicePolicy: unknown = Reflect.get(value, "voicePolicy") ?? null;
  if (voice !== null && !isVoiceName(voice)) {
    throw new Error("mintVoiceSession.request.voice is not a voice name");
  }
  if (voicePolicy !== null && !isVoiceSelectionPolicy(voicePolicy)) {
    throw new Error("mintVoiceSession.request.voicePolicy is not a policy");
  }
  if (voicePolicy === "exact" && voice === null) {
    throw new Error("mintVoiceSession.request: the exact policy names a voice");
  }
  return { offerSdp, input, voice, voicePolicy };
}

function isVoiceSelectionPolicy(value: unknown): value is VoiceSelectionPolicy {
  return value === "fallback" || value === "exact";
}

/** The renderer's voice indicator, checked field by field. */
function voiceSessionIndicatorOf(value: unknown): VoiceSessionIndicator {
  if (typeof value !== "object" || value === null) {
    throw new Error("setVoiceSessionIndicator requires an object argument");
  }
  const muted: unknown = Reflect.get(value, "muted");
  const pausedForDictation: unknown = Reflect.get(value, "pausedForDictation");
  assertBoolean(muted, "setVoiceSessionIndicator.muted");
  assertBoolean(
    pausedForDictation,
    "setVoiceSessionIndicator.pausedForDictation",
  );
  return { muted, pausedForDictation };
}

/**
 * The identity the provisioning memo is scoped to. Only a fully signed-in
 * session names one: `signing-in` and `signed-out` both collapse to null, so a
 * sign-out clears the memo and a sign-in as the same user restores it.
 */
function signedInUserId(snapshot: DesktopAuthSessionSnapshot): string | null {
  return snapshot.status === "signed-in"
    ? (snapshot.profile?.userId ?? null)
    : null;
}

/**
 * Auth IPC handlers: token *validation* against the authn service, plus the
 * credentials-file token store (tech plan §3). Credential persistence now lives
 * in the main-process `FileTokenStore` (single machine-local file + lock/WAL),
 * reached through the `authTokenStore*` channels; the renderer's `ITokenStore`
 * is an IPC client of it. Validation stays access-only here — a token *spend*
 * happens only inside `tokenStore.rotate`, under the file lock.
 */
/**
 * The sandbox control plane, the team environment and the secret decisions:
 * the IPC the gui-app's sandbox, environment and bot surfaces call.
 */
function registerSandboxControlPlaneIpc(bridge: RunnerIpcBridge): void {
  // The sandbox control plane. traycer-server's base URL is read from the
  // baked config rather than the bridge options: it is a build constant (with
  // the same dev-only loopback override as `authnBaseUrl`), and nothing in main
  // needs to vary it per window. Each call carries the IAP proxy token a
  // staging build mints (`iap-proxy-token.ts`); every other build's provider
  // answers `null`, and its requests carry the user's bearer alone.
  const iapProxyToken = createCachedIapTokenProvider({
    keyFilePath: resolveIapKeyFilePath(process.resourcesPath),
    audience: config.iapAudience,
    fetch: globalThis.fetch,
    now: Date.now,
    warn: (message) => log.warn(message),
  });

  const sandboxSetupBuildCalls = createSandboxSetupBuildCalls(
    config.serverBaseUrl,
    iapProxyToken,
    fetchEnvironmentTransport,
  );

  bridge.handleInvoke(
    RunnerHostInvoke.listSandboxSetupBuilds,
    async (_event, bearer: unknown, environmentId: unknown) => {
      assertString(bearer, "listSandboxSetupBuilds.bearer");
      assertString(environmentId, "listSandboxSetupBuilds.environmentId");
      return sandboxSetupBuildCalls.listSandboxSetupBuilds(
        bearer,
        environmentId,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.readSandboxSetupBuildLog,
    async (
      _event,
      bearer: unknown,
      environmentId: unknown,
      buildId: unknown,
      before: unknown,
    ) => {
      assertString(bearer, "readSandboxSetupBuildLog.bearer");
      assertString(environmentId, "readSandboxSetupBuildLog.environmentId");
      assertString(buildId, "readSandboxSetupBuildLog.buildId");
      if (before !== null)
        assertString(before, "readSandboxSetupBuildLog.before");
      return sandboxSetupBuildCalls.readSandboxSetupBuildLog(
        bearer,
        environmentId,
        buildId,
        before,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.rebuildSandboxSetup,
    async (_event, bearer: unknown, environmentId: unknown, input: unknown) => {
      assertString(bearer, "rebuildSandboxSetup.bearer");
      assertString(environmentId, "rebuildSandboxSetup.environmentId");
      const approval = sandboxSetupApprovalSchema.parse(input);
      return sandboxSetupBuildCalls.rebuildSandboxSetup(
        bearer,
        environmentId,
        approval,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.useSandboxSetupBuild,
    async (
      _event,
      bearer: unknown,
      environmentId: unknown,
      buildId: unknown,
      turnOnCount: unknown,
    ) => {
      assertString(bearer, "useSandboxSetupBuild.bearer");
      assertString(environmentId, "useSandboxSetupBuild.environmentId");
      assertString(buildId, "useSandboxSetupBuild.buildId");
      assertNumber(turnOnCount, "useSandboxSetupBuild.turnOnCount");
      return sandboxSetupBuildCalls.useSandboxSetupBuild(
        bearer,
        environmentId,
        buildId,
        turnOnCount,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.listSandboxes,
    async (_event, bearerToken: unknown) => {
      assertString(bearerToken, "listSandboxes.bearerToken");
      return listSandboxesViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.listEnvironments,
    async (_event, bearerToken: unknown) => {
      assertString(bearerToken, "listEnvironments.bearerToken");
      return listEnvironmentsViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        fetchEnvironmentTransport,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.saveAutoPolicy,
    async (_event, bearerToken: unknown, body: unknown) => {
      assertString(bearerToken, "saveAutoPolicy.bearerToken");
      assertString(body, "saveAutoPolicy.body");
      return saveAutoPolicyViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        fetchEnvironmentTransport,
        body,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.attachTaskEnvironment,
    async (_event, bearerToken: unknown, request: unknown) => {
      assertString(bearerToken, "attachTaskEnvironment.bearerToken");
      return attachTaskEnvironmentViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        fetchEnvironmentTransport,
        attachmentRequestOf(request),
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.getSandboxCosts,
    async (_event, bearerToken: unknown) => {
      assertString(bearerToken, "getSandboxCosts.bearerToken");
      const session = bridge.authSession.get();
      if (
        !session.verified ||
        session.profile === null ||
        session.token !== bearerToken
      ) {
        return { kind: "unauthorized" };
      }
      return readSandboxCostsForAccount(
        config.serverBaseUrl,
        await iapProxyToken(),
        {
          userId: session.profile.userId,
          bearerToken,
          isCurrent: () => bridge.authSession.get() === session,
        },
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.getSandboxCost,
    async (_event, bearerToken: unknown, sandboxId: unknown) => {
      assertString(bearerToken, "getSandboxCost.bearerToken");
      assertString(sandboxId, "getSandboxCost.sandboxId");
      return fetchSandboxCostViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        sandboxId,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.getSandboxCatalogue,
    async (_event, bearerToken: unknown, context: unknown) => {
      assertString(bearerToken, "getSandboxCatalogue.bearerToken");
      const request =
        context == null
          ? null
          : sandboxCatalogueReadinessRequestSchema.parse(context);
      return fetchSandboxCatalogueViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        request,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.getVoiceAvailability,
    async (_event, bearerToken: unknown) => {
      assertString(bearerToken, "getVoiceAvailability.bearerToken");
      return voiceSessionsAvailabilityViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.setVoiceSessionLive,
    (event, live: unknown) => {
      assertBoolean(live, "setVoiceSessionLive.live");
      const windowId = bridge.resolveSenderWindowId(event);
      if (windowId === null) return Promise.resolve();
      voiceLiveWindows.set(windowId, live);
      return Promise.resolve();
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.setVoiceSessionIndicator,
    (event, indicator: unknown) => {
      const checked = voiceSessionIndicatorOf(indicator);
      const windowId = bridge.resolveSenderWindowId(event);
      if (windowId === null) return Promise.resolve();
      voiceLiveWindows.setIndicator(windowId, checked);
      return Promise.resolve();
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.mintVoiceSession,
    async (_event, bearerToken: unknown, request: unknown) => {
      assertString(bearerToken, "mintVoiceSession.bearerToken");
      return voiceSessionsMintViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        voiceSessionMintRequestOf(request),
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.endVoiceSession,
    async (_event, bearerToken: unknown, voiceSessionId: unknown) => {
      assertString(bearerToken, "endVoiceSession.bearerToken");
      assertString(voiceSessionId, "endVoiceSession.voiceSessionId");
      return voiceSessionsEndViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        voiceSessionId,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.getTraycerModels,
    async (_event, bearerToken: unknown) => {
      assertString(bearerToken, "getTraycerModels.bearerToken");
      return fetchTraycerModelsViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.getTeamChatAutoArchive,
    async (_event, bearerToken: unknown, teamId: unknown) => {
      assertString(bearerToken, "getTeamChatAutoArchive.bearerToken");
      assertString(teamId, "getTeamChatAutoArchive.teamId");
      return fetchTeamChatAutoArchiveViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        fetchEnvironmentTransport,
        teamId,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.setTeamChatAutoArchive,
    async (
      _event,
      bearerToken: unknown,
      teamId: unknown,
      request: unknown,
    ): Promise<TeamChatAutoArchiveWriteResult> => {
      assertString(bearerToken, "setTeamChatAutoArchive.bearerToken");
      assertString(teamId, "setTeamChatAutoArchive.teamId");
      const parsedRequest = parseTeamChatAutoArchiveSetRequest(request);
      if (parsedRequest === null) return { kind: "failed" };
      return putTeamChatAutoArchiveViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        fetchEnvironmentTransport,
        teamId,
        parsedRequest,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.createSandbox,
    async (_event, bearerToken: unknown, request: unknown) => {
      assertString(bearerToken, "createSandbox.bearerToken");
      const parsedRequest = parseSandboxCreateRequest(request);
      return createSandboxViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        parsedRequest,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.destroySandbox,
    async (
      _event,
      bearerToken: unknown,
      sandboxId: unknown,
      onlyIfIdle: unknown,
    ) => {
      assertString(bearerToken, "destroySandbox.bearerToken");
      assertString(sandboxId, "destroySandbox.sandboxId");
      const idle = onlyIfIdle === undefined ? false : onlyIfIdle;
      assertBoolean(idle, "destroySandbox.onlyIfIdle");
      return destroySandboxViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        sandboxId,
        idle,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.patchSandbox,
    async (
      _event,
      bearerToken: unknown,
      sandboxId: unknown,
      request: unknown,
    ) => {
      assertString(bearerToken, "patchSandbox.bearerToken");
      assertString(sandboxId, "patchSandbox.sandboxId");
      const parsedRequest = parseSandboxPatchRequest(request);
      return patchSandboxViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        sandboxId,
        parsedRequest,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.updateSandboxVersionPolicy,
    async (
      _event,
      bearerToken: unknown,
      sandboxId: unknown,
      input: unknown,
    ) => {
      assertString(bearerToken, "updateSandboxVersionPolicy.bearerToken");
      assertString(sandboxId, "updateSandboxVersionPolicy.sandboxId");
      return updateSandboxVersionPolicyViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        sandboxId,
        parseUpdateHostVersionPolicyInput(input),
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.keepSandbox,
    async (_event, bearerToken: unknown, sandboxId: unknown) => {
      assertString(bearerToken, "keepSandbox.bearerToken");
      assertString(sandboxId, "keepSandbox.sandboxId");
      return keepSandboxViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        sandboxId,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.runSandboxVerb,
    async (
      _event,
      bearerToken: unknown,
      sandboxId: unknown,
      verb: unknown,
      gesture: unknown,
      timeoutMs: unknown,
    ) => {
      assertString(bearerToken, "runSandboxVerb.bearerToken");
      assertString(sandboxId, "runSandboxVerb.sandboxId");
      assertNumber(timeoutMs, "runSandboxVerb.timeoutMs");
      const parsedVerb = parseSandboxLifecycleVerb(verb);
      const parsedGesture = parseSandboxVerbGesture(gesture);
      return runSandboxVerbViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        sandboxId,
        parsedVerb,
        parsedGesture,
        timeoutMs,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.getSandboxAutomation,
    async (_event, bearerToken: unknown, environmentId: unknown) => {
      assertString(bearerToken, "getSandboxAutomation.bearerToken");
      const parsedEnvironmentId =
        parseSandboxAutomationEnvironmentId(environmentId);
      return getSandboxAutomationViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        parsedEnvironmentId,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.openSandboxAutomation,
    async (_event, bearerToken: unknown, target: unknown) => {
      assertString(bearerToken, "openSandboxAutomation.bearerToken");
      const parsedTarget = parseSandboxAutomationOpenTarget(target);
      return openSandboxAutomationViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        parsedTarget,
      );
    },
  );

  // A bot's Slack app, on the same server and with the same proxy token.
  const slackAppBotCalls = [
    [RunnerHostInvoke.readSlackApp, readSlackAppViaHttp],
    [RunnerHostInvoke.getSlackAppManifest, fetchSlackAppManifestViaHttp],
    [RunnerHostInvoke.mintSlackAppInstallUrl, mintSlackAppInstallUrlViaHttp],
    [RunnerHostInvoke.disconnectSlackApp, disconnectSlackAppViaHttp],
  ] as const;
  for (const [channel, viaHttp] of slackAppBotCalls) {
    bridge.handleInvoke(
      channel,
      async (_event, bearerToken: unknown, botId: unknown) => {
        assertString(bearerToken, `${channel}.bearerToken`);
        const parsedBotId = parseSlackAppBotId(botId, `${channel}.botId`);
        return viaHttp(
          config.serverBaseUrl,
          bearerToken,
          await iapProxyToken(),
          parsedBotId,
        );
      },
    );
  }

  bridge.handleInvoke(
    RunnerHostInvoke.registerSlackApp,
    async (_event, bearerToken: unknown, request: unknown) => {
      assertString(bearerToken, "registerSlackApp.bearerToken");
      const parsedRequest = parseSlackAppRegisterRequest(request);
      // The app's secrets ride in the body: sent once, following no redirect.
      return registerSlackAppViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        fetchEnvironmentTransport,
        parsedRequest,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.setSlackAppDms,
    async (_event, bearerToken: unknown, request: unknown) => {
      assertString(bearerToken, "setSlackAppDms.bearerToken");
      const parsedRequest = parseSlackAppDmsRequest(request);
      return setSlackAppDmsViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        parsedRequest,
      );
    },
  );

  // The same server and proxy token, through the transport that follows no redirect.
  bridge.handleInvoke(
    RunnerHostInvoke.updateBotRunSettings,
    async (_event, bearerToken: unknown, request: unknown) => {
      assertString(bearerToken, "updateBotRunSettings.bearerToken");
      const parsedRequest = parseBotUpdateRunSettingsRequest(request);
      return updateBotRunSettingsViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        fetchEnvironmentTransport,
        parsedRequest,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.updateBotReplyMode,
    async (_event, bearerToken: unknown, request: unknown) => {
      assertString(bearerToken, "updateBotReplyMode.bearerToken");
      const parsedRequest = parseBotUpdateReplyModeRequest(request);
      return updateBotReplyModeViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        fetchEnvironmentTransport,
        parsedRequest,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.deleteBot,
    async (_event, bearerToken: unknown, request: unknown) => {
      assertString(bearerToken, "deleteBot.bearerToken");
      const parsedRequest = parseBotDeleteRequest(request);
      return deleteBotViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        fetchEnvironmentTransport,
        parsedRequest,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.getSandboxGrants,
    async (
      _event,
      bearerToken: unknown,
      environmentId: unknown,
      hostId: unknown,
    ) => {
      assertString(bearerToken, "getSandboxGrants.bearerToken");
      assertNullableString(environmentId, "getSandboxGrants.environmentId");
      assertString(hostId, "getSandboxGrants.hostId");
      return fetchSandboxGrantsViaHttp(
        bridge.options.authnBaseUrl,
        bearerToken,
        environmentId,
        hostId,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.getTeamEnvironment,
    async (_event, bearerToken: unknown, teamId: unknown) => {
      assertString(bearerToken, "getTeamEnvironment.bearerToken");
      return fetchTeamEnvironmentViaHttp(
        bridge.options.authnBaseUrl,
        bearerToken,
        parseRequiredId(teamId, "getTeamEnvironment.teamId"),
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.replaceEnvironmentApiKey,
    async (_event, bearerToken: unknown, request: unknown) => {
      // Never throw validation details for a value that may contain a key.
      if (
        typeof bearerToken !== "string" ||
        typeof request !== "object" ||
        request === null ||
        !("environmentId" in request) ||
        typeof request.environmentId !== "string" ||
        !("profileId" in request) ||
        typeof request.profileId !== "string" ||
        !("harnessId" in request) ||
        typeof request.harnessId !== "string" ||
        !("key" in request) ||
        typeof request.key !== "string"
      )
        return { kind: "failed" };
      return replaceEnvironmentApiKeyViaHttp(
        bridge.options.authnBaseUrl,
        bearerToken,
        {
          environmentId: request.environmentId,
          profileId: request.profileId,
          harnessId: request.harnessId,
          key: request.key,
        },
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.getEnvironmentProviders,
    async (_event, bearerToken: unknown, environmentId: unknown) => {
      assertString(bearerToken, "getEnvironmentProviders.bearerToken");
      return fetchEnvironmentProvidersViaHttp(
        bridge.options.authnBaseUrl,
        bearerToken,
        parseRequiredId(environmentId, "getEnvironmentProviders.environmentId"),
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.decideSecretRequest,
    async (
      _event,
      bearerToken: unknown,
      environmentId: unknown,
      requestId: unknown,
      decision: unknown,
    ) => {
      assertString(bearerToken, "decideSecretRequest.bearerToken");
      assertNullableString(environmentId, "decideSecretRequest.environmentId");
      assertString(requestId, "decideSecretRequest.requestId");
      return decideSecretRequestViaHttp(
        bridge.options.authnBaseUrl,
        bearerToken,
        environmentId,
        requestId,
        parseSecretRequestDecision(decision),
      );
    },
  );
}

export function registerAuthIpc(bridge: RunnerIpcBridge): void {
  registerLocalAuthSessionRestore(bridge);
  let retainedStepUpCredential: RetainedStepUpCredential | null = null;
  /**
   * The retained step-up bearer if it is still usable, dropping an expired one
   * on the way out.
   *
   * The drop is the point. An expired token is already refused by the server, so
   * holding it grants nothing - but it is still a secret sitting in main-process
   * memory with no remaining reason to be there, kept alive until some later
   * `step-up-required`, `revokeAllSessions`, or session change happens to clear
   * it. `MockRunnerHost.activeRetainedStepUpToken` self-nulls for the same
   * reason; a closure rather than a free function is what lets this one do it
   * too, so the pair cannot drift.
   */
  const activeRetainedStepUpToken = (nowMs: number): string | null => {
    if (retainedStepUpCredential === null) {
      return null;
    }
    if (retainedStepUpCredential.expiresAtMs <= nowMs) {
      retainedStepUpCredential = null;
      return null;
    }
    return retainedStepUpCredential.accessToken;
  };

  bridge.handleInvoke(
    RunnerHostInvoke.validateAuthTokenIdentity,
    async (_event, token: unknown) => {
      assertString(token, "validateAuthTokenIdentity");
      // Access-only (§3): no refresh-on-401. A stale token comes back `rejected`
      // and the renderer routes the spend through the locked `tokenStore.rotate`.
      return validateAuthTokenIdentityAccessOnly(
        bridge.options.authnBaseUrl,
        token,
      );
    },
  );

  // Credentials-file token store (tech plan §3). The renderer's `ITokenStore` is
  // an IPC client of the main `FileTokenStore`; `rotate` performs the refresh
  // spend in main, inside the file lock.
  bridge.handleInvoke(RunnerHostInvoke.authTokenStoreGet, () => {
    return bridge.authTokenStore.get();
  });

  bridge.handleInvoke(
    RunnerHostInvoke.authTokenStoreGetSignInStorageLow,
    () => {
      return bridge.authTokenStore.getSignInStorageLow();
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.authTokenStoreSignIn,
    (_event, tokens: unknown, identity: unknown) => {
      return bridge.authTokenStore.signIn(
        parseStoredAuthTokens(tokens),
        parseStoredCredentialsIdentity(identity),
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.authTokenStoreRotate,
    (_event, expected: unknown) => {
      return bridge.authTokenStore.rotate(parseTokenRotateExpected(expected));
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.authTokenStoreDelete,
    (_event, expectedToken: unknown) => {
      if (expectedToken !== null && expectedToken !== undefined)
        assertString(expectedToken, "authTokenStoreDelete");
      return bridge.authTokenStore.delete(expectedToken);
    },
  );
  // One IPC call for the whole conditional delete: the comparison and the
  // delete run inside a single locked FileTokenStore mutation, never composed
  // from separate get/delete invokes in a renderer.
  bridge.handleInvoke(
    RunnerHostInvoke.authTokenStoreDeleteIfToken,
    (_event, expectedToken: unknown) => {
      assertString(expectedToken, "authTokenStoreDeleteIfToken");
      return bridge.authTokenStore.deleteIfToken(expectedToken);
    },
  );
  // §6 one-time legacy→file migration. The renderer decrypts its legacy
  // localStorage token pair and hands it over; main single-flights the reconcile
  // across windows. Same fail-closed `{ token, refreshToken }` parse as signIn.
  bridge.handleInvoke(
    RunnerHostInvoke.authTokenStoreMigrateLegacy,
    (_event, legacy: unknown) => {
      return bridge.authTokenStore.migrateLegacyCredentials(
        parseStoredAuthTokens(legacy),
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.listRegisteredHosts,
    async (_event, bearerToken: unknown) => {
      assertString(bearerToken, "listRegisteredHosts.bearerToken");
      // Run in main so renderer-origin CORS does not block authn-v3's
      // `GET /api/v3/hosts` (Remote Host Support §7).
      const session = bridge.authSession.get();
      if (!session.verified || session.token !== bearerToken)
        return { kind: "network-error" };
      const result = await fetchRegisteredHostsUnpinned(
        bridge.options.authnBaseUrl,
        bearerToken,
      );
      if (bridge.authSession.get() !== session)
        return { kind: "network-error" };
      if (result.kind !== "ok") return result;
      const hosts = await applyHostKeyPins(result.response.hosts);
      if (bridge.authSession.get() !== session)
        return { kind: "network-error" };
      return { kind: "ok", response: { ...result.response, hosts } };
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.updateHostVersionPolicy,
    async (_event, bearerToken: unknown, hostId: unknown, input: unknown) => {
      assertString(bearerToken, "updateHostVersionPolicy.bearerToken");
      assertString(hostId, "updateHostVersionPolicy.hostId");
      // Run in main so renderer-origin CORS does not block authn-v3's
      // `PATCH /api/v3/hosts/:hostId` (Remote Host Support §13, T16).
      return updateHostVersionPolicyViaHttp(
        bridge.options.authnBaseUrl,
        bearerToken,
        hostId,
        parseUpdateHostVersionPolicyInput(input),
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.deregisterHostFromAccount,
    async (_event, bearerToken: unknown, hostId: unknown) => {
      assertString(bearerToken, "deregisterHostFromAccount.bearerToken");
      assertString(hostId, "deregisterHostFromAccount.hostId");
      // Run in main so renderer-origin CORS does not block authn-v3's
      // `POST /api/v3/hosts/:hostId/deregister`, exactly as above.
      return deregisterHostViaHttp(
        bridge.options.authnBaseUrl,
        bearerToken,
        hostId,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.releaseTeamComputer,
    async (
      _event,
      bearer: unknown,
      hostId: unknown,
      environmentId: unknown,
    ) => {
      assertString(bearer, "releaseTeamComputer.bearer");
      assertString(hostId, "releaseTeamComputer.hostId");
      assertString(environmentId, "releaseTeamComputer.environmentId");
      return releaseTeamComputerViaHttp(
        bridge.options.authnBaseUrl,
        bearer,
        hostId,
        environmentId,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.listTeamComputers,
    async (_event, bearer: unknown, environmentId: unknown) => {
      assertString(bearer, "listTeamComputers.bearer");
      assertString(environmentId, "listTeamComputers.environmentId");
      return listTeamComputersViaHttp(
        bridge.options.authnBaseUrl,
        bearer,
        environmentId,
      );
    },
  );
  bridge.handleInvoke(
    RunnerHostInvoke.mintTeamComputerInstallToken,
    async (_event, bearer: unknown, environmentId: unknown) => {
      assertString(bearer, "mintTeamComputerInstallToken.bearer");
      assertString(environmentId, "mintTeamComputerInstallToken.environmentId");
      return mintTeamComputerInstallTokenViaHttp(
        bridge.options.authnBaseUrl,
        bearer,
        environmentId,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.readHostOwnership,
    async (_event, bearer: unknown, hostId: unknown) => {
      assertString(bearer, "readHostOwnership.bearer");
      assertString(hostId, "readHostOwnership.hostId");
      return readHostOwnershipViaHttp(
        bridge.options.authnBaseUrl,
        bearer,
        hostId,
      );
    },
  );

  registerSandboxControlPlaneIpc(bridge);
  registerHostTokensIpc(bridge);

  // Fan the owned-watcher change events out to every window (source lands in §4;
  // a live registration that never fires until then). Torn down on dispose,
  // which also disposes the underlying mutation store.
  const unsubscribeTokenStore = bridge.authTokenStore.subscribe((change) => {
    bridge.fanOut(RunnerHostEvent.authTokenStoreChange, change);
  });
  bridge.disposeFns.push(unsubscribeTokenStore);
  bridge.disposeFns.push(
    bridge.authTokenStore.subscribeSignInStorageLow((low) => {
      bridge.fanOut(RunnerHostEvent.authSignInStorageLowChanged, { low });
    }),
  );
  bridge.disposeFns.push(() => bridge.authTokenStore.dispose());

  bridge.handleInvoke(
    RunnerHostInvoke.listUserSessions,
    async (_event, bearerToken: unknown) => {
      assertString(bearerToken, "listUserSessions.bearerToken");
      // No caller signal: an `AbortSignal` cannot cross the context bridge, so
      // a renderer that cancels settles its own side (`settleOnAbort`) and this
      // GET simply runs out its bounded timeout with nobody reading the reply.
      return listUserSessionsViaHttp(
        bridge.options.authnBaseUrl,
        bearerToken,
        null,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.revokeUserSession,
    async (
      _event,
      bearerToken: unknown,
      familyId: unknown,
      useStepUpCredential: unknown,
    ) => {
      assertString(bearerToken, "revokeUserSession.bearerToken");
      assertString(familyId, "revokeUserSession.familyId");
      assertBoolean(
        useStepUpCredential,
        "revokeUserSession.useStepUpCredential",
      );
      const stepUpToken = useStepUpCredential
        ? activeRetainedStepUpToken(Date.now())
        : null;
      const result = await revokeUserSessionViaHttp(
        bridge.options.authnBaseUrl,
        stepUpToken ?? bearerToken,
        familyId,
      );
      if (result.kind === "step-up-required" && useStepUpCredential) {
        retainedStepUpCredential = null;
      }
      return result;
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.revokeAllSessions,
    async (_event, bearerToken: unknown) => {
      assertString(bearerToken, "revokeAllSessions.bearerToken");
      const stepUpToken = activeRetainedStepUpToken(Date.now());
      const result = await revokeAllSessionsViaHttp(
        bridge.options.authnBaseUrl,
        stepUpToken ?? bearerToken,
      );
      retainedStepUpCredential = null;
      return result;
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.mintHostCredential,
    async (_event, bearerToken: unknown, request: unknown) => {
      assertString(bearerToken, "mintHostCredential.bearerToken");
      // The caller's own bearer, never the retained step-up credential. The
      // mint is not step-up gated, so substituting one here would have let an
      // IPC caller spend a step-up bearer for a dialog nobody ever saw.
      return mintHostCredentialViaHttp(
        bridge.options.authnBaseUrl,
        bearerToken,
        parseMintHostCredentialRequest(request),
        null,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.requestStepUpChallenge,
    async (_event, bearerToken: unknown) => {
      assertString(bearerToken, "requestStepUpChallenge.bearerToken");
      return requestStepUpChallengeViaHttp(
        bridge.options.authnBaseUrl,
        bearerToken,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.verifyStepUpChallenge,
    async (_event, bearerToken: unknown, code: unknown) => {
      assertString(bearerToken, "verifyStepUpChallenge.bearerToken");
      assertString(code, "verifyStepUpChallenge.code");
      const result = await verifyStepUpChallengeViaHttp(
        bridge.options.authnBaseUrl,
        bearerToken,
        code,
      );
      if (result.kind === "ok") {
        retainedStepUpCredential = {
          accessToken: result.response.access_token,
          expiresAtMs:
            Date.now() +
            Math.max(
              0,
              result.response.expires_in * 1_000 - STEP_UP_EXPIRY_SKEW_MS,
            ),
        };
      }
      return toRetainedStepUpVerifyResult(result);
    },
  );

  bridge.handleInvoke(RunnerHostInvoke.authSessionGet, () => {
    return bridge.authSession.get();
  });

  // Verification happens HERE, at the set, and not at the reads: main derives
  // the jar plane's bearer and userId from this session, so a shape-only parse
  // would let any renderer name the account main then speaks for.
  const bearerVerifier = createDesktopBearerVerifier({
    authnBaseUrl: bridge.options.authnBaseUrl,
    fetchImpl: (input, init) => fetch(input, init),
    now: () => Date.now(),
  });

  bridge.handleInvoke(
    RunnerHostInvoke.authSessionSet,
    async (_event, snapshot: unknown): Promise<DesktopAuthSessionSetResult> => {
      const parsed = parseDesktopAuthSession(snapshot);
      if (parsed.token === null || parsed.profile === null) {
        // No bearer to verify: signing-in and signed-out are the renderer's
        // own UX states and carry nothing main can be made to speak for.
        bridge.authSession.set(parsed);
        return { outcome: "accepted" };
      }
      // Taken before the await: this set is the newest intent from here until
      // another begins, and the JWKS round-trip is where a sibling window's
      // set (or sign-out) can overtake it. The commit below is dropped if a
      // newer one COMMITTED meanwhile - a newer set that was refused, or is
      // still verifying, supersedes nothing (`DesktopAuthSession.setVerified`).
      const generation = bridge.authSession.beginSet();
      const reason = await bearerVerifier.verify(
        parsed.token,
        parsed.profile.userId,
      );
      if (reason !== null) {
        // The previous session - possibly a verified one - stays exactly as it
        // was. The reason is a statement about the token, never about who sent
        // it, so it is the whole of what this line may carry.
        log.warn("[auth] refused an unverifiable auth session", { reason });
        return { outcome: "refused", reason };
      }
      // Reported, not swallowed: an `accepted` for a set main did not install
      // would leave the sender believing main holds what it sent.
      return bridge.authSession.setVerified(parsed, generation)
        ? { outcome: "accepted" }
        : { outcome: "superseded" };
    },
  );

  // The renderer's terminal verdict loss. Not a session transition - the
  // session main holds stays as it is and fans out unchanged - only the
  // verification behind it goes, which is what the jar plane reads. The
  // revoke names the bearer it is about: windows' IPC is unordered, so one
  // that arrives after a sibling's fresh sign-in must not strip THAT session
  // (`DesktopAuthSession.revokeVerification`). A revoke without a bearer
  // names nothing and is dropped. The revocation scope rides along for the
  // other windows only; main's own withdrawal does not depend on it.
  bridge.handleInvoke(
    RunnerHostInvoke.authSessionRevoke,
    (_event, rejectedToken: unknown, revocation: unknown) => {
      if (typeof rejectedToken !== "string") return;
      bridge.authSession.revokeVerification(rejectedToken);
      // Withdrawing main's verification protects what MAIN speaks for. It
      // does nothing for the other renderers: the fan-out above republishes
      // the same snapshot, every window's latch discards it as an echo, and
      // their auth stores keep reading `signed-in` and dispatching cloud work
      // on the bearer authn has already refused - until each happens to
      // revalidate on its own. This is the edge that tells them, on its own
      // channel and naming the bearer so each can fence it. The originating
      // window included: its own demotion has already run, and re-ingesting a
      // bearer it no longer holds verified is a no-op there.
      const revoked: DesktopAuthVerificationRevoked = {
        token: rejectedToken,
        revocation: revocation === "user-epoch" ? "user-epoch" : null,
      };
      bridge.fanOut(RunnerHostEvent.authVerificationRevoked, revoked);
    },
  );

  const onAuthSessionChange = (snapshot: DesktopAuthSessionSnapshot): void => {
    retainedStepUpCredential = null;
    bridge.fanOut(RunnerHostEvent.authSessionChange, snapshot);
  };
  bridge.authSession.on("change", onAuthSessionChange);
  bridge.disposeFns.push(() => {
    bridge.authSession.off("change", onAuthSessionChange);
  });

  bridge.fanOut(RunnerHostEvent.authSessionChange, bridge.authSession.get());
}
