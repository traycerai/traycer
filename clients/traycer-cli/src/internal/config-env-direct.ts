// A signed-in command line, Desktop's and an agent session's included, writes
// the variables and the selected shell of the environment this computer is in
// at authn, whether or not a host is running: a host in an environment refuses
// a change to it. A computer authn confirms is Local and one never enrolled
// keep today's way (the host, else the shared file). A machine whose sign-in
// is managed (a sandbox) asks its running host alone, which sends the save on
// its own credential; the shared file is never written there
// (`writeConfigViaRunningHost`). On a team's host nothing is saved, whoever
// runs the command, and a computer with nobody signed in asks for a sign-in.
import { readdir, readFile } from "node:fs/promises";
import {
  defaultShellArgs,
  defaultShellPath,
  updateCliConfig,
} from "@traycer/protocol/config/store";
import type { ShellEntry } from "@traycer/protocol/config/schema";
import {
  hostOsOfPlatform,
  type HostOs,
} from "@traycer/protocol/host/environment/host-os";
import {
  environmentPath,
  EnvironmentCloudError,
  errorBodyCode,
  isCloudFailure,
  isSuccess,
  sendSettings,
  writeSettingsForHost,
  type EnvironmentAnswer,
  type EnvironmentHttpMethod,
} from "@traycer-clients/shared/environment/environment-cloud";
import { z, type ZodType } from "zod";
import { config } from "../config";
import { readHostPidMetadataEvidence } from "../host/pid-metadata";
import {
  CLI_ERROR_CODES,
  CliError,
  cliError,
  isErrnoException,
} from "../runner/errors";
import {
  pickedShellArgs,
  readCliConfig,
  rememberShellArgs,
  removeShell,
  resetShell,
  type CliConfig,
} from "../store/config-store";
import { readCredentials } from "../store/credentials";
import {
  isProcessAlive,
  matchLiveProcessStartIdentity,
} from "../store/process-identity";
import {
  hostDevIdentityEnrollmentRecordPath,
  hostDevIdentityPoolRoot,
  hostEnrollmentRecordPath,
} from "../store/paths";
import {
  createCliEnvironmentCloud,
  type CliEnvironmentCloud,
} from "./cli-environment-cloud";
import {
  askedWhilePlacementUnread,
  handSaveToRunningHost,
} from "./config-host-write";
import {
  AUTHN_UNREACHABLE_MESSAGE,
  ownershipUnconfirmedCliError,
  storedCredentialRejectedCliError,
} from "./host-door-words";
import {
  currentCliAuthMode,
  printableLabel,
  teamMachineOfHostCredential,
} from "./managed-host-auth";
import type { HostAuth } from "./host-auth";

// The host already prints these when it refuses an environment write.
const ENVIRONMENT_REFUSED_MESSAGE =
  "Your environment did not accept this change.";
const ENVIRONMENT_STALE_MESSAGE =
  "This setting was changed somewhere else just now.";
const ENVIRONMENT_HELD_MESSAGE =
  "This change waits for your approval in the dashboard.";
/**
 * A host in an environment, of a save sent to it: the change is made at
 * authn, not on a computer. The host names the app's page ("Change this in
 * Settings ▸ Personal."); a host from before named the dashboard.
 */
function hostRefusesEnvironmentSave(message: string): boolean {
  return (
    message === "Change this in the dashboard." ||
    /^Change this in Settings( \u25B8 .+)?\.$/u.test(message)
  );
}

// `remoteAccess` keeps a computer left Off listed by an authn from before
// Remote access was always on; nothing reads the field.
const HOSTS_PATH =
  "api/v3/hosts?include=binding,owner,remoteAccess,sandboxState";

const enrollmentHostSchema = z.object({ hostId: z.string().min(1) });

const hostListSchema = z.object({
  hosts: z.array(z.object({ hostId: z.unknown() }).passthrough()),
});

/** A row for this host must carry its binding: an environment id, or null for Local. */
const hostPlacementSchema = z.object({
  environmentId: z.string().min(1).nullable(),
  kind: z.unknown().optional(),
  owner: z.unknown().optional(),
});

const hostOwnerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user") }),
  z.object({ kind: z.literal("team"), name: z.string() }),
]);

const itemRowSchema = z.object({
  key: z.string().min(1),
  os: z.enum(["any", "linux", "macos", "windows"]).nullable(),
  value: z.unknown(),
  revision: z.number().int().nonnegative(),
});

const itemRowsSchema = z.object({
  items: z.array(itemRowSchema),
});

const variableValueSchema = z.object({ value: z.string().nullable() });

const shellValueSchema = z.object({
  path: z.string().min(1),
  args: z.array(z.string()),
});

type ItemRow = z.infer<typeof itemRowSchema>;

/** The kinds the `config` commands write, as the host's own saves do. */
type ItemKind = "variable" | "shell";

/** The shell item's one key. */
const SHELL_KEY = "shell";

export interface EnvironmentTarget {
  readonly environmentId: string;
  readonly hostId: string;
  readonly session: CliEnvironmentCloud;
  readonly userId: string;
}

/** The team this machine belongs to. `name` is null when authn did not state it. */
interface OwningTeam {
  readonly machine: "computer" | "sandbox";
  readonly name: string | null;
}

/**
 * `local`: today's way (a running host, else the shared file). `team` is null
 * on a person's computer.
 */
type EnvironmentPlacement = { readonly team: OwningTeam | null } & (
  | { readonly kind: "local" }
  | ({ readonly kind: "environment" } & EnvironmentTarget)
);

/**
 * authn could not be reached on a read, before anything that changes the
 * environment was sent: a running host may take the save instead. A refused
 * sign-in, an unconfirmed computer, and a lost write are never in here.
 */
const unreachableBeforeChange = new WeakSet<CliError>();
const placementRefusals = new WeakSet<CliError>();
const partialDeletes = new WeakSet<CliError>();

function environmentRefused(): CliError {
  return cliError({
    code: CLI_ERROR_CODES.UNEXPECTED,
    message: ENVIRONMENT_REFUSED_MESSAGE,
    details: null,
    exitCode: 1,
  });
}

function environmentStale(): CliError {
  return cliError({
    code: CLI_ERROR_CODES.UNEXPECTED,
    message: ENVIRONMENT_STALE_MESSAGE,
    details: null,
    exitCode: 1,
  });
}

function environmentHeld(): CliError {
  return cliError({
    code: CLI_ERROR_CODES.UNEXPECTED,
    message: ENVIRONMENT_HELD_MESSAGE,
    details: null,
    exitCode: 1,
  });
}

/** Every save on a team's host. A person changes it in Settings, on their own role. */
function teamHostRefusal(team: OwningTeam): CliError {
  const { machine } = team;
  const name = team.name === null ? "" : printableLabel(team.name).trim();
  return cliError({
    code: CLI_ERROR_CODES.CONFIG_TEAM_HOST,
    message:
      name.length === 0
        ? `This ${machine} belongs to a team. Change this in Settings \u25B8 your team.`
        : `This ${machine} belongs to ${name}. Change this in Settings \u25B8 ${name}.`,
    details: null,
    exitCode: 1,
  });
}

/** Refuses the save when the host's own credential files name a team. */
async function refuseTeamHost(): Promise<void> {
  const machine = await teamMachineOfHostCredential();
  if (machine !== null) throw teamHostRefusal({ machine, name: null });
}

const unreachableErrors = new WeakSet<CliError>();

function authnUnreachable(): CliError {
  const error = cliError({
    code: CLI_ERROR_CODES.CLOUD_UNREACHABLE,
    message: AUTHN_UNREACHABLE_MESSAGE,
    details: null,
    exitCode: 1,
  });
  unreachableErrors.add(error);
  return error;
}

/**
 * A read of authn. Its answer, whatever it is, counts only while the sign-in
 * it was sent under is still the stored one. An unreachable answer then
 * leaves the save to a running host.
 */
async function readAuthn<T>(
  session: CliEnvironmentCloud,
  read: () => Promise<T>,
): Promise<T> {
  let result: T;
  try {
    result = await read();
  } catch (error) {
    if (signInChanged(session)) throw ownershipUnconfirmedCliError();
    if (error instanceof CliError && unreachableErrors.has(error))
      unreachableBeforeChange.add(error);
    throw error;
  }
  if (signInChanged(session)) throw ownershipUnconfirmedCliError();
  return result;
}

/**
 * The sign-in this command started with is no longer the stored one (a
 * sign-out, another sign-in, another process's refresh): nothing more is
 * done under it, and nothing is handed to a host under another.
 */
function signInChanged(session: CliEnvironmentCloud): boolean {
  return !session.cloud.onOriginSignIn();
}

function asCli(session: CliEnvironmentCloud, error: unknown): CliError {
  if (error instanceof CliError) return error;
  const refusal = session.signInRefusal();
  if (refusal === "changed") return ownershipUnconfirmedCliError();
  if (
    error instanceof EnvironmentCloudError &&
    error.kind === "unauthorized" &&
    refusal === "rejected"
  ) {
    return storedCredentialRejectedCliError();
  }
  return authnUnreachable();
}

/** Null when the answer is one the command can use. A 202 is held, not saved. */
function refusalOf(
  session: CliEnvironmentCloud,
  answer: EnvironmentAnswer,
): CliError | null {
  if (answer.status === 202) return environmentHeld();
  if (isSuccess(answer)) return null;
  if (answer.status === 401) {
    const refusal = session.signInRefusal();
    if (refusal === "changed") return ownershipUnconfirmedCliError();
    return refusal === "rejected"
      ? storedCredentialRejectedCliError()
      : authnUnreachable();
  }
  if (answer.status === 409) return environmentStale();
  if (isCloudFailure(answer)) return authnUnreachable();
  return environmentRefused();
}

async function ask(
  session: CliEnvironmentCloud,
  method: EnvironmentHttpMethod,
  path: string,
  body: unknown,
): Promise<EnvironmentAnswer> {
  try {
    return await sendSettings(session.cloud, method, path, body);
  } catch (error) {
    throw asCli(session, error);
  }
}

function parseAnswer<T>(
  session: CliEnvironmentCloud,
  answer: EnvironmentAnswer,
  schema: ZodType<T>,
): T {
  const failure = refusalOf(session, answer);
  if (failure !== null) throw failure;
  const parsed = schema.safeParse(answer.body);
  if (!parsed.success) throw authnUnreachable();
  return parsed.data;
}

/**
 * This install's host id, or null when the computer was never enrolled. A
 * record that cannot be read or parsed saves nothing: writing the shared file
 * would hide whichever environment the computer is in.
 *
 * A dev slot's host may run under an identity from the dev pool
 * (`hostDevIdentityPoolRoot`) while the slot's own record is left from an
 * earlier run, so on dev the host running in the slot decides. The slot's own
 * record stands when it names that host, or when no host runs. Otherwise the
 * pooled record naming the host is the enrollment, and with none the computer
 * reads as never enrolled; both only once the pid record is proven current
 * (`slotHost`). A host it does not prove leaves the placement unread.
 */
export async function enrolledHostId(): Promise<string | null> {
  const own = hostEnrollmentRecordPath(config.environment);
  if (config.environment !== "dev") return enrollmentRecordHostId(own);
  const running = await slotHost();
  if (running === null) return enrollmentRecordHostId(own);
  let ownUnreadable: CliError | null = null;
  try {
    if ((await enrollmentRecordHostId(own)) === running.hostId)
      return running.hostId;
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    ownUnreadable = error;
  }
  if (!running.proven) throw unreadablePlacement();
  return enrollmentNaming(
    running.hostId,
    await poolRecordPaths(),
    ownUnreadable,
  );
}

/**
 * The host id the slot's pid record names, or null when no host runs there.
 * `proven`: the pid runs the very process that wrote the record, by the
 * creation stamp the record carries, so the id is that host's own. A pid
 * alone is no proof: one without a stamp may have been recycled. A record
 * that cannot be read saves nothing.
 */
async function slotHost(): Promise<{
  readonly hostId: string;
  readonly proven: boolean;
} | null> {
  const evidence = await readHostPidMetadataEvidence(config.environment);
  if (evidence.kind === "absent") return null;
  if (evidence.kind === "unreadable") throw unreadablePlacement();
  const { metadata } = evidence;
  if (!isProcessAlive(metadata.pid)) return null;
  const match = matchLiveProcessStartIdentity(
    metadata.pid,
    metadata.processStartIdentity,
  );
  if (match === "different") return null;
  return { hostId: metadata.hostId, proven: match === "same" };
}

async function poolRecordPaths(): Promise<readonly string[]> {
  let identities: readonly string[];
  try {
    identities = await readdir(hostDevIdentityPoolRoot());
  } catch (error) {
    if (isErrnoException(error) && error.code === "ENOENT") return [];
    throw unreadablePlacement();
  }
  return identities.map(hostDevIdentityEnrollmentRecordPath);
}

/**
 * `hostId` when a record at `paths` names it, else null. A record that
 * cannot be read, there or earlier (`unreadable`), may be the one, so it
 * refuses unless another names it.
 */
async function enrollmentNaming(
  hostId: string,
  paths: readonly string[],
  unreadable: CliError | null,
): Promise<string | null> {
  let failure = unreadable;
  for (const path of paths) {
    try {
      if ((await enrollmentRecordHostId(path)) === hostId) return hostId;
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      failure = error;
    }
  }
  if (failure !== null) throw failure;
  return null;
}

/** The record's host id, or null when there is no record at `path`. */
async function enrollmentRecordHostId(path: string): Promise<string | null> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isErrnoException(error) && error.code === "ENOENT") return null;
    throw unreadablePlacement();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw unreadablePlacement();
  }
  const record = enrollmentHostSchema.safeParse(parsed);
  if (!record.success) throw unreadablePlacement();
  return record.data.hostId;
}

/**
 * This computer's placement could not be read: an enrollment or pid record
 * that is there and cannot be read, a dev host whose pid record is not proven,
 * or an authn answer that does not state the computer's environment. Nothing
 * is saved, and a read is answered only by a running host (`readConfig`).
 */
function unreadablePlacement(): CliError {
  return ownershipUnconfirmedCliError();
}

/**
 * `environmentId` is null only when authn names this computer and states it
 * is in no environment. A computer the person's directory does not list
 * (another person's, or a team the person left), or a row without its
 * binding, is not shown to be Local, so nothing is saved.
 */
async function computerPlacement(
  session: CliEnvironmentCloud,
  hostId: string,
): Promise<{
  readonly environmentId: string | null;
  readonly team: OwningTeam | null;
}> {
  const answer = await readAuthn(session, async () => {
    const sent = await ask(session, "GET", HOSTS_PATH, null);
    const failure = refusalOf(session, sent);
    if (failure !== null) throw failure;
    return sent;
  });
  // An answer that does not state this host's placement is not shown to be
  // Local, and is no outage either: nothing is saved, here or by a host, and
  // a read asks a running host (`readConfig`).
  const list = hostListSchema.safeParse(answer.body);
  if (!list.success) throw unreadablePlacement();
  const placements = new Set<string | null>();
  let team: OwningTeam | null = null;
  for (const host of list.data.hosts) {
    if (host.hostId !== hostId) continue;
    const placement = hostPlacementSchema.safeParse(host);
    if (!placement.success) throw unreadablePlacement();
    placements.add(placement.data.environmentId);
    team ??= owningTeam(placement.data);
  }
  const [environmentId, ...others] = [...placements];
  if (environmentId === undefined || others.length > 0)
    throw unreadablePlacement();
  return { environmentId, team };
}

/** authn leaves the owner out when it cannot read the team's name, so a missing one is a team. */
function owningTeam(
  host: z.infer<typeof hostPlacementSchema>,
): OwningTeam | null {
  const machine = host.kind === "sandbox" ? "sandbox" : "computer";
  const parsed = hostOwnerSchema.safeParse(host.owner);
  if (!parsed.success) return { machine, name: null };
  return parsed.data.kind === "team"
    ? { machine, name: parsed.data.name }
    : null;
}

const NEVER_ENROLLED: EnvironmentPlacement = { kind: "local", team: null };

/** The command line's sign-in, held for the whole command. */
interface SignIn {
  readonly session: CliEnvironmentCloud;
  readonly userId: string;
}

/**
 * The person's sign-in this computer holds, or null: none stored, or a machine
 * whose sign-in is managed (`resolveHostAuth`'s rule).
 */
async function commandSignIn(): Promise<SignIn | null> {
  if (currentCliAuthMode() !== "interactive") return null;
  const stored = await readCredentials();
  if (stored === null || stored.token.length === 0) return null;
  return {
    session: createCliEnvironmentCloud(
      {
        token: stored.token,
        authnBaseUrl: config.authnBaseUrl,
        userId: stored.user.id,
      },
      false,
    ),
    userId: stored.user.id,
  };
}

async function environmentPlacement(
  signIn: SignIn,
): Promise<EnvironmentPlacement> {
  const hostId = await enrolledHostId();
  if (hostId === null) return NEVER_ENROLLED;
  const { environmentId, team } = await computerPlacement(
    signIn.session,
    hostId,
  );
  return environmentId === null
    ? { kind: "local", team }
    : {
        kind: "environment",
        team,
        environmentId,
        hostId,
        session: signIn.session,
        userId: signIn.userId,
      };
}

/**
 * The sign-in a host is asked under: the one this command's reads were made
 * under, never one stored since.
 */
function pinnedHostAuth(signIn: SignIn): HostAuth {
  const token = signInChanged(signIn.session)
    ? null
    : signIn.session.cloud.bearer.getBearerToken();
  if (token === null || token.length === 0)
    throw ownershipUnconfirmedCliError();
  return {
    token,
    authnBaseUrl: signIn.session.cloud.authnBaseUrl,
    userId: signIn.userId,
  };
}

/**
 * A save authn accepted, handed to this computer's running host under the
 * sign-in it was made under, so a terminal or agent started once the command
 * returns has it. A sign-in changed since is not used, and the save stands.
 */
async function handOver(signIn: SignIn, environmentId: string): Promise<void> {
  let auth: HostAuth;
  try {
    auth = pinnedHostAuth(signIn);
  } catch {
    return;
  }
  await handSaveToRunningHost(auth, environmentId);
}

/**
 * A save. On a team's host it is refused before anything is written, whoever
 * runs it: authn's answer decides whose the computer is, and without one the
 * host's own credential files do. With nobody signed in on a computer `viaHost`
 * asks for a sign-in, also before it writes. This stops the ordinary path
 * only: an agent runs as the same system user and can read the sign-in file.
 *
 * In an environment it is made at authn, then handed to this
 * computer's running host (`handOver`). Elsewhere it goes today's
 * way: `viaHost`, then `toFile` when no host answered (`viaHost` is null).
 * `viaHost` gets the sign-in to ask the host under, or null on a machine
 * whose sign-in is managed. When authn could not be reached on the read of
 * this computer's placement, a running host takes the save, also from Desktop
 * and an agent session: it saves it as its own on a Local computer and refuses
 * it in an environment, where the unreachable error is what the command says.
 * Once the computer is known to be in an environment, or with no host
 * running, the unreachable error stands and the shared file is not written.
 */
export async function saveConfig<T>(save: {
  readonly refuseWhenPlacementUnread: boolean;
  readonly inEnvironment: (target: EnvironmentTarget) => Promise<T>;
  readonly viaHost: (signIn: HostAuth | null) => Promise<T | null>;
  readonly toFile: () => Promise<T>;
}): Promise<T> {
  const signIn = await commandSignIn();
  if (signIn === null) {
    if (currentCliAuthMode() !== "unreadable") await refuseTeamHost();
    return (await save.viaHost(null)) ?? (await save.toFile());
  }
  const inEnvironment = async (target: EnvironmentTarget): Promise<T> => {
    try {
      const saved = await save.inEnvironment(target);
      await handOver(signIn, target.environmentId);
      return saved;
    } catch (error) {
      if (error instanceof CliError && partialDeletes.has(error))
        await handOver(signIn, target.environmentId);
      throw error;
    }
  };
  let placement: EnvironmentPlacement | undefined;
  try {
    placement = await environmentPlacement(signIn);
    if (placement.team !== null) throw teamHostRefusal(placement.team);
    if (placement.kind === "environment") return await inEnvironment(placement);
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    if (placement === undefined) await refuseTeamHost();
    if (placement?.kind === "environment" && placementRefusals.has(error)) {
      const { environmentId, team } = await computerPlacement(
        signIn.session,
        placement.hostId,
      );
      if (team !== null) throw teamHostRefusal(team);
      if (environmentId !== null)
        return inEnvironment({ ...placement, environmentId });
    } else {
      if (!unreachableBeforeChange.has(error)) throw error;
      if (placement?.kind === "environment" || save.refuseWhenPlacementUnread)
        throw error;
      const answered = await placedByHost(
        () => save.viaHost(askedWhilePlacementUnread(pinnedHostAuth(signIn))),
        error,
      );
      if (answered === null) throw error;
      return answered;
    }
  }
  const answered = await save.viaHost(pinnedHostAuth(signIn));
  if (answered !== null) return answered;
  pinnedHostAuth(signIn);
  return save.toFile();
}

/**
 * A save handed to a running host because authn could not say where this
 * computer is placed. A host in an environment refuses it, and then what
 * stopped the save is `unreachable`.
 */
async function placedByHost<T>(
  ask: () => Promise<T | null>,
  unreachable: CliError,
): Promise<T | null> {
  try {
    return await ask();
  } catch (error) {
    if (error instanceof CliError && hostRefusesEnvironmentSave(error.message))
      throw unreachable;
    throw error;
  }
}

/**
 * A read of what is in force. A running host answers first, under this
 * command's sign-in (`viaHost`, null when no host answers, and from Desktop or
 * an agent session): its answer is what it gives its children at spawn,
 * wherever the computer is placed. With no host answering, in an environment
 * it is read at authn (`inEnvironment`), and elsewhere it is the shared file:
 * a host no longer copies its environment's values into that file, so the
 * file alone answers only where no host does. A placement this command cannot
 * read and authn unreachable stay the command's error. With no sign-in held it
 * is the shared file (`fromFile`), as no host can be asked; a machine whose
 * sign-in is managed asks its running host through the managed door
 * (`viaHost(null)`) first, and reads the file only when no host is running or
 * an older host's door does not take the read.
 */
export async function readConfig<T>(read: {
  readonly inEnvironment: (target: EnvironmentTarget) => Promise<T>;
  readonly viaHost: (signIn: HostAuth | null) => Promise<T | null>;
  readonly fromFile: () => Promise<T>;
}): Promise<T> {
  const signIn = await commandSignIn();
  if (signIn === null) {
    if (currentCliAuthMode() !== "managed") return read.fromFile();
    return (await read.viaHost(null)) ?? (await read.fromFile());
  }
  const answered = await read.viaHost(pinnedHostAuth(signIn));
  if (answered !== null) return answered;
  const placement = await environmentPlacement(signIn);
  return placement.kind === "environment"
    ? read.inEnvironment(placement)
    : read.fromFile();
}

function itemPath(environmentId: string, kind: ItemKind): string {
  return `${environmentPath(environmentId)}/items/${encodeURIComponent(kind)}`;
}

async function writeItem(
  target: EnvironmentTarget,
  method: "PUT" | "DELETE",
  kind: ItemKind,
  body: unknown,
): Promise<void> {
  const { session } = target;
  let answer: EnvironmentAnswer;
  try {
    answer = await writeSettingsForHost(
      session.cloud,
      method,
      itemPath(target.environmentId, kind),
      body,
      target.hostId,
    );
  } catch (error) {
    throw asCli(session, error);
  }
  const failure = refusalOf(session, answer);
  if (failure === null) return;
  if (answer.status === 409 && errorBodyCode(answer.body) === "host_not_bound")
    placementRefusals.add(failure);
  throw failure;
}

async function readItemRows(
  target: EnvironmentTarget,
  kind: ItemKind,
): Promise<readonly ItemRow[]> {
  const { items } = await readAuthn(target.session, async () =>
    parseAnswer(
      target.session,
      await ask(
        target.session,
        "GET",
        `${environmentPath(target.environmentId)}/items?kind=${encodeURIComponent(kind)}`,
        null,
      ),
      itemRowsSchema,
    ),
  );
  return items;
}

type ItemOs = ItemRow["os"];

/**
 * The key's row for `os` (`any` also matches a null os), or null. Rows that
 * disagree on the revision are not one row, so nothing is written.
 */
function rowAt(
  rows: readonly ItemRow[],
  key: string,
  os: "any" | HostOs,
): ItemRow | null {
  const matches = rows.filter(
    (row) =>
      row.key === key &&
      (os === "any" ? row.os === "any" || row.os === null : row.os === os),
  );
  const first = matches[0];
  if (first === undefined) return null;
  if (matches.some((row) => row.revision !== first.revision))
    throw environmentRefused();
  return first;
}

/** This computer's own OS row, then the `any` row: the rows that can be in force here. */
function rowsHere(
  rows: readonly ItemRow[],
  key: string,
): { readonly own: ItemRow | null; readonly any: ItemRow | null } {
  const ownOs = hostOsOfPlatform(process.platform);
  return {
    own: ownOs === null ? null : rowAt(rows, key, ownOs),
    any: rowAt(rows, key, "any"),
  };
}

/**
 * Writes the row in force on this computer: its OS row when it has one, else
 * the `any` row (`os: null`), which a put creates when there is none.
 */
async function putItem(
  target: EnvironmentTarget,
  rows: readonly ItemRow[],
  kind: ItemKind,
  key: string,
  value: unknown,
): Promise<void> {
  const { own, any } = rowsHere(rows, key);
  const row = own ?? any;
  const os: ItemOs = own === null ? null : own.os;
  await writeItem(target, "PUT", kind, {
    key,
    os,
    value,
    revision: row?.revision ?? null,
    upload: null,
  });
}

/**
 * Removes every row that can be in force here (this OS's, then `any`), so the
 * key no longer applies on this computer. False when there was none.
 */
async function deleteItem(
  target: EnvironmentTarget,
  rows: readonly ItemRow[],
  kind: ItemKind,
  key: string,
): Promise<boolean> {
  const { own, any } = rowsHere(rows, key);
  const here = [own, any].filter((row): row is ItemRow => row !== null);
  let deleted: ItemRow | null = null;
  for (const row of here) {
    try {
      await writeItem(target, "DELETE", kind, {
        key,
        os: row.os === "any" ? null : row.os,
        revision: row.revision,
        upload: null,
      });
      deleted = row;
    } catch (error) {
      if (deleted === null) throw error;
      const scope = (item: ItemRow): string =>
        item.os === null || item.os === "any"
          ? "all operating systems"
          : item.os;
      const status =
        error instanceof CliError && error.message === ENVIRONMENT_STALE_MESSAGE
          ? "was not deleted"
          : "could not be confirmed deleted";
      const guidance =
        error instanceof CliError && placementRefusals.has(error)
          ? "Check the original environment before running the command again."
          : status === "was not deleted"
            ? "Run the command again to finish."
            : "Check the environment before running the command again.";
      const failure = cliError({
        code:
          error instanceof CliError ? error.code : CLI_ERROR_CODES.UNEXPECTED,
        message: `Deleted ${kind} ${key} for ${scope(deleted)}; ${kind} ${key} for ${scope(row)} ${status}. ${guidance}`,
        details: { key, kind, deletedOs: deleted.os, remainingOs: row.os },
        exitCode: 1,
      });
      partialDeletes.add(failure);
      throw failure;
    }
  }
  return here.length > 0;
}

/** `any`, then this computer's OS: each row whose value parses, keyed by item key. */
function rowsInForce<T>(
  rows: readonly ItemRow[],
  schema: ZodType<T>,
): ReadonlyMap<string, T> {
  const ownOs = hostOsOfPlatform(process.platform);
  const merged = new Map<string, T>();
  const apply = (os: ItemRow["os"]): void => {
    for (const row of rows) {
      if (row.os !== os) continue;
      const parsed = schema.safeParse(row.value);
      if (!parsed.success) continue;
      merged.set(row.key, parsed.data);
    }
  };
  apply("any");
  apply(null);
  if (ownOs !== null) apply(ownOs);
  return merged;
}

export async function putEnvironmentVariable(
  target: EnvironmentTarget,
  key: string,
  value: string | null,
): Promise<void> {
  const rows = await readItemRows(target, "variable");
  await putItem(target, rows, "variable", key, { value });
}

/** False when the environment has no `any` row for the key. The file is untouched. */
export async function deleteEnvironmentVariable(
  target: EnvironmentTarget,
  key: string,
): Promise<boolean> {
  const rows = await readItemRows(target, "variable");
  return deleteItem(target, rows, "variable", key);
}

/** Preserve null masks so they take precedence over the local file. */
export async function listEnvironmentVariables(
  target: EnvironmentTarget,
): Promise<ReadonlyMap<string, string | null>> {
  const rows = await readItemRows(target, "variable");
  const merged = new Map<string, string | null>();
  for (const [key, { value }] of rowsInForce(rows, variableValueSchema)) {
    merged.set(key, value);
  }
  return merged;
}

interface ShellSelection {
  readonly path: string | null;
  readonly args: readonly string[] | null;
}

/** The environment's selected shell, or null when it has none. */
export async function readEnvironmentShell(
  target: EnvironmentTarget,
): Promise<{ readonly path: string; readonly args: readonly string[] } | null> {
  const rows = await readItemRows(target, "shell");
  return rowsInForce(rows, shellValueSchema).get(SHELL_KEY) ?? null;
}

function sameSelection(a: ShellSelection, b: ShellSelection): boolean {
  if (a.path !== b.path) return false;
  if (a.args === null || b.args === null) return a.args === b.args;
  return (
    a.args.length === b.args.length &&
    a.args.every((arg, i) => arg === b.args?.[i])
  );
}

type ShellOperation =
  | {
      readonly op: "set";
      readonly path: string | null;
      readonly args: readonly string[] | null;
    }
  | { readonly op: "reset" };

/**
 * The selection `operation` leaves, from the one in force: the environment's
 * shell while it has one, else the file's. The store's own rules.
 */
function nextShellSelection(
  file: CliConfig,
  inForce: ShellSelection,
  operation: ShellOperation,
): ShellSelection {
  if (operation.op === "reset") return { path: null, args: null };
  if (operation.args !== null) {
    const selection = operation.path ?? inForce.path;
    return selection === null
      ? { path: null, args: null }
      : { path: selection, args: [...operation.args] };
  }
  if (operation.path === null) return inForce;
  return {
    path: operation.path,
    args: pickedShellArgs(
      {
        ...file,
        shell: {
          ...file.shell,
          path: inForce.path,
          args: inForce.args === null ? null : [...inForce.args],
        },
      },
      operation.path,
    ),
  };
}

/**
 * A shell operation in the environment: the selection it leaves is written
 * there (a put, or a delete when it leaves the system default). The shared
 * file's selection is this computer's own; reset clears it only when the
 * environment has no selection. A flag change is
 * remembered for the shell it applies to, as `setShell` remembers it, once
 * authn has accepted the change. Returns the selection now in force.
 */
export async function saveEnvironmentShell(
  target: EnvironmentTarget,
  operation: ShellOperation,
): Promise<ShellSelection> {
  const rows = await readItemRows(target, "shell");
  const environment =
    rowsInForce(rows, shellValueSchema).get(SHELL_KEY) ?? null;
  const file = await readCliConfig();
  const inForce: ShellSelection = environment ?? file.shell;
  if (operation.op === "reset" && environment === null) {
    await resetShell();
    return { path: null, args: null };
  }
  const next = nextShellSelection(file, inForce, operation);
  // With no shell in the environment, an explicit selection is written even
  // when it matches this computer's own: the save is for every computer.
  const changes =
    environment === null ? next.path !== null : !sameSelection(next, inForce);
  if (changes) {
    if (next.path === null) await deleteItem(target, rows, "shell", SHELL_KEY);
    else
      await putItem(target, rows, "shell", SHELL_KEY, {
        path: next.path,
        args: [...(next.args ?? [])],
      });
  }
  if (operation.op === "set" && operation.args !== null) {
    await rememberShellArgs(
      operation.path ?? inForce.path ?? defaultShellPath(),
      operation.args,
    );
  }
  return operation.op === "reset" ? (await readCliConfig()).shell : next;
}

/** `config shell add`, `remove` and `revert-args`: each names one remembered shell. */
interface ShellEntryOperation {
  readonly op: "add" | "remove" | "revertArgs";
  readonly path: string;
}

/** What a shell entry operation left on a computer in an environment. */
interface ShellEntryEffect {
  /** The selection in force after it. */
  readonly selection: ShellSelection;
  readonly entries: readonly ShellEntry[];
  /** The named entry or environment selection changed. */
  readonly entryChanged: boolean;
}

function shellPathsEqual(a: string, b: string): boolean {
  return process.platform === "win32"
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

/**
 * Whether `path` has a remembered entry in `file`, counting the one a legacy
 * file is seeded with: `selection` with flags other than its family's.
 */
function hasShellEntry(
  file: CliConfig,
  selection: ShellSelection,
  path: string,
): boolean {
  if (file.shell.entries.some((entry) => shellPathsEqual(entry.path, path)))
    return true;
  if (
    selection.path === null ||
    selection.args === null ||
    !shellPathsEqual(selection.path, path)
  )
    return false;
  const family = defaultShellArgs(selection.path);
  return !sameSelection(selection, { path: selection.path, args: family });
}

/** The selection an entry operation leaves, from the one in force; null when it leaves it as it is. */
function selectionAfterEntryOperation(
  file: CliConfig,
  inForce: ShellSelection,
  operation: ShellEntryOperation,
): ShellSelection | null {
  const selected =
    inForce.path !== null && shellPathsEqual(inForce.path, operation.path);
  switch (operation.op) {
    case "add":
      return {
        path: operation.path,
        args: [...defaultShellArgs(operation.path)],
      };
    case "remove":
      return selected ? { path: null, args: null } : null;
    case "revertArgs":
      return selected && hasShellEntry(file, inForce, operation.path)
        ? { path: inForce.path, args: [...defaultShellArgs(operation.path)] }
        : null;
  }
}

/**
 * The operation's change to the remembered shells alone: the shared file's
 * selection is this computer's own and is not the environment's.
 */
async function changeShellEntries(operation: ShellEntryOperation): Promise<{
  readonly entries: readonly ShellEntry[];
  readonly changed: boolean;
}> {
  if (operation.op === "remove") {
    const result = await removeShell(operation.path);
    return {
      entries: (await readCliConfig()).shell.entries,
      changed: result.removed,
    };
  }
  return updateCliConfig((current) => {
    const entries = current.shell.entries;
    let next = entries;
    let changed = false;
    switch (operation.op) {
      case "add":
        next = [
          ...entries.filter(
            (entry) => !shellPathsEqual(entry.path, operation.path),
          ),
          { path: operation.path, args: null },
        ];
        break;
      case "revertArgs":
        changed = entries.some((entry) =>
          shellPathsEqual(entry.path, operation.path),
        );
        next = entries.map((entry) =>
          shellPathsEqual(entry.path, operation.path)
            ? { path: entry.path, args: null }
            : entry,
        );
        break;
    }
    return {
      next:
        next === entries
          ? null
          : { ...current, shell: { ...current.shell, entries: next } },
      result: { entries: next, changed },
    };
  });
}

/**
 * A shell entry operation in the environment, by the host's rules for a
 * computer in one: the selection it leaves is written there (a put, or a
 * delete when it leaves the system default) when it moves the one in force,
 * and the remembered shells change in the shared file once authn has accepted
 * that. Null when the environment has no shell and the operation moves none
 * there: the change is this computer's own, made in the shared file by the
 * caller.
 */
export async function saveEnvironmentShellEntry(
  target: EnvironmentTarget,
  operation: ShellEntryOperation,
): Promise<ShellEntryEffect | null> {
  const rows = await readItemRows(target, "shell");
  const environment =
    rowsInForce(rows, shellValueSchema).get(SHELL_KEY) ?? null;
  const file = await readCliConfig();
  const inForce: ShellSelection = environment ?? file.shell;
  const moved = selectionAfterEntryOperation(file, inForce, operation);
  const next = moved === null || sameSelection(moved, inForce) ? null : moved;
  if (environment === null && (next === null || next.path === null))
    return null;
  let remainingRows = rows;
  if (next !== null) {
    if (next.path === null) {
      const matching = rows.filter((row) => {
        const parsed = shellValueSchema.safeParse(row.value);
        return (
          row.key === SHELL_KEY &&
          parsed.success &&
          shellPathsEqual(parsed.data.path, operation.path)
        );
      });
      await deleteItem(target, matching, "shell", SHELL_KEY);
      const here = rowsHere(matching, SHELL_KEY);
      remainingRows = rows.filter(
        (row) => row !== here.own && row !== here.any,
      );
    } else
      await putItem(target, rows, "shell", SHELL_KEY, {
        path: next.path,
        args: [...(next.args ?? [])],
      });
  }
  const { entries, changed } = await changeShellEntries(operation);
  const selection =
    next?.path === null
      ? (rowsInForce(remainingRows, shellValueSchema).get(SHELL_KEY) ??
        (await readCliConfig()).shell)
      : (next ?? inForce);
  return { selection, entries, entryChanged: changed || next !== null };
}
