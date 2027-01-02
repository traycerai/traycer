import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { TEAM_PLAN_REQUIRED_MESSAGE } from "@traycer-clients/shared/host-client/task-environment-attachment";
import {
  HostRequestAbortedError,
  HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import type { RpcErrorCode } from "@traycer/protocol/framework/index";
import type { AttachEnvironmentResponseV20 } from "@traycer/protocol/host/epic/environment-attachment";
import { epicShareRefusalFromErrorCode } from "@traycer/protocol/host/epic/share-refusal";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { reopenEnvironmentArms } from "@/hooks/environment/use-environment-arms";
import {
  hostClientUnavailableError,
  withHostMutationLifecycleBoundary,
} from "@/hooks/host/use-host-query";
import { useHostOwnerTeamId } from "@/hooks/sandboxes/use-on-team-sandbox";
import { useHostBinding, useHostClient } from "@/lib/host";
import { withHostMutationErrorBoundary } from "@/lib/query/host-query-error-boundary";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import {
  classifySendRefusal,
  HOST_UNSUPPORTED_MESSAGE,
  teamPlanRequiredToastMessage,
  toastFromHostErrorOnFork,
  toastSendRefusal,
} from "@/lib/host-error-toast";
import { epicMutationKeys } from "@/lib/query-keys/epic-mutation-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";

/** Shown when the person may not attach the task to the team. */
export const ATTACH_ENVIRONMENT_REFUSED_COPY =
  "This task can't use that team's computers. Choose another computer or sandbox.";

/** Shown when no host of the person's own is connected to send it from. */
export const ATTACH_ENVIRONMENT_NEEDS_OWN_HOST_COPY =
  "Open this task on your own computer to continue it on a team host.";

/** The refusal when no host of the person's own can send the attachment. */
export function toastAttachEnvironmentNeedsOwnHost(): void {
  toast.error(ATTACH_ENVIRONMENT_NEEDS_OWN_HOST_COPY);
}

/**
 * A computer that predates `epic.attachEnvironment` answers this for it
 * alone. `E_COMPUTER_NEEDED` is not that: it is the cloud refusing a
 * computer-only call, and a send handed on after it would skip the attach.
 */
export function isAttachEnvironmentUnsupported(error: unknown): boolean {
  return (
    error instanceof HostRpcError &&
    error.code !== "E_COMPUTER_NEEDED" &&
    isUnservedMethodCode(error.code)
  );
}

/**
 * Whether the attachment stopped at the share gate because the task has not
 * reached the cloud: the gate reports this only after reading it local-homed,
 * and the attachment itself was never sent. Any other failure may follow a
 * task that reached the cloud, which another host can serve.
 */
export function isAttachPromotionPending(error: unknown): boolean {
  return (
    error instanceof HostRpcError &&
    epicShareRefusalFromErrorCode(error.code)?.kind === "promotion-pending"
  );
}

/** Said when a sandbox may not open the task a message was sent to it with. */
export const SANDBOX_CANNOT_OPEN_TASK_COPY =
  "This sandbox can't open this task. Choose another sandbox or computer, then send again.";

/** Said when a new task could not be attached to its sandbox in time. */
export const STAGED_ATTACH_FAILED_COPY =
  "Traycer couldn't connect this task to the sandbox. Try again.";

/**
 * {@link STAGED_ATTACH_FAILED_COPY} for a plan refusal; `null` for any other
 * failure. The cloud asks for the plan only once the task is no longer new, so
 * a new send goes through without it.
 */
export function stagedTeamPlanRefusalLine(error: unknown): string | null {
  return error instanceof HostRpcError &&
    error.code === "FORBIDDEN" &&
    teamPlanRequiredToastMessage(error.message) !== null
    ? STAGED_ATTACH_FAILED_COPY
    : null;
}

const attachedThisRun = new Set<string>();

function attachedKey(epicId: string, teamId: string): string {
  return `${teamId}:${epicId}`;
}

/** Whether this window attached the task to the team since it started. */
export function taskAttachedThisRun(epicId: string, teamId: string): boolean {
  return attachedThisRun.has(attachedKey(epicId, teamId));
}

/** Whether asking again cannot attach the task: the cloud refused it, or the computer predates it. */
export function stagedAttachRefused(error: unknown): error is HostRpcError {
  return (
    error instanceof HostRpcError &&
    (error.code === "FORBIDDEN" || isAttachEnvironmentUnsupported(error))
  );
}

/** Why a {@link stagedAttachRefused} failure stopped the send. */
export function stagedAttachRefusalLine(error: HostRpcError): string {
  if (isAttachEnvironmentUnsupported(error)) return HOST_UNSUPPORTED_MESSAGE;
  return stagedTeamPlanRefusalLine(error) ?? SANDBOX_CANNOT_OPEN_TASK_COPY;
}

/** The modal's message never left its composer, so a line says nothing of it. */
function toastModalSendRefusal(error: HostRpcError): void {
  const refusal = classifySendRefusal(error);
  switch (refusal.kind) {
    case "silent":
      return;
    case "setting-up":
      toastSendRefusal(
        error,
        "This task is still being set up. Send again in a moment.",
      );
      return;
    case "actionable":
      toastSendRefusal(error, refusal.message);
      return;
    case "failed":
      toastSendRefusal(error, "Couldn't send your message.");
      return;
  }
}

/**
 * Attachments use the person's bearer. Prefer the task's serving host when
 * it is personal, otherwise a personal app-wide host; never a team's host.
 */
export function useEpicAttachmentClient(
  servingClient: HostClient<HostRpcRegistry> | null,
): HostClient<HostRpcRegistry> | null {
  const appWideClient = useHostClient();
  const servingHostId = useRequesterHostId(servingClient);
  const appWideHostId = useRequesterHostId(appWideClient);
  const servingTeamId = useHostOwnerTeamId(servingHostId);
  const appWideTeamId = useHostOwnerTeamId(appWideHostId);
  if (servingHostId !== null && servingTeamId === null) return servingClient;
  return appWideHostId !== null && appWideTeamId === null
    ? appWideClient
    : null;
}

interface EpicAttachmentContext {
  readonly userId: string | null;
}

const METHOD = "epic.attachEnvironment";

/** Sent after the host answers, so it must still go as the presser: never once that sign-in has ended. */
export interface EpicAttachment {
  readonly epicId: string;
  readonly teamId: string;
  readonly operation: EnvironmentCloud | null;
  /** Whether the team still owns the computer or sandbox as at the press. Asked as each request leaves. */
  readonly ownerKept?: () => boolean;
}

type AttachmentFailureKind =
  | "unauthorized"
  | "forbidden"
  | "team_plan_required"
  | "refused";

/**
 * The code the host's `@1.0` gave the same answer from the cloud
 * (`cloudErrorFromResponse`): a refused sign-in is `UNAUTHORIZED`, a refused
 * person `FORBIDDEN`, and every other failure, a team with no environment
 * for the person included, a plain `RPC_ERROR`, so each surface reads what
 * it read for the host's call.
 */
const FAILURE_CODE: Readonly<Record<AttachmentFailureKind, RpcErrorCode>> = {
  unauthorized: "UNAUTHORIZED",
  forbidden: "FORBIDDEN",
  team_plan_required: "FORBIDDEN",
  refused: "RPC_ERROR",
};

function attachmentFailure(kind: AttachmentFailureKind): HostRpcError {
  return new HostRpcError({
    code: FAILURE_CODE[kind],
    message:
      kind === "team_plan_required"
        ? TEAM_PLAN_REQUIRED_MESSAGE
        : `${METHOD}: the attachment was refused`,
    requestId: "",
    method: METHOD,
    fatalDetails: null,
  });
}

/** Every step after a wait asks this, so nothing continues or is said on a sign-in the person did not press on. */
export function pressedSignInCurrent(
  operation: EnvironmentCloud | null,
  pressedBy: string | null,
): boolean {
  if (operation !== null) return operation.onOriginSignIn();
  return (useAuthStore.getState().profile?.userId ?? null) === pressedBy;
}

/** `mayHaveDispatched`: whether the cloud attachment had gone out. */
function assertOriginSignIn(
  operation: EnvironmentCloud,
  mayHaveDispatched: boolean,
): void {
  if (operation.onOriginSignIn()) return;
  throw new HostRequestAbortedError({
    message: mayHaveDispatched
      ? "The account changed while the attachment was out"
      : "The account changed before the attachment was sent",
    requestId: crypto.randomUUID(),
    method: METHOD,
    mayHaveDispatched,
  });
}

function assertOwnerKept({ ownerKept }: EpicAttachment): void {
  if (ownerKept?.() === false)
    throw new HostRequestAbortedError({
      message: "The owner changed before the attachment was sent",
      requestId: crypto.randomUUID(),
      method: METHOD,
      mayHaveDispatched: false,
    });
}

// Each send only while the pressed sign-in is current, checked before the bearer is
// read; each answer is checked again after its wait.
async function attachOnSignIn(
  binding: HostRuntimeBinding<HostRpcRegistry>,
  attachment: EpicAttachment,
  operation: EnvironmentCloud,
): Promise<string> {
  assertOriginSignIn(operation, false);
  const directory = await binding.auth.listEnvironments();
  assertOriginSignIn(operation, false);
  if (directory.kind !== "ok") {
    throw attachmentFailure(
      directory.kind === "unauthorized" ? "unauthorized" : "refused",
    );
  }
  const environment = directory.list.environments.find(
    (candidate) =>
      candidate.ownerKind === "organization" &&
      candidate.ownerId === attachment.teamId,
  );
  if (environment === undefined) throw attachmentFailure("refused");
  assertOwnerKept(attachment);
  const result = await binding.auth.attachTaskEnvironment({
    taskId: attachment.epicId,
    environmentId: environment.environmentId,
  });
  assertOriginSignIn(operation, true);
  if (result.kind === "ok") return environment.environmentId;
  throw attachmentFailure(
    result.kind === "no_response" ? "refused" : result.kind,
  );
}

/**
 * Attaches the task to a team so that team's hosts may serve it, before a
 * chat continues on one of them: `epic.attachEnvironment@2.0` on the
 * person's own host prepares the task (a local create still on its way to
 * the cloud is waited for, with the host's refusals), then the app attaches
 * it on the person's own sign-in. Unsupported is left to the caller, which
 * continues as before.
 * `surface` is what asked for it: the new-agent modal and the fork dialog
 * tell a refusal here, while `landing` tells its own, once it knows where the
 * message went. The pool sandbox picker attaches directly to the cloud, and so
 * does any surface whose attach client is Traycer cloud's: a task the cloud
 * serves is cloud-homed, so there is no local create to wait for, and the
 * cloud does not take the computer's prepare step.
 */
export function useEpicAttachEnvironment(
  client: HostClient<HostRpcRegistry> | null,
  surface: "landing" | "modal" | "fork" | "pool-sandbox",
) {
  const binding = useHostBinding();
  return useMutation<
    AttachEnvironmentResponseV20 | { readonly environmentId: string },
    HostRpcError,
    EpicAttachment,
    EpicAttachmentContext
  >({
    ...withHostMutationLifecycleBoundary(METHOD, {
      mutationKey: epicMutationKeys.attachEnvironment(),
      onMutate: () => ({
        userId: useAuthStore.getState().profile?.userId ?? null,
      }),
      // The team's arms for this task, refused while it was not attached,
      // answer now.
      onSuccess: (_response, variables, context) => {
        attachedThisRun.add(attachedKey(variables.epicId, variables.teamId));
        if (!pressedSignInCurrent(variables.operation, context.userId)) return;
        reopenEnvironmentArms(variables.teamId, variables.epicId);
      },
      onError: (error, variables, context) => {
        if (
          !pressedSignInCurrent(variables.operation, context?.userId ?? null)
        ) {
          return;
        }
        if (surface === "landing" || isAttachEnvironmentUnsupported(error)) {
          return;
        }
        if (error.code === "FORBIDDEN") {
          toast.error(
            teamPlanRequiredToastMessage(error.message) ??
              ATTACH_ENVIRONMENT_REFUSED_COPY,
          );
          return;
        }
        if (surface === "pool-sandbox") {
          toast.error("Couldn't complete the sandbox action.");
          return;
        }
        if (surface === "fork") {
          toastFromHostErrorOnFork(
            error,
            "Couldn't continue on the team host.",
          );
          return;
        }
        toastModalSendRefusal(error);
      },
    }),
    mutationFn: (attachment) =>
      withHostMutationErrorBoundary(METHOD, async () => {
        const operation = attachment.operation;
        if (binding === null || operation === null) {
          throw hostClientUnavailableError(METHOD);
        }
        if (
          surface === "pool-sandbox" ||
          client?.getActiveHostId() === POOL_HOST_ID
        ) {
          const environmentId = await attachOnSignIn(
            binding,
            attachment,
            operation,
          );
          return { environmentId };
        }
        if (client === null) throw hostClientUnavailableError(METHOD);
        // A caller may have waited on a create since the press.
        assertOriginSignIn(operation, false);
        assertOwnerKept(attachment);
        const prepared = await client.requestWithOptions(
          METHOD,
          { epicId: attachment.epicId },
          {
            idempotencyKey: null,
            responseTimeoutMs: null,
            requiredHostMethodVersion: null,
            signal: undefined,
            dispatchSignal: guardHostDispatch(
              AbortSignal.any([]),
              () => attachment.ownerKept?.() ?? true,
            ),
          },
        );
        await attachOnSignIn(binding, attachment, operation);
        return prepared;
      }),
  });
}
