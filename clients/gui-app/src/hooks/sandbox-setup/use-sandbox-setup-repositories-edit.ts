import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  changeSandboxSetupRepositories,
  isStaleSetupError,
  sandboxSetupRepositoryKey,
  type SandboxSetupApprovedVersion,
  type SandboxSetupOs,
  type SandboxSetupRepositoriesChange,
  type SandboxSetupRepository,
} from "@/components/sandbox-setup/sandbox-setup-account";
import type { PlatformSetupSettings } from "@/components/sandbox-setup/sandbox-setup-platforms";
import { useSandboxSetupIdentity } from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { sandboxSetupQueryKeys } from "@/lib/query-keys/sandbox-setup-query-keys";

/** The one surface a repository is added or removed from. */
export type SandboxSetupRepositoriesSurface =
  | { readonly kind: "add" }
  | {
      readonly kind: "remove";
      readonly repository: SandboxSetupRepository;
      readonly opener: HTMLElement | null;
    };

/**
 * What a change waits for: every platform's settings to have answered, a
 * script to be approved, or the unsaved script to be saved or dropped.
 */
export type SandboxSetupRepositoriesBlock = "unread" | "no-script" | "draft";

export interface SandboxSetupRepositoriesEdit {
  /** Why nothing can be changed now, or null when it can. */
  readonly blocked: SandboxSetupRepositoriesBlock | null;
  readonly surface: SandboxSetupRepositoriesSurface | null;
  /** Opens a surface, or closes it with null. None opens over a pending change. */
  readonly show: (surface: SandboxSetupRepositoriesSurface | null) => void;
  /** The repository being written, until the setup shown has the change. */
  readonly pendingKey: string | null;
  /** What to say of the last change, when it was not saved. */
  readonly failure: "save" | "addAgain" | "removeAgain" | null;
  readonly write: (
    kind: "add" | "remove",
    repository: SandboxSetupRepository,
  ) => void;
}

/**
 * Adding and removing the setup's repositories, one change at a time. Every
 * change moves the approved version of each platform it reaches, so a second
 * one waits until the shown setup has the first.
 */
export function useSandboxSetupRepositoriesEdit(input: {
  readonly environmentId: string | null;
  readonly platforms: readonly PlatformSetupSettings[];
  /** The systems missing from `platforms` until a read answers for them. */
  readonly unanswered: Readonly<Record<SandboxSetupOs, boolean>>;
  readonly blocked: SandboxSetupRepositoriesBlock | null;
}): SandboxSetupRepositoriesEdit {
  const { environmentId, platforms, unanswered, blocked } = input;
  const { auth, userId } = useSandboxSetupIdentity();
  const queryClient = useQueryClient();
  const [surface, setSurface] =
    useState<SandboxSetupRepositoriesSurface | null>(null);
  const [written, setWritten] = useState<{
    readonly key: string;
    readonly approvals: readonly SandboxSetupApprovedVersion[];
  } | null>(null);
  const { holder, take } = useWriteSlot<string>();
  const [lastEnvironmentId, setLastEnvironmentId] = useState(environmentId);
  if (environmentId !== null && environmentId !== lastEnvironmentId)
    setLastEnvironmentId(environmentId);

  const allowed =
    blocked === null && platforms.some(({ settings }) => settings.canEdit);
  if (surface !== null && !allowed) setSurface(null);
  if (
    written !== null &&
    written.approvals.every((approval) =>
      showsApproval(platforms, unanswered, approval),
    )
  ) {
    setWritten(null);
    setSurface(null);
  }

  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: sandboxSetupQueryKeys.environment(userId, environmentId),
    });
  const change = usePressCapturedMutation(
    () => {
      if (auth === null) throw new Error("Could not save setup.");
      return auth.environmentCloud();
    },
    {
      // Kept while the environment is unread: a new key forgets a change and
      // its failure.
      mutationKey: sandboxSetupQueryKeys.action(
        lastEnvironmentId,
        "repositories",
      ),
      mutationFn: (request: SandboxSetupRepositoriesChange, cloud) =>
        changeSandboxSetupRepositories(cloud, request),
      onSuccess: refresh,
      onError: (error) => {
        if (isStaleSetupError(error)) return refresh();
        return undefined;
      },
    },
  );
  const pendingKey = holder ?? written?.key ?? null;

  return {
    blocked,
    surface,
    show: (next) => {
      if (pendingKey === null) change.reset();
      else if (next !== null) return;
      setSurface(next);
    },
    pendingKey,
    failure:
      holder === null && change.isError
        ? failureOf(change.error, change.variables)
        : null,
    write: (kind, repository) => {
      if (written !== null) return;
      const key = sandboxSetupRepositoryKey(repository);
      const release = take(key);
      if (release === null) return;
      const first = platforms[0];
      void change
        .mutateAsync({
          environmentId: first.target.environmentId,
          turnOnCount: first.settings.setup.turnOnCount,
          bases: platforms.flatMap(({ target, settings }) =>
            settings.approved === null
              ? []
              : [{ os: target.os, baseVersionId: settings.approved.versionId }],
          ),
          add: kind === "add" ? [repository] : [],
          remove: kind === "remove" ? [repository] : [],
        })
        .then(({ approvals }) => setWritten({ key, approvals }))
        .catch(() => undefined)
        .finally(release);
    },
  };
}

function failureOf(error: unknown, request: SandboxSetupRepositoriesChange) {
  if (!isStaleSetupError(error)) return "save";
  return request.add.length > 0 ? "addAgain" : "removeAgain";
}

/**
 * Whether the settings on screen were read after `approval`. Turn-ons, and a
 * platform's approvals within one, are numbered upwards, so a read begun
 * before it has a lower one. With no answer to show, the change waits for one.
 */
function showsApproval(
  platforms: readonly PlatformSetupSettings[],
  unanswered: Readonly<Record<SandboxSetupOs, boolean>>,
  approval: SandboxSetupApprovedVersion,
): boolean {
  const shown = platforms.find(
    ({ target }) =>
      target.environmentId === approval.environmentId &&
      target.os === approval.os,
  );
  if (shown === undefined) return !unanswered[approval.os];
  const { approved, setup } = shown.settings;
  return (
    setup.turnOnCount > approval.turnOnCount ||
    (setup.turnOnCount === approval.turnOnCount &&
      approved !== null &&
      approved.approvalNumber >= approval.approvalNumber)
  );
}
