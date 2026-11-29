import { useMemo } from "react";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import {
  sandboxListQueryOptions,
  useSandboxReadsEnabled,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { useHostBinding } from "@/lib/host";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readSandboxSetupDecline,
  readSandboxSetupSettings,
  readSandboxSetupVersion,
  type SandboxSetupRepository,
  type SandboxSetupSettings,
  type SandboxSetupTarget,
} from "@/components/sandbox-setup/sandbox-setup-account";
import { sandboxSetupQueryKeys } from "@/lib/query-keys/sandbox-setup-query-keys";

/**
 * Setup is a sandbox surface, so its reads run under the sandbox reads' gate
 * (`useSandboxReadsEnabled`): signed out, or on a build that cannot reach the
 * control plane, nothing is read and no setup surface appears.
 */
export function useSandboxSetupIdentity() {
  const auth = useHostBinding()?.auth ?? null;
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const reads = useSandboxReadsEnabled();
  return { auth, userId, reads };
}

export function useSandboxSetupSettings(target: SandboxSetupTarget | null) {
  const { auth, userId, reads } = useSandboxSetupIdentity();
  return useQuery(
    queryOptions({
      queryKey: sandboxSetupQueryKeys.settings(auth, userId, target),
      queryFn: () =>
        auth === null || target === null
          ? null
          : readSandboxSetupSettings(auth.environmentCloud(), target),
      enabled: reads && auth !== null && userId !== null && target !== null,
      refetchInterval: (query) => (query.state.data === null ? false : 5_000),
    }),
  );
}

export function useSandboxSetupBuilds(
  environmentId: string | null,
  enabled: boolean,
) {
  const { auth, userId, reads } = useSandboxSetupIdentity();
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
        reads &&
        auth !== null &&
        userId !== null &&
        environmentId !== null &&
        enabled,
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
    // The last answer said there is no setup here (no such route, or setup
    // off): a failed poll after it does not make a setup surface appear.
    if (
      target === null ||
      settings === null ||
      settings?.setup.enabled === false
    )
      return { kind: "idle" };
    if (settingsFailed) return { kind: "error" };
    if (settings === undefined) return { kind: "idle" };
    if (buildsFailed) return { kind: "error" };
    if (!Array.isArray(builds)) return { kind: "idle" };
    return { kind: "active", target, settings, builds };
  }, [builds, buildsFailed, settings, settingsFailed, target]);
}

export function useSandboxSetupVersion(
  environmentId: string,
  versionId: string | null,
) {
  const { auth, userId, reads } = useSandboxSetupIdentity();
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
      enabled: reads && auth !== null && userId !== null && versionId !== null,
      refetchInterval: (query) => {
        const read = query.state.data;
        if (read === undefined || read === null) return false;
        return !read.setup.enabled ||
          read.version.state === "ready" ||
          read.version.state === "sent"
          ? 5_000
          : false;
      },
    }),
  );
}

/**
 * The offer's decline read for one setup generation (`turnOnCount`): a
 * generation the Settings poll observes changing starts a new read, since a
 * reply about another generation says nothing about this one.
 */
export function useSandboxSetupDecline(
  target: SandboxSetupTarget,
  repository: SandboxSetupRepository,
  turnOnCount: number,
) {
  const { auth, userId, reads } = useSandboxSetupIdentity();
  return useQuery(
    queryOptions({
      queryKey: sandboxSetupQueryKeys.offer(auth, userId, {
        target,
        repository,
        turnOnCount,
      }),
      queryFn: () =>
        auth === null
          ? null
          : readSandboxSetupDecline(
              auth.environmentCloud(),
              target.environmentId,
              repository,
            ),
      enabled: reads && auth !== null && userId !== null,
    }),
  );
}

export function useChatSandboxTarget(
  hostId: string,
  visible: boolean,
): SandboxSetupTarget | null {
  const { auth, userId, reads } = useSandboxSetupIdentity();
  const list = useQuery(
    sandboxListQueryOptions(auth, userId, reads && visible),
  );
  if (!visible) return null;
  const sandbox = list.data?.sandboxes.find((row) => row.hostId === hostId);
  if (sandbox === undefined || sandbox.environmentId === null) return null;
  return { environmentId: sandbox.environmentId, os: sandbox.os };
}
