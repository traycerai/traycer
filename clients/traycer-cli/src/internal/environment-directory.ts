import { config } from "../config";
import {
  parseScopedMethods,
  SCOPED_METHODS_RESPONSE_HEADER,
} from "@traycer/protocol/auth/user-record-negotiation";
import { followSignInDirectory } from "@traycer-clients/shared/auth/auth-validation";
import { readSignInDirectory } from "@traycer-clients/shared/environment/sign-in-directory";
import {
  sendSettings,
  CLOUD_UNAVAILABLE_MESSAGE,
  NEEDS_PERMISSION_MESSAGE,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  dispatchScoped,
  readDirectoryPage,
} from "@traycer/protocol/environment/compatibility";
import { discoveryListSchema } from "@traycer/protocol/environment/operation-codecs";
import type {
  Discovery,
  Owner,
} from "@traycer/protocol/environment/environment-operations";
import {
  sameOwner,
  type DirectoryPage,
  type EnvironmentActor,
  type EnvironmentVersion,
  type EnvironmentCapability,
} from "@traycer/protocol/environment/multi-environment";
import type { SchemaVersion } from "@traycer/protocol/framework";
import type { z } from "zod";
import { CLI_ERROR_CODES, cliError, type CliError } from "../runner/errors";
import { createCliEnvironmentCloud } from "./cli-environment-cloud";
import {
  hostTokenFailureCliError,
  storedCredentialRejectedCliError,
} from "./host-door-words";
import { resolveHostAuth } from "./host-auth";
import { storedSignInAsAuthnTakesIt } from "./sign-in-environments";

type OwnerRow = DirectoryPage["owners"][number];
type Entry = DirectoryPage["authorized"][number];
export interface EnvironmentRow {
  owner: Owner;
  name: string;
  label: string;
  environmentId: string;
  capabilities: readonly EnvironmentCapability[];
  entry: Entry | null;
  discovery: Discovery | null;
}

export interface EnvironmentSession {
  cloud: EnvironmentCloud;
  methods: ReadonlyMap<string, SchemaVersion>;
  personId: string;
  actingAs: string | null;
  owners: readonly OwnerRow[];
  teams: ReadonlyMap<string, string>;
  rows: EnvironmentRow[];
}

export function unavailable(): CliError {
  return cliError({
    code: CLI_ERROR_CODES.CLOUD_UNREACHABLE,
    message: CLOUD_UNAVAILABLE_MESSAGE,
    details: { kind: "unavailable" },
    exitCode: 1,
  });
}

export function stalePreview(): CliError {
  return cliError({
    code: CLI_ERROR_CODES.INVALID_ARGUMENT,
    message: "Review the changes and try again.",
    details: { kind: "stalePreview" },
    exitCode: 1,
  });
}

export function invalid(message: string): CliError {
  return cliError({
    code: CLI_ERROR_CODES.INVALID_ARGUMENT,
    message,
    details: { kind: "invalidArgument" },
    exitCode: 1,
  });
}

export function denied(): CliError {
  return cliError({
    code: CLI_ERROR_CODES.FORBIDDEN,
    message: NEEDS_PERMISSION_MESSAGE,
    details: { kind: "denied" },
    exitCode: 1,
  });
}

export function missing(): CliError {
  return cliError({
    code: CLI_ERROR_CODES.NOT_FOUND,
    message: "Not found.",
    details: { kind: "notFound" },
    exitCode: 1,
  });
}

export function unsupported(method: string): CliError {
  return cliError({
    code: CLI_ERROR_CODES.HOST_UNSUPPORTED,
    message: "Update Traycer and try again.",
    details: {
      kind: "upgradeRequired",
      capability: method,
      minimumVersion: method === "epic.create" ? "1.8" : "1.0",
    },
    exitCode: 1,
  });
}

type DirectoryMethod =
  | "scoped.host.directory"
  | "scoped.host.install"
  | "scoped.host.plan"
  | "scoped.host.accept"
  | "scoped.host.settle"
  | "scoped.credit.usage"
  | "scoped.credit.policy"
  | "scoped.item.list"
  | "scoped.item.preview"
  | "scoped.item.commit"
  | "scoped.item.status"
  | "scoped.directory.discovery"
  | "scoped.directory.history"
  | "scoped.environment.previewCreate"
  | "scoped.environment.create"
  | "scoped.environment.request"
  | "scoped.environment.members"
  | "scoped.operation.status"
  | "scoped.work.createTarget"
  | "scoped.epic.create"
  | "scoped.epic.list"
  | "scoped.epic.move";

export function requireMethod(
  session: EnvironmentSession,
  method: DirectoryMethod,
): void {
  if (dispatchScoped(method, session.methods, "", () => true as const) !== true)
    throw unsupported(method);
}

export async function request<T>(
  session: EnvironmentSession,
  method: DirectoryMethod,
  target: string | { path: string; body: unknown },
  schema: z.ZodType<T>,
): Promise<T> {
  requireMethod(session, method);
  if (typeof target !== "string" && !session.cloud.onOriginSignIn())
    throw storedCredentialRejectedCliError();
  const sent =
    typeof target === "string"
      ? sendSettings(session.cloud, "GET", target, null)
      : sendSettings(session.cloud, "POST", target.path, target.body);
  const answer = await sent.catch(() => {
    throw unavailable();
  });
  if (!session.cloud.onOriginSignIn() || answer.status === 401)
    throw storedCredentialRejectedCliError();
  if (answer.status >= 200 && answer.status < 300) {
    const parsed = schema.safeParse(answer.body);
    if (parsed.success) return parsed.data;
  }
  if (answer.status === 403) throw denied();
  if (answer.status === 404) throw missing();
  if (
    typeof target !== "string" &&
    (answer.status === 409 || answer.status === 400)
  )
    throw cliError({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message: "Review the changes and try again.",
      details: {
        kind: answer.status === 409 ? "stalePreview" : "invalidArgument",
      },
      exitCode: 1,
    });
  throw unavailable();
}

export function labelForRole(role: string): string {
  return role.charAt(0).toUpperCase() + role.slice(1);
}

export function actor(
  session: EnvironmentSession,
  owner: Owner,
): EnvironmentActor {
  const record = session.owners.find((row) => sameOwner(row.owner, owner));
  if (!record || (owner.kind === "team") !== (record.seatId !== null))
    throw denied();
  return {
    personId: session.personId,
    seatId: record.seatId,
    actingAs: session.actingAs,
  };
}

export function version(entry: Entry): EnvironmentVersion {
  const {
    owner,
    environmentId,
    generation,
    directoryRevision,
    accessRevision,
    rosterRevision,
    audienceRevision,
  } = entry;
  return {
    owner,
    environmentId,
    generation,
    directoryRevision,
    accessRevision,
    rosterRevision,
    audienceRevision,
  };
}

function ownerLabel(session: EnvironmentSession, owner: Owner): string {
  if (owner.kind === "personal") {
    if (owner.userId !== session.personId) throw unavailable();
    return "Personal";
  }
  const slug = session.teams.get(owner.teamId);
  if (!slug) throw unavailable();
  return slug;
}

function requireCompleteDirectory(
  directory: DirectoryPage,
  viewer: EnvironmentActor,
): void {
  const authorized = new Map<string, number>();
  const key = (owner: Owner) =>
    owner.kind === "team" ? "team:" + owner.teamId : "personal:" + owner.userId;
  for (const { owner } of directory.authorized) {
    const id = key(owner);
    authorized.set(id, (authorized.get(id) ?? 0) + 1);
  }
  if (
    directory.nextCursor !== null ||
    directory.owners.some(
      ({ owner, total }) => (authorized.get(key(owner)) ?? 0) !== total,
    ) ||
    readDirectoryPage(viewer, directory, null) === "restart"
  )
    throw unavailable();
}

export async function openDirectory(): Promise<EnvironmentSession> {
  const auth = await resolveHostAuth("required");
  if (!auth) throw hostTokenFailureCliError({ kind: "no-sign-in" });
  const signed = await storedSignInAsAuthnTakesIt(
    auth,
    storedCredentialRejectedCliError,
  );
  if (signed.user.user.id !== auth.userId)
    throw storedCredentialRejectedCliError();
  const cloud = createCliEnvironmentCloud(signed.auth, false).cloud;
  if (!cloud.onOriginSignIn()) throw storedCredentialRejectedCliError();
  const { auth: validatedAuth, ...first } = signed;
  const identity =
    first.user.environments.directory?.nextCursor != null
      ? await followSignInDirectory(
          validatedAuth.authnBaseUrl,
          validatedAuth.token,
          first,
          null,
        )
      : first;
  if (!cloud.onOriginSignIn()) throw storedCredentialRejectedCliError();
  const user = readSignInDirectory(identity.user);
  if (!user || user.user.id !== auth.userId) throw unavailable();
  const directory = user.environments.directory;
  if (!directory) {
    if (identity.scopedMethods?.has("scoped.directory.list"))
      throw unavailable();
    throw unsupported("scoped.directory.list");
  }
  const viewer = {
    personId: user.user.id,
    seatId: null,
    actingAs: user.actingAs?.environmentId ?? null,
  };
  requireCompleteDirectory(directory, viewer);
  const session: EnvironmentSession = {
    cloud,
    methods: identity.scopedMethods ?? new Map(),
    personId: viewer.personId,
    actingAs: viewer.actingAs,
    teams: new Map(
      user.teamSubscriptions.map(({ team }) => [team.id, team.slug]),
    ),
    owners: directory.owners,
    rows: [],
  };
  for (const entry of directory.authorized) {
    const { name, owner, environmentId, capabilities } = entry;
    if (
      !capabilities.includes("read") &&
      !capabilities.includes("discover") &&
      !capabilities.includes("readSpendSummary")
    )
      continue;
    session.rows.push({
      name,
      owner,
      environmentId,
      capabilities,
      label: ownerLabel(session, owner) + " / " + name,
      entry,
      discovery: null,
    });
  }
  return session;
}

export async function discover(session: EnvironmentSession): Promise<void> {
  if (!session.methods.has("scoped.directory.discovery")) return;
  const byId = new Map(session.rows.map((row) => [row.environmentId, row]));
  for (const { owner } of session.owners) {
    if (owner.kind !== "team") continue;

    const path =
      "api/v3/teams/" +
      encodeURIComponent(owner.teamId) +
      "/environments/discovery";
    const entries = await request(
      session,
      "scoped.directory.discovery",
      path,
      discoveryListSchema,
    );
    const seen = new Set<string>();
    for (const discovery of entries) {
      const { name, environmentId, capabilities } = discovery;
      if (seen.has(environmentId)) throw unavailable();
      seen.add(environmentId);
      const prior = byId.get(environmentId);
      if (prior && !sameOwner(owner, prior.owner)) throw unavailable();
      // Discovery is newer than the membership snapshot. An outside row
      // must never inherit its predecessor's role, revisions or permissions.
      if (
        !capabilities.includes("discover") &&
        !capabilities.includes("askToJoin") &&
        !capabilities.includes("readSpendSummary")
      ) {
        byId.delete(environmentId);
        continue;
      }
      byId.set(environmentId, {
        name,
        owner,
        environmentId,
        capabilities,
        label: ownerLabel(session, owner) + " / " + name,
        entry: null,
        discovery,
      });
    }
  }
  session.rows = [...byId.values()];
}

export function resolveEnvironment(
  session: EnvironmentSession,
  selector: string,
): EnvironmentRow {
  const exact = session.rows.find((row) => row.environmentId === selector);
  const qualified = session.rows.filter((row) => row.label === selector);
  const candidates = exact
    ? [exact]
    : qualified.length
      ? qualified
      : session.rows.filter((row) => row.name === selector);
  if (candidates.length === 0) throw missing();
  const row = candidates[0];
  if (candidates.length !== 1 || (!exact && row.label !== selector)) {
    const names = candidates.map(
      (item) => item.label + " (" + item.environmentId + ")",
    );
    throw cliError({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message:
        "Choose " +
        new Intl.ListFormat("en", { type: "disjunction" }).format(names) +
        ".",
      details: {
        kind: "ambiguous",
        environmentIds: candidates.map((item) => item.environmentId),
      },
      exitCode: 1,
    });
  }
  return row;
}

export async function taskServer(
  session: EnvironmentSession,
): Promise<EnvironmentSession> {
  const cloud = { ...session.cloud, authnBaseUrl: config.serverBaseUrl };
  const token = cloud.bearer.getBearerToken();
  if (!token || !cloud.onOriginSignIn())
    throw storedCredentialRejectedCliError();
  const response = await fetch(
    new URL("/api/scoped-methods", config.serverBaseUrl),
    {
      method: "GET",
      headers: { Authorization: "Bearer " + token },
      signal: AbortSignal.timeout(15000),
      redirect: "manual",
    },
  ).catch(() => {
    throw unavailable();
  });
  await response.body?.cancel();
  if (!cloud.onOriginSignIn() || response.status === 401)
    throw storedCredentialRejectedCliError();
  if (response.status === 403) throw denied();
  if (!response.ok && response.status !== 404) throw unavailable();
  const methods = parseScopedMethods(
    response.ok ? response.headers.get(SCOPED_METHODS_RESPONSE_HEADER) : null,
  );
  return { ...session, cloud, methods };
}
