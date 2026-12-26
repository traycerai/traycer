import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  readCliAuthModeSync,
  type CliAuthMode,
} from "@traycer/protocol/config/managed-cli-auth";
import {
  MANAGED_CLI_AUTH_PATH,
  MANAGED_CLI_HOST_HEADER,
  MANAGED_CLI_WAITING_HEADER,
  MANAGED_CLI_WAITING,
  MANAGED_CLI_REFUSAL,
  MANAGED_CLI_RETRY,
  MANAGED_CLI_UNCONFIRMED,
  managedCliAccountSchema,
  type ManagedCliIdentity,
} from "@traycer/protocol/host/managed-cli-auth";
import type { HostTransportEndpoint } from "@traycer-clients/shared/host-transport/host-messenger";
import { Agent } from "undici";
import { z } from "zod";
import { config } from "../config";
import {
  isValidLocalHostWebsocketUrl,
  publishedHostProcessGone,
  readHostPidMetadata,
} from "../host/pid-metadata";
import { cliError, CLI_ERROR_CODES, type CliError } from "../runner/errors";
import type { CommandContext, CommandResult } from "../runner/runner";
import { hostHomeDir } from "../store/paths";

export const MANAGED_SIGN_IN = MANAGED_CLI_REFUSAL;
const STOPPED =
  "Traycer is not running on this machine. Run `traycer host ensure`.";
export const MANAGED_ACCOUNT_UNCONFIRMED = MANAGED_CLI_UNCONFIRMED;

export function currentCliAuthMode(): CliAuthMode {
  let hostDataDir: string;
  try {
    hostDataDir = hostHomeDir(config.environment);
  } catch {
    // Keep ordinary commands' existing invalid-slot handling.
    return "interactive";
  }
  return readCliAuthModeSync(hostDataDir);
}

export function isManagedCliAuth(): boolean {
  return currentCliAuthMode() === "managed";
}

export function isManagedSignIn(): boolean {
  const mode = currentCliAuthMode();
  if (mode === "unreadable") throw managedUnavailable(false);
  return mode === "managed";
}

export function managedSignInRefusal(): CliError {
  return cliError({
    code: CLI_ERROR_CODES.AUTH_REJECTED,
    message: MANAGED_SIGN_IN,
    details: null,
    exitCode: 1,
  });
}

const credentialRecord = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/),
  refreshToken: z.null(),
});

const storedClaims = z.object({
  aud: z.union([z.literal("host"), z.tuple([z.literal("host")])]),
  hostId: z.string().min(1),
  exp: z.number().optional(),
  id: z.string().min(1).optional(),
  principal: z.string().optional(),
  teamId: z.string().min(1).optional(),
  environmentId: z.string().min(1).optional(),
  actAs: z.undefined().optional(),
  cls: z.undefined().optional(),
});

function tokenPayload(token: string): unknown {
  return JSON.parse(
    Buffer.from(token.split(".")[1], "base64url").toString("utf8"),
  );
}

interface StoredHostAuth {
  readonly token: string;
  readonly expiresAtMs: number;
  readonly identity: ManagedCliIdentity;
  /**
   * The account the host acts as for this credential: the owner on a
   * person's machine, the environment on a team's. `null` when the
   * credential does not name it.
   */
  readonly actorId: string | null;
}

function readStoredHostAuth(
  hostId: null,
  mode: "online" | "stored-identity",
): Promise<StoredHostAuth | null>;
function readStoredHostAuth(
  hostId: string,
  mode: "online" | "stored-identity",
): Promise<StoredHostAuth | "wrong-host" | null>;
async function readStoredHostAuth(
  hostId: string | null,
  mode: "online" | "stored-identity",
): Promise<StoredHostAuth | "wrong-host" | null> {
  let wrongHost = false;
  let expired: StoredHostAuth | null = null;
  const directory = join(hostHomeDir(config.environment), "identity");
  for (const filename of ["device-credentials.json", "team-credential.json"]) {
    try {
      const { token } = credentialRecord.parse(
        JSON.parse(await readFile(join(directory, filename), "utf8")),
      );
      const claims = storedClaims.parse(tokenPayload(token));
      if (hostId !== null && claims.hostId !== hostId) {
        wrongHost = true;
        continue;
      }
      const expiresAtMs = (claims.exp ?? 0) * 1000;
      const identity: ManagedCliIdentity | null =
        claims.principal === "team" && claims.teamId !== undefined
          ? { kind: "team", id: claims.teamId, label: claims.teamId }
          : claims.principal === undefined && claims.id !== undefined
            ? { kind: "user", id: claims.id, label: claims.id }
            : null;
      if (identity === null) continue;
      const actorId =
        identity.kind === "team" ? (claims.environmentId ?? null) : identity.id;
      const record = { token, expiresAtMs, identity, actorId };
      if (mode === "online" && expiresAtMs <= Date.now()) {
        expired ??= record;
        continue;
      }
      return record;
    } catch {
      // An absent or invalid record supplies no authentication.
    }
  }
  return expired ?? (wrongHost ? "wrong-host" : null);
}

/**
 * Whether the host wrote beside its team file that the team's time here has
 * ended. The mark covers every credential issued up to the second it holds. A
 * mark without a usable second covers the credential beside it.
 */
async function teamTimeEnded(teamFile: string): Promise<boolean> {
  const mark = await readFile(`${teamFile}.ended`, "utf8").catch(() => null);
  if (mark === null) return false;
  try {
    const ended = z.number().int().parse(JSON.parse(mark));
    const { token } = credentialRecord.parse(
      JSON.parse(await readFile(teamFile, "utf8")),
    );
    const { iat } = z.object({ iat: z.number() }).parse(tokenPayload(token));
    return iat <= ended;
  } catch {
    return true;
  }
}

/**
 * Which machine of a team's this is by the host's own credential files, or
 * null when they name no team. A team's computer keeps its team file until it
 * leaves the team, whatever the file holds, and the personal credential of
 * whoever gave it to the team may still lie beside it, so that file is looked
 * for first. A sandbox has no such file: its device credential names the team.
 */
export async function teamMachineOfHostCredential(): Promise<
  "computer" | "sandbox" | null
> {
  const teamFile = join(
    hostHomeDir(config.environment),
    "identity",
    "team-credential.json",
  );
  const kept = await access(teamFile).then(
    () => true,
    () => false,
  );
  if (kept) return (await teamTimeEnded(teamFile)) ? null : "computer";
  const stored = await readStoredHostAuth(null, "stored-identity");
  return stored?.identity.kind === "team" ? "sandbox" : null;
}

/**
 * The host's own unexpired token, from this CLI's host data directory, for
 * authn's staging release grant. `null` when there is none to send.
 */
export async function readManagedHostToken(): Promise<string | null> {
  try {
    const stored = await readStoredHostAuth(null, "online");
    return stored !== null && stored.expiresAtMs > Date.now()
      ? stored.token
      : null;
  } catch {
    // An invalid run slot has no host data directory to read.
    return null;
  }
}

const doorDispatcher = new Agent();

/**
 * A request to the door on this machine's loopback address. It carries the
 * host's key, so it goes to the door directly and never through a configured
 * proxy, as the local WebSockets do. Node's `fetch` reads undici's
 * `dispatcher`, which `RequestInit` does not declare.
 */
function doorRequest(
  init: RequestInit,
): RequestInit & { readonly dispatcher: Agent } {
  return { ...init, dispatcher: doorDispatcher };
}

function managedAuthUrl(endpoint: HostTransportEndpoint): URL | null {
  const { websocketUrl } = endpoint;
  if (websocketUrl === null || !isValidLocalHostWebsocketUrl(websocketUrl))
    return null;
  const url = new URL(websocketUrl);
  url.protocol = url.protocol === "wss:" ? "https:" : "http:";
  url.pathname = MANAGED_CLI_AUTH_PATH;
  return url;
}

/** Discover the versioned local door without sending a bearer to released peers. */
export async function readManagedHostCredential(
  endpoint: HostTransportEndpoint,
  signal: AbortSignal | null,
): Promise<StoredHostAuth> {
  const url = managedAuthUrl(endpoint);
  if (url === null) throw managedUnavailable(false);
  const stored = await readStoredHostAuth(endpoint.hostId, "online");
  if (stored === "wrong-host") throw managedUnavailable(false);
  if (stored === null || stored.expiresAtMs <= Date.now())
    throw managedWaiting();
  const availability = await managedDoorAvailability(
    url,
    endpoint.hostId,
    signal,
  );
  if (availability !== "available")
    throw managedUnavailable(availability === "unreachable");
  return stored;
}

/** Whom this machine's host acts for on its managed command line. */
interface ManagedActor {
  readonly kind: ManagedCliIdentity["kind"];
  /** The owner's user id on a person's machine, the environment's on a team's. */
  readonly userId: string;
}

/**
 * The account `endpoint`'s managed door confirms for the stored credential,
 * asked with that credential. Anything the door does not confirm, or confirms
 * as another account than the credential names, fails closed.
 */
export async function readManagedActor(
  endpoint: HostTransportEndpoint,
  signal: AbortSignal | null,
): Promise<ManagedActor> {
  const stored = await readManagedHostCredential(endpoint, signal);
  const url = managedAuthUrl(endpoint);
  if (url === null || stored.actorId === null) throw managedUnavailable(false);
  let response: Response;
  try {
    response = await fetch(
      url,
      doorRequest({
        headers: { authorization: `Bearer ${stored.token}` },
        redirect: "error",
        signal: managedDeadline(signal),
      }),
    );
  } catch {
    throw managedUnavailable(true);
  }
  if (!response.ok) {
    await response.body?.cancel();
    if (
      response.status === 503 &&
      response.headers.get(MANAGED_CLI_WAITING_HEADER) === "1"
    )
      throw managedWaiting();
    throw managedUnavailable(response.status >= 500);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw managedUnavailable(true);
  }
  const account = managedCliAccountSchema.safeParse(body);
  if (
    !account.success ||
    account.data.kind !== stored.identity.kind ||
    account.data.id !== stored.identity.id ||
    (account.data.kind === "user" && account.data.user.id !== account.data.id)
  )
    throw managedUnavailable(false);
  return { kind: stored.identity.kind, userId: stored.actorId };
}

async function managedDoorAvailability(
  url: URL,
  hostId: string,
  signal: AbortSignal | null,
): Promise<"available" | "unsupported" | "unreachable"> {
  const probe = await fetch(
    url,
    doorRequest({
      method: "HEAD",
      redirect: "error",
      signal: managedDeadline(signal),
    }),
  ).catch(() => null);
  if (probe === null || probe.status >= 500) return "unreachable";
  return probe.status === 204 &&
    probe.headers.get(MANAGED_CLI_HOST_HEADER) === hostId
    ? "available"
    : "unsupported";
}

function managedDeadline(signal: AbortSignal | null): AbortSignal {
  const deadline = AbortSignal.timeout(5_000);
  return signal === null ? deadline : AbortSignal.any([deadline, signal]);
}

export function managedUnavailable(canRetry: boolean): CliError {
  return cliError({
    code: canRetry
      ? CLI_ERROR_CODES.HOST_UNREACHABLE
      : CLI_ERROR_CODES.AUTH_REJECTED,
    message: canRetry ? MANAGED_CLI_RETRY : MANAGED_ACCOUNT_UNCONFIRMED,
    details: null,
    exitCode: 1,
  });
}

/** The errors {@link managedAnswerLate} made: its code alone does not tell them from a lost answer. */
const lateAnswers = new WeakSet<CliError>();

/**
 * A request the managed door let through, so the account was confirmed, whose
 * answer did not come back in time. The model list is a read and safe to
 * repeat; any other call may still be carried out, so it is not offered as a
 * plain retry.
 */
export function managedAnswerLate(method: string): CliError {
  const late = cliError({
    code: CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
    message:
      method === "agent.listHarnessModels"
        ? "The model list is taking longer than expected. Try again in a moment."
        : "The host is taking longer than expected to answer. The request was sent and may still be carried out; check before sending it again.",
    details: null,
    exitCode: 1,
  });
  lateAnswers.add(late);
  return late;
}

/** Whether `error` is a managed request whose answer was late, not lost. */
export function isManagedAnswerLate(error: CliError): boolean {
  return lateAnswers.has(error);
}

/**
 * The model list's answer was lost with its connection after the door let the
 * request through. It is a read, so repeating it is safe.
 */
export function managedModelListLost(): CliError {
  return cliError({
    code: CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
    message: "The model list could not be read. Try again in a moment.",
    details: null,
    exitCode: 1,
  });
}

export function managedWaiting(): CliError {
  return cliError({
    code: CLI_ERROR_CODES.HOST_UNREACHABLE,
    message: MANAGED_CLI_WAITING,
    details: null,
    exitCode: 1,
  });
}

export function managedHostStopped(): CliError {
  return cliError({
    code: CLI_ERROR_CODES.HOST_NOT_RUNNING,
    message: STOPPED,
    details: null,
    exitCode: 1,
  });
}

type ManagedAccount =
  | { readonly status: "waiting" | "unconfirmed" | "unreachable" | "stopped" }
  | {
      readonly status: "stored-managed" | "valid-team";
      readonly identity: ManagedCliIdentity;
    }
  | {
      readonly status: "valid";
      readonly identity: ManagedCliIdentity;
      readonly user: {
        readonly id: string;
        readonly email: string;
        readonly name: string;
      };
      readonly authnBaseUrl: string;
    };

async function readManagedAccount(local: boolean): Promise<ManagedAccount> {
  if (local) {
    const stored = await readStoredHostAuth(null, "stored-identity");
    if (stored !== null)
      return { status: "stored-managed", identity: stored.identity };
  }
  const metadata = await readHostPidMetadata(config.environment);
  if (metadata === null || publishedHostProcessGone(metadata)) {
    return { status: "stopped" };
  }
  const url = managedAuthUrl(metadata);
  if (url === null) return { status: "unconfirmed" };
  const stored = await readStoredHostAuth(metadata.hostId, "online");
  if (stored === "wrong-host") return { status: "unconfirmed" };
  if (stored === null || stored.expiresAtMs <= Date.now() || local)
    return { status: "waiting" };
  const availability = await managedDoorAvailability(
    url,
    metadata.hostId,
    null,
  );
  if (availability !== "available") {
    return {
      status: availability === "unreachable" ? "unreachable" : "unconfirmed",
    };
  }
  try {
    const response = await fetch(
      url,
      doorRequest({
        headers: { authorization: `Bearer ${stored.token}` },
        redirect: "error",
        signal: managedDeadline(null),
      }),
    );
    if (!response.ok) {
      await response.body?.cancel();
      if (
        response.status === 503 &&
        response.headers.get(MANAGED_CLI_WAITING_HEADER) === "1"
      )
        return { status: "waiting" };
      return { status: response.status >= 500 ? "unreachable" : "unconfirmed" };
    }
    const account = managedCliAccountSchema.safeParse(await response.json());
    if (!account.success) return { status: "unconfirmed" };
    const { kind, id, label } = account.data;
    const identity = { kind, id, label };
    return account.data.kind === "team"
      ? { status: "valid-team", identity }
      : {
          status: "valid",
          identity,
          user: account.data.user,
          authnBaseUrl: account.data.authnBaseUrl,
        };
  } catch {
    return { status: "unreachable" };
  }
}

/** `label` with anything that could move or end the printed line replaced. */
export function printableLabel(label: string): string {
  return label.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ");
}

function accountLine(account: ManagedAccount): string {
  if (account.status === "waiting") return MANAGED_CLI_WAITING;
  if (account.status === "stopped") return STOPPED;
  if (account.status === "unreachable") return MANAGED_CLI_RETRY;
  if (!("identity" in account)) return MANAGED_ACCOUNT_UNCONFIRMED;
  const { identity } = account;
  const label = printableLabel(identity.label);
  const display = identity.kind === "team" ? `team ${label}` : label;
  return account.status === "stored-managed"
    ? `Stored Traycer account: ${display} (unverified).`
    : `Signed in as ${display}. ${MANAGED_SIGN_IN}`;
}

export async function managedAccountNote(): Promise<string> {
  return accountLine(await readManagedAccount(false));
}

export async function managedAccountResult(
  ctx: CommandContext,
  local: boolean,
): Promise<CommandResult> {
  const account = await readManagedAccount(local);
  if (account.status === "waiting") throw managedWaiting();
  if (account.status === "unreachable") throw managedUnavailable(true);
  return {
    data: {
      ...account,
      validated: account.status === "valid" || account.status === "valid-team",
      credentialUpdate: "none",
    },
    human: ctx.runtime.json ? null : accountLine(account),
    exitCode: "identity" in account ? 0 : 1,
  };
}
