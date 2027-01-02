import { z } from "zod";
import { resolveLegacyTarget } from "@traycer/protocol/environment/compatibility";
import type { TaskCreate } from "@traycer/protocol/environment/environment-operations";
import { taskCreateSchema } from "@traycer/protocol/environment/operation-codecs";
import {
  sameOwner,
  type DirectoryPage,
  type EnvironmentBinding,
  type EnvironmentTarget,
} from "@traycer/protocol/environment/multi-environment";
import { browserTabId } from "@/lib/browser-tab-identity";
import { scopedPersistKey } from "@/lib/persist/keys";
import { sandboxSetupStageTarget } from "@/lib/sandboxes/sandbox-setup-draft-stage";
import { getDesktopEpicOwnershipBridge } from "@/lib/windows/desktop-epic-ownership";
import type { LandingDraftTab } from "./landing-draft-store";

function placementKey(accountId: string, draftId: string): string {
  const windowId = getDesktopEpicOwnershipBridge()?.windowId ?? browserTabId();
  return scopedPersistKey(
    "landing-draft-environment",
    "v1",
    encodeURIComponent(accountId),
    encodeURIComponent(windowId),
    encodeURIComponent(draftId),
  );
}

// A pre-send choice follows the draft across window and tab restarts.
// Never overwrite the submitted operation used to recover an unanswered Send.
function choiceKey(accountId: string, draftId: string) {
  return scopedPersistKey(
    "landing-draft-choice",
    "v1",
    encodeURIComponent(accountId),
    encodeURIComponent(draftId),
  );
}

export function draftChoice(accountId: string, draftId: string) {
  try {
    return window.localStorage.getItem(choiceKey(accountId, draftId));
  } catch {
    return null;
  }
}

export function saveDraftChoice(
  accountId: string,
  draftId: string,
  home: string,
) {
  window.localStorage.setItem(choiceKey(accountId, draftId), home);
}

function matchesPlacement(
  home: EnvironmentTarget,
  binding: EnvironmentBinding,
): boolean {
  return (
    sameOwner(home.owner, binding.owner) &&
    home.environmentId === binding.environmentId &&
    home.generation === binding.generation &&
    binding.movingAcceptanceId === null
  );
}

function belongsTo(placement: TaskCreate, accountId: string): boolean {
  const { operation, execution } = placement;
  return (
    operation.actor.personId === accountId &&
    (operation.target.owner.kind !== "personal" ||
      operation.target.owner.userId === accountId) &&
    (execution === null || matchesPlacement(operation.target, execution))
  );
}

/** An intent for the next preview or a retry, never proof of current access. */
export function readDraftEnvironment(
  accountId: string,
  draftId: string,
): TaskCreate | null {
  try {
    const raw = window.localStorage.getItem(placementKey(accountId, draftId));
    if (raw === null) return null;
    const parsed = taskCreateSchema.safeParse(JSON.parse(raw));
    return parsed.success && belongsTo(parsed.data, accountId)
      ? parsed.data
      : null;
  } catch {
    return null;
  }
}

/** Keep the whole operation together. A failed save must reach the caller
 * before dispatch, otherwise a restart could make a second operation. */
export function writeDraftEnvironment(
  accountId: string,
  draftId: string,
  placement: TaskCreate | null,
): void {
  const key = placementKey(accountId, draftId);
  if (placement === null) {
    window.localStorage.removeItem(key);
    return;
  }
  const checked = taskCreateSchema.parse(placement);
  if (!belongsTo(checked, accountId)) {
    throw new Error("Draft placement does not match its account or computer");
  }
  window.localStorage.setItem(key, JSON.stringify(checked));
}

const legacyEnvironment = z.discriminatedUnion("bucket", [
  z.object({
    bucket: z.literal("team"),
    id: z.string().min(1),
    ownerId: z.string().min(1),
    hostId: z.null(),
  }),
  z.object({
    bucket: z.literal("personal"),
    id: z.literal("personal"),
    ownerId: z.string().nullable(),
    hostId: z.null(),
  }),
  z.object({
    bucket: z.literal("local"),
    id: z.string(),
    ownerId: z.null(),
    hostId: z.string().min(1),
  }),
]);

type LegacySelection =
  | { kind: "default"; home: DirectoryPage["authorized"][number] }
  | { kind: "unresolved" }
  | { kind: "unavailable" };

type Owner = EnvironmentTarget["owner"];
type OriginalTarget =
  | {
      kind: "known";
      owner: Owner;
      environmentId: string | undefined;
      hostId: string | null;
      newSandbox: boolean;
    }
  | { kind: "unresolved" | "unavailable" };

function computerOf(draft: LandingDraftTab): string | null {
  return (
    draft.namedHostId ??
    draft.heldComputerId ??
    draft.ruleHostId ??
    draft.intro?.hostId ??
    null
  );
}

function draftStage(draft: LandingDraftTab, accountId: string) {
  if (draft.returnedSandbox) return draft.returnedSandbox.target;
  return (
    draft.sandboxSetupStage &&
    sandboxSetupStageTarget(draft.sandboxSetupStage, accountId)
  );
}

function originalTarget(
  draft: LandingDraftTab,
  accountId: string,
  binding: EnvironmentBinding | null,
): OriginalTarget {
  const { intro, returnedSandbox } = draft;
  const priorUser = intro?.accountId ?? accountId;
  if (
    priorUser !== accountId ||
    (returnedSandbox && returnedSandbox.userId !== accountId)
  )
    return { kind: "unavailable" };
  const stage = draftStage(draft, accountId);
  const environmentId = draft.sandboxSetupOrigin?.environmentId;
  if (stage) {
    const owner: Owner =
      stage.configuration.kind === "personal"
        ? { kind: "personal", userId: accountId }
        : { kind: "team", teamId: stage.configuration.teamId };
    return {
      kind: "known",
      owner,
      environmentId,
      hostId: stage.kind === "existing" ? stage.hostId : null,
      newSandbox: stage.kind === "new",
    };
  }
  const hostId = computerOf(draft);
  if (intro?.environment !== undefined && intro.provisional !== true)
    return readOriginalMarker(
      intro.environment,
      accountId,
      { hostId, environmentId },
      binding,
    );
  // Never infer an old owner from the window's current selection.
  if (!binding || !hostId) return { kind: "unresolved" };
  return {
    kind: "known",
    owner: binding.owner,
    environmentId,
    hostId,
    newSandbox: false,
  };
}

function readOriginalMarker(
  value: unknown,
  accountId: string,
  {
    hostId,
    environmentId,
  }: { hostId: string | null; environmentId: string | undefined },
  binding: EnvironmentBinding | null,
): OriginalTarget {
  const marker = legacyEnvironment.safeParse(value);
  if (!marker.success) return { kind: "unavailable" };
  const saved = marker.data;
  if (saved.bucket === "team") {
    if (environmentId && environmentId !== saved.id)
      return { kind: "unavailable" };
    return {
      kind: "known",
      owner: { kind: "team", teamId: saved.ownerId },
      environmentId: saved.id,
      hostId,
      newSandbox: false,
    };
  }
  if (
    saved.bucket === "personal" &&
    saved.ownerId !== null &&
    saved.ownerId !== accountId
  )
    return { kind: "unavailable" };
  if (saved.bucket === "local" && binding && binding.mode !== "local")
    return { kind: "unavailable" };
  return {
    kind: "known",
    owner: { kind: "personal", userId: accountId },
    environmentId,
    hostId: saved.hostId ?? hostId,
    newSandbox: false,
  };
}

/** Older markers identified an owner, never a choice of sibling. Don't
 * rewrite one: desktop compares it verbatim during a pending Send. */
export function reconcileLandingDraftEnvironment(
  draft: LandingDraftTab,
  accountId: string,
  directory: DirectoryPage,
  binding: EnvironmentBinding | null,
): LegacySelection {
  const original = originalTarget(draft, accountId, binding);
  if (original.kind !== "known") return { kind: original.kind };
  const { owner, hostId } = original;
  if (owner.kind === "personal" && owner.userId !== accountId)
    return { kind: "unavailable" };
  if (directory.nextCursor !== null) return { kind: "unresolved" };
  const home = authorizedDefault(original, directory, binding);
  if (!home) return { kind: "unavailable" };
  if (hostId && !binding) return { kind: "unresolved" };
  if (hostId && hostId !== binding?.hostId) return { kind: "unavailable" };
  return { kind: "default", home };
}

function authorizedDefault(
  original: Extract<OriginalTarget, { kind: "known" }>,
  directory: DirectoryPage,
  binding: EnvironmentBinding | null,
) {
  const { owner, environmentId, newSandbox } = original;
  const ownerFacts = directory.owners.find((row) =>
    sameOwner(owner, row.owner),
  );
  const defaults = directory.authorized.filter(
    (entry) => entry.isDefault && sameOwner(owner, entry.owner),
  );
  const home = resolveLegacyTarget(
    { kind: "owner", owner },
    defaults.length === 1 ? defaults[0] : null,
    "createWork",
  );
  if (
    !home ||
    ownerFacts?.directoryRevision !== home.directoryRevision ||
    !home.capabilities.includes("read") ||
    (environmentId !== undefined && environmentId !== home.environmentId) ||
    (binding &&
      (!matchesPlacement(home, binding) ||
        !home.capabilities.includes("useComputer"))) ||
    (newSandbox && !home.capabilities.includes("createSandbox"))
  )
    return null;
  return home;
}
