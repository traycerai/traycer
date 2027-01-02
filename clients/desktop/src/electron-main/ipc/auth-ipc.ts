import type { IpcMainInvokeEvent } from "electron";
import { z } from "zod";
import { hostOwnerPrincipalSchema } from "@traycer/protocol/host/host-status";
import { captureDirectorySession } from "@traycer-clients/shared/host-client/ordered-directory";
import { HostDelivery, hostDocument } from "./host-delivery";
import { duringHostPolicyWrite } from "../host/automatic-update-policy";
import { listVolume } from "@traycer/protocol/common/list-volume";
import {
  BASE_COUNT,
  BASE_TOTAL_BYTES,
} from "@traycer/protocol/common/list-check";
import { ListCheckReader } from "@traycer/protocol/common/list-check-reader";
import {
  isListRead,
  ListReadActivity,
} from "@traycer/protocol/common/list-read";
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
import {
  taskMoveCallSchema,
  taskMoveViaHttp,
  type TaskMoveCall,
} from "@traycer-clients/shared/host-client/task-move";
import { listEnvironmentsViaHttp } from "@traycer-clients/shared/host-client/environment-directory";
import {
  botConnectorSettingsRequestSchema,
  botConnectorSettingsViaHttp,
  type BotConnectorSettingsRequest,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import {
  isSkillsRoute,
  skillsRequestViaHttp,
} from "@traycer-clients/shared/host-client/skills-request";
import {
  isA2aReviewRoute,
  a2aReviewRequestViaHttp,
} from "@traycer-clients/shared/host-client/a2a-review-request";
import { fetchEnvironmentTransport } from "@traycer-clients/shared/environment/environment-cloud";
import {
  sandboxCancelWakeRequestSchema,
  sandboxCatalogueReadinessRequestSchema,
} from "@traycer/protocol/host/sandbox-control";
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
  claimWhatsNewViaHttp,
  revokeAllSessionsViaHttp,
  revokeUserSessionViaHttp,
  toRetainedStepUpVerifyResult,
  verifyStepUpChallengeViaHttp,
} from "@traycer-clients/shared/auth/devices-sessions-fetcher";
import { validateAuthTokenIdentityAccessOnly } from "@traycer-clients/shared/auth/auth-validation";
import type { DesktopHostListFetchResult } from "../../ipc-contracts/host-types";
import {
  watchKeyReview,
  directoryLogin,
  readDesktopDirectory,
  registeredHostList,
  releasedList,
} from "../host/registered-host-list";
import { verifyDesktopHostKey } from "../host/host-key-pins";
import {
  fetchRegisteredHostsUnpinned,
  hostRegistryUrl,
  type BlockedHost,
} from "@traycer-clients/shared/host-client/remote-fetcher";

import type { HostListItem } from "@traycer/protocol/host/host-status";
import {
  CLIENT_CAPABILITY_HOST_RECOVERY,
  registrationRevisionSchema,
} from "@traycer/protocol/framework/host-registration";
import { updateHostVersionPolicyViaHttp } from "@traycer-clients/shared/host-client/host-version-policy-fetcher";
import { deregisterHostViaHttp } from "@traycer-clients/shared/host-client/host-deregister-fetcher";
import {
  SANDBOX_ID_PATTERN,
  cancelSandboxWakeViaHttp,
  createSandboxViaHttp,
  destroySandboxViaHttp,
  type SandboxDestroyGuard,
  fetchSandboxCatalogueViaHttp,
  fetchSandboxCostViaHttp,
  fetchSandboxViaHttp,
  fetchTraycerModelsViaHttp,
  getSandboxAutomationViaHttp,
  keepSandboxViaHttp,
  listSandboxesViaHttp,
  openSandboxAutomationViaHttp,
  patchSandboxViaHttp,
  runSandboxVerbViaHttp,
  updateSandboxVersionPolicyViaHttp,
  type SandboxCancelWakeFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import {
  isVoiceName,
  voiceAnswerRequestOf,
  voiceSessionsAnswerViaHttp,
  voiceSessionsAvailabilityViaHttp,
  voiceSessionsEndViaHttp,
  voiceSessionsMintViaHttp,
  type VoiceSelectionPolicy,
  type VoiceSessionIndicator,
  type VoiceSessionMintRequest,
} from "@traycer-clients/shared/host-client/voice-sessions";
import { voiceLiveWindows } from "../windows/voice-live-windows";
import {
  replaceEnvironmentApiKeyViaHttp,
  fetchEnvironmentProvidersViaHttp,
  fetchSandboxGrantsViaHttp,
  fetchTeamEnvironmentViaHttp,
} from "@traycer-clients/shared/host-client/sandbox-secrets";
import { config } from "../../config";
import {
  createCachedIapTokenProvider,
  resolveIapKeyFilePath,
} from "../auth/iap-proxy-token";
import { log } from "../app/logger";
import {
  assertNumber,
  assertNullableString,
  assertString,
  parseMintHostCredentialRequest,
  parseRequiredId,
  parseSandboxAutomationEnvironmentId,
  parseSandboxAutomationOpenTarget,
  parseSandboxCreateRequest,
  parseSandboxLifecycleVerb,
  parseSandboxVerbGesture,
  parseSandboxPatchRequest,
  parseUpdateHostVersionPolicyInput,
} from "./ipc-parsers";
import type { RunnerIpcBridge } from "./runner-ipc-bridge";
import { processReleasedHosts } from "@traycer-clients/shared/host-transport/released-sign-on";
import { registerLocalAuthSessionRestore } from "./local-auth-session";
import { registerSandboxListIpc } from "./sandbox-list-ipc";
import { registerAuthTokenStoreIpc } from "./auth-token-store-ipc";
import {
  registerAuthSessionIpc,
  type RegisteredAuthSessionIpc,
} from "./auth-session-ipc";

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

function assertDestroyGuard(
  value: unknown,
  context: string,
): asserts value is SandboxDestroyGuard {
  if (value !== "offline" && typeof value !== "boolean") {
    throw new Error(`${context} requires a boolean or "offline" argument`);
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

const remoteBinding = z
  .object({
    registry: z.string(),
    owner: hostOwnerPrincipalSchema.nullable(),
    publicKey: z.string(),
    pqPublicKey: z.string().nullable(),
    registrationRevision: registrationRevisionSchema.optional(),
  })
  .strict();

function ownerOf(value: unknown, context: string): HostTokenObtainOwner {
  if (typeof value !== "object" || value === null)
    throw new Error(`${context} requires an object argument`);
  const observed: unknown = Reflect.get(value, "observed");
  if (observed !== null) assertString(observed, `${context}.observed`);
  const remote: unknown = Reflect.get(value, "remote");
  if (remote === undefined) return { observed };
  const { registrationRevision, ...pair } = remoteBinding.parse(remote);
  return {
    observed,
    remote:
      registrationRevision === undefined
        ? pair
        : { ...pair, registrationRevision },
  };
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
  function windowSession(
    event: IpcMainInvokeEvent,
    userId: string,
    hostId: string,
    ask: HostTokenObtainOwner | null,
  ) {
    if (!ask?.remote) return undefined;
    const origin = hostDocument(event);
    const login = directoryLogin(bridge.authSession);
    const registry = hostRegistryUrl(bridge.options.authnBaseUrl);
    if (
      !origin ||
      !login ||
      login.authority.userId !== userId ||
      ask.remote.registry !== registry
    )
      return () => false;
    const admitted = captureDirectorySession(
      login.authority,
      registry,
      hostId,
      ask.remote,
    );
    const current = () =>
      hostDocument(event) === origin &&
      processReleasedHosts.currentInstance(hostId).observed === ask.observed &&
      admitted();
    return Object.assign(current, { mayPublish: current, origin });
  }
  const readSignedInUser = async (): Promise<string | null> =>
    (await bridge.authTokenStore.get())?.user.id ?? null;
  let revision = 0;
  let observed: {
    readonly userId: string;
    readonly familyId: string | null;
  } | null = null;
  const observeSession = async (): Promise<void> => {
    const started = ++revision;
    const store = bridge.authTokenStore;
    const credentials = await (store.getSettledSignIn?.() ?? store.get());
    if (started !== revision || credentials === undefined) return;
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
      const sessionCurrent = windowSession(_event, userId, hostId, asked);
      const superseded = (): HostTokenObtainReply => ({
        outcome: { kind: "superseded" },
        held: false,
        recorded: false,
        signIn: null,
        era: tokens.era(userId),
      });
      if (sessionCurrent?.() === false) return superseded();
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
                        sessionCurrent,
                        // Main's own observation, read at the write.
                        observedNow: () =>
                          processReleasedHosts.currentInstance(hostId).observed,
                      },
                );
      } catch (cause) {
        if (sessionCurrent?.() === false) return superseded();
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
      if (sessionCurrent?.() === false) return superseded();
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
      const asked = ownerOf(owner, "hostTokensAdopt.owner");
      const sessionCurrent = windowSession(_event, userId, hostId, asked);
      const kept =
        sessionCurrent?.() !== false &&
        (await tokens.adopt(
          userId,
          hostId,
          hostTokenOf(token),
          expectedEra,
          sessionCurrent ??
            (() =>
              processReleasedHosts.currentInstance(hostId).observed ===
              asked.observed),
        ));
      return {
        kept: kept && sessionCurrent?.() !== false,
        era: tokens.era(userId),
      };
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
    async (_event, capability: unknown): Promise<HostTokenSnapshotReply> => {
      const support = capability === "session" ? { guarded: true } : {};
      await tokens.whenLoaded();
      const userId = (await bridge.authTokenStore.get())?.user.id ?? null;
      if (userId === null)
        return {
          ...support,
          userId,
          era: NO_ISSUED_HOST_TOKEN_ERA,
          tokens: [],
        };
      return {
        userId,
        era: tokens.era(userId),
        ...support,
        tokens: Array.from(tokens.heldFor(userId), ([hostId, token]) => ({
          hostId,
          token,
        })),
      };
    },
  );
  bridge.disposeFns.push(
    tokens.subscribe(({ userId, hostId, replaced, origin }) => {
      const change = {
        userId,
        hostId,
        token: tokens.current(userId, hostId),
        era: tokens.era(userId),
        replaced,
      };
      bridge.fanOut(
        RunnerHostEvent.hostTokensChange,
        origin ? HostDelivery.except(change, origin) : change,
      );
    }),
  );
  if (tokens.sessionScoped === true && tokens.forgetSession !== undefined) {
    const observeChange = (): void => {
      void observeSession().catch(() => undefined);
    };
    const stop = bridge.authTokenStore.subscribe(observeChange);
    bridge.authSession.on("change", observeChange);
    bridge.disposeFns.push(() => {
      revision += 1;
      bridge.authSession.off("change", observeChange);
      stop();
    });
    observeChange();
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

function botConnectorSettingsRequestOf(
  value: unknown,
): BotConnectorSettingsRequest {
  const parsed = botConnectorSettingsRequestSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error("botConnectorSettings.request is not a known call");
  }
  return parsed.data;
}

function taskMoveCallOf(value: unknown): TaskMoveCall {
  const parsed = taskMoveCallSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error("taskMove.call is not a known call");
  }
  return parsed.data;
}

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

function voiceSessionIndicatorOf(value: unknown): VoiceSessionIndicator {
  if (typeof value !== "object" || value === null) {
    throw new Error("setVoiceSessionIndicator requires an object argument");
  }
  const muted: unknown = Reflect.get(value, "muted");
  assertBoolean(muted, "setVoiceSessionIndicator.muted");
  return { muted };
}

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

  registerSandboxListIpc(bridge, config.serverBaseUrl, iapProxyToken);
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
    RunnerHostInvoke.cancelSandboxSetupBuild,
    async (_event, bearer: unknown, environmentId: unknown, input: unknown) => {
      assertString(bearer, "cancelSandboxSetupBuild.bearer");
      assertString(environmentId, "cancelSandboxSetupBuild.environmentId");
      const approval = sandboxSetupApprovalSchema.parse(input);
      return sandboxSetupBuildCalls.cancelSandboxSetupBuild(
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
    async (_event, bearerToken: unknown, read: unknown) => {
      assertString(bearerToken, "listSandboxes.bearerToken");
      return listSandboxesViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        isListRead(read) ? read : "desktop-window:user-action",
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
    RunnerHostInvoke.botConnectorSettings,
    async (_event, bearerToken: unknown, request: unknown) => {
      assertString(bearerToken, "botConnectorSettings.bearerToken");
      return botConnectorSettingsViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        fetchEnvironmentTransport,
        botConnectorSettingsRequestOf(request),
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.taskMove,
    async (_event, bearerToken: unknown, call: unknown) => {
      assertString(bearerToken, "taskMove.bearerToken");
      return taskMoveViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        fetchEnvironmentTransport,
        taskMoveCallOf(call),
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.skillsRequest,
    async (_event, bearerToken: unknown, route: unknown, body: unknown) => {
      assertString(bearerToken, "skillsRequest.bearerToken");
      // The window names a route, never an address: anything else is refused here.
      if (!isSkillsRoute(route))
        throw new Error("skillsRequest.route is not a skills route");
      if (typeof body !== "object" || body === null)
        throw new Error("skillsRequest.body requires an object argument");
      return skillsRequestViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        fetchEnvironmentTransport,
        route,
        body,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.a2aReviewRequest,
    async (_event, bearerToken: unknown, route: unknown, body: unknown) => {
      assertString(bearerToken, "a2aReviewRequest.bearerToken");
      // The window names a route, never an address: anything else is refused here.
      if (!isA2aReviewRoute(route))
        throw new Error("a2aReviewRequest.route is not a review route");
      if (typeof body !== "object" || body === null)
        throw new Error("a2aReviewRequest.body requires an object argument");
      return a2aReviewRequestViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        fetchEnvironmentTransport,
        route,
        body,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.getSandboxCosts,
    async (_event, bearerToken: unknown, timezone: unknown) => {
      assertString(bearerToken, "getSandboxCosts.bearerToken");
      let validatedTimezone: string | null = null;
      if (timezone !== undefined && timezone !== null) {
        assertString(timezone, "getSandboxCosts.timezone");
        validatedTimezone = timezone;
      }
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
        validatedTimezone,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.getSandboxCost,
    async (
      _event,
      bearerToken: unknown,
      sandboxId: unknown,
      timezone: unknown,
    ) => {
      assertString(bearerToken, "getSandboxCost.bearerToken");
      assertString(sandboxId, "getSandboxCost.sandboxId");
      let validatedTimezone: string | null = null;
      if (timezone !== undefined && timezone !== null) {
        assertString(timezone, "getSandboxCost.timezone");
        validatedTimezone = timezone;
      }
      return fetchSandboxCostViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        sandboxId,
        validatedTimezone,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.getSandbox,
    async (_event, bearerToken: unknown, sandboxId: unknown) => {
      assertString(bearerToken, "getSandbox.bearerToken");
      assertString(sandboxId, "getSandbox.sandboxId");
      return fetchSandboxViaHttp(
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
    RunnerHostInvoke.answerVoiceCard,
    async (
      _event,
      bearerToken: unknown,
      voiceSessionId: unknown,
      request: unknown,
    ) => {
      assertString(bearerToken, "answerVoiceCard.bearerToken");
      assertString(voiceSessionId, "answerVoiceCard.voiceSessionId");
      const checked = voiceAnswerRequestOf(request);
      if (checked === null) {
        throw new Error("answerVoiceCard.request is not a card and its words");
      }
      return voiceSessionsAnswerViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        voiceSessionId,
        checked,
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
      answerOnceRecorded: unknown,
    ) => {
      assertString(bearerToken, "destroySandbox.bearerToken");
      assertString(sandboxId, "destroySandbox.sandboxId");
      const guard = onlyIfIdle === undefined ? false : onlyIfIdle;
      assertDestroyGuard(guard, "destroySandbox.onlyIfIdle");
      if (answerOnceRecorded !== undefined)
        assertBoolean(answerOnceRecorded, "destroySandbox.answerOnceRecorded");
      const args = [
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        sandboxId,
        guard,
      ] as const;
      return answerOnceRecorded === true
        ? destroySandboxViaHttp(...args, true)
        : destroySandboxViaHttp(...args);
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
      waitForCapacity: unknown,
      answerOnceRecorded: unknown,
      force: unknown,
    ) => {
      assertString(bearerToken, "runSandboxVerb.bearerToken");
      assertString(sandboxId, "runSandboxVerb.sandboxId");
      assertNumber(timeoutMs, "runSandboxVerb.timeoutMs");
      const parsedVerb = parseSandboxLifecycleVerb(verb);
      const parsedGesture = parseSandboxVerbGesture(gesture);
      if (waitForCapacity !== undefined)
        assertBoolean(waitForCapacity, "runSandboxVerb.waitForCapacity");
      if (answerOnceRecorded !== undefined)
        assertBoolean(answerOnceRecorded, "runSandboxVerb.answerOnceRecorded");
      if (force !== undefined) assertBoolean(force, "runSandboxVerb.force");
      const args = [
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        sandboxId,
        parsedVerb,
        parsedGesture,
        timeoutMs,
      ] as const;
      const wait =
        waitForCapacity === true &&
        (parsedVerb === "start" || parsedVerb === "resume");
      if ((parsedVerb === "suspend" || parsedVerb === "stop") && force === true)
        return runSandboxVerbViaHttp(
          ...args,
          false,
          answerOnceRecorded === true,
          true,
        );
      return answerOnceRecorded === true
        ? runSandboxVerbViaHttp(...args, wait, true)
        : wait
          ? runSandboxVerbViaHttp(...args, true)
          : runSandboxVerbViaHttp(...args);
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.cancelSandboxWake,
    async (
      _event,
      bearerToken: unknown,
      sandboxId: unknown,
      operationId: unknown,
    ): Promise<SandboxCancelWakeFetchResult> => {
      assertString(bearerToken, "cancelSandboxWake.bearerToken");
      // The runner host's calls answer a failure as a result, as the HTTP
      // helper does for the same ids; a throw would reject the renderer's call.
      if (
        typeof sandboxId !== "string" ||
        !SANDBOX_ID_PATTERN.test(sandboxId)
      ) {
        return {
          kind: "network-error",
          detail: "the sandbox id is not one the control plane mints",
        };
      }
      const request = sandboxCancelWakeRequestSchema.safeParse({ operationId });
      if (!request.success) {
        return { kind: "network-error", detail: "invalid wake operation id" };
      }
      return cancelSandboxWakeViaHttp(
        config.serverBaseUrl,
        bearerToken,
        await iapProxyToken(),
        sandboxId,
        request.data.operationId,
        null,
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
      // An older renderer names no computer, which authn answers as before.
      const expectedHostId =
        "expectedHostId" in request ? request.expectedHostId : null;
      if (expectedHostId !== null && typeof expectedHostId !== "string")
        return { kind: "failed" };
      return replaceEnvironmentApiKeyViaHttp(
        bridge.options.authnBaseUrl,
        bearerToken,
        {
          environmentId: request.environmentId,
          profileId: request.profileId,
          harnessId: request.harnessId,
          key: request.key,
          expectedHostId,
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
}

/**
 * Auth IPC handlers: token *validation* against the authn service, plus the
 * credentials-file token store (tech plan §3). Credential persistence now lives
 * in the main-process `FileTokenStore` (single machine-local file + lock/WAL),
 * reached through the `authTokenStore*` channels; the renderer's `ITokenStore`
 * is an IPC client of it. Validation stays access-only here — a token *spend*
 * happens only inside `tokenStore.rotate`, under the file lock.
 */
export function registerAuthIpc(
  bridge: RunnerIpcBridge,
): RegisteredAuthSessionIpc {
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
   * it.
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

  // An `AbortSignal` cannot cross the context bridge, so the renderer names
  // each validation and cancels it by that name.
  const tokenValidations = new Map<string, AbortController>();
  bridge.handleInvoke(
    RunnerHostInvoke.validateAuthTokenIdentity,
    async (_event, token: unknown, requestId: unknown) => {
      assertString(token, "validateAuthTokenIdentity");
      assertString(requestId, "validateAuthTokenIdentity.requestId");
      const cancellation = new AbortController();
      tokenValidations.set(requestId, cancellation);
      // Access-only (§3): no refresh-on-401. A stale token comes back `rejected`
      // and the renderer routes the spend through the locked `tokenStore.rotate`.
      try {
        return await validateAuthTokenIdentityAccessOnly(
          bridge.options.authnBaseUrl,
          token,
          cancellation.signal,
        );
      } finally {
        tokenValidations.delete(requestId);
      }
    },
  );
  bridge.handleInvoke(
    RunnerHostInvoke.cancelAuthTokenValidation,
    (_event, requestId: unknown) => {
      assertString(requestId, "cancelAuthTokenValidation.requestId");
      tokenValidations.get(requestId)?.abort();
    },
  );

  registerAuthTokenStoreIpc(bridge);

  bridge.handleInvoke(
    RunnerHostInvoke.verifyHostKey,
    async (event, hostId: unknown, code: unknown) => {
      assertString(hostId, "verifyHostKey.hostId");
      assertString(code, "verifyHostKey.code");
      const session = bridge.authSession.get();
      const { token, profile } = session;
      if (!session.verified || token === null || profile === null) return false;
      const frame = hostDocument(event);
      const login = directoryLogin(bridge.authSession);
      if (!login || !frame) return false;
      const current = () =>
        bridge.authSession.get() === session &&
        hostDocument(event) === frame &&
        bridge.windowRegistry.getRecordByWebContentsId(event.sender.id) !==
          null;
      if (!current()) return false;
      const review = watchKeyReview(login, hostId, code);
      return verifyDesktopHostKey({
        hostId,
        code,
        isCurrent: () => current() && review.current(),
        readHost: async () => {
          // A number first seen during confirmation must enter the same
          // ordered history as a background refresh, even if review stops.
          const blocked: BlockedHost[] = [];
          let rows: readonly HostListItem[] = [];
          const result = await readDesktopDirectory({
            service: bridge.options.authnBaseUrl,
            login,
            caller: frame,
            current,
            read: "desktop-verify:user-action",
            blocked,
            rawIds: new Set(),
            changed: null,
            check: undefined,
            transport: async (...args) => {
              const answer = await fetchRegisteredHostsUnpinned(...args);
              if (answer.kind === "ok") rows = answer.response.hosts;
              return answer;
            },
          });
          if (
            !current() ||
            (result.kind !== "complete" && result.kind !== "partial")
          )
            return null;
          const decision = result.lookup(hostId);
          if (
            decision.kind !== "withheld" ||
            decision.reason !== "conflict" ||
            !blocked.some((row) => row.hostId === hostId && row.canVerify)
          )
            return null;
          const matches = rows.filter((row) => row.hostId === hostId);
          return matches.length === 1 ? (matches[0] ?? null) : null;
        },
      }).finally(review.dispose);
    },
  );

  let windowChecks = new WeakMap<object, ListCheckReader>();
  const activity = new ListReadActivity((counts) =>
    log.info("[list reads]", counts),
  );
  let disposed = false;
  const retireChecks = () => {
    windowChecks = new WeakMap();
  };
  bridge.disposeFns.push(() => {
    disposed = true;
    retireChecks();
    activity.close();
  });

  bridge.handleInvoke(
    RunnerHostInvoke.listRegisteredHosts,
    async (
      event,
      bearerToken: unknown,
      read: unknown,
      capability: unknown,
    ): Promise<DesktopHostListFetchResult> => {
      assertString(bearerToken, "listRegisteredHosts.bearerToken");
      const frame = hostDocument(event);
      const login = directoryLogin(bridge.authSession);
      if (!frame || !login || bearerToken !== login.credential().bearer)
        return { kind: "network-error" };
      const current = () =>
        !disposed &&
        !login.authority.signal.aborted &&
        frame !== null &&
        hostDocument(event) === frame &&
        bridge.windowRegistry.getRecordByWebContentsId(event.sender.id) !==
          null;
      if (!current()) return { kind: "network-error", discarded: true };
      if (
        read === undefined ||
        read === "registry-directory:cold-start" ||
        read === "registry-query:cold-start" ||
        read === "registry-query:retry" ||
        read === "desktop-verify:cold-start"
      ) {
        const claim = bridge.claimVerifiedFleet();
        if (claim)
          return capability === CLIENT_CAPABILITY_HOST_RECOVERY
            ? { kind: "ok", ...claim, identityKey: login.authority.userId }
            : {
                kind: "ok",
                response: releasedList(claim.response),
                adoptedInFleetRevision: claim.adoptedInFleetRevision,
              };
      }
      const reader =
        windowChecks.get(frame) ??
        new ListCheckReader({ bytes: BASE_TOTAL_BYTES, count: BASE_COUNT });
      windowChecks.set(frame, reader);
      const label =
        read === "arrival"
          ? "registry-directory:ring"
          : isListRead(read)
            ? read
            : "desktop-window:user-action";
      const blocked: BlockedHost[] = [];
      const result = await readDesktopDirectory({
        login,
        caller: frame,
        current,
        read: label,
        blocked,
        rawIds: new Set(),
        service: bridge.options.authnBaseUrl,
        changed: null,
        transport: fetchRegisteredHostsUnpinned,
        check: {
          reader,
          authority: ["bearer", login.authority.userId],
          current: () => current() && windowChecks.get(frame) === reader,
          fallback: (reason) => {
            activity.count(label, `fallback-${reason}`, 1);
            listVolume.note("hosts", "fallbacks");
          },
        },
      });
      if (!current() || result.kind === "discarded")
        return { kind: "network-error", discarded: true };
      if (result.kind === "failed") {
        const error = result.cause;
        if (
          error &&
          typeof error === "object" &&
          "kind" in error &&
          error.kind === "unauthorized"
        ) {
          const status = "status" in error ? error.status : null;
          return {
            kind: "unauthorized",
            ...(status === 401 || status === 403 ? { status } : {}),
          };
        }
        return { kind: "network-error" };
      }
      const listing = registeredHostList(result, blocked);
      for (const row of listing.response.blockedHosts ?? []) {
        if (row.canVerify)
          bridge.fanOut(RunnerHostEvent.hostKeyPinMismatch, {
            hostId: row.hostId,
          });
      }
      return capability === CLIENT_CAPABILITY_HOST_RECOVERY
        ? { kind: "ok", ...listing }
        : { kind: "ok", response: releasedList(listing.response) };
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.updateHostVersionPolicy,
    async (_event, bearerToken: unknown, hostId: unknown, input: unknown) => {
      assertString(bearerToken, "updateHostVersionPolicy.bearerToken");
      assertString(hostId, "updateHostVersionPolicy.hostId");
      // Run in main so renderer-origin CORS does not block authn-v3's
      // `PATCH /api/v3/hosts/:hostId` (Remote Host Support §13, T16).
      const session = bridge.authSession.get();
      return duringHostPolicyWrite(hostId, async () => {
        const saved = await updateHostVersionPolicyViaHttp(
          bridge.options.authnBaseUrl,
          bearerToken,
          hostId,
          parseUpdateHostVersionPolicyInput(input),
        );
        // List rows omit desiredVersion. Only the confirmed save tells us
        // whether the person still has a specific version on request.
        if (
          saved.kind === "ok" &&
          saved.result.hostId === hostId &&
          saved.result.updatePolicy === "manual" &&
          saved.result.desiredVersion === null &&
          session.verified &&
          session.token === bearerToken &&
          bridge.authSession.get() === session
        ) {
          await bridge.options.hostController.withdrawAutomaticApply?.(hostId);
        }
        return saved;
      });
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

  // Dispose the watcher and its underlying store with the bridge.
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
    RunnerHostInvoke.claimWhatsNew,
    async (_event, bearerToken: unknown, release: unknown) => {
      assertString(bearerToken, "claimWhatsNew.bearerToken");
      if (release !== "2.0") {
        throw new Error("claimWhatsNew.release must be a known release");
      }
      return claimWhatsNewViaHttp(
        bridge.options.authnBaseUrl,
        bearerToken,
        release,
      );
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

  return registerAuthSessionIpc(bridge, () => {
    retireChecks();
    retainedStepUpCredential = null;
  });
}
