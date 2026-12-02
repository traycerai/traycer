// A signed-in command line writes the variables and the selected shell of the
// environment this computer is in at authn, whether or not a host is running:
// a host can only propose a change, which would wait in review. Desktop, an
// agent session, a computer authn confirms is Local, one never enrolled, and a
// command line never signed in keep today's way (the host, else the shared
// file).
import { readdir, readFile } from "node:fs/promises";
import { defaultShellPath } from "@traycer/protocol/config/store";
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
import { isAgentSession } from "../agent-worktree-create";
import { config } from "../config";
import { runByDesktop } from "../host/update-contender";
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
  type CliConfig,
} from "../store/config-store";
import { readCredentials } from "../store/credentials";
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
  AUTHN_UNREACHABLE_MESSAGE,
  ownershipUnconfirmedCliError,
  storedCredentialRejectedCliError,
} from "./host-door-words";
import type { HostAuth } from "./host-auth";
import { resolveEndpoint } from "./host-rpc";

// The host already prints these when it refuses an environment write.
const ENVIRONMENT_REFUSED_MESSAGE =
  "Your environment did not accept this change.";
const ENVIRONMENT_STALE_MESSAGE =
  "This setting was changed somewhere else just now.";
const ENVIRONMENT_HELD_MESSAGE =
  "This change waits for your approval in the dashboard.";

const HOSTS_PATH =
  "api/v3/hosts?include=binding,owner,remoteAccess,sandboxState";

const enrollmentHostSchema = z.object({ hostId: z.string().min(1) });

const hostListSchema = z.object({
  hosts: z.array(z.object({ hostId: z.unknown() }).passthrough()),
});

/** A row for this host must carry its binding: an environment id, or null for Local. */
const hostPlacementSchema = z.object({
  environmentId: z.string().min(1).nullable(),
});

const itemRowSchema = z.object({
  key: z.string().min(1),
  os: z.enum(["any", "linux", "macos", "windows"]).nullable(),
  value: z.unknown(),
  revision: z.number().int().nonnegative(),
});

const itemRowsSchema = z.object({
  items: z.array(itemRowSchema),
});

const variableValueSchema = z.object({ value: z.string() });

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
}

/** `local`: today's way (a running host, else the shared file). */
type EnvironmentPlacement =
  | { readonly kind: "local" }
  | ({ readonly kind: "environment" } & EnvironmentTarget);

/**
 * authn could not be reached on a read, before anything that changes the
 * environment was sent: a running host may take the save instead. A refused
 * sign-in, an unconfirmed computer, and a lost write are never in here.
 */
const unreachableBeforeChange = new WeakSet<CliError>();
const placementRefusals = new WeakSet<CliError>();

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
  if (signInChanged(session)) return ownershipUnconfirmedCliError();
  if (
    error instanceof EnvironmentCloudError &&
    error.kind === "unauthorized" &&
    session.signInRejected()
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
    if (session.signInRejected()) return storedCredentialRejectedCliError();
    return signInChanged(session)
      ? ownershipUnconfirmedCliError()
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

/** The running host's id, or null when none is up; another error is the command's. */
async function runningHostId(): Promise<string | null> {
  try {
    return (await resolveEndpoint()).hostId;
  } catch (error) {
    if (
      error instanceof CliError &&
      error.code === CLI_ERROR_CODES.HOST_NOT_RUNNING
    )
      return null;
    throw error;
  }
}

/**
 * This install's host id, or null when the computer was never enrolled. A
 * record that cannot be read or parsed saves nothing: writing the shared file
 * would hide whichever environment the computer is in.
 *
 * A dev host may run under an identity from the dev pool instead of its own
 * home's (`hostDevIdentityPoolRoot`). Which one exists only in that process,
 * but the host id it runs under is in its pid record, so the pooled record
 * naming that id is its enrollment. With no host running, nothing here names
 * the identity, and the computer reads as never enrolled, as before.
 */
async function enrolledHostId(): Promise<string | null> {
  const own = await enrollmentRecordHostId(
    hostEnrollmentRecordPath(config.environment),
  );
  if (own !== null || config.environment !== "dev") return own;
  return pooledEnrolledHostId();
}

async function pooledEnrolledHostId(): Promise<string | null> {
  const hostId = await runningHostId();
  if (hostId === null) return null;
  let identities: readonly string[];
  try {
    identities = await readdir(hostDevIdentityPoolRoot());
  } catch (error) {
    if (isErrnoException(error) && error.code === "ENOENT") return null;
    throw unreadablePlacement();
  }
  // A record that names the running host is its enrollment, whatever else the
  // pool holds. Failing that, one that cannot be read may be the host's own.
  let unreadable: CliError | null = null;
  for (const identity of identities) {
    try {
      const enrolled = await enrollmentRecordHostId(
        hostDevIdentityEnrollmentRecordPath(identity),
      );
      if (enrolled === hostId) return hostId;
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      unreadable = error;
    }
  }
  if (unreadable !== null) throw unreadable;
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
 * The enrollment record is there and cannot be read: nothing is saved, and a
 * read asks a running host instead (`readConfig`).
 */
const unreadablePlacements = new WeakSet<CliError>();

function unreadablePlacement(): CliError {
  const error = ownershipUnconfirmedCliError();
  unreadablePlacements.add(error);
  return error;
}

/**
 * Null only when authn names this computer and states it is in no
 * environment. A computer the person's directory does not list (another
 * person's, or a team the person left), or a row without its binding, is not
 * shown to be Local, so nothing is saved.
 */
async function computerEnvironmentId(
  session: CliEnvironmentCloud,
  hostId: string,
): Promise<string | null> {
  const answer = await readAuthn(session, async () => {
    const sent = await ask(session, "GET", HOSTS_PATH, null);
    const failure = refusalOf(session, sent);
    if (failure !== null) throw failure;
    return sent;
  });
  // An answer that does not state this host's placement is not shown to be
  // Local, and is no outage either: nothing is saved, here or by a host.
  const list = hostListSchema.safeParse(answer.body);
  if (!list.success) throw ownershipUnconfirmedCliError();
  const placements = new Set<string | null>();
  for (const host of list.data.hosts) {
    if (host.hostId !== hostId) continue;
    const placement = hostPlacementSchema.safeParse(host);
    if (!placement.success) throw ownershipUnconfirmedCliError();
    placements.add(placement.data.environmentId);
  }
  const [environmentId, ...others] = [...placements];
  if (environmentId === undefined || others.length > 0)
    throw ownershipUnconfirmedCliError();
  return environmentId;
}

const LOCAL: EnvironmentPlacement = { kind: "local" };

/** The command line's sign-in, held for the whole command. */
interface SignIn {
  readonly session: CliEnvironmentCloud;
  readonly userId: string;
}

/**
 * Null where today's way is taken without asking authn: Desktop, an agent
 * session, no sign-in. Sign-in is the credentials file, not `resolveHostAuth`:
 * the existing config tests mock that function, and they have no credentials
 * file.
 */
async function commandSignIn(): Promise<SignIn | null> {
  if (isAgentSession(process.env) || runByDesktop()) return null;
  const stored = await readCredentials();
  if (stored === null || stored.token.length === 0) return null;
  return {
    session: createCliEnvironmentCloud({
      token: stored.token,
      authnBaseUrl: config.authnBaseUrl,
      userId: stored.user.id,
    }),
    userId: stored.user.id,
  };
}

async function environmentPlacement(
  signIn: SignIn,
): Promise<EnvironmentPlacement> {
  const hostId = await enrolledHostId();
  if (hostId === null) return LOCAL;
  const environmentId = await computerEnvironmentId(signIn.session, hostId);
  return environmentId === null
    ? LOCAL
    : { kind: "environment", environmentId, hostId, session: signIn.session };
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
 * A save. In an environment it is made at authn. Elsewhere it goes today's
 * way: `viaHost`, then `toFile` when no host answered (`viaHost` is null).
 * `viaHost` gets the sign-in to ask the host under, or null for the stored
 * one (no sign-in is held). When authn could not be reached before anything
 * was sent that changes the environment, a running host takes the save as
 * today. With none, the unreachable error stands and the shared file is not
 * written.
 */
export async function saveConfig<T>(save: {
  readonly inEnvironment: (target: EnvironmentTarget) => Promise<T>;
  readonly viaHost: (signIn: HostAuth | null) => Promise<T | null>;
  readonly toFile: () => Promise<T>;
}): Promise<T> {
  const signIn = await commandSignIn();
  if (signIn === null)
    return (await save.viaHost(null)) ?? (await save.toFile());
  let placement: EnvironmentPlacement | undefined;
  try {
    placement = await environmentPlacement(signIn);
    if (placement.kind === "environment")
      return await save.inEnvironment(placement);
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    if (placement?.kind === "environment" && placementRefusals.has(error)) {
      const environmentId = await computerEnvironmentId(
        signIn.session,
        placement.hostId,
      );
      if (environmentId !== null)
        return save.inEnvironment({ ...placement, environmentId });
    } else {
      if (!unreachableBeforeChange.has(error)) throw error;
      const answered = await save.viaHost(pinnedHostAuth(signIn));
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
 * The environment's side of a read, or null where the shared file alone is
 * read, as today. authn unreachable: the file while a host is running (what
 * it serves today), else the unreachable error.
 */
export async function readEnvironment<T>(
  read: (target: EnvironmentTarget) => Promise<T>,
): Promise<T | null> {
  const signIn = await commandSignIn();
  if (signIn === null) return null;
  try {
    const placement = await environmentPlacement(signIn);
    return placement.kind === "environment" ? await read(placement) : null;
  } catch (error) {
    if (
      error instanceof CliError &&
      unreachableBeforeChange.has(error) &&
      (await runningHostId()) !== null
    )
      return null;
    throw error;
  }
}

/**
 * A read of what is in force. In an environment it is read at authn
 * (`inEnvironment`). Everywhere else, a running host answers (`viaHost`, null
 * when none does), else the shared file (`fromFile`): a host no longer copies
 * its environment's values into that file, so the file alone answers only
 * where no host does. That includes a placement this command cannot read: no
 * sign-in held, an enrollment record that cannot be read, authn unreachable.
 * With no host there, an unreadable record or unreachable authn stays the
 * command's error.
 */
export async function readConfig<T>(read: {
  readonly inEnvironment: (target: EnvironmentTarget) => Promise<T>;
  readonly viaHost: (signIn: HostAuth | null) => Promise<T | null>;
  readonly fromFile: () => Promise<T>;
}): Promise<T> {
  const signIn = await commandSignIn();
  if (signIn === null)
    return (await read.viaHost(null)) ?? (await read.fromFile());
  try {
    const placement = await environmentPlacement(signIn);
    if (placement.kind === "environment")
      return await read.inEnvironment(placement);
  } catch (error) {
    if (
      !(error instanceof CliError) ||
      !(unreachableBeforeChange.has(error) || unreadablePlacements.has(error))
    )
      throw error;
    const answered = await read.viaHost(pinnedHostAuth(signIn));
    if (answered === null) throw error;
    return answered;
  }
  return (
    (await read.viaHost(pinnedHostAuth(signIn))) ?? (await read.fromFile())
  );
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
  for (const row of here) {
    await writeItem(target, "DELETE", kind, {
      key,
      os: row.os === "any" ? null : row.os,
      revision: row.revision,
      upload: null,
    });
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
  value: string,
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

/** A value that is not `{ value: string }` is skipped. */
export async function listEnvironmentVariables(
  target: EnvironmentTarget,
): Promise<ReadonlyMap<string, string>> {
  const rows = await readItemRows(target, "variable");
  const merged = new Map<string, string>();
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
 * file's selection is this computer's own and is not touched; a flag change is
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
  return next;
}
