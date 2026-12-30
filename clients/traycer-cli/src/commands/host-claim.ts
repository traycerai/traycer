import { personalClaimOffer } from "@traycer-clients/shared/environment/team-computer-claim";
import { fetchEnvironmentTransport } from "@traycer-clients/shared/environment/environment-cloud";
import { NO_HOST_TOKEN_PROBE } from "@traycer/protocol/framework/door-reason";
import type { EnvironmentHostReadResponseV11 } from "@traycer/protocol/host/environment/contracts";
import { createCliWebSocketFactory } from "../internal/cli-websocket";
import { CLI_CLIENT_IDENTITY } from "../cli-version";
import { createInterface } from "node:readline/promises";
import {
  generationsAgree,
  readClaimableHostOwnershipViaHttp,
  readHostOwnershipViaHttp,
} from "@traycer-clients/shared/host-client/host-ownership";
import { releaseTeamComputerViaHttp } from "@traycer-clients/shared/host-client/team-computer-release";
import {
  callHostRpcAtResolvedEndpoint,
  PLAIN_DISPATCH,
  resolveEndpoint,
  toAgentCliError,
} from "../internal/host-rpc";
import { resolveHostAuth, type HostAuth } from "../internal/host-auth";
import type { ClaimedHostHandoff } from "../host/credential-provisioning";
import { askWithStoredSignIn, sendAs } from "../internal/sign-in-environments";
import {
  confirmClaimedHostCredential,
  discardTeamHostToken,
  formatCredentialProvisionNote,
} from "../host/install-auth";
import {
  isValidLocalHostWebsocketUrl,
  readHostPidMetadata,
} from "../host/pid-metadata";
import {
  readRunningChatCount,
  runningChatsLine,
  type RunningChats,
} from "../host/running-chat-count";
import { CLI_ERROR_CODES, cliError, type CliErrorCode } from "../runner/errors";
import type {
  CommandContext,
  CommandFn,
  CommandResult,
} from "../runner/runner";

const CLAIM_WORDS = {
  confirm: "This computer will become yours. The team will lose access to it.",
  question: "Claim it as your own? [y/N] ",
  claimed: "This computer is yours.",
  declined: "Nothing changed.",
  signInFirst: "Sign in with `traycer login`, then run the command again.",
  ownershipUnconfirmed:
    "This computer's ownership could not be confirmed. Try again.",
  notTeamComputer: "This computer does not belong to a team.",
  sandbox: "A sandbox cannot be claimed as a computer.",
  cannotAsk: "Pass --yes to claim this computer without the question.",
  noLongerAvailable: "This computer is no longer available to claim.",
  notMember: "Sign in as a member of this team to claim this computer.",
  readOnlySeat: "Only admins and editors of this team can claim this computer.",
  failed: "Could not claim this computer. Try again.",
  alreadyYours: "This computer is already yours.",
  notInDirectory:
    "This sign-in cannot claim this computer. Sign in as a member of its team, or ask one of its admins to claim it.",
} as const;

export interface HostClaimArgs {
  readonly yes: boolean;
  readonly to?: "local" | "personal" | undefined;
}

/** A claim ends its team process and confirms the personal host after its hand-back. */
export function buildHostClaimCommand(args: HostClaimArgs): CommandFn {
  return async (ctx): Promise<CommandResult> => {
    const auth = await resolveHostAuth("required");
    if (auth === null) {
      throw claimRefused(
        CLI_ERROR_CODES.AUTH_NO_CREDENTIALS,
        CLAIM_WORDS.signInFirst,
      );
    }
    const endpoint = await resolveEndpoint();
    // Only this read names the computer: it is the one that must find a
    // team's computer for the account that gave it. The reads after the
    // release look for the claimant's own row, which every read lists.
    const ownership = await askWithStoredSignIn(
      auth.userId,
      auth,
      (token) =>
        readClaimableHostOwnershipViaHttp(
          auth.authnBaseUrl,
          token,
          endpoint.hostId,
        ),
      {
        refusedAgain: ownershipUnconfirmed,
        notConfirmed: ownershipUnconfirmed,
      },
    );
    if (ownership.kind === "not-found")
      throw claimRefused(
        CLI_ERROR_CODES.INVALID_ARGUMENT,
        CLAIM_WORDS.notInDirectory,
      );
    if (ownership.kind !== "ok") throw ownershipUnconfirmed();
    if (ownership.host.kind === "sandbox") {
      throw claimRefused(CLI_ERROR_CODES.HOST_IS_SANDBOX, CLAIM_WORDS.sandbox);
    }
    const owner = ownership.host.owner;
    if (owner.kind !== "team") {
      if (owner.id === auth.userId) {
        const currentProcess = await readHostPidMetadata(
          ctx.runtime.environment,
        );
        const handoff: ClaimedHostHandoff = {
          endpoint,
          beforeRelease:
            currentProcess?.hostId === endpoint.hostId ? currentProcess : null,
          claimantUserId: auth.userId,
          allowCurrentProcess: true,
          ...(ownership.host.environmentId === null
            ? {}
            : { alreadyPersonal: true }),
          endedGeneration:
            ownership.host.sharingGeneration === null ||
            ownership.host.sharingGeneration === 0
              ? null
              : ownership.host.sharingGeneration - 1,
        };
        if (
          await servesClaimant(
            ctx,
            endpoint.hostId,
            auth,
            ownership.host.sharingGeneration,
            ownership.host.environmentId !== null
              ? ownership.host.sharingGeneration
              : null,
          )
        ) {
          await discardTeamHostToken(ctx, handoff);
          return alreadyYours(endpoint.hostId, null);
        }
        const credentialProvision = await confirmClaimedHostCredential(
          ctx,
          handoff,
        );
        await confirmClaimantOwnership(auth, endpoint.hostId);
        const provisionNote =
          formatCredentialProvisionNote(credentialProvision);
        return {
          data: {
            claimed: true,
            hostId: endpoint.hostId,
            team: null,
            credentialProvision,
          },
          human:
            provisionNote === null
              ? CLAIM_WORDS.alreadyYours
              : `${CLAIM_WORDS.alreadyYours}\n${provisionNote}`,
          exitCode: 0,
        };
      }
      throw claimRefused(
        CLI_ERROR_CODES.INVALID_ARGUMENT,
        CLAIM_WORDS.notTeamComputer,
      );
    }
    const signedIn = await storedSignInOf(auth.userId);
    // The release names the team's environment, which the host's row at
    // authn supplies when binding projection is available.
    const cloudEnvironmentId = ownership.host.environmentId;
    const cloudGeneration = ownership.host.sharingGeneration;
    let localBinding: EnvironmentHostReadResponseV11 | null = null;
    if (cloudEnvironmentId === null || cloudGeneration === null) {
      const read = callHostRpcAtResolvedEndpoint(
        "environment.host.read",
        {},
        endpoint,
        signedIn,
        PLAIN_DISPATCH,
      );
      // The release needs only the environment. A computer asked for its
      // generation alone does not stop the claim by not answering.
      localBinding =
        cloudEnvironmentId === null
          ? await toAgentCliError(read)
          : await read.catch(() => null);
    }
    const localTeamBinding =
      localBinding !== null &&
      localBinding.explicit &&
      localBinding.environment.ownerKind === "organization" &&
      localBinding.environment.ownerId === owner.id
        ? localBinding
        : null;
    if (
      localTeamBinding !== null &&
      ((cloudEnvironmentId !== null &&
        cloudEnvironmentId !== localTeamBinding.environment.environmentId) ||
        !generationsAgree(cloudGeneration, localTeamBinding.sharingGeneration))
    )
      throw ownershipUnconfirmed();
    const environmentId =
      cloudEnvironmentId ?? localTeamBinding?.environment.environmentId ?? null;
    const endedGeneration =
      cloudGeneration ?? localTeamBinding?.sharingGeneration ?? null;
    if (environmentId === null) throw ownershipUnconfirmed();
    const offered =
      args.to === "local"
        ? null
        : await personalClaimOffer(
            {
              authnBaseUrl: signedIn.authnBaseUrl,
              bearer: { kind: "cloud", getBearerToken: () => signedIn.token },
              transport: fetchEnvironmentTransport,
              onOriginSignIn: () => true,
            },
            endpoint.hostId,
            environmentId,
          ).catch(() => null);
    if (offered !== null && !generationsAgree(endedGeneration, offered))
      throw ownershipUnconfirmed();
    if (args.to === "personal" && offered === null)
      throw claimRefused(
        CLI_ERROR_CODES.INVALID_ARGUMENT,
        "Personal is unavailable for this computer. Try again or choose --to local.",
      );
    let personalAt = offered;
    const claimedGeneration =
      offered !== null
        ? offered + 1
        : endedGeneration === null
          ? null
          : endedGeneration + 1;
    ctx.output.humanRequired(
      confirmLines(
        await readRunningChatCount(endpoint, signedIn, environmentId),
      ),
    );
    const destination = args.yes
      ? offered === null
        ? "local"
        : "personal"
      : await confirmClaim(ctx, offered !== null, args.to);
    if (destination === "local") personalAt = null;
    if (destination === null) {
      return {
        data: { claimed: false, hostId: endpoint.hostId, team: owner.name },
        human: CLAIM_WORDS.declined,
        exitCode: 0,
      };
    }
    // The question can outlast that sign-in, or a sign-out end it.
    const now = await storedSignInOf(auth.userId);
    const metadata = await readHostPidMetadata(ctx.runtime.environment);
    const released = await askWithStoredSignIn(
      auth.userId,
      now,
      async (token) => {
        const answer = await releaseTeamComputerViaHttp(
          now.authnBaseUrl,
          token,
          endpoint.hostId,
          personalAt === null ? environmentId : { environmentId, personalAt },
        );
        ctx.runtime.logger.info("Host claim release settled", {
          environment: ctx.runtime.environment,
          hostId: endpoint.hostId,
          outcome: answer.kind,
        });
        return answer;
      },
      { refusedAgain: notMember, notConfirmed: ownershipUnconfirmed },
    );
    // The cloud's row, not this release's own answer, showed the claimant at
    // the next generation: the process read before the release may already be
    // the one that replaced the team's.
    let rowNamedClaimant = false;
    const matchesClaim = (row: {
      readonly sharingGeneration: number | null;
      readonly environmentId: string | null;
    }) =>
      claimedGeneration !== null &&
      (row.sharingGeneration === claimedGeneration ||
        (personalAt !== null &&
          row.sharingGeneration === claimedGeneration + 1 &&
          row.environmentId !== null));
    switch (released.kind) {
      case "ok":
        break;
      case "not-computer":
        throw claimRefused(
          CLI_ERROR_CODES.HOST_IS_SANDBOX,
          CLAIM_WORDS.sandbox,
        );
      case "not-found": {
        const checked = await askWithStoredSignIn(
          auth.userId,
          now,
          (token) =>
            readHostOwnershipViaHttp(now.authnBaseUrl, token, endpoint.hostId),
          {
            refusedAgain: ownershipUnconfirmed,
            notConfirmed: ownershipUnconfirmed,
          },
        );
        if (
          checked.kind === "ok" &&
          checked.host.owner.kind === "user" &&
          checked.host.owner.id === auth.userId &&
          matchesClaim(checked.host)
        ) {
          rowNamedClaimant = true;
          break;
        }
        if (checked.kind === "network-error") throw ownershipUnconfirmed();
        throw claimRefused(
          CLI_ERROR_CODES.INVALID_ARGUMENT,
          CLAIM_WORDS.noLongerAvailable,
        );
      }
      case "read-only-seat":
        throw claimRefused(
          CLI_ERROR_CODES.ENVIRONMENT_SEAT_WITHOUT_WRITE,
          CLAIM_WORDS.readOnlySeat,
        );
      case "network-error": {
        // The cloud refused this release or never got it, so this claim
        // failed whatever the row reads. Only the claimant at the next
        // generation goes on: another claim of this person's took it.
        const claimFailed = () =>
          claimRefused(CLI_ERROR_CODES.AUTH_NETWORK, CLAIM_WORDS.failed);
        const checked = await askWithStoredSignIn(
          auth.userId,
          now,
          (token) =>
            readHostOwnershipViaHttp(now.authnBaseUrl, token, endpoint.hostId),
          { refusedAgain: claimFailed, notConfirmed: claimFailed },
        );
        if (
          checked.kind !== "ok" ||
          checked.host.owner.kind !== "user" ||
          checked.host.owner.id !== auth.userId ||
          !matchesClaim(checked.host)
        )
          throw claimFailed();
        rowNamedClaimant = true;
        break;
      }
      case "no-answer": {
        // The cloud may still take a release it has not answered, so only the
        // claimant at the next generation ends this claim, as taken.
        const checked = await askWithStoredSignIn(
          auth.userId,
          now,
          (token) =>
            readHostOwnershipViaHttp(now.authnBaseUrl, token, endpoint.hostId),
          {
            refusedAgain: ownershipUnconfirmed,
            notConfirmed: ownershipUnconfirmed,
          },
        );
        if (
          checked.kind !== "ok" ||
          checked.host.owner.kind !== "user" ||
          checked.host.owner.id !== auth.userId ||
          !matchesClaim(checked.host)
        )
          throw ownershipUnconfirmed();
        rowNamedClaimant = true;
        break;
      }
    }
    const handoff: ClaimedHostHandoff = {
      endpoint,
      beforeRelease: metadata?.hostId === endpoint.hostId ? metadata : null,
      claimantUserId: auth.userId,
      allowCurrentProcess: rowNamedClaimant,
      endedGeneration: personalAt ?? endedGeneration,
      ...(personalAt === null ? {} : { requestedPersonal: true }),
    };
    if (
      rowNamedClaimant &&
      (await servesClaimant(
        ctx,
        endpoint.hostId,
        now,
        claimedGeneration,
        personalAt === null ? null : personalAt + 2,
      ))
    ) {
      // The release that took the computer may be this command's own.
      await discardTeamHostToken(ctx, handoff);
      return alreadyYours(endpoint.hostId, owner.name);
    }
    await wakeOutgoingHost(
      metadata?.hostId === endpoint.hostId &&
        isValidLocalHostWebsocketUrl(metadata.websocketUrl)
        ? metadata.websocketUrl
        : endpoint.websocketUrl,
    );
    const credentialProvision = await confirmClaimedHostCredential(
      ctx,
      handoff,
    );
    await confirmClaimantOwnership(auth, endpoint.hostId);
    const provisionNote = formatCredentialProvisionNote(credentialProvision);
    return {
      data: {
        claimed: true,
        hostId: endpoint.hostId,
        team: owner.name,
        credentialProvision,
      },
      human:
        provisionNote === null
          ? CLAIM_WORDS.claimed
          : `${CLAIM_WORDS.claimed}\n${provisionNote}`,
      exitCode: 0,
    };
  };
}

/** `team` is the team this command's claim took the computer from, if any. */
function alreadyYours(hostId: string, team: string | null): CommandResult {
  return {
    data: { claimed: true, hostId, team, credentialProvision: null },
    human: CLAIM_WORDS.alreadyYours,
    exitCode: 0,
  };
}

/** How long the one ask in {@link servesClaimant} may take. */
const SERVES_CLAIMANT_ASK_MS = 3_000;

/**
 * One bounded ask of the process published now: whether the computer already
 * answers this person as their own, at the generation the cloud's row named
 * (`rowGeneration`). A computer that does needs no wait for a replacement
 * process; one that names another generation is an earlier tenure's process.
 */
async function servesClaimant(
  ctx: CommandContext,
  hostId: string,
  auth: HostAuth,
  rowGeneration: number | null,
  personalGeneration: number | null,
): Promise<boolean> {
  const published = await readHostPidMetadata(ctx.runtime.environment);
  if (
    published === null ||
    published.hostId !== hostId ||
    !isValidLocalHostWebsocketUrl(published.websocketUrl)
  )
    return false;
  try {
    const binding = await callHostRpcAtResolvedEndpoint(
      "environment.host.read",
      {},
      { hostId, websocketUrl: published.websocketUrl },
      auth,
      {
        ...PLAIN_DISPATCH,
        signal: AbortSignal.timeout(SERVES_CLAIMANT_ASK_MS),
        responseTimeoutMs: SERVES_CLAIMANT_ASK_MS,
      },
    );
    return (
      (binding.explicit
        ? personalGeneration !== null &&
          binding.sharingGeneration === personalGeneration
        : generationsAgree(binding.sharingGeneration, rowGeneration)) &&
      binding.environment.ownerKind === "user" &&
      binding.environment.ownerId === auth.userId
    );
  } catch {
    return false;
  }
}

/**
 * The release's own answer proved the claim; this read only keeps the
 * claimed line from a claimant the cloud now positively shows another owner
 * for.
 */
async function confirmClaimantOwnership(
  auth: HostAuth,
  hostId: string,
): Promise<void> {
  const current = await askWithStoredSignIn(
    auth.userId,
    auth,
    (token) => readHostOwnershipViaHttp(auth.authnBaseUrl, token, hostId),
    { refusedAgain: ownershipUnconfirmed, notConfirmed: ownershipUnconfirmed },
  );
  if (current.kind === "network-error") return;
  if (
    current.kind !== "ok" ||
    current.host.owner.kind !== "user" ||
    current.host.owner.id !== auth.userId
  )
    throw ownershipUnconfirmed();
}

/** The sign-in stored now, `userId`'s only (`sendAs`); none sends nothing. */
async function storedSignInOf(userId: string): Promise<HostAuth> {
  const now = await resolveHostAuth("required");
  if (now === null) {
    throw claimRefused(
      CLI_ERROR_CODES.AUTH_NO_CREDENTIALS,
      CLAIM_WORDS.signInFirst,
    );
  }
  return sendAs(userId, now, async () => now, ownershipUnconfirmed);
}

function ownershipUnconfirmed() {
  return claimRefused(
    CLI_ERROR_CODES.CLOUD_UNREACHABLE,
    CLAIM_WORDS.ownershipUnconfirmed,
  );
}

function notMember() {
  return claimRefused(CLI_ERROR_CODES.AUTH_REJECTED, CLAIM_WORDS.notMember);
}

function confirmLines(running: RunningChats): string {
  const chats = runningChatsLine(running);
  return chats === null
    ? CLAIM_WORDS.confirm
    : `${CLAIM_WORDS.confirm}\n${chats}`;
}

async function confirmClaim(
  ctx: CommandContext,
  offered: boolean,
  to: HostClaimArgs["to"],
): Promise<"personal" | "local" | null> {
  const canPrompt =
    !ctx.runtime.json &&
    !ctx.runtime.nonInteractive &&
    process.stdin.isTTY === true;
  if (!canPrompt) {
    throw claimRefused(CLI_ERROR_CODES.INVALID_ARGUMENT, CLAIM_WORDS.cannotAsk);
  }
  const prompt = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  // Ctrl+C or a closed stdin at the question is the person declining.
  try {
    let destination = to ?? "local";
    if (offered && to === undefined) {
      const choice = (
        await prompt.question(
          "Where should it go?\nPersonal — It gets your accounts, connectors and variables.\nLocal — It uses only its own settings. You can move it to Personal later.\nPersonal or Local? [Personal] ",
        )
      )
        .trim()
        .toLowerCase();
      if (choice === "local") destination = "local";
      else if (choice === "" || choice === "personal") destination = "personal";
      else return null;
    }
    const answer = await prompt.question(CLAIM_WORDS.question);
    return /^y(es)?$/i.test(answer.trim()) ? destination : null;
  } catch {
    return null;
  } finally {
    prompt.close();
  }
}

function claimRefused(code: CliErrorCode, message: string) {
  return cliError({ code, message, details: null, exitCode: 1 });
}

// Best effort: an older host can refuse this open without affecting the claim.
async function wakeOutgoingHost(websocketUrl: string | null): Promise<void> {
  if (websocketUrl === null) return;
  try {
    const socket = createCliWebSocketFactory().create(
      websocketUrl,
      "interactive",
    );
    await new Promise<void>((resolve) => {
      let finished = false;
      const timeout = setTimeout(finish, 1_000);
      function finish(): void {
        if (finished) return;
        finished = true;
        clearTimeout(timeout);
        try {
          socket.close(1000, "claim-wake-complete");
        } catch {
          // The wake is advisory even if the socket cannot be closed.
        }
        resolve();
      }
      socket.onopen = () => {
        try {
          socket.send(
            JSON.stringify({
              kind: "open",
              token: NO_HOST_TOKEN_PROBE,
              manifest: {},
              clientIdentity: CLI_CLIENT_IDENTITY,
            }),
          );
        } catch {
          finish();
        }
      };
      socket.onmessage = finish;
      socket.onerror = finish;
      socket.onclose = finish;
    });
  } catch {
    // The release already succeeded; confirmation proceeds independently.
  }
}
