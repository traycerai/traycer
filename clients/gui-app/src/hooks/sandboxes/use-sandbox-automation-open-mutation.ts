import { invalidateListAfterMutation } from "@/lib/list-reads";
import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  onWritePress,
  useWritePress,
  type WritePress,
} from "@/hooks/use-write-press";
import type {
  SandboxAutomationOpenTarget,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { toast } from "sonner";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { authQueryKeys, sandboxMutationKeys } from "@/lib/query-keys";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import {
  settledForStartingAccount,
  signedInUserId,
} from "@/lib/sandboxes/sandbox-account-fence";
import { followPressedWake } from "@/lib/sandboxes/sandbox-wake";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * What an open left: the row (created on a first open, so its host id is
 * known only now) and whether it is awake (`200`) or still moving (`202`).
 */
export interface SandboxAutomationOpened {
  readonly sandbox: SandboxSummary;
  readonly settled: boolean;
}

interface SandboxAutomationOpenContext {
  readonly binding: HostRuntimeBinding<HostRpcRegistry> | null;
  /** The account signed in when the open started. */
  readonly userId: string | null;
}

/**
 * `POST /api/sandboxes/automation`: the Sandboxes page's Open terminal on an
 * Automations row that is not awake, Personal's (`null`) or a team pod (its
 * environment and ordinal). Creates the row on first use and wakes a released one; resolves to
 * the row, `settled` once it is awake (`200`) and not while it is still
 * creating or starting (`202`). Settled either way, the row has moved, so the Automations
 * read, the sandbox list and the host list (one prefix covers all three, see
 * `sandboxQueryKeys.automation`) and the directory are refreshed. After an
 * open they are read until they show the host awake: see `followPressedWake`.
 */
export function useSandboxAutomationOpen(
  feedback: "toast" | "inline",
): UseMutationResult<
  SandboxAutomationOpened,
  Error,
  SandboxAutomationOpenTarget | null,
  SandboxAutomationOpenContext
> {
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const press = useWritePress();
  return usePressCapturedMutation<
    SandboxAutomationOpened,
    Error,
    SandboxAutomationOpenTarget | null,
    WritePress,
    SandboxAutomationOpenContext
  >(press, {
    mutationKey: sandboxMutationKeys.automationOpen(userId),
    onMutate: (): SandboxAutomationOpenContext => ({
      binding,
      userId: signedInUserId(),
    }),
    mutationFn: (target, write) =>
      onWritePress(
        write,
        "sandboxes.automation.open",
        target === null
          ? "Couldn't start Automations. Retry it from Settings ▸ Sandboxes."
          : "Couldn't open this team sandbox.",
        async (): Promise<SandboxAutomationOpened> => {
          if (binding === null) {
            throw new Error("Sign in to start Automations.");
          }
          const result = await binding.auth.openSandboxAutomation(target);
          if (result.kind === "ok") {
            return { sandbox: result.sandbox, settled: result.settled };
          }
          throw new SandboxOperationError(result);
        },
      ),
    onSettled: (opened, _error, _variables, context) => {
      if (!settledForStartingAccount(context)) return;
      const readsHostLists =
        opened !== undefined &&
        context.binding !== null &&
        followPressedWake({
          client: queryClient,
          binding: context.binding,
          row: opened.sandbox,
        });
      if (readsHostLists) return;
      void context.binding?.directory.refresh();
      void invalidateListAfterMutation(queryClient, {
        queryKey: authQueryKeys.registeredHostsAll(),
      });
    },
    // A team pod's open reports here, not at the call: the picker that
    // started it closes on run, and a call-site callback dies with it.
    onSuccess: (opened, target, context) => {
      if (
        feedback === "inline" ||
        target === null ||
        !settledForStartingAccount(context)
      )
        return;
      if (opened.settled) toast.success("The team sandbox is open");
      else toast.info("Opening the team sandbox…");
    },
    onError: (error, target, context) => {
      if (feedback === "inline" || !settledForStartingAccount(context)) return;
      toastFromAuthError(
        error,
        target === null
          ? "Couldn't start Automations. Retry it from Settings ▸ Sandboxes."
          : "Couldn't open this team sandbox.",
      );
    },
  });
}
