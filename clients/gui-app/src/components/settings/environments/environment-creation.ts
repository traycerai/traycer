import { version } from "@/hooks/environment/environment-version";
import { teamCandidates } from "../members/team-candidates";
import {
  environmentPath,
  EnvironmentCloudError,
  SETTINGS_REFUSED_MESSAGE,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  sameOwner,
  type DirectoryPage,
  type EnvironmentVersion,
} from "@traycer/protocol/environment/directory";
import type {
  EnvironmentCandidate,
  EnvironmentCreate,
  EnvironmentCreateDraft,
  EnvironmentCreatePreview,
} from "@traycer/protocol/environment/environment-operations";
import {
  environmentCreatePreviewSchema,
  environmentStatusSchema,
  rosterListSchema,
} from "@traycer/protocol/environment/operation-codecs";
import {
  negotiated,
  operationIdentity,
  scopedAuthn,
  type DirectoryIdentity,
} from "@/hooks/environment/scoped-authn";
import type {
  EnvironmentMember,
  EnvironmentRole,
} from "../members/environment-members";

export interface NewEnvironment {
  readonly name: string;
  readonly copySettings: boolean;
  readonly monthlyLimit: string | null;
  readonly audience: "everyone" | ReadonlyMap<string, EnvironmentRole>;
}

// The wire amount counts millionths of a credit. Keep all six decimal places
// even for limits above Number.MAX_SAFE_INTEGER.
export function creditUnits(value: string): string | null {
  if (!/^\d+(?:\.\d{1,6})?$/u.test(value)) return null;
  const parts = value.split(".");
  const fraction = parts.length === 2 ? parts[1] : "";
  const units = (parts[0] + fraction.padEnd(6, "0")).replace(/^0+(?=\d)/u, "");
  return units.length <= 65 ? units : null;
}

export type OwnerRow = DirectoryPage["owners"][number];
type Home = DirectoryPage["authorized"][number];
export interface CreationChoices {
  people: EnvironmentMember[] | null;
  creator: EnvironmentMember;
  fromDefault: ReadonlyMap<string, "Editor" | "Viewer"> | null;
  copyFrom: EnvironmentVersion | null;
  canLimit: boolean;
  prepare: (form: NewEnvironment) => Promise<PreparedEnvironment>;
}
export interface PreparedEnvironment {
  input: EnvironmentCreate;
  preview: EnvironmentCreatePreview;
}

export function mayCreate(identity: DirectoryIdentity, row: OwnerRow): boolean {
  if (
    identity.actingEnvironmentId !== undefined ||
    !identity.directory.owners.includes(row) ||
    !row.capabilities.includes("createEnvironment") ||
    !negotiated(identity, "scoped.environment.previewCreate") ||
    !negotiated(identity, "scoped.environment.create") ||
    !negotiated(identity, "scoped.operation.status")
  )
    return false;
  return row.owner.kind === "personal"
    ? row.owner.userId === identity.userId && row.seatId === null
    : row.seatId !== null && negotiated(identity, "scoped.environment.members");
}

function chosenMembers(
  form: NewEnvironment,
  people: readonly EnvironmentCandidate[],
) {
  if (form.audience === "everyone") return [];
  return Array.from(form.audience, ([seatId, role]) => {
    const person = people.find((candidate) => candidate.seatId === seatId);
    if (!person) throw new Error(SETTINGS_REFUSED_MESSAGE);
    return { seatId, memberId: person.memberId, role: role.toLowerCase() };
  });
}

function draftFor(
  cloud: EnvironmentCloud,
  identity: DirectoryIdentity,
  row: OwnerRow,
  {
    candidates,
    copyFrom,
  }: {
    candidates: readonly EnvironmentCandidate[];
    copyFrom: EnvironmentVersion | null;
  },
) {
  return async (form: NewEnvironment): Promise<PreparedEnvironment> => {
    const { owner, directoryRevision } = row;
    if (!mayCreate(identity, row)) throw new Error(SETTINGS_REFUSED_MESSAGE);
    const units =
      form.monthlyLimit === null ? null : creditUnits(form.monthlyLimit);
    if (
      form.monthlyLimit !== null &&
      (units === null || !row.capabilities.includes("manageBilling"))
    )
      throw new Error(SETTINGS_REFUSED_MESSAGE);
    if (form.copySettings && !copyFrom)
      throw new Error(SETTINGS_REFUSED_MESSAGE);
    let audience: EnvironmentCreateDraft["audience"] = "personal";
    if (owner.kind === "team")
      audience = form.audience === "everyone" ? "everyone" : "chosen";
    const draft: EnvironmentCreateDraft = {
      ...operationIdentity(identity, row),
      owner,
      name: form.name,
      expectedDirectoryRevision: directoryRevision,
      initialLimit: units,
      audience,
      chosen: chosenMembers(form, candidates),
      copyFrom: form.copySettings ? copyFrom : null,
    };
    const preview = await scopedAuthn(cloud, identity, {
      path: "api/v3/environments/preview",
      method: "scoped.environment.previewCreate",
      payload: draft,
      schema: environmentCreatePreviewSchema,
    });
    if (preview.operationId !== draft.operationId)
      throw new Error(SETTINGS_REFUSED_MESSAGE);
    return { input: { ...draft, previewRef: preview.previewRef }, preview };
  };
}

async function readSnapshot(
  cloud: EnvironmentCloud,
  identity: DirectoryIdentity,
  home: Home | undefined,
  candidates: readonly EnvironmentCandidate[],
) {
  if (!home?.capabilities.includes("readPeople") || home.owner.kind !== "team")
    return null;
  const rows = await scopedAuthn(cloud, identity, {
    method: "scoped.environment.members",
    path: environmentPath(home.environmentId) + "/roster",
    schema: rosterListSchema,
  });
  const members = new Map(
    candidates.map((candidate) => [candidate.seatId, candidate.memberId]),
  );
  const roles = new Map<string, "Editor" | "Viewer">();
  for (const row of rows) {
    if (
      members.get(row.seatId) !== row.memberId ||
      roles.has(row.seatId) ||
      (row.role !== "editor" && row.role !== "viewer")
    )
      return null;
    roles.set(row.seatId, row.role === "editor" ? "Editor" : "Viewer");
  }
  return roles;
}

export async function creationChoices(
  cloud: EnvironmentCloud,
  identity: DirectoryIdentity,
  row: OwnerRow,
): Promise<CreationChoices> {
  const { owner } = row;
  if (!mayCreate(identity, row)) throw new Error(SETTINGS_REFUSED_MESSAGE);
  const home = identity.directory.authorized.find(
    (item) =>
      item.isDefault &&
      sameOwner(item.owner, owner) &&
      item.directoryRevision === row.directoryRevision &&
      item.capabilities.includes("read"),
  );
  const candidates =
    owner.kind === "personal"
      ? []
      : await teamCandidates(cloud, identity, owner.teamId);
  const fromDefault = await readSnapshot(
    cloud,
    identity,
    home,
    candidates,
  ).catch(() => null);
  const people = candidates.map((candidate): EnvironmentMember => ({
    id: candidate.seatId,
    name: candidate.name,
    role: "Viewer",
  }));
  const creator = candidates.find((person) => person.seatId === row.seatId);
  if (owner.kind === "team" && creator?.memberId !== identity.userId)
    throw new Error(SETTINGS_REFUSED_MESSAGE);
  const copyFrom = home?.capabilities.includes("shareFrom")
    ? version(home)
    : null;
  return {
    creator: {
      id: row.seatId ?? identity.userId,
      name: creator?.name ?? identity.username,
      role: "Editor",
    },
    people: owner.kind === "team" ? people : null,
    canLimit: row.capabilities.includes("manageBilling"),
    copyFrom,
    fromDefault,
    prepare: draftFor(cloud, identity, row, { candidates, copyFrom }),
  };
}

function requireCreationRights(
  identity: DirectoryIdentity,
  input: EnvironmentCreate,
) {
  const { actor } = input;
  const row = identity.directory.owners.find((entry) =>
    sameOwner(entry.owner, input.owner),
  );
  if (
    !row ||
    !mayCreate(identity, row) ||
    actor.personId !== identity.userId ||
    actor.seatId !== row.seatId ||
    actor.actingAs !== null ||
    row.directoryRevision !== input.expectedDirectoryRevision ||
    (input.initialLimit !== null && !row.capabilities.includes("manageBilling"))
  )
    throw new Error(SETTINGS_REFUSED_MESSAGE);
}

export async function createEnvironment(
  cloud: EnvironmentCloud,
  identity: DirectoryIdentity,
  input: EnvironmentCreate,
) {
  const { actor, operationId, fingerprint } = input;
  requireCreationRights(identity, input);
  const payload = { actor, operationId, fingerprint };
  const status = () =>
    scopedAuthn(cloud, identity, {
      method: "scoped.operation.status",
      path: "api/v3/environments/operations/status",
      payload,
      schema: environmentStatusSchema,
    });
  let answer = await scopedAuthn(cloud, identity, {
    method: "scoped.environment.create",
    path: "api/v3/environments",
    payload: input,
    schema: environmentStatusSchema,
  }).catch((error: unknown) => {
    if (
      error instanceof EnvironmentCloudError &&
      (error.kind === "unavailable" || error.kind === "no_response")
    )
      return null;
    throw error;
  });
  if (answer && answer.operationId !== operationId)
    throw new Error(SETTINGS_REFUSED_MESSAGE);
  if (
    !answer ||
    answer.kind === "pending" ||
    answer.kind === "pendingRecovery" ||
    answer.kind === "unknown"
  )
    answer = await status();
  if (
    answer.operationId !== operationId ||
    answer.kind !== "applied" ||
    !("environmentId" in answer) ||
    !answer.effectIds.includes(answer.environmentId)
  )
    throw new Error(SETTINGS_REFUSED_MESSAGE);
  return answer.environmentId;
}
