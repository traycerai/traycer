import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type {
  SandboxSetupStartRequest,
  SandboxSetupStartResponse,
  SandboxSetupVersionActionRequest,
} from "@traycer/protocol/host/sandbox-setup";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  actOnSandboxSetupVersion,
  declineSandboxSetup,
  SandboxSetupAccountError,
  startSandboxSetup,
  type SandboxSetupRepository,
} from "@/components/sandbox-setup/sandbox-setup-account";
import { useSandboxSetupIdentity } from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import { sandboxSetupQueryKeys } from "@/lib/query-keys/sandbox-setup-query-keys";
import { routeNotificationForHost } from "@/lib/notifications";

export type SandboxSetupChatRef = Extract<
  SandboxSetupStartResponse,
  { kind: "accepted" }
>["setupChat"];

export function useOpenSandboxSetupChat(hostId: string) {
  const navigate = useNavigate();
  return (chat: SandboxSetupChatRef): void => {
    routeNotificationForHost(navigate, { kind: "chat", ...chat }, Date.now(), {
      originHostId: hostId,
      effectiveHostId: hostId,
    });
  };
}

type StartInput = Omit<SandboxSetupStartRequest, "setupId" | "operationId">;

export function useStartSandboxSetup(hostId: string, environmentId: string) {
  const { auth, userId } = useSandboxSetupIdentity();
  const queryClient = useQueryClient();
  const client = useHostClientForHostId(hostId);
  const handover = useHostMutation<
    HostRpcRegistry,
    "sandboxSetup.start",
    unknown,
    SandboxSetupStartRequest
  >({
    client,
    method: "sandboxSetup.start",
    options: null,
    mapVariables: (input) => input,
  });

  return usePressCapturedMutation(
    () => {
      if (auth === null) throw new Error("Sign in to set up a sandbox.");
      return {
        cloud: auth.environmentCloud(),
        operationId: crypto.randomUUID(),
        send: handover.mutateAsync,
      };
    },
    {
      mutationKey: sandboxSetupQueryKeys.action(environmentId, "start"),
      mutationFn: async (input: StartInput, captured) => {
        const { cloud, operationId, send } = captured;
        const setupId = await requestSetupId(cloud, hostId, input);
        if (setupId === null) {
          return {
            kind: "refused",
            code: "setup_waiting",
          } satisfies SandboxSetupStartResponse;
        }
        if (!cloud.onOriginSignIn())
          throw new Error("The sign-in has changed.");
        return send({ ...input, setupId, operationId });
      },
      onSettled: async () => {
        await queryClient.invalidateQueries({
          queryKey: sandboxSetupQueryKeys.environment(userId, environmentId),
        });
      },
    },
  );
}

async function requestSetupId(
  cloud: EnvironmentCloud,
  hostId: string,
  input: StartInput,
): Promise<string | null> {
  try {
    const { setupId } = await startSandboxSetup(
      cloud,
      hostId,
      input.repository,
      input.turnOnCount,
    );
    return setupId;
  } catch (error) {
    if (
      error instanceof SandboxSetupAccountError &&
      error.code === "setup_waiting"
    )
      return null;
    throw error;
  }
}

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

const versionActionOutcomes = {
  approve: "approved",
  send: "sent",
  discard: "discarded",
} as const;

interface VersionActionInput {
  readonly action: "approve" | "send" | "discard";
  readonly versionId: string;
  readonly turnOnCount: number;
  readonly setupChat: SandboxSetupChatRef | null;
}

export function useSandboxSetupVersionAction(
  hostId: string | null,
  environmentId: string,
) {
  const { auth, userId } = useSandboxSetupIdentity();
  const queryClient = useQueryClient();
  const client = useHostClientForHostId(hostId);
  const notification = useHostMutation<
    HostRpcRegistry,
    "sandboxSetup.versionAction",
    unknown,
    SandboxSetupVersionActionRequest
  >({
    client,
    method: "sandboxSetup.versionAction",
    options: null,
    mapVariables: (input) => input,
  });
  return usePressCapturedMutation(
    () => {
      if (auth === null) throw new Error("Sign in to save setup.");
      return {
        cloud: auth.environmentCloud(),
        notify: notification.mutateAsync,
      };
    },
    {
      mutationKey: sandboxSetupQueryKeys.action(environmentId, "version"),
      mutationFn: async (input: VersionActionInput, captured) => {
        const { cloud, notify } = captured;
        let outcome: SandboxSetupVersionActionRequest["outcome"];
        try {
          await actOnSandboxSetupVersion(cloud, input.action, {
            environmentId,
            versionId: input.versionId,
            turnOnCount: input.turnOnCount,
          });
          outcome = { kind: versionActionOutcomes[input.action] };
        } catch (error) {
          if (!(error instanceof SandboxSetupAccountError)) throw error;
          if (
            error.code !== "setup_waiting" &&
            error.code !== "setup_out_of_date"
          )
            throw error;
          outcome = { kind: "refused", code: error.code };
        }
        if (input.setupChat !== null && cloud.onOriginSignIn()) {
          await notify({
            ...input.setupChat,
            versionId: input.versionId,
            outcome,
          });
        }
        return outcome;
      },
      onSettled: async () => {
        await queryClient.invalidateQueries({
          queryKey: sandboxSetupQueryKeys.environment(userId, environmentId),
        });
      },
    },
  );
}
