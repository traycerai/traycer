import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  hashKey,
  useQueryClient,
  type Mutation,
  type MutationCache,
} from "@tanstack/react-query";
import { v4 as uuidv4 } from "uuid";
import { useSandboxAutomationOpen } from "@/hooks/sandboxes/use-sandbox-automation-open-mutation";
import { useSandboxAutomation } from "@/hooks/sandboxes/use-sandbox-automation-query";
import { openNewEpicIntent } from "@/lib/commands/actions/new-epic";
import { activateTabIntent } from "@/lib/tab-navigation";
import { automationTerminalTarget } from "@/lib/sandboxes/automation-terminal-target";
import {
  settledForStartingAccount,
  signedInUserId,
} from "@/lib/sandboxes/sandbox-account-fence";
import { sandboxMutationKeys } from "@/lib/query-keys";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useMutationStateOf } from "@/hooks/use-mutation-state-of";
import {
  sendOnPress,
  useWritePress,
  type WritePress,
} from "@/hooks/use-write-press";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useLandingPanelStore,
  type AutomationTerminalRequest,
} from "@/stores/home/landing-panel-store";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

const latestOrderByCache = new WeakMap<MutationCache, Map<string, number>>();

function recordMutationOrder(
  orders: Map<string, number>,
  mutation: Mutation | undefined,
): void {
  if (mutation === undefined) return;
  const { mutationKey } = mutation.options;
  if (mutationKey === undefined) return;
  const key = hashKey(mutationKey);
  const previous = orders.get(key);
  if (previous === undefined || mutation.mutationId > previous) {
    orders.set(key, mutation.mutationId);
  }
}

function trackRetryOrders(cache: MutationCache): Map<string, number> {
  const existing = latestOrderByCache.get(cache);
  if (existing !== undefined) return existing;
  const orders = new Map<string, number>();
  latestOrderByCache.set(cache, orders);
  for (const mutation of cache.getAll()) {
    recordMutationOrder(orders, mutation);
  }
  cache.subscribe((event) => {
    recordMutationOrder(orders, event.mutation);
  });
  return orders;
}

function retrySurfaceId(variables: unknown): string | null {
  if (
    typeof variables !== "object" ||
    variables === null ||
    !("surfaceId" in variables) ||
    typeof variables.surfaceId !== "string"
  ) {
    return null;
  }
  return variables.surfaceId;
}

/** One retry of an Automations host, as the shared cache holds it. */
interface AutomationRetryAttempt {
  readonly order: number;
  readonly latestOrder: number;
  /** The pressing surface's id: whose attempt it is. */
  readonly surfaceId: string | null;
  readonly status: Mutation["state"]["status"];
  readonly error: Error | null;
}

function selectRetryAttempt(
  cache: MutationCache,
  mutation: Mutation,
): AutomationRetryAttempt {
  const orders = trackRetryOrders(cache);
  recordMutationOrder(orders, mutation);
  const { mutationKey } = mutation.options;
  const latestOrder =
    mutationKey === undefined
      ? mutation.mutationId
      : (orders.get(hashKey(mutationKey)) ?? mutation.mutationId);
  const { error } = mutation.state;
  return {
    order: mutation.mutationId,
    latestOrder,
    surfaceId: retrySurfaceId(mutation.state.variables),
    status: mutation.state.status,
    error: error instanceof Error ? error : null,
  };
}

interface AutomationRowRetryIdentity {
  readonly surfaceId: string;
  readonly userId: string | null;
  readonly sandboxId: string | null;
  readonly teamEnvironmentId: string | null;
}

/** What a surface draws and presses for one Automations host. */
export interface AutomationTerminalControls {
  readonly run: () => void;
  readonly retry: () => void;
  /** A retry for this account and sandbox is in flight on any surface. */
  readonly starting: boolean;
  /** This surface's own retry failed and is still the latest attempt. */
  readonly failure: string | null;
}

/** Reserve the terminal pane synchronously; that pane owns the wake and shell. */
export function useOpenAutomationTerminal(
  input: Pick<AutomationTerminalRequest, "existing" | "teamEnvironmentId">,
): AutomationTerminalControls {
  const { close } = useSystemTabModalActions();
  const navigate = useNavigate();
  const open = useSandboxAutomationOpen("inline");
  const automation = useSandboxAutomation(input.teamEnvironmentId);
  const [surfaceId] = useState(() => uuidv4());
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const sandboxId = input.existing?.sandboxId ?? null;
  const { teamEnvironmentId } = input;
  const identity = useMemo(
    () => ({ surfaceId, userId, sandboxId, teamEnvironmentId }),
    [surfaceId, userId, sandboxId, teamEnvironmentId],
  );
  const currentIdentity = useRef<AutomationRowRetryIdentity | null>(identity);
  // One retry per account and sandbox, on every surface that shows it: the
  // claim is the pending mutation in the shared cache, under this key, and
  // the latest attempt there is what every surface draws.
  const retryKey = sandboxMutationKeys.automationRetry(
    userId,
    teamEnvironmentId,
    sandboxId,
  );
  const queryClient = useQueryClient();
  const cache = queryClient.getMutationCache();
  useEffect(() => {
    trackRetryOrders(cache);
  }, [cache]);
  const selectAttempt = useCallback(
    (mutation: Mutation) => selectRetryAttempt(cache, mutation),
    [cache],
  );
  const attempts = useMutationStateOf(
    { mutationKey: retryKey, exact: true },
    selectAttempt,
  );
  const latest = attempts.reduce<AutomationRetryAttempt | null>(
    (newest, attempt) =>
      newest === null || attempt.order > newest.order ? attempt : newest,
    null,
  );
  const currentAttempt =
    latest !== null && latest.order === latest.latestOrder ? latest : null;
  const starting = attempts.some((attempt) => attempt.status === "pending");
  useEffect(() => {
    currentIdentity.current = identity;
    return () => {
      currentIdentity.current = null;
    };
  }, [identity]);
  // One mutation holds the click through lookup and wake, including a cold
  // read; the wake after it goes out only on the click's sign-in.
  const capturePress = useWritePress();
  const retryOperation = usePressCapturedMutation<
    void,
    Error,
    AutomationRowRetryIdentity,
    WritePress
  >(capturePress, {
    mutationKey: retryKey,
    mutationFn: async (request, write): Promise<void> => {
      if (
        currentIdentity.current !== request ||
        !settledForStartingAccount(request)
      )
        return;
      const result =
        request.teamEnvironmentId === null
          ? null
          : await automation.refetch({ cancelRefetch: false });
      if (
        currentIdentity.current !== request ||
        !settledForStartingAccount(request)
      )
        return;
      if (result?.isError === true)
        throw new AutomationRowLookupError("lookup");
      const target = automationTerminalTarget(
        request.sandboxId,
        request.teamEnvironmentId,
        result?.data?.pods ?? [],
      );
      if (target === undefined) throw new AutomationRowLookupError("missing");
      await sendOnPress(write, "sandboxes.automation.open", null, () =>
        open.mutateAsync(target),
      );
    },
  });
  const run = (): void => {
    const operationId = uuidv4();
    const accepted = useLandingPanelStore.getState().openAutomationTerminal(
      {
        ...input,
        userId: signedInUserId(),
        startedAt: Date.now(),
        terminalId: `landing-term-${operationId}`,
      },
      `landing-terminal-${operationId}`,
    );
    if (!accepted) return;
    close();
    activateTabIntent(navigate, openNewEpicIntent(), undefined);
  };
  // The row's Retry wakes a failed sandbox without requesting a shell. The
  // cache is read at the press: a mutation is pending there as soon as it is
  // sent, so a second press, here or on another surface, sends nothing.
  const retry = (): void => {
    if (queryClient.isMutating({ mutationKey: retryKey, exact: true }) > 0)
      return;
    retryOperation.mutate(identity);
  };
  return {
    run,
    retry,
    starting,
    // A surface says "Try again" only while its own failed attempt is the
    // latest for this account and sandbox; a later one from any surface,
    // pending or settled, ends it even after the newer entry is collected.
    failure:
      !starting &&
      currentAttempt?.status === "error" &&
      currentAttempt.surfaceId === surfaceId
        ? automationRowRetryFailure(currentAttempt.error)
        : null,
  };
}

class AutomationRowLookupError extends Error {
  constructor(kind: "lookup" | "missing") {
    super(
      kind === "missing"
        ? "This host no longer exists."
        : "Couldn't look up this host. Try again.",
    );
    this.name = "AutomationRowLookupError";
  }
}

function automationRowRetryFailure(error: Error | null): string | null {
  if (error === null) return null;
  // A retry whose sign-in ended shows only where its notice does.
  if (error instanceof SettingsSaveSignInEndedError && !error.notice.shows())
    return null;
  return error instanceof AutomationRowLookupError
    ? error.message
    : "Couldn't start Automations. Try again.";
}
