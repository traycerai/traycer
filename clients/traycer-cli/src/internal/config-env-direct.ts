// When no host answers, a signed-in command line writes the variables and the
// selected shell of the environment this computer is in. A running host, Desktop, an agent session, Local, and a
// command line that was never signed in stay on the shared file.
import { readFile } from "node:fs/promises";
import { defaultShellArgs } from "@traycer/protocol/config/store";
import { hostOsOfPlatform } from "@traycer/protocol/host/environment/host-os";
import {
  environmentPath,
  EnvironmentCloudError,
  isCloudFailure,
  isSuccess,
  sendSettings,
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
  writeCliConfig,
  type CliConfig,
} from "../store/config-store";
import { readCredentials } from "../store/credentials";
import { hostEnrollmentRecordPath } from "../store/paths";
import {
  createCliEnvironmentCloud,
  type CliEnvironmentCloud,
} from "./cli-environment-cloud";
import {
  AUTHN_UNREACHABLE_MESSAGE,
  storedCredentialRejectedCliError,
} from "./host-door-words";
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

const hostPlacementSchema = z.object({
  hosts: z.array(
    z.object({
      hostId: z.string(),
      environmentId: z.string().nullable().optional(),
    }),
  ),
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
  readonly session: CliEnvironmentCloud;
}

export type DirectConfigEnv =
  | { readonly kind: "file" }
  | ({ readonly kind: "environment" } & EnvironmentTarget);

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

function authnUnreachable(): CliError {
  return cliError({
    code: CLI_ERROR_CODES.CLOUD_UNREACHABLE,
    message: AUTHN_UNREACHABLE_MESSAGE,
    details: null,
    exitCode: 1,
  });
}

function asCli(session: CliEnvironmentCloud, error: unknown): CliError {
  if (error instanceof CliError) return error;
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
    return session.signInRejected()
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

function accept(session: CliEnvironmentCloud, answer: EnvironmentAnswer): void {
  const failure = refusalOf(session, answer);
  if (failure !== null) throw failure;
}

/** True when a host is up. Anything other than "not running" stays on the file. */
async function hostIsRunning(): Promise<boolean> {
  try {
    await resolveEndpoint();
    return true;
  } catch (error) {
    return !(
      error instanceof CliError &&
      error.code === CLI_ERROR_CODES.HOST_NOT_RUNNING
    );
  }
}

/**
 * This install's host id, or null when the computer was never enrolled.
 * An unreadable record saves nothing: writing the shared file would hide
 * whichever environment the computer is in.
 */
async function enrolledHostId(): Promise<string | null> {
  let text: string;
  try {
    text = await readFile(hostEnrollmentRecordPath(config.environment), "utf8");
  } catch (error) {
    if (isErrnoException(error) && error.code === "ENOENT") return null;
    throw environmentRefused();
  }
  try {
    const parsed: unknown = JSON.parse(text);
    const record = enrollmentHostSchema.safeParse(parsed);
    return record.success ? record.data.hostId : null;
  } catch {
    return null;
  }
}

async function computerEnvironmentId(
  session: CliEnvironmentCloud,
): Promise<string | null> {
  const hostId = await enrolledHostId();
  if (hostId === null) return null;
  const answer = await ask(session, "GET", HOSTS_PATH, null);
  const matches = parseAnswer(
    session,
    answer,
    hostPlacementSchema,
  ).hosts.filter((host) => host.hostId === hostId);
  if (matches.length === 0) return null;
  const placements = new Set(matches.map((host) => host.environmentId ?? null));
  if (placements.size !== 1) throw environmentRefused();
  const environmentId = matches[0]?.environmentId ?? null;
  return environmentId !== null && environmentId.length > 0
    ? environmentId
    : null;
}

/**
 * Sign-in is the credentials file, not `resolveHostAuth`: the existing config
 * tests mock that function, and they have no credentials file.
 * `resolveEndpoint` runs only after a credentials file exists.
 */
export async function directConfigEnv(): Promise<DirectConfigEnv> {
  if (isAgentSession(process.env) || runByDesktop()) return { kind: "file" };
  const stored = await readCredentials();
  if (stored === null || stored.token.length === 0) return { kind: "file" };
  if (await hostIsRunning()) return { kind: "file" };
  const session = createCliEnvironmentCloud({
    token: stored.token,
    authnBaseUrl: config.authnBaseUrl,
    userId: stored.user.id,
  });
  const environmentId = await computerEnvironmentId(session);
  if (environmentId === null) return { kind: "file" };
  return { kind: "environment", environmentId, session };
}

function itemPath(environmentId: string, kind: ItemKind): string {
  return `${environmentPath(environmentId)}/items/${encodeURIComponent(kind)}`;
}

async function readItemRows(
  target: EnvironmentTarget,
  kind: ItemKind,
): Promise<readonly ItemRow[]> {
  const answer = await ask(
    target.session,
    "GET",
    `${environmentPath(target.environmentId)}/items?kind=${encodeURIComponent(kind)}`,
    null,
  );
  return parseAnswer(target.session, answer, itemRowsSchema).items;
}

/** The `any` row's revision. Null means there is no row, so a put creates one. */
function anyRevision(rows: readonly ItemRow[], key: string): number | null {
  const matches = rows.filter(
    (row) => row.key === key && (row.os === "any" || row.os === null),
  );
  const revision = matches[0]?.revision;
  if (revision === undefined) return null;
  if (matches.some((row) => row.revision !== revision))
    throw environmentRefused();
  return revision;
}

/** Writes the `any` row (`os: null`), the row the host's own save writes. */
async function putItem(
  target: EnvironmentTarget,
  rows: readonly ItemRow[],
  kind: ItemKind,
  key: string,
  value: unknown,
): Promise<void> {
  const answer = await ask(
    target.session,
    "PUT",
    itemPath(target.environmentId, kind),
    { key, os: null, value, revision: anyRevision(rows, key), upload: null },
  );
  accept(target.session, answer);
}

/** False when the environment has no `any` row for the key. */
async function deleteItem(
  target: EnvironmentTarget,
  rows: readonly ItemRow[],
  kind: ItemKind,
  key: string,
): Promise<boolean> {
  const revision = anyRevision(rows, key);
  if (revision === null) return false;
  const answer = await ask(
    target.session,
    "DELETE",
    itemPath(target.environmentId, kind),
    { key, os: null, revision, upload: null },
  );
  accept(target.session, answer);
  return true;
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

/**
 * The remembered shells are this computer's own, so the store's operation
 * still runs on the shared file; the file's selection is put back as it was,
 * because the selection is the environment's.
 */
async function keepingFileSelection<T>(
  applyLocally: () => Promise<T>,
): Promise<T> {
  const { shell: before } = await readCliConfig();
  const result = await applyLocally();
  const current = await readCliConfig();
  if (!sameSelection(current.shell, before)) {
    await writeCliConfig({
      ...current,
      shell: {
        ...current.shell,
        path: before.path,
        args:
          before.path === null
            ? null
            : [...(before.args ?? defaultShellArgs(before.path))],
      },
    });
  }
  return result;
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
 * there (a put, or a delete when it leaves the system default), then the
 * store's operation runs on the file with the file's selection kept. Nothing
 * is written when authn does not accept the change. Returns the selection now
 * in force.
 */
export async function saveEnvironmentShell(
  target: EnvironmentTarget,
  operation: ShellOperation,
  applyLocally: () => Promise<unknown>,
): Promise<ShellSelection> {
  const rows = await readItemRows(target, "shell");
  const environment =
    rowsInForce(rows, shellValueSchema).get(SHELL_KEY) ?? null;
  const file = await readCliConfig();
  const inForce: ShellSelection = environment ?? file.shell;
  const next = nextShellSelection(file, inForce, operation);
  if (!sameSelection(next, inForce)) {
    if (next.path === null) await deleteItem(target, rows, "shell", SHELL_KEY);
    else
      await putItem(target, rows, "shell", SHELL_KEY, {
        path: next.path,
        args: [...(next.args ?? [])],
      });
  }
  await keepingFileSelection(applyLocally);
  return next;
}
