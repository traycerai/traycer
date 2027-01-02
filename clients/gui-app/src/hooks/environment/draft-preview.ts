import { canonicalJsonSha256 } from "@traycer/protocol/environment/canonical-sha256";
import {
  sameOwner,
  type DirectoryPage,
  type EnvironmentBinding,
} from "@traycer/protocol/environment/multi-environment";
import {
  sendPreviewSchema,
  operationOutcomeSchema,
} from "@traycer/protocol/environment/operation-codecs";
import type {
  SendPreview,
  TaskCreate,
} from "@traycer/protocol/environment/environment-operations";
import type { AuthService } from "@/lib/auth/auth-service";
import {
  type AuthContextMetadata,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { phoneEnvironmentReady } from "@/stores/home/phone-environment-return";
import {
  readDraftEnvironment,
  writeDraftEnvironment,
} from "@/stores/home/landing-draft-environment";
import { operationIdentity, type DirectoryIdentity } from "./scoped-authn";
import { version } from "./environment-version";

type Entry = DirectoryPage["authorized"][number];
const changed = "Check the environment and computer before sending.";
export interface DraftRoute {
  identity: DirectoryIdentity;
  auth: AuthService;
  entry: Entry;
  hostId: string | null;
  sandboxShape: string | null;
}
const equal = (left: unknown, right: unknown) =>
  canonicalJsonSha256(left) === canonicalJsonSha256(right);
function current(identity: DirectoryIdentity) {
  const state = useAuthStore.getState();
  return (
    phoneEnvironmentReady() &&
    state.status === "signed-in" &&
    state.contextMetadata?.directory === identity.directory &&
    !state.contextMetadata.directoryIncomplete &&
    state.contextMetadata.scopedMethods === identity.scopedMethods &&
    state.contextMetadata.userId === identity.userId &&
    state.contextMetadata.actingEnvironmentId === identity.actingEnvironmentId
  );
}
function receiver(route: DraftRoute, bindings: readonly EnvironmentBinding[]) {
  if (route.sandboxShape !== null) {
    if (
      route.hostId !== null ||
      !route.entry.capabilities.includes("createSandbox")
    )
      throw new Error(changed);
    return null;
  }
  const selected = bindings.filter((row) => row.hostId === route.hostId);
  if (selected.length !== 1) throw new Error(changed);
  return selected[0];
}
export function previewRefreshDelay(preview: SendPreview) {
  return Math.max(1000, preview.expiresAtMs - Date.now());
}

export async function readDraftPreview(
  route: DraftRoute,
  bindings: readonly EnvironmentBinding[],
) {
  const { entry, identity, hostId, sandboxShape } = route;
  const owner = identity.directory.owners.find((row) =>
    sameOwner(entry.owner, row.owner),
  );
  if (
    !owner ||
    !current(identity) ||
    owner.directoryRevision !== entry.directoryRevision ||
    !entry.capabilities.includes("createWork") ||
    !entry.capabilities.includes("read")
  )
    throw new Error(changed);
  const execution = receiver(route, bindings);
  const target = version(entry);
  const operation = { ...operationIdentity(identity, owner), target };
  const result = await route.auth.scopedTaskRequest(
    "scoped.work.createTarget",
    "/api/environments/" + target.environmentId + "/send-preview",
    { operation, hostId, sandboxShape },
    operation.operationId,
  );
  if (!current(identity)) throw new Error(changed);
  const outcome = operationOutcomeSchema.safeParse(result);
  if (outcome.success) {
    if (
      outcome.data.kind !== "spendLimit" ||
      outcome.data.operationId !== operation.operationId
    )
      throw new Error(changed);
    return outcome.data;
  }
  const preview = sendPreviewSchema.parse(result);
  if (
    !matchesPreview(preview, route, execution) ||
    !equal(preview.operation, operation)
  )
    throw new Error(changed);
  return preview;
}
function matchesPreview(
  preview: SendPreview,
  route: DraftRoute,
  execution: EnvironmentBinding | null,
) {
  const { entry, sandboxShape } = route;
  const target = version(entry);
  if (
    !equal(preview.selected, target) ||
    !equal(preview.implied, target) ||
    !equal(preview.execution, execution) ||
    preview.audience !== entry.audience ||
    (preview.quote?.shape ?? null) !== sandboxShape ||
    preview.expiresAtMs <= Date.now()
  )
    return false;
  return true;
}

interface Confirmation {
  identity: DirectoryIdentity;
  preview: SendPreview;
}
const confirmed = new Map<string, Confirmation>();
export function showDraftPreview(draftId: string, value: Confirmation) {
  confirmed.set(draftId, value);
  return () => {
    if (confirmed.get(draftId) === value) confirmed.delete(draftId);
  };
}
export function currentDraftPreview(draftId: string | null) {
  if (!draftId) return null;
  const value = confirmed.get(draftId);
  return value &&
    current(value.identity) &&
    value.preview.expiresAtMs > Date.now()
    ? value.preview
    : null;
}

function validBinding(
  binding: EnvironmentBinding | null,
  hostId: string,
  teamId: string | null,
) {
  if (
    !binding ||
    binding.hostId !== hostId ||
    binding.movingAcceptanceId !== null ||
    binding.registrationGen === undefined
  )
    return false;
  return (
    (binding.owner.kind === "team" ? binding.owner.teamId : null) === teamId
  );
}

interface Press {
  draftId: string | null;
  taskId: string;
  hostId: string;
  teamId: string | null;
}

function needsTarget(
  metadata: AuthContextMetadata | null,
  emptySandbox: boolean,
) {
  if (metadata?.directoryIncomplete) return true;
  const directory = metadata?.directory;
  return (
    !!directory &&
    (emptySandbox ||
      directory.nextCursor !== null ||
      directory.owners.some((row) => row.total > 1))
  );
}
export function replayDraftTarget(press: Press): TaskCreate | undefined {
  const meta = useAuthStore.getState().contextMetadata;
  const saved =
    meta && press.draftId
      ? readDraftEnvironment(meta.userId, press.draftId)
      : null;
  if (!saved) {
    if (needsTarget(meta, false)) throw new Error(changed);
    return undefined;
  }
  if (
    saved.taskId !== press.taskId ||
    !validBinding(saved.execution, press.hostId, press.teamId) ||
    !confirmDraftCreate(saved, press.hostId)
  )
    throw new Error(changed);
  return saved;
}
function sameDestination(saved: TaskCreate, preview: SendPreview) {
  return (
    equal(saved.operation.target, preview.selected) &&
    equal(saved.execution, preview.execution) &&
    equal(saved.operation.actor, preview.operation.actor) &&
    saved.payerId === preview.payerId
  );
}

function previewTarget(taskId: string, preview: SendPreview): TaskCreate {
  return {
    operation: preview.operation,
    taskId,
    itemId: taskId,
    type: "epic",
    execution: preview.execution,
    parent: null,
    payerId: preview.payerId,
    confirmationRef: preview.confirmationRef,
    creationId: preview.operation.operationId,
    restoreEpoch: null,
    receiverNamespace: null,
  };
}

export class DraftPreviewChanged extends Error {
  constructor() {
    super(changed);
  }
}

export function draftCreateTarget(
  press: Press,
  preview: SendPreview | null,
  emptySandbox: boolean,
): TaskCreate | undefined {
  const { draftId, taskId, hostId } = press;
  const meta = useAuthStore.getState().contextMetadata;
  const saved =
    meta && draftId ? readDraftEnvironment(meta.userId, draftId) : null;
  if (!preview) {
    if (saved || needsTarget(meta, emptySandbox))
      throw new DraftPreviewChanged();
    return undefined;
  }
  if (!meta || !draftId || currentDraftPreview(draftId) !== preview)
    throw new DraftPreviewChanged();
  if (!validExecution(preview, press, emptySandbox))
    throw new DraftPreviewChanged();
  const target =
    saved?.taskId === taskId ? saved : previewTarget(taskId, preview);
  if (!sameDestination(target, preview)) throw new DraftPreviewChanged();
  if (!confirmDraftCreate(target, hostId)) throw new DraftPreviewChanged();
  if (saved !== target) writeDraftEnvironment(meta.userId, draftId, target);
  return target;
}

function validExecution(
  preview: SendPreview,
  press: Press,
  emptySandbox: boolean,
) {
  if (preview.execution)
    return validBinding(preview.execution, press.hostId, press.teamId);
  const { owner } = preview.operation.target;
  return (
    emptySandbox &&
    preview.quote !== null &&
    (owner.kind === "team" ? owner.teamId : null) === press.teamId
  );
}

function permitsCreate(
  entry: Entry,
  target: TaskCreate,
  hostId: string | null,
) {
  if (
    !equal(version(entry), target.operation.target) ||
    !entry.capabilities.includes("createWork") ||
    !entry.capabilities.includes("read")
  )
    return false;
  return target.execution
    ? entry.capabilities.includes("useComputer") &&
        target.execution.hostId === hostId
    : entry.capabilities.includes("createSandbox");
}

export function confirmDraftCreate(target: TaskCreate, hostId: string | null) {
  const { contextMetadata: meta, status } = useAuthStore.getState();
  const { actor, target: home } = target.operation;
  if (
    !phoneEnvironmentReady() ||
    status !== "signed-in" ||
    meta?.userId !== actor.personId ||
    (meta.actingEnvironmentId ?? null) !== actor.actingAs ||
    meta.directoryIncomplete ||
    meta.directory?.nextCursor !== null
  )
    return false;
  const entry = meta.directory.authorized.find(
    (row) => row.environmentId === home.environmentId,
  );
  const owner = meta.directory.owners.find((row) =>
    sameOwner(row.owner, home.owner),
  );
  return (
    owner?.seatId === actor.seatId &&
    owner.directoryRevision === home.directoryRevision &&
    entry !== undefined &&
    permitsCreate(entry, target, hostId)
  );
}
