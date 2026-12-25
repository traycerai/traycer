import { useCallback, useSyncExternalStore } from "react";
import {
  useQueryClient,
  type QueryKey,
  type UseMutateFunction,
} from "@tanstack/react-query";
import { z } from "zod";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  actOnSandboxSetupVersion,
  declineSandboxSetup,
  SandboxSetupAccountError,
  sandboxSetupVersionStatusSchema,
  type SandboxSetupProposalRead,
  type SandboxSetupRepository,
  type SandboxSetupVersionDecision,
} from "@/components/sandbox-setup/sandbox-setup-account";
import { useSandboxSetupIdentity } from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import { sandboxSetupQueryKeys } from "@/lib/query-keys/sandbox-setup-query-keys";

export function useDeclineSandboxSetup(environmentId: string) {
  const { auth, userId } = useSandboxSetupIdentity();
  const queryClient = useQueryClient();
  return usePressCapturedMutation(
    () => {
      if (auth === null) throw new Error("Sign in to set up a sandbox.");
      return auth.environmentCloud();
    },
    {
      mutationKey: sandboxSetupQueryKeys.action(environmentId, "decline"),
      mutationFn: (
        input: {
          readonly repository: SandboxSetupRepository;
          readonly turnOnCount: number;
        },
        cloud,
      ) =>
        declineSandboxSetup(
          cloud,
          environmentId,
          input.repository,
          input.turnOnCount,
        ),
      onSuccess: async () => {
        await queryClient.invalidateQueries({
          queryKey: sandboxSetupQueryKeys.environment(userId, environmentId),
        });
      },
    },
  );
}

const versionActionOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.enum([
      "approved",
      "sent",
      "discarded",
      "restored",
      "taken-back",
      "declined",
      // An account service with no such action.
      "unsupported",
    ]),
  }),
  z.object({
    kind: z.literal("wrong-state"),
    version: sandboxSetupVersionStatusSchema,
  }),
  z.object({
    kind: z.literal("refused"),
    code: z.enum(["setup_waiting", "setup_out_of_date"]),
  }),
]);
type VersionActionOutcome = z.infer<typeof versionActionOutcomeSchema>;

const versionActionOutcomes = {
  approve: "approved",
  send: "sent",
  discard: "discarded",
  restore: "restored",
  "take-back": "taken-back",
  "decline-version": "declined",
} as const;

const versionActionPressSchema = z.object({
  action: z.enum([
    "approve",
    "send",
    "discard",
    "restore",
    "take-back",
    "decline-version",
  ]),
  sentAt: z.string().optional(),
});
export type SandboxSetupVersionIntent = z.infer<
  typeof versionActionPressSchema
>["action"];

/** `sentAt` is the Send of the version a press is about, kept in this app. */
type SandboxSetupVersionPress = SandboxSetupVersionDecision & {
  readonly sentAt?: string | undefined;
};

/** A press the service refused, so that it changed nothing. */
export interface SandboxSetupRefusal {
  readonly action: SandboxSetupVersionIntent;
  readonly code: string;
}

export function useSandboxSetupVersionAction(
  environmentId: string,
  versionId: string | null,
  turnOnCount: number,
) {
  const { auth, userId } = useSandboxSetupIdentity();
  const queryClient = useQueryClient();
  const key = sandboxSetupQueryKeys.versionAction(
    environmentId,
    userId,
    versionId,
    turnOnCount,
  );
  const mutation = usePressCapturedMutation(
    () => {
      if (auth === null) throw new Error("Sign in to save setup.");
      return auth.environmentCloud();
    },
    {
      mutationKey: key,
      retry: false,
      mutationFn: async (
        input: SandboxSetupVersionPress,
        cloud,
      ): Promise<VersionActionOutcome> => {
        const { sentAt: _sentAt, ...decision } = input;
        try {
          const version = await actOnSandboxSetupVersion(
            cloud,
            environmentId,
            decision,
          );
          return version === null
            ? { kind: versionActionOutcomes[input.action] }
            : { kind: "wrong-state", version };
        } catch (error) {
          if (!(error instanceof SandboxSetupAccountError)) throw error;
          if (
            input.action === "restore" &&
            error.status === 404 &&
            error.code === null
          )
            return { kind: "unsupported" };
          if (
            error.code !== "setup_waiting" &&
            error.code !== "setup_out_of_date"
          )
            throw error;
          return { kind: "refused", code: error.code };
        }
      },
      onSuccess: async (outcome, input) => {
        if (outcome.kind !== "wrong-state") return;
        const queryKey = sandboxSetupQueryKeys.version(
          auth,
          userId,
          environmentId,
          input.versionId,
        );
        await queryClient.cancelQueries({ queryKey, exact: true });
        queryClient.setQueryData<SandboxSetupProposalRead | null>(
          queryKey,
          (read) =>
            read === undefined || read === null
              ? read
              : { setup: read.setup, version: outcome.version },
        );
      },
      onSettled: async () => {
        await queryClient.invalidateQueries({
          queryKey: sandboxSetupQueryKeys.environment(userId, environmentId),
        });
      },
    },
  );
  const { error, ...action } = useSharedSetupAction(
    key,
    mutation.mutate,
    versionActionOutcomeSchema,
  );
  const code = refusalCode(action.data, error);
  const refusal: SandboxSetupRefusal | null =
    code === null || action.lastAction === undefined
      ? null
      : { action: action.lastAction, code };
  return { ...action, refusal };
}

function refusalCode(
  outcome: VersionActionOutcome | undefined,
  error: unknown,
): string | null {
  if (outcome?.kind === "refused") return outcome.code;
  return error instanceof SandboxSetupAccountError && error.status < 500
    ? error.code
    : null;
}

function useSharedSetupAction<TData, TError, TVariables>(
  mutationKey: QueryKey,
  dispatch: UseMutateFunction<TData, TError, TVariables>,
  schema: z.ZodType<TData>,
) {
  const cache = useQueryClient().getMutationCache();
  const filters = { mutationKey, exact: true };
  const subscribe = useCallback(
    (changed: () => void) => cache.subscribe(changed),
    [cache],
  );
  const last = useSyncExternalStore(
    subscribe,
    () => cache.findAll(filters).at(-1)?.state,
  );
  const parsed =
    last?.status === "success" ? schema.safeParse(last.data) : null;
  const press = versionActionPressSchema.safeParse(last?.variables);
  const lastAction = press.success ? press.data.action : undefined;
  const mutate: UseMutateFunction<TData, TError, TVariables> = (
    input,
    options,
  ) => {
    if (cache.find({ ...filters, status: "pending" }) !== undefined) return;
    dispatch(input, options);
  };
  return {
    mutate,
    isPending: last?.status === "pending",
    lastAction,
    lastSentAt: press.success ? press.data.sentAt : undefined,
    pendingAction: last?.status === "pending" ? lastAction : undefined,
    isError: last?.status === "error",
    error: last?.error ?? null,
    data: parsed?.success === true ? parsed.data : undefined,
  };
}
