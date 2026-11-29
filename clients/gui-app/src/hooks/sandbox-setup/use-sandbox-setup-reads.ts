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
  sandboxSetupReadFailureCanPass,
  SandboxSetupBuildsReadError,
  type SandboxSetupRepository,
  type SandboxSetupSettings,
  type SandboxSetupTarget,
} from "@/components/sandbox-setup/sandbox-setup-account";
import { sandboxSetupQueryKeys } from "@/lib/query-keys/sandbox-setup-query-keys";

/**
 * Whether an answer from the account service says setup is on. A setup
 * surface appears, polls, and reports a failed read only once one has.
 */
export function isSandboxSetupOn(
  answer: { readonly setup: { readonly enabled: boolean } } | null | undefined,
): boolean {
  return answer?.setup.enabled === true;
}

/**
 * The interval of every setup read that polls. Its last fetch failed with a
 * failure that cannot pass: none, whatever answer it holds. No answer yet:
 * every 5 s. An answer: every 5 s only while `stillWantsReading` says so.
 * Mount and window focus read again in every case.
 */
function sandboxSetupReadInterval<Answer>(
  query: {
    readonly state: {
      readonly data: Answer | undefined;
      readonly error: unknown;
    };
  },
  stillWantsReading: (answer: Answer) => boolean,
): number | false {
  const { data, error } = query.state;
  if (error !== null && !sandboxSetupReadFailureCanPass(error)) return false;
  if (data === undefined) return 5_000;
  return stillWantsReading(data) ? 5_000 : false;
}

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
      // An answer is read again on the interval only while it says on.
      refetchInterval: (query) =>
        sandboxSetupReadInterval(query, isSandboxSetupOn),
      refetchOnWindowFocus: true,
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
        if (result.kind !== "ok") throw new SandboxSetupBuildsReadError(result);
        return result.value.builds;
      },
      enabled:
        reads &&
        auth !== null &&
        userId !== null &&
        environmentId !== null &&
        enabled,
      // A list is read again on the interval while Settings say on; "no such
      // route" (`null`) stops it, as it does for Settings.
      refetchInterval: (query) =>
        sandboxSetupReadInterval(query, (builds) => enabled && builds !== null),
      // A failure that cannot pass stops the interval; focus reads it again.
      refetchOnWindowFocus: true,
    }),
  );
}

export interface SandboxSetupAnswer {
  readonly target: SandboxSetupTarget;
  readonly settings: SandboxSetupSettings;
  readonly builds: readonly SandboxSetupBuild[];
}

/**
 * `error` is a failed check after an answer said setup is on. It carries the
 * last answer (`last`), so a surface already showing it keeps it, with the
 * error beside it, until a later check answers.
 */
export type SandboxSetupData =
  | { readonly kind: "idle" }
  | { readonly kind: "error"; readonly last: SandboxSetupAnswer | null }
  | ({ readonly kind: "active" } & SandboxSetupAnswer);

/** The answer a surface shows: the current one, or the last through a failure. */
export function shownSandboxSetupAnswer(
  data: SandboxSetupData,
): SandboxSetupAnswer | null {
  if (data.kind === "active") return data;
  return data.kind === "error" ? data.last : null;
}

export function useSandboxSetupData(
  target: SandboxSetupTarget | null,
): SandboxSetupData {
  const { data: settings, isError: settingsFailed } =
    useSandboxSetupSettings(target);
  const { data: builds, isError: buildsFailed } = useSandboxSetupBuilds(
    target?.environmentId ?? null,
    isSandboxSetupOn(settings),
  );
  return useMemo(() => {
    // Setup appears, and its read failures show, only once an answer said it
    // is on: a failure with no answer yet, or after "no such route" or "off",
    // cannot tell a person without setup from one with it.
    if (
      target === null ||
      settings === undefined ||
      settings === null ||
      !isSandboxSetupOn(settings)
    )
      return { kind: "idle" };
    const last = Array.isArray(builds) ? { target, settings, builds } : null;
    if (settingsFailed || buildsFailed) return { kind: "error", last };
    if (last === null) return { kind: "idle" };
    return { kind: "active", ...last };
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
      // An answer is read again on the interval only while setup is on and
      // the version is still waiting (`ready` or `sent`).
      refetchInterval: (query) =>
        sandboxSetupReadInterval(
          query,
          (read) =>
            read !== null &&
            isSandboxSetupOn(read) &&
            (read.version.state === "ready" || read.version.state === "sent"),
        ),
      refetchOnWindowFocus: true,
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
      // The offer is drawn only under Settings that said on, so a failed
      // first read must recover on its own; once it has any answer, only
      // mount, focus and a setup write read it again.
      refetchInterval: (query) => sandboxSetupReadInterval(query, () => false),
      refetchOnWindowFocus: true,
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
