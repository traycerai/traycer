import { useMemo } from "react";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { sandboxListQueryOptions } from "@/hooks/sandboxes/use-sandbox-list-query";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { useHostBinding } from "@/lib/host";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readContinuableSandboxSetup,
  readSandboxSetupDecline,
  readSandboxSetupSettings,
  readSandboxSetupVersion,
  type SandboxSetupRepository,
  type SandboxSetupSettings,
  type SandboxSetupTarget,
} from "@/components/sandbox-setup/sandbox-setup-account";
import { sandboxSetupQueryKeys } from "@/lib/query-keys/sandbox-setup-query-keys";

export function useSandboxSetupIdentity() {
  const auth = useHostBinding()?.auth ?? null;
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  return { auth, userId };
}

export function useSandboxSetupSettings(target: SandboxSetupTarget | null) {
  const { auth, userId } = useSandboxSetupIdentity();
  return useQuery(
    queryOptions({
      queryKey: sandboxSetupQueryKeys.settings(auth, userId, target),
      queryFn: () =>
        auth === null || target === null
          ? null
          : readSandboxSetupSettings(auth.environmentCloud(), target),
      enabled: auth !== null && userId !== null && target !== null,
      refetchInterval: (query) => (query.state.data === null ? false : 5_000),
    }),
  );
}

export function useSandboxSetupBuilds(
  environmentId: string | null,
  enabled: boolean,
) {
  const { auth, userId } = useSandboxSetupIdentity();
  return useQuery(
    queryOptions({
      queryKey: sandboxSetupQueryKeys.builds(auth, userId, environmentId),
      queryFn: async () => {
        if (auth === null || environmentId === null) return null;
        const result = await auth.listSandboxSetupBuilds(environmentId);
        if (result.kind === "route-missing") return null;
        if (result.kind !== "ok")
          throw new Error("Could not load setup builds.");
        return result.value.builds;
      },
      enabled:
        auth !== null && userId !== null && environmentId !== null && enabled,
      refetchInterval: enabled ? 5_000 : false,
    }),
  );
}

export type SandboxSetupData =
  | { readonly kind: "idle" | "error" }
  | {
      readonly kind: "active";
      readonly target: SandboxSetupTarget;
      readonly settings: SandboxSetupSettings;
      readonly builds: readonly SandboxSetupBuild[];
    };

export function useSandboxSetupData(
  target: SandboxSetupTarget | null,
): SandboxSetupData {
  const { data: settings, isError: settingsFailed } =
    useSandboxSetupSettings(target);
  const { data: builds, isError: buildsFailed } = useSandboxSetupBuilds(
    target?.environmentId ?? null,
    settings?.setup.enabled === true,
  );
  return useMemo(() => {
    if (settingsFailed) return { kind: "error" };
    if (target === null || settings?.setup.enabled !== true)
      return { kind: "idle" };
    if (buildsFailed) return { kind: "error" };
    if (!Array.isArray(builds)) return { kind: "idle" };
    return { kind: "active", target, settings, builds };
  }, [builds, buildsFailed, settings, settingsFailed, target]);
}

export function useSandboxSetupVersion(
  environmentId: string,
  versionId: string | null,
) {
  const { auth, userId } = useSandboxSetupIdentity();
  return useQuery(
    queryOptions({
      queryKey: sandboxSetupQueryKeys.version(
        auth,
        userId,
        environmentId,
        versionId,
      ),
      queryFn: () =>
        auth === null || versionId === null
          ? null
          : readSandboxSetupVersion(
              auth.environmentCloud(),
              environmentId,
              versionId,
            ),
      enabled: auth !== null && userId !== null && versionId !== null,
      refetchInterval: (query) => {
        const state = query.state.data?.version.state;
        return state === "ready" || state === "sent" ? 5_000 : false;
      },
    }),
  );
}

export function useSandboxSetupOffer(
  target: SandboxSetupTarget,
  repository: SandboxSetupRepository,
  findContinuable: boolean,
) {
  const { auth, userId } = useSandboxSetupIdentity();
  return useQuery(
    queryOptions({
      queryKey: sandboxSetupQueryKeys.offer(auth, userId, {
        target,
        repository,
        findContinuable,
      }),
      queryFn: async () => {
        if (auth === null) return null;
        const cloud = auth.environmentCloud();
        const [decline, continuation] = await Promise.all([
          readSandboxSetupDecline(cloud, target.environmentId, repository),
          findContinuable
            ? readContinuableSandboxSetup(cloud, target, repository)
            : null,
        ]);
        return { decline, continuation };
      },
      enabled: auth !== null && userId !== null,
    }),
  );
}

export function useChatSandboxTarget(
  hostId: string,
  visible: boolean,
): SandboxSetupTarget | null {
  const capable = useHostSupportsMethod(hostId, "sandboxSetup.start");
  const { auth, userId } = useSandboxSetupIdentity();
  const list = useQuery(
    sandboxListQueryOptions(auth, userId, capable && visible),
  );
  if (!capable || !visible) return null;
  const sandbox = list.data?.sandboxes.find((row) => row.hostId === hostId);
  if (sandbox === undefined || sandbox.environmentId === null) return null;
  return { environmentId: sandbox.environmentId, os: sandbox.os };
}
