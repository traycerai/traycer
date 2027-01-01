import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import {
  PROVIDERS_LISTED_SIGN_IN_START_MINOR,
  PROVIDERS_AWAIT_LOGIN_RESPONSE_BUDGET_MS,
  listedProviderSignInTarget,
  providerLoginProfileOutcomeSchema,
  type ProviderCliState,
  type ProviderId,
  type ProviderLoginProfileOutcome,
  type ProviderLoginRefusal,
  type ProviderLoginTargetRefusal,
  type ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { PROFILE_RECORD_FAILURE_COPY } from "@traycer-clients/shared/host-client/profile-record-actions";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "../../../shared/host-transport/host-messenger";
import { HostMethodVersionUnsatisfiedError } from "../../../shared/host-transport/host-messenger";
import {
  recordSignInRequestOnce,
  recordSignInRequestViaHttp,
  type SignInRequestClient,
} from "../../../shared/host-client/provider-sign-in-request";
import { openInBrowser } from "../auth/login-flow";
import { resolveHostAuth } from "../internal/host-auth";
import { storedCredentialRejectedCliError } from "../internal/host-door-words";
import { askWithStoredSignIn } from "../internal/sign-in-environments";
import {
  callHostRpcWithDispatch,
  isTransportFailureWithoutRefusal,
  hostRpcToCliError,
  PLAIN_DISPATCH,
  toAgentCliError,
  type HostRpcDispatch,
} from "../internal/host-rpc";
import {
  describeProvider,
  findProfileByIdOrAlias,
  isAmbientProfileId,
  isProfileRemoved,
  parseProfileArgument,
  parseProviderArgument,
  printable,
  readProviderStates,
  readProvidersList,
  type ProviderListState,
} from "../internal/profile-target";
import { antigravityOpenedBrowser } from "../../../shared/providers/antigravity-login";
import { providerPackReasonRetryable } from "../../../shared/providers/provider-pack-retry";
import {
  AMBIENT_AUTH_PENDING_REPOLL_CAP,
  AMBIENT_AUTH_PENDING_REPOLL_DELAY_MS,
  isAmbientAuthVerdictPending,
  isProviderAmbientAuthenticated,
  isProviderAmbientSignedOut,
} from "../../../shared/providers/provider-ambient-auth";
import { CLI_ERROR_CODES, cliError, CliError } from "../runner/errors";
import type {
  CommandContext,
  CommandFn,
  CommandResult,
} from "../runner/runner";
import { summarizeProfile, type ProfileListRow } from "./profile-list";
import { parseProfileLabel } from "./profile-mutations";

type StartLoginRequest = RequestOfMethod<
  HostRpcRegistry,
  "providers.startLogin"
>;
type StartLoginAnswer = ResponseOfMethod<
  HostRpcRegistry,
  "providers.startLogin"
>;
type AwaitLoginResult = ResponseOfMethod<
  HostRpcRegistry,
  "providers.awaitLogin"
>;

/** What the command is signing in: a new managed profile, or an existing row. */
export type ProfileLoginTarget =
  | { readonly kind: "create"; readonly label: string | null }
  | { readonly kind: "existing" | "switch"; readonly profile: string };

/**
 * The process edges of a sign-in, named so a test can drive the flow without
 * a terminal, a browser or a clock.
 */
export interface ProfileLoginIo {
  readonly newHolderId: () => string;
  /** Whether stdin is a terminal a person can type into. */
  readonly stdinIsTerminal: () => boolean;
  readonly openUrl: (url: string) => void;
  /**
   * Resolves after `ms`, or as soon as `signal` aborts. Aborting also clears
   * the timer, so a wait that lost a race does not hold the process open.
   */
  readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Calls `handler` on Ctrl+C until the returned function is called. */
  readonly onInterrupt: (handler: () => void) => () => void;
  /**
   * Feeds each line typed on stdin to `onLine` until the returned function is
   * called, or null when there is no terminal to type into. Calls
   * `onInterrupt` on Ctrl+C, or when input closes before that function runs.
   */
  readonly readLines: (
    onLine: (line: string) => void,
    onInterrupt: () => void,
  ) => (() => void) | null;
  readonly signInRequests: SignInRequestClient;
}

export const PROCESS_PROFILE_LOGIN_IO: ProfileLoginIo = {
  newHolderId: () => randomUUID(),
  stdinIsTerminal: () => process.stdin.isTTY === true,
  openUrl: openInBrowser,
  wait: (ms, signal) =>
    new Promise((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", stop);
        resolve();
      }, ms);
      const stop = (): void => {
        clearTimeout(timer);
        resolve();
      };
      signal.addEventListener("abort", stop, { once: true });
    }),
  onInterrupt: (handler) => {
    process.on("SIGINT", handler);
    return () => process.off("SIGINT", handler);
  },
  readLines: (onLine, onInterrupt) => {
    if (process.stdin.isTTY !== true) return null;
    const lines = createInterface({ input: process.stdin });
    let stopped = false;
    lines.on("line", onLine);
    // Ctrl+C reaches the process handler while this interface has no output
    // stream; were it ever given one, readline would take the key itself and
    // report it here instead.
    lines.on("SIGINT", onInterrupt);
    // Input closing on its own (Ctrl+D) means no code can be pasted any more,
    // so the sign-in is given up rather than left to the host's deadline.
    lines.on("close", () => {
      if (!stopped) onInterrupt();
    });
    return () => {
      stopped = true;
      lines.close();
    };
  },
  signInRequests: {
    recordSignInRequest: async (request, signal) => {
      const auth = await resolveHostAuth("required");
      if (auth === null) return { kind: "unauthorized" };
      // Asked again on the sign-in authn takes; only the listed codes map.
      try {
        return await askWithStoredSignIn(
          auth.userId,
          auth,
          (token) =>
            recordSignInRequestViaHttp(
              auth.authnBaseUrl,
              token,
              request,
              signal,
            ),
          {
            refusedAgain: storedCredentialRejectedCliError,
            notConfirmed: storedCredentialRejectedCliError,
          },
        );
      } catch (error) {
        switch (error instanceof CliError ? error.code : null) {
          case CLI_ERROR_CODES.CLOUD_UNREACHABLE:
            return { kind: "failed" };
          case CLI_ERROR_CODES.AUTH_REJECTED:
          case CLI_ERROR_CODES.AUTH_NO_CREDENTIALS:
            return { kind: "unauthorized" };
        }
        throw error;
      }
    },
  },
};

/**
 * `profileId` reached `providers.awaitLogin` at 2.1. Below it the field is
 * dropped and the wait lands on the ambient login, not the profile being
 * signed in, so the wait names its floor like the start and the cancel do.
 */
const AWAIT_LOGIN_DISPATCH: HostRpcDispatch = {
  responseTimeoutMs: PROVIDERS_AWAIT_LOGIN_RESPONSE_BUDGET_MS,
  requiredHostMethodVersion: {
    method: "providers.awaitLogin",
    version: { major: 2, minor: 1 },
  },
  signal: null,
  failFast: false,
  reauthenticate: "always",
  idempotencyKey: null,
};

/**
 * The start and its cancel both carry this command's holder id, so a Ctrl+C
 * here releases this command's claim and cannot end a sign-in the GUI started
 * for the same profile. Holder ids arrived with `startLogin@1.4` and
 * `cancelLogin@1.2`; below either the field is stripped and the cancel widens
 * to everyone's login, so both calls name their floor.
 */
const START_LOGIN_RESPONSE_TIMEOUT_MS = 30_000;
const START_LOGIN_DISPATCH: HostRpcDispatch = {
  // The host holds this call while the login child comes up, for up to 25s
  // of the 30s it assumes a client waits, before it answers "still starting".
  // The transport's 15s default would abandon a start the host was about to
  // answer.
  responseTimeoutMs: START_LOGIN_RESPONSE_TIMEOUT_MS,
  requiredHostMethodVersion: {
    method: "providers.startLogin",
    version: { major: 1, minor: 4 },
  },
  signal: null,
  failFast: false,
  reauthenticate: "always",
  idempotencyKey: null,
};
const LISTED_START_LOGIN_DISPATCH: HostRpcDispatch = {
  ...START_LOGIN_DISPATCH,
  requiredHostMethodVersion: {
    method: "providers.startLogin",
    version: { major: 1, minor: PROVIDERS_LISTED_SIGN_IN_START_MINOR },
  },
};
const CANCEL_LOGIN_DISPATCH: HostRpcDispatch = {
  responseTimeoutMs: null,
  requiredHostMethodVersion: {
    method: "providers.cancelLogin",
    version: { major: 1, minor: 2 },
  },
  signal: null,
  // One attempt: a retry would spend the release's whole bound on a host
  // that already failed to answer once.
  failFast: true,
  reauthenticate: "always",
  idempotencyKey: null,
};
/** How long a release may hold the command after the sign-in has ended. */
const RELEASE_WAIT_MS = 3_000;
/** Gap between two asks while the provider's pack downloads. */
const PACK_POLL_MS = 2_000;
/** How often the host may answer "still starting" before this side gives up. */
const STILL_STARTING_CAP = 12;
/** Under the host's 3-minute rolling sign-in deadline. */
const KEEPALIVE_INTERVAL_MS = 60_000;

const INTERRUPTED_EXIT_CODE = 130;

type LoginOutcome =
  | {
      readonly status: "signed-in";
      readonly profile: ProfileListRow | null;
      readonly created: boolean;
    }
  | { readonly status: "already-exists"; readonly profile: ProfileListRow }
  | { readonly status: "refused"; readonly refusal: ProviderLoginRefusal }
  | { readonly status: "code-rejected" }
  | { readonly status: "not-completed" }
  | { readonly status: "not-started"; readonly message: string }
  | { readonly status: "cancelled" };

/**
 * `traycer profile add <provider>` and `traycer profile login <provider>
 * <profile>` - the host's headless sign-in, driven from a terminal: ask the
 * host to start it, print the link (and code) it hands back, then wait for the
 * host to say how it ended.
 *
 * The host owns the profile's lifecycle throughout. It refuses a create for a
 * provider without managed profiles, discards a profile whose sign-in is
 * cancelled or fails, and discards one whose account turns out to belong to
 * an existing profile - so nothing here cleans up beyond releasing its own
 * claim on Ctrl+C.
 */
export function buildProfileLoginCommand(
  opts: { readonly provider: string; readonly target: ProfileLoginTarget },
  io: ProfileLoginIo,
): CommandFn {
  return async (ctx) => {
    const providerId = parseProviderArgument(opts.provider);
    const typed = resolveTarget(opts.target, opts.provider);
    assertPersonPresent(ctx);
    const list = await readProvidersList();
    const state = requireProviderState(list.providers, providerId);
    assertCanTakeCode(io, state);
    const row =
      typed.profileId === null
        ? null
        : findProfileByIdOrAlias(state.profiles, typed.profileId);
    if (typed.profileId !== null && row === null) {
      throw cliError({
        code: CLI_ERROR_CODES.NOT_FOUND,
        message: noSuchProfileMessage(
          providerId,
          opts.provider,
          typed.profileId,
        ),
        details: null,
        exitCode: 1,
      });
    }
    // An id folded into another row signs that row in; ambient is addressed
    // as no profile, as `resolveTarget` does for the typed sentinel.
    const target: ResolvedTarget =
      row === null
        ? typed
        : {
            ...typed,
            profileId: isAmbientProfileId(row.profileId) ? null : row.profileId,
          };
    const sourceProfile =
      opts.target.kind === "switch"
        ? findProfileByIdOrAlias(
            state.profiles,
            parseProfileArgument(opts.target.profile),
          )
        : null;
    const switching = list.offersSignIns === true && sourceProfile !== null;
    const loginTarget: ResolvedTarget = switching
      ? {
          create: { label: null },
          profileId: null,
          named: null,
          switchHint: null,
        }
      : target;
    return await runLogin(
      ctx,
      io,
      providerId,
      (profileId) => noSuchProfileMessage(providerId, opts.provider, profileId),
      loginTarget,
      state,
      list.offersSignIns === true,
      !switching && row?.aliases !== undefined
        ? (list.profileRecordsEnvironmentId ?? null)
        : null,
    );
  };
}

interface ResolvedTarget {
  readonly switchHint: string | null;
  readonly create: { readonly label: string | null } | null;
  /** The existing row to sign in; null for a create and for ambient. */
  readonly profileId: string | null;
  /** The profile as the person typed it; null for a create and for ambient. */
  readonly named: string | null;
}

function resolveTarget(
  target: ProfileLoginTarget,
  providerArgument: string,
): ResolvedTarget {
  if (target.kind === "create") {
    return {
      create: {
        label: target.label === null ? null : parseProfileLabel(target.label),
      },
      profileId: null,
      named: null,
      switchHint: null,
    };
  }
  const profileId = parseProfileArgument(target.profile);
  // The login methods address ambient as "no profile override", not by the
  // row sentinel the profile mutations take.
  const named = isAmbientProfileId(profileId) ? null : profileId;
  return {
    create: null,
    switchHint: switchAccountHint(providerArgument, target.profile),
    profileId: named,
    named,
  };
}

/** The sentence for a profile id this provider does not have. */
function noSuchProfileMessage(
  providerId: ProviderId,
  providerArgument: string,
  profileId: string,
): string {
  return `traycer: ${describeProvider(providerId)} has no profile '${printable(profileId)}' - run 'traycer profile list ${printable(providerArgument)}' to see them.`;
}

function switchAccountHint(
  providerArgument: string,
  profileArgument: string,
): string {
  return `To add it as its own profile, run: traycer profile login ${printable(providerArgument)} ${printable(profileArgument)} --switch-account`;
}

/**
 * A sign-in needs a person: someone has to open the link. `--json` and CI
 * have nobody, whatever the provider, so they are refused before the host is
 * asked anything - the refusal then reads the same whether or not a host is
 * running.
 */
function assertPersonPresent(ctx: CommandContext): void {
  if (!ctx.runtime.json && !ctx.runtime.nonInteractive) return;
  throw notInteractive();
}

/**
 * A paste-code provider also needs a stdin the person can type the code into.
 * With stdin redirected the code could never be submitted and the command
 * would wait out the host's whole deadline, so it is refused before the host
 * is asked to start anything. A device-code sign-in reads nothing from stdin
 * and works without one, which is why this waits for the provider's
 * capability instead of joining the check above.
 */
function assertCanTakeCode(io: ProfileLoginIo, state: ProviderCliState): void {
  if (!declares(state.loginCapability?.codePaste) || io.stdinIsTerminal()) {
    return;
  }
  throw notInteractive();
}

function notInteractive(): CliError {
  return cliError({
    code: CLI_ERROR_CODES.INVALID_ARGUMENT,
    message:
      "traycer: signing a profile in needs a person at a terminal - run this in an interactive terminal, without --json and outside CI.",
    details: null,
    exitCode: 1,
  });
}

async function readProviderState(
  providerId: ProviderId,
): Promise<ProviderListState> {
  return requireProviderState(await readProviderStates(), providerId);
}

function requireProviderState(
  providers: readonly ProviderListState[],
  providerId: ProviderId,
): ProviderListState {
  const state = providers.find((p) => p.providerId === providerId);
  if (state === undefined) {
    throw cliError({
      code: CLI_ERROR_CODES.NOT_FOUND,
      message: `traycer: this host does not know the provider ${describeProvider(providerId)}.`,
      details: null,
      exitCode: 1,
    });
  }
  return state;
}

async function runLogin(
  ctx: CommandContext,
  io: ProfileLoginIo,
  providerId: ProviderId,
  noSuchProfile: (profileId: string) => string,
  target: ResolvedTarget,
  state: ProviderListState,
  offersSignIns: boolean,
  recordEnvironmentId: string | null,
): Promise<CommandResult> {
  const holderId = io.newHolderId();
  const abort = new AbortController();
  // The first Ctrl+C cancels this sign-in; it also stops listening, so a
  // second one ends the process at once rather than waiting on the release.
  const interrupt = (): void => {
    abort.abort();
    stopListening();
  };
  const stopListening = io.onInterrupt(interrupt);
  // The profile a login on the host is held under: the caller's own for an
  // existing row, the host-minted one for a create once an answer names it.
  let heldProfileId = target.profileId;
  let signInSettled = false;
  // Best effort and bounded: the person is waiting to leave, and a release
  // that does not land in time leaves the login to the host's own deadline.
  const release = async (): Promise<void> => {
    const bound = new AbortController();
    await Promise.race([
      callHostRpcWithDispatch(
        "providers.cancelLogin",
        { providerId, profileId: heldProfileId, holderId },
        { ...CANCEL_LOGIN_DISPATCH, signal: bound.signal },
      ).catch(() => undefined),
      io.wait(RELEASE_WAIT_MS, bound.signal),
    ]);
    bound.abort();
  };
  try {
    const answer = await startUntilSettled(
      ctx,
      io,
      {
        providerId,
        holderId,
        target:
          recordEnvironmentId === null || target.profileId === null
            ? null
            : {
                kind: "environment",
                environmentId: recordEnvironmentId,
                profileId: target.profileId,
              },
        profileId: target.profileId,
        createProfile:
          target.create === null
            ? null
            : {
                label: target.create.label ?? "",
                shareSkillsAndPlugins: false,
              },
      },
      abort.signal,
      // Each answer, not only the last: a create's "still starting" answer
      // already names the profile the host minted, so a release after a
      // thrown ask names it too. The host finds this command's login by its
      // holder id; naming the profile keeps the release right for a host
      // that keys the cancel by profile.
      (received, witnessed) => {
        if (target.create !== null) heldProfileId = received.profileId;
        else if (witnessed && received.profileId !== null)
          heldProfileId = received.profileId;
      },
    );
    const holdsLogin = answer.started || answer.pending === "starting";
    if (abort.signal.aborted) {
      if (holdsLogin) await release();
      return resultOf(providerId, { status: "cancelled" });
    }
    const targetRefusal = answer.targetRefusal ?? null;
    if (targetRefusal !== null) {
      if (holdsLogin) await release();
      return targetRefusedResult(
        providerId,
        targetRefusal,
        target.named === null ? null : noSuchProfile(target.named),
        NOT_STARTED,
      );
    }
    const notStarted = notStartedMessage(
      answer,
      target.create !== null && heldProfileId === null,
    );
    if (notStarted !== null) {
      if (holdsLogin) await release();
      return resultOf(providerId, {
        status: "not-started",
        message: notStarted,
      });
    }
    const acceptsPastedCode =
      providerId === "antigravity" && typeof answer.acceptsCode === "boolean"
        ? answer.acceptsCode
        : declares(state.loginCapability?.codePaste);
    const stopPaste = acceptsPastedCode
      ? acceptPastedCode(ctx, io, providerId, heldProfileId, interrupt)
      : null;
    announce(ctx, io, state, answer, stopPaste !== null);
    // Ticks stop and a touch still in flight is aborted the moment the wait
    // settles, so no call outlives the outcome and holds the process open.
    const touches = new AbortController();
    const touch = (): void => {
      void callHostRpcWithDispatch(
        "providers.touchLogin",
        { providerId, profileId: heldProfileId },
        { ...PLAIN_DISPATCH, signal: touches.signal },
      ).catch(() => undefined);
    };
    // A joined sign-in may expire before the first interval.
    touch();
    const keepalive = setInterval(touch, KEEPALIVE_INTERVAL_MS);
    const stopKeepalive = (): void => {
      clearInterval(keepalive);
      touches.abort();
    };
    // The profile this sign-in is for. A wait for running readers moves the
    // await and its release to the admission handle; the final answer still
    // describes this profile.
    const signingInProfileId = target.profileId ?? heldProfileId;
    try {
      const settled = await awaitUntilSettled(
        io,
        providerId,
        heldProfileId,
        abort.signal,
        (admissionId) => {
          heldProfileId = admissionId;
        },
      ).finally(() => {
        stopKeepalive();
        stopPaste?.();
      });
      if (settled === null) {
        await release();
        return resultOf(providerId, { status: "cancelled" });
      }
      signInSettled = true;
      // The sign-in has ended; what is left is reading the row back and
      // naming a new profile. A Ctrl+C from here ends the process at once
      // rather than being taken as cancelling a sign-in that already happened.
      stopListening();
      const profileResult = await profileResultOf(
        ctx,
        providerId,
        noSuchProfile,
        target,
        state,
        settled,
        offersSignIns,
      );
      if (profileResult !== null) return profileResult;
      const outcome = await outcomeOf(
        providerId,
        target,
        signingInProfileId,
        settled.result,
      );
      // "No profile was added" is an Add's sentence; a sign-in to an existing
      // profile names the one that already holds the account.
      if (outcome.status === "already-exists" && target.create === null) {
        return namedProfileResult(
          providerId,
          "already-signed-in",
          outcome.profile,
          false,
        );
      }
      return resultOf(providerId, outcome);
    } finally {
      stopKeepalive();
    }
  } catch (error) {
    // A failed start or wait can leave a sign-in running without its caller.
    // Releasing the holder also catches a start still in flight: it finds
    // the claim gone and spawns nothing.
    //
    // Read before the release, which is itself a call that can take a while:
    // a Ctrl+C pressed during it must not turn a real error into "cancelled".
    const interrupted = abort.signal.aborted;
    // A failed list read after completion must not cancel the completed sign-in.
    if (!signInSettled) await release();
    if (interrupted) return resultOf(providerId, { status: "cancelled" });
    throw error;
  } finally {
    stopListening();
  }
}

/**
 * Asks the host to start the sign-in until its answer is final. A host still
 * fetching the provider's pack, or whose login child has not printed its link
 * yet, answers `pending`, and the same request asked again attaches to that
 * work rather than starting another. A provider setup that had failed is asked
 * to retry once before the answer is taken as final.
 */
async function startUntilSettled(
  ctx: CommandContext,
  io: ProfileLoginIo,
  request: StartLoginRequest,
  signal: AbortSignal,
  onAnswer: (answer: StartLoginAnswer, witnessed: boolean) => void,
): Promise<StartLoginAnswer> {
  let stillStarting = 0;
  let packRetried = false;
  let params = request;
  let witnessed = listedProviderSignInTarget(params) !== null;
  let receivedAnswer = false;
  for (;;) {
    const answer = await toAgentCliError(
      callHostRpcWithDispatch(
        "providers.startLogin",
        params,
        // The host can hold this call for most of its response budget, so
        // Ctrl+C aborts it instead of waiting for the answer.
        {
          ...(witnessed ? LISTED_START_LOGIN_DISPATCH : START_LOGIN_DISPATCH),
          signal,
        },
      ).catch((error: unknown) => {
        if (
          !witnessed ||
          receivedAnswer ||
          !(error instanceof HostMethodVersionUnsatisfiedError)
        )
          throw error;
        // The connection refused the method floor before dispatch. An
        // uncertain retry ending is a different error and cannot fall back.
        witnessed = false;
        params = { ...params, target: null };
        return callHostRpcWithDispatch("providers.startLogin", params, {
          ...START_LOGIN_DISPATCH,
          signal,
        });
      }),
    );
    receivedAnswer = true;
    onAnswer(answer, witnessed);
    if (
      answer.pending === null &&
      !answer.started &&
      answer.pack !== null &&
      answer.pack.reason !== null &&
      providerPackReasonRetryable(answer.pack.reason) &&
      !packRetried &&
      !signal.aborted
    ) {
      // The provider's setup failed earlier, and asking for the sign-in
      // again would return the same cached failure until the host next
      // retries by itself. `providers.ensurePack` is how a person asks for a
      // retry now, and one is present: this command refuses to run without
      // one. Only for a failure a retry can move (the same allow-list the
      // GUI's retry button uses), once, and best effort: the next answer
      // reports the pack either way.
      packRetried = true;
      await callHostRpcWithDispatch(
        "providers.ensurePack",
        { providerId: request.providerId },
        { ...PLAIN_DISPATCH, signal },
      ).catch(() => undefined);
      continue;
    }
    if (answer.pending === null || signal.aborted) return answer;
    if (answer.pending === "starting") {
      stillStarting += 1;
      if (stillStarting >= STILL_STARTING_CAP) return answer;
      continue;
    }
    stillStarting = 0;
    ctx.progress({
      stage: "provider-setup",
      message: "Downloading the provider's first-time setup",
      percent: answer.pack?.percent ?? null,
      bytes: null,
      totalBytes: null,
      workUnits: null,
    });
    await io.wait(PACK_POLL_MS, signal);
    if (signal.aborted) return answer;
  }
}

const NOT_STARTED = "The sign-in did not start.";
const NOT_COMPLETED = "The sign-in did not complete.";

/** Why a final answer is not a started sign-in, or null when it is one. */
function notStartedMessage(
  answer: StartLoginAnswer,
  profileMissing: boolean,
): string | null {
  if (answer.failure === "device_auth_unavailable") {
    return "Device-code login is not enabled for this ChatGPT account. Enable it in ChatGPT security settings (personal) or workspace permissions (admin), then retry.";
  }
  if (answer.failure === "device_code_missing") {
    return "Sign-in did not print a device code in time. Try again.";
  }
  if (answer.started && !profileMissing) return null;
  if (answer.pending === "starting") {
    return "The provider took too long to start its sign-in. Try again.";
  }
  if (answer.pack !== null && answer.pack.reason !== null) {
    const reason = printable(answer.pack.reason);
    if (providerPackReasonRetryable(answer.pack.reason)) {
      return `The provider's first-time setup did not install (${reason}). Try again.`;
    }
    // The host could not verify the provider registry's keys. It re-checks
    // on its own, and a restart re-checks at once, as the GUI says.
    if (answer.pack.reason === "trust-unavailable") {
      return "The provider's first-time setup is unavailable: this host could not verify the provider registry's signing keys. The host re-checks periodically; 'traycer host restart' checks straight away.";
    }
    // A defective release, or storage that keeps corrupting the download:
    // running the command again cannot move either.
    return `The provider's first-time setup did not install (${reason}), and running this command again will not fix it. Install the provider's CLI yourself and select it in Settings > Providers in the Traycer app.`;
  }
  return NOT_STARTED;
}

/** A login capability marker is an object when declared, null or absent when not. */
function declares(marker: object | null | undefined): boolean {
  return marker !== null && marker !== undefined;
}

/**
 * The http(s) URL `value` parses to, or null. The parsed form is what gets
 * both printed and opened: the parser drops tabs and line breaks, so the raw
 * string could print as one link and open as another.
 */
function httpUrlOf(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.href
      : null;
  } catch {
    return null;
  }
}

function announce(
  ctx: CommandContext,
  io: ProfileLoginIo,
  state: ProviderCliState,
  answer: StartLoginAnswer,
  readingPastedCode: boolean,
): void {
  // The link is the host's relay of what a provider CLI printed. Only an
  // http(s) one is shown as a link to open or handed to the OS opener.
  const url = answer.url === null ? null : httpUrlOf(answer.url);
  const lines: string[] = [];
  if (url !== null) {
    lines.push(
      "To sign in, open this URL in a browser:",
      `  ${printable(url)}`,
    );
  } else {
    lines.push("Finish the sign-in in the browser window the provider opened.");
  }
  if (answer.userCode !== null) {
    lines.push("and enter the code:", `  ${printable(answer.userCode)}`);
  }
  if (readingPastedCode) {
    lines.push(
      "",
      "If the browser shows a code instead of finishing, paste it here and press Enter.",
    );
  }
  lines.push("", "Waiting for the sign-in to finish (Ctrl+C to cancel)...");
  ctx.output.humanRequired(lines.join("\n"));
  // A provider that opens its own page already has; a second tab over it is
  // the double-open the capability marker exists to prevent.
  if (
    url !== null &&
    !declares(state.loginCapability?.selfOpensBrowser) &&
    !antigravityOpenedBrowser(
      state.providerId,
      answer.acceptsCode === true,
      url,
    )
  ) {
    io.openUrl(url);
  }
}

function acceptPastedCode(
  ctx: CommandContext,
  io: ProfileLoginIo,
  providerId: ProviderId,
  profileId: string | null,
  interrupt: () => void,
): (() => void) | null {
  // A submission can still be in flight when the wait settles: the host
  // answers the two calls in either order. Stopping the reader aborts it, so
  // nothing is printed after the outcome and no call keeps the process alive.
  const submissions = new AbortController();
  const stopReading = io.readLines((line) => {
    const code = line.trim();
    if (code.length === 0) return;
    void callHostRpcWithDispatch(
      "providers.submitLoginCode",
      { providerId, profileId, code },
      { ...PLAIN_DISPATCH, signal: submissions.signal },
    ).then(
      (response) => {
        if (submissions.signal.aborted) return;
        ctx.output.humanRequired(
          response.outcome === "accepted"
            ? "Code sent. Checking it..."
            : "That sign-in is no longer running. Run the command again.",
        );
      },
      () => {
        if (submissions.signal.aborted) return;
        ctx.output.humanRequired("Could not send the code. Paste it again.");
      },
    );
  }, interrupt);
  if (stopReading === null) return null;
  return () => {
    stopReading();
    submissions.abort();
  };
}

/**
 * Waits for the host to say how the sign-in ended. Null when the wait was
 * interrupted. An ambient verdict the host reports as still in flight is
 * asked for again a few times rather than read as a failure. An unfinished
 * answer carrying `signInRequest` is recorded at authn and asked again with
 * `recordedOperationId`; a recording that ends returns that answer, which
 * reads as "did not complete".
 *
 * Two answers are never the end. `waiting-for-profile` is the host still
 * settling which account the sign-in belongs to: it is asked again after the
 * re-poll delay until it names one. A wait for running readers is asked again
 * at once under its admission handle with the count it reported, which the
 * host holds until the count changes; `onAdmission` moves the release there.
 */
async function awaitUntilSettled(
  io: ProfileLoginIo,
  providerId: ProviderId,
  initialProfileId: string | null,
  signal: AbortSignal,
  onAdmission: (admissionId: string) => void,
): Promise<SettledAnswer | null> {
  const recorded = new Set<string>();
  let recordedOperationId: string | null = null;
  let profileId = initialProfileId;
  let lastSeenReaderCount: number | null = null;
  let repolls = 0;
  let retriedLostWait = false;
  for (;;) {
    let result: AwaitLoginResult;
    try {
      result = await callHostRpcWithDispatch(
        "providers.awaitLogin",
        {
          providerId,
          profileId,
          ...(lastSeenReaderCount === null ? {} : { lastSeenReaderCount }),
          ...(recordedOperationId === null ? {} : { recordedOperationId }),
        },
        { ...AWAIT_LOGIN_DISPATCH, signal },
      );
    } catch (error) {
      if (signal.aborted) return null;
      // Only the observation is repeated. The original holder, code reader
      // and renewal timer stay in place. A host refusal is already an answer.
      if (!retriedLostWait && isTransportFailureWithoutRefusal(error)) {
        retriedLostWait = true;
        continue;
      }
      throw hostRpcToCliError(error);
    }
    if (signal.aborted) return null;
    const outcome = readProfileOutcome(result.profileOutcome);
    if (outcome !== null && outcome.kind === "waiting-for-profile") {
      await io.wait(AMBIENT_AUTH_PENDING_REPOLL_DELAY_MS, signal);
      if (signal.aborted) return null;
      continue;
    }
    if (outcome !== null) return { result, outcome };
    const installation = result.installation ?? null;
    if (installation !== null) {
      profileId = installation.admissionId;
      lastSeenReaderCount = installation.count;
      onAdmission(installation.admissionId);
      continue;
    }
    // A final outcome is the answer whatever else it carries, including one
    // this command does not read as settled.
    const signInRequest =
      (result.profileOutcome ?? null) === null
        ? (result.signInRequest ?? null)
        : null;
    if (signInRequest !== null) {
      const recording = await recordSignInRequestOnce(
        io.signInRequests,
        recorded,
        signInRequest,
        signal,
      );
      if (signal.aborted) return null;
      if (recording.kind !== "recorded") return { result, outcome: null };
      recordedOperationId = recording.recordedOperationId;
      continue;
    }
    // Not settled only while neither ambient source has answered: a verdict
    // on the ambient row counts even while the provider's summary lags.
    const pending =
      profileId === null &&
      !result.codeRejected &&
      result.state !== null &&
      isAmbientAuthVerdictPending(result.state) &&
      !isProviderAmbientAuthenticated(result.state) &&
      !isProviderAmbientSignedOut(result.state);
    if (!pending || repolls >= AMBIENT_AUTH_PENDING_REPOLL_CAP)
      return { result, outcome: null };
    repolls += 1;
    await io.wait(AMBIENT_AUTH_PENDING_REPOLL_DELAY_MS, signal);
    if (signal.aborted) return null;
  }
}

/** A final answer, with the outcome it names; null for an answer that names none. */
interface SettledAnswer {
  readonly result: AwaitLoginResult;
  readonly outcome: Exclude<
    ProviderLoginProfileOutcome,
    { readonly kind: "waiting-for-profile" }
  > | null;
}

function readProfileOutcome(
  value: unknown,
): ProviderLoginProfileOutcome | null {
  const parsed = providerLoginProfileOutcomeSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function unusableProfileOutcomeResult(providerId: ProviderId): CommandResult {
  return resultOf(providerId, { status: "not-completed" });
}

function waitingForProfileResult(providerId: ProviderId): CommandResult {
  return {
    data: { providerId, status: "waiting-for-profile" },
    human: "Your sign-in is complete. The profile is not ready to use yet.",
    exitCode: 0,
  };
}

/**
 * A refusal of the profile this command named, by its typed reason. A target
 * that was removed is the profile no longer existing, said as the command
 * says it for an id it does not know; a create names no profile, so it reads
 * `otherwise` like every reason without a next step of its own.
 */
function targetRefusedResult(
  providerId: ProviderId,
  reason:
    | ProviderLoginTargetRefusal
    | Extract<
        ProviderLoginProfileOutcome,
        { readonly kind: "target-refused" }
      >["reason"],
  removedMessage: string | null,
  otherwise: string,
): CommandResult {
  let human = otherwise;
  if (reason === "not-authorized")
    human = PROFILE_RECORD_FAILURE_COPY.forbidden;
  if (reason === "target-removed" && removedMessage !== null)
    human = removedMessage;
  return {
    data: { providerId, status: "target-refused", reason },
    human,
    exitCode: 1,
  };
}

function namedProfileResult(
  providerId: ProviderId,
  kind: "signed-in" | "already-signed-in",
  profile: ProfileListRow,
  created: boolean,
): CommandResult {
  return {
    data: {
      providerId,
      status: kind === "signed-in" ? "signed-in" : "already-exists",
      profile,
      created,
    },
    human: `${kind === "signed-in" ? "Signed in" : "Already signed in"} as ${printable(profile.label)}`,
    exitCode: 0,
  };
}

type NamedProfile =
  | { readonly kind: "row"; readonly profile: ProfileListRow }
  | { readonly kind: "removed" }
  | { readonly kind: "unlisted" };

/**
 * The account a named result names, by id or alias: from the answer's own
 * echo, else from a fresh list. The id is scoped to the outcome's
 * environment, so a list from another environment says nothing about it,
 * neither a row nor a removal. An older host names no environment, and its
 * list is read as it comes.
 */
async function readNamedProfile(
  ctx: CommandContext,
  providerId: ProviderId,
  result: AwaitLoginResult,
  profileId: string,
): Promise<NamedProfile> {
  const echoed = findProfileByIdOrAlias(
    result.state?.profiles ?? [],
    profileId,
  );
  if (echoed !== null)
    return { kind: "row", profile: summarizeProfile(echoed) };
  let list: ProvidersListResponse;
  try {
    list = await readProvidersList();
  } catch (error) {
    ctx.output.humanRequired(signedInProviderLine(providerId));
    throw error;
  }
  const environmentId = result.profileOutcomeEnvironmentId;
  if (
    environmentId !== undefined &&
    list.profileRecordsEnvironmentId !== environmentId
  )
    return { kind: "unlisted" };
  const listed = findProfileByIdOrAlias(
    list.providers.find((provider) => provider.providerId === providerId)
      ?.profiles ?? [],
    profileId,
  );
  if (listed !== null)
    return { kind: "row", profile: summarizeProfile(listed) };
  return isProfileRemoved(list, providerId, profileId)
    ? { kind: "removed" }
    : { kind: "unlisted" };
}

async function profileResultOf(
  ctx: CommandContext,
  providerId: ProviderId,
  noSuchProfile: (profileId: string) => string,
  target: ResolvedTarget,
  state: ProviderListState,
  { result, outcome }: SettledAnswer,
  offersSignIns: boolean,
): Promise<CommandResult | null> {
  if (outcome === null) return null;
  switch (outcome.kind) {
    case "target-refused":
      return targetRefusedResult(
        providerId,
        outcome.reason,
        target.named === null ? null : noSuchProfile(target.named),
        NOT_COMPLETED,
      );
    case "staged-for-leave":
      return unusableProfileOutcomeResult(providerId);
    case "signed-in":
    case "already-signed-in": {
      const named = await readNamedProfile(
        ctx,
        providerId,
        result,
        outcome.profileId,
      );
      if (named.kind === "unlisted") return waitingForProfileResult(providerId);
      if (named.kind === "removed") {
        return {
          data: { providerId, status: "removed", profileId: outcome.profileId },
          human: noSuchProfile(outcome.profileId),
          exitCode: 1,
        };
      }
      const created = outcome.kind === "signed-in" && target.create !== null;
      const profile = created
        ? await nameNewProfile(providerId, named.profile, target.create.label)
        : named.profile;
      return namedProfileResult(providerId, outcome.kind, profile, created);
    }
    case "account-mismatch":
    case "account-unproven": {
      const profile =
        target.profileId === null
          ? (state.profiles.find(
              (row) => row.terminalOnThisComputer === true,
            ) ?? findProfileByIdOrAlias(state.profiles, "ambient"))
          : findProfileByIdOrAlias(state.profiles, target.profileId);
      if (profile === null) return unusableProfileOutcomeResult(providerId);
      return {
        data: { providerId, status: outcome.kind },
        human:
          outcome.kind === "account-mismatch"
            ? `That sign-in is a different account. ${printable(profile.label)} was not changed.${offersSignIns && target.switchHint !== null ? `\n${target.switchHint}` : ""}`
            : `This sign-in can't be matched to the account this profile uses.\n${printable(profile.label)} was not changed.`,
        exitCode: 1,
      };
    }
  }
}

async function outcomeOf(
  providerId: ProviderId,
  target: ResolvedTarget,
  heldProfileId: string | null,
  result: AwaitLoginResult,
): Promise<LoginOutcome> {
  if (result.refusal !== null) {
    return { status: "refused", refusal: result.refusal };
  }
  // The attempt's own verdict comes before any account's auth: a rejected
  // code leaves the old account signed in, and its row (or the ambient one)
  // can still read authenticated in the echo.
  if (result.codeRejected) return { status: "code-rejected" };
  const echoed = (result.state?.profiles ?? []).map(summarizeProfile);
  if (result.existingProfileId !== null) {
    const existing = await findProfileRow(
      providerId,
      echoed,
      result.existingProfileId,
    );
    if (existing !== null)
      return { status: "already-exists", profile: existing };
  }
  // Presence is not success: a row stays listed while signed out, so the row
  // (or, for ambient, the provider's own verdict) must say authenticated.
  if (heldProfileId === null) {
    // The ambient login shows in two places that converge at different
    // times, the provider's summary and the ambient row. The shared verdict
    // reconciles them: a definitive sign-out on either wins, otherwise a
    // signed-in on either counts.
    return result.state !== null && isProviderAmbientAuthenticated(result.state)
      ? { status: "signed-in", profile: null, created: false }
      : { status: "not-completed" };
  }
  // A null state is the host saying the sign-in did not complete. The row is
  // not looked up elsewhere then: a profile that was already signed in would
  // still list as authenticated and read as this sign-in's success.
  if (result.state === null) return { status: "not-completed" };
  const row = await findProfileRow(providerId, echoed, heldProfileId);
  if (row === null || row.authStatus !== "authenticated") {
    return { status: "not-completed" };
  }
  if (target.create === null) {
    return { status: "signed-in", profile: row, created: false };
  }
  return {
    status: "signed-in",
    profile: await nameNewProfile(providerId, row, target.create.label),
    created: true,
  };
}

/**
 * The row for `profileId`, from the sign-in's own echo when it is there. The
 * echo leaves out a profile that is switched off, so a disabled profile that
 * just signed in (or already holds the account) is read from `providers.list`,
 * which lists every row. Null when neither has it.
 */
async function findProfileRow(
  providerId: ProviderId,
  echoed: readonly ProfileListRow[],
  profileId: string,
): Promise<ProfileListRow | null> {
  const fromEcho = echoed.find((row) => row.profileId === profileId);
  if (fromEcho !== undefined) return fromEcho;
  try {
    const state = await readProviderState(providerId);
    const listed = state.profiles.find((p) => p.profileId === profileId);
    return listed === undefined ? null : summarizeProfile(listed);
  } catch {
    return null;
  }
}

/**
 * A profile created without `--label` takes the account's email prefix, the
 * GUI's default. Best effort: the profile is signed in either way, and
 * `traycer profile rename` is there if this did not land.
 */
async function nameNewProfile(
  providerId: ProviderId,
  profile: ProfileListRow,
  requestedLabel: string | null,
): Promise<ProfileListRow> {
  if (requestedLabel !== null) return profile;
  const label = (profile.email?.split("@")[0] ?? "").trim().slice(0, 64);
  if (label.length === 0 || label === profile.label) return profile;
  try {
    await callHostRpcWithDispatch(
      "providers.setEnabled",
      {
        providerId,
        enabled: true,
        profileAction: {
          type: "rename",
          profileId: profile.profileId,
          label,
          environmentProfileId: null,
        },
      },
      {
        ...PLAIN_DISPATCH,
        requiredHostMethodVersion: {
          method: "providers.setEnabled",
          version: { major: 2, minor: 1 },
        },
      },
    );
    return { ...profile, label };
  } catch {
    return profile;
  }
}

function describeRow(row: ProfileListRow): string {
  return `${printable(row.profileId)} "${printable(row.label)}"`;
}

function signedInProviderLine(providerId: ProviderId): string {
  return `Signed in to ${describeProvider(providerId)}.`;
}

function resultOf(
  providerId: ProviderId,
  outcome: LoginOutcome,
): CommandResult {
  const provider = describeProvider(providerId);
  const data = { providerId, ...outcome };
  switch (outcome.status) {
    case "signed-in":
      return {
        data,
        human:
          outcome.profile === null
            ? signedInProviderLine(providerId)
            : `${outcome.created ? "Added" : "Signed in"} ${provider} profile ${describeRow(outcome.profile)}${outcome.profile.email === null ? "" : ` (${printable(outcome.profile.email)})`}.`,
        exitCode: 0,
      };
    case "already-exists":
      return {
        data,
        human: `That account is already ${provider} profile ${describeRow(outcome.profile)}. No profile was added.`,
        exitCode: 0,
      };
    case "refused":
      return {
        data,
        human: `${provider} refused the sign-in: ${printable(outcome.refusal.reason)}${outcome.refusal.actionUrl === null ? "" : `\n  ${printable(outcome.refusal.actionUrl)}`}`,
        exitCode: 1,
      };
    case "code-rejected":
      return {
        data,
        human: "That code was rejected. Run the command again for a new link.",
        exitCode: 1,
      };
    case "not-completed":
      return { data, human: NOT_COMPLETED, exitCode: 1 };
    case "not-started":
      return { data, human: outcome.message, exitCode: 1 };
    case "cancelled":
      return {
        data,
        human: "Sign-in cancelled.",
        exitCode: INTERRUPTED_EXIT_CODE,
      };
  }
}
