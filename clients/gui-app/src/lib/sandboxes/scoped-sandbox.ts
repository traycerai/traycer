import { queryOptions, type QueryClient } from "@tanstack/react-query";
import { environmentBindings } from "@/hooks/environment/computer-placement";
import { version } from "@/hooks/environment/environment-version";
import {
  scopedSandboxCreateResultSchema,
  type ScopedSandboxCreateRequest,
} from "@traycer/protocol/environment/scoped-sandbox";
import type { SandboxCreateRequest } from "@traycer/protocol/host/sandbox-control";
import type { SandboxCreateFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import type { AuthService } from "@/lib/auth/auth-service";
import type { SendPreview } from "@traycer/protocol/environment/environment-operations";
import {
  sameOwner,
  type EnvironmentBinding,
  type Capabilities,
} from "@traycer/protocol/environment/multi-environment";
import { sendPreviewSchema } from "@traycer/protocol/environment/operation-codecs";
import { negotiated, scopedIdentity } from "@/hooks/environment/scoped-authn";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { StagedSandbox } from "@/stores/composer/staged-sandbox-store";

// The first page is deliberately absent from auth metadata while the rest
// loads. Its absence must not make this sign-in look like a legacy one.
export function needsSandboxPreview(): boolean {
  const { contextMetadata } = useAuthStore.getState();
  return !!(contextMetadata?.directory || contextMetadata?.directoryIncomplete);
}

export function sandboxShapeForPreview({
  os,
  cpus,
  memoryMb,
  diskMb,
  region,
}: Pick<
  SandboxCreateRequest,
  "os" | "cpus" | "memoryMb" | "diskMb" | "region"
>): string {
  return JSON.stringify({ os, cpus, memoryMb, diskMb, region });
}

export function canCreateInSandboxHome(entry: {
  readonly capabilities: Capabilities;
}) {
  return (
    entry.capabilities.includes("read") &&
    entry.capabilities.includes("createSandbox") &&
    entry.capabilities.includes("useComputer") &&
    entry.capabilities.includes("createWork")
  );
}

function quotedIdentity(preview: SendPreview) {
  const state = useAuthStore.getState();
  const identity = scopedIdentity(state.contextMetadata);
  if (state.status !== "signed-in" || !identity) return null;
  const { actor, target } = preview.operation;
  const owner = identity.directory.owners.find((row) =>
    sameOwner(row.owner, target.owner),
  );
  const entry = identity.directory.authorized.find(
    (row) => row.environmentId === target.environmentId,
  );
  if (!negotiated(identity, "scoped.host.directory")) return null;
  if (
    !entry ||
    !jsonValuesEqual(version(entry), target) ||
    preview.audience !== entry.audience
  )
    return null;
  if (
    !owner ||
    owner.directoryRevision !== entry.directoryRevision ||
    actor.personId !== identity.userId ||
    actor.actingAs !== (identity.actingEnvironmentId ?? null) ||
    actor.seatId !== owner.seatId ||
    (target.owner.kind === "team" && owner.seatId === null) ||
    !canCreateInSandboxHome(entry)
  )
    return null;
  return identity;
}

export function canStartQuotedSandbox(
  stage: StagedSandbox,
  preview: SendPreview,
): boolean {
  return (
    stage.phase === "staged" &&
    stage.createdHostId === null &&
    matchesQuote(stage, preview) &&
    preview.expiresAtMs > Date.now()
  );
}

function matchesQuote(stage: StagedSandbox, preview: SendPreview) {
  if (
    stage.target.kind !== "new" ||
    !sendPreviewSchema.safeParse(preview).success
  )
    return false;
  const { configuration, shape } = stage.target;
  const { target } = preview.operation;
  const owner = target.owner;
  const matchesOwner =
    configuration.kind === "team"
      ? owner.kind === "team" && configuration.teamId === owner.teamId
      : owner.kind === "personal" &&
        owner.userId === preview.operation.actor.personId;
  return (
    matchesOwner &&
    (stage.target.environmentId === undefined ||
      stage.target.environmentId === target.environmentId) &&
    matchesSandboxTarget(preview, sandboxShapeForPreview(shape))
  );
}

function matchesSandboxTarget(preview: SendPreview, shape: string) {
  const { target } = preview.operation;
  return (
    preview.execution === null &&
    jsonValuesEqual(preview.selected, target) &&
    jsonValuesEqual(preview.implied, target) &&
    preview.quote?.shape === shape &&
    quotedIdentity(preview) !== null
  );
}

// Creation has already been accepted. Keep its exact registration through
// the host queue and any redispatch, even if the quote has since expired.
export function quotedSandboxDispatch(
  initial: StagedSandbox,
  hostId: string | null,
) {
  const { sandboxPreview, sandboxBinding } = initial;
  return (stage: StagedSandbox | null) => {
    if (!sandboxPreview || !sandboxBinding || !stage) return false;
    const target = sandboxPreview.operation.target;
    return (
      stage.createdHostId === hostId &&
      sandboxBinding.hostId === hostId &&
      sandboxBinding.kind === "sandbox" &&
      sandboxBinding.mode === target.owner.kind &&
      sandboxBinding.environmentId === target.environmentId &&
      sandboxBinding.generation === target.generation &&
      sameOwner(sandboxBinding.owner, target.owner) &&
      sandboxBinding.registrationGen !== undefined &&
      sandboxBinding.movingAcceptanceId === null &&
      jsonValuesEqual(stage.sandboxBinding, sandboxBinding) &&
      jsonValuesEqual(stage.sandboxPreview, sandboxPreview) &&
      matchesQuote(stage, sandboxPreview)
    );
  };
}

type SandboxAuth = Partial<
  Pick<AuthService, "scopedTaskRequest" | "environmentCloud">
>;

export async function createQuotedSandbox(
  auth: SandboxAuth,
  stage: StagedSandbox,
  request: SandboxCreateRequest,
): Promise<SandboxCreateFetchResult> {
  const preview = stage.sandboxPreview;
  if (
    !preview ||
    !matchesQuote(stage, preview) ||
    request.clientRequestId !== stage.clientRequestId
  )
    return { kind: "unauthorized" };
  return submitQuotedSandbox(auth, preview, request);
}

export async function submitQuotedSandbox(
  auth: SandboxAuth,
  preview: SendPreview,
  request: SandboxCreateRequest,
): Promise<SandboxCreateFetchResult> {
  if (
    !auth.scopedTaskRequest ||
    !request.clientRequestId ||
    !matchesSandboxTarget(preview, sandboxShapeForPreview(request))
  )
    return { kind: "unauthorized" };
  const { operation, payerId, confirmationRef } = preview;
  const id = operation.target.environmentId;
  if (request.environmentId !== id) return { kind: "unauthorized" };
  const { owner } = operation.target;
  const payload: ScopedSandboxCreateRequest = {
    operation,
    payerId,
    confirmationRef,
    request: {
      ...request,
      clientRequestId: operation.operationId,
      accountContext:
        owner.kind === "personal"
          ? { type: "PERSONAL" }
          : { type: "TEAM", teamId: owner.teamId },
    },
  };
  const answer = scopedSandboxCreateResultSchema.safeParse(
    await auth.scopedTaskRequest(
      "scoped.work.createTarget",
      "/api/environments/" + id + "/sandboxes",
      payload,
      operation.operationId,
    ),
  );
  if (!answer.success || !quotedIdentity(preview))
    return { kind: "unauthorized" };
  const accepted = answer.data;
  if ("kind" in accepted) {
    if (accepted.kind === "denied") return { kind: "unauthorized" };
    return { kind: "network-error", detail: accepted.kind };
  }
  if (
    accepted.sandbox.environmentId !== id ||
    accepted.sandboxId !== accepted.sandbox.id ||
    accepted.hostId !== accepted.sandbox.hostId
  )
    return { kind: "unauthorized" };
  return { kind: "ok", accepted };
}

export async function sandboxPlacement(
  auth: SandboxAuth,
  queryClient: QueryClient,
  stage: StagedSandbox,
  hostId: string,
): Promise<EnvironmentBinding | null> {
  const preview = stage.sandboxPreview;
  if (
    !preview ||
    !matchesQuote(stage, preview) ||
    stage.createdHostId !== hostId
  )
    return null;
  return quotedSandboxPlacement(auth, queryClient, preview, hostId);
}

export async function quotedSandboxPlacement(
  auth: SandboxAuth,
  queryClient: QueryClient,
  preview: SendPreview,
  hostId: string,
): Promise<EnvironmentBinding | null> {
  const identity = quotedIdentity(preview);
  if (!identity || !auth.environmentCloud) return null;
  const cloud = auth.environmentCloud();
  const { target, operationId } = preview.operation;
  const id = target.environmentId;
  const result = await queryClient
    .fetchQuery(
      queryOptions({
        queryKey: [
          "sandbox",
          "placement",
          identity.userId,
          id,
          hostId,
          operationId,
        ],
        staleTime: 0,
        gcTime: 0,
        retry: false,
        queryFn: environmentBindings.bind(null, cloud, identity, id),
      }),
    )
    .catch(() => null);
  if (
    !result ||
    !cloud.onOriginSignIn() ||
    quotedIdentity(preview)?.directory !== identity.directory
  )
    return null;
  const hosts = result.filter((b) => b.hostId === hostId);
  const binding = hosts[0];
  if (
    hosts.length !== 1 ||
    binding.kind !== "sandbox" ||
    binding.mode !== target.owner.kind
  )
    return null;
  return binding;
}
