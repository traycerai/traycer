import { warnUnconfirmedCreateSettings } from "@/lib/sandboxes/created-sandbox-payer";
import type { SendPreview } from "@traycer/protocol/environment/environment-operations";
import { submitQuotedSandbox } from "@/lib/sandboxes/scoped-sandbox";
import { invalidateListAfterMutation } from "@/lib/list-reads";
import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  onWritePress,
  useWritePress,
  type WritePress,
} from "@/hooks/use-write-press";
import { toast } from "sonner";
import type { SandboxControlFailure } from "@traycer-clients/shared/host-client/sandbox-control";
import {
  SANDBOX_REFUSAL_CODE_ENVIRONMENT_NOT_FOUND,
  type SandboxCreateAccepted,
  type SandboxCreateRequest,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import { useHostBinding, type HostDirectoryService } from "@/lib/host";
import {
  authQueryKeys,
  sandboxMutationKeys,
  sandboxQueryKeys,
} from "@/lib/query-keys";
import {
  sandboxCreateFailureMessage,
  sandboxFailureMessageFor,
} from "@/hooks/sandboxes/sandbox-failure-copy";
import {
  settledForStartingAccount,
  signedInUserId,
} from "@/lib/sandboxes/sandbox-account-fence";
import { watchCreatedRow } from "@/lib/sandboxes/created-sandbox-row";
import { sandboxFailedChatLine } from "@/lib/sandboxes/sandbox-row-lines";
import {
  alreadyDestroyedLine,
  STARTING_SANDBOX,
} from "@/lib/sandboxes/sandbox-strings";
import {
  followPressedWake,
  readListedRow,
  wakeBudgetMs,
} from "@/lib/sandboxes/sandbox-wake";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * What a create sends: the request, and the team's name when it belongs to
 * a team, so a refusal can name it (the server names no team).
 */
export interface SandboxCreateSubmit {
  readonly preview?: SendPreview;
  readonly request: SandboxCreateRequest;
  readonly teamName: string | null;
}

/**
 * A refused create, carrying the server's refusal `code` and its `reason`
 * (`null` for a failure with none) so a caller can answer
 * `insufficient_credit` on a team pick with the capacity line rather than
 * only a toast, and the `failure` itself (`null` when nothing was sent) so a
 * Retry can tell a refusal from an answer that never came.
 */
export class SandboxCreateError extends Error {
  readonly code: string | null;
  readonly reason: string | null;
  readonly failure: SandboxControlFailure | null;

  constructor(
    message: string,
    code: string | null,
    reason: string | null,
    failure: SandboxControlFailure | null,
  ) {
    super(message);
    this.name = "SandboxCreateError";
    this.code = code;
    this.reason = reason;
    this.failure = failure;
  }
}

interface SandboxCreateContext {
  readonly directory: HostDirectoryService | null;
  /** The account signed in when the create started. */
  readonly userId: string | null;
}

/**
 * Where a failed create says why: a `toast`, or `inline`, where the caller
 * draws the error's message beside the control that sent it.
 */
export type SandboxCreateRefusals = "toast" | "inline";

/** A repeated request can answer with a sandbox in any state. */
function sayCreateAnswer(sandbox: SandboxSummary): void {
  switch (sandbox.state) {
    case "failed":
      // Each press follows the same sandbox to its end: one id, one toast.
      toast.error(sandboxFailedChatLine(sandbox), {
        id: `sandbox-create-failed:${sandbox.id}`,
      });
      return;
    case "creating":
    case "starting":
    case "resuming":
      toast.success(`${STARTING_SANDBOX} · ${sandbox.displayName}`);
      return;
    case "destroyed":
      toast.info(alreadyDestroyedLine(sandbox.displayName));
      return;
    case "destroying":
      return;
    default:
      toast.success(`Created ${sandbox.displayName}`);
  }
}

/**
 * `POST /api/sandboxes` for a failed row's Retry. The server can answer `202`
 * while the sandbox is still being created: its row says how that ends. The
 * sandbox then appears in the host list and the sandbox list, so the end of
 * the request refreshes both (one prefix covers both, see
 * `sandboxQueryKeys.list`) and the directory.
 */
export function useSandboxCreate(
  refusals: SandboxCreateRefusals,
  buysTeamCredits: boolean,
): UseMutationResult<
  SandboxCreateAccepted,
  Error,
  SandboxCreateSubmit,
  SandboxCreateContext
> {
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  // The account the sandbox list and costs are keyed by.
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const press = useWritePress();
  return usePressCapturedMutation<
    SandboxCreateAccepted,
    Error,
    SandboxCreateSubmit,
    WritePress,
    SandboxCreateContext
  >(press, {
    mutationKey: sandboxMutationKeys.create(userId),
    onMutate: (): SandboxCreateContext => ({
      directory: binding === null ? null : binding.directory,
      userId: signedInUserId(),
    }),
    mutationFn: ({ request, teamName, preview }, write) =>
      onWritePress(
        write,
        "sandboxes.create",
        "Couldn't create the sandbox.",
        async (): Promise<SandboxCreateAccepted> => {
          if (binding === null) {
            throw new SandboxCreateError(
              "Sign in to create a sandbox.",
              null,
              null,
              null,
            );
          }
          const metadata = useAuthStore.getState().contextMetadata;
          if (
            metadata?.directoryIncomplete ||
            (preview
              ? preview.expiresAtMs <= Date.now()
              : !!metadata?.directory)
          ) {
            throw new SandboxCreateError(
              "Couldn't create the sandbox.",
              null,
              null,
              null,
            );
          }
          const result = preview
            ? await submitQuotedSandbox(binding.auth, preview, request)
            : await binding.auth.createSandbox(request);
          if (result.kind === "ok") {
            return result.accepted;
          }
          // Worded for whoever sent it: a refusal for want of the team's
          // credits tells only someone who can buy them how much to add.
          throw new SandboxCreateError(
            sandboxFailureMessageFor(
              result,
              sandboxCreateFailureMessage(result, teamName),
              { buysTeamCredits, teamName, paysForOwn: false },
            ),
            result.kind === "refused" ? result.code : null,
            result.kind === "refused" ? result.reason : null,
            result,
          );
        },
      ),
    onSuccess: ({ hostId, sandbox }, { request }, context) => {
      if (!settledForStartingAccount(context)) return;
      sayCreateAnswer(sandbox);
      warnUnconfirmedCreateSettings(request, sandbox);
      const { directory, userId: startedBy } = context;
      if (sandbox.state !== "creating" || binding === null || !directory)
        return;
      const { auth } = binding;
      const current = (): boolean => settledForStartingAccount(context);
      const created = watchCreatedRow(sandbox, () =>
        readListedRow(auth, hostId, {
          client: queryClient,
          userId: startedBy,
          current,
        }),
      );
      // The server's own recovery ends an abandoned create at about twice its
      // budget. A row that no list ever holds stops being read here too.
      window.setTimeout(created.stop, 2 * wakeBudgetMs(sandbox));
      void created.answer.then((row) => {
        if (row?.state === "failed") sayCreateAnswer(row);
        else if (row?.state === "awake")
          followPressedWake({
            client: queryClient,
            binding: { auth, directory },
            row,
          });
      });
    },
    // Settled, not only success: a `502 provider_failed` leaves a `failed`
    // row behind, which the lists must show so it can be destroyed.
    onSettled: (_data, error, _variables, context) => {
      if (!settledForStartingAccount(context)) return;
      void context.directory?.refresh();
      void invalidateListAfterMutation(queryClient, {
        queryKey: authQueryKeys.registeredHostsAll(),
      });
      // The server says the person is no longer in the team: the team's
      // environment, read once per session, is read again so the next create
      // answers from membership rather than from the stale id.
      if (
        error instanceof SandboxCreateError &&
        error.code === SANDBOX_REFUSAL_CODE_ENVIRONMENT_NOT_FOUND
      ) {
        void queryClient.invalidateQueries({
          queryKey: sandboxQueryKeys.teamEnvironmentAll(),
        });
      }
    },
    onError: (error, _variables, context) => {
      if (refusals === "inline" || !settledForStartingAccount(context)) return;
      if (error instanceof SandboxCreateError) {
        toast.error(error.message);
        return;
      }
      toastFromAuthError(error, "Couldn't create the sandbox.");
    },
  });
}
