import { useState } from "react";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { useSandboxSetupBuildActions } from "@/hooks/sandbox-setup/use-sandbox-setup-build-actions";
import { useWriteSlot } from "@/hooks/use-write-slot";
import type {
  SandboxSetupOs,
  SandboxSetupSettings,
} from "./sandbox-setup-account";

type SavedSetupWrite = "cancel" | "build" | "goBack";

/** What an editor can do about the saved setup's image. */
export interface SavedSetupActions {
  readonly cancel: () => void;
  readonly build: () => void;
  /** `null` with no earlier setup that built to go back to. */
  readonly goBack: {
    readonly to: SandboxSetupBuild;
    readonly send: () => void;
  } | null;
  /** The write that is out: no other is sent until it has settled. */
  readonly sending: SavedSetupWrite | null;
  /** The last write, where it failed. */
  readonly failed: SavedSetupWrite | null;
}

/** `null` for a viewer who cannot edit setup, or with none saved. */
export function useSavedSetupActions(input: {
  readonly environmentId: string;
  readonly os: SandboxSetupOs;
  readonly settings: SandboxSetupSettings;
  readonly builds: readonly SandboxSetupBuild[];
}): SavedSetupActions | null {
  const { environmentId, os, settings } = input;
  const { rebuild, cancelBuild, useBuild } =
    useSandboxSetupBuildActions(environmentId);
  const { holder, take } = useWriteSlot<SavedSetupWrite>();
  const [failed, setFailed] = useState<SavedSetupWrite | null>(null);
  const { approved, setup } = settings;
  if (approved === null || !settings.canEdit) return null;
  const send = (kind: SavedSetupWrite, write: () => Promise<void>) => {
    const release = take(kind);
    if (release === null) return;
    setFailed(null);
    void write()
      .catch(() => setFailed(kind))
      .finally(release);
  };
  const { turnOnCount } = setup;
  const approval = { os, turnOnCount, approvalNumber: approved.approvalNumber };
  const to = previousSetupBuild(input.builds, os, approved);
  return {
    cancel: () => send("cancel", () => cancelBuild.mutateAsync(approval)),
    build: () => send("build", () => rebuild.mutateAsync(approval)),
    goBack:
      to === undefined
        ? null
        : {
            to,
            send: () =>
              send("goBack", () =>
                useBuild.mutateAsync({ buildId: to.buildId, turnOnCount }),
              ),
          },
    sending: holder,
    failed,
  };
}

/** The newest image of a setup saved before `approved`, newest build first. */
function previousSetupBuild(
  builds: readonly SandboxSetupBuild[],
  os: SandboxSetupOs,
  approved: NonNullable<SandboxSetupSettings["approved"]>,
): SandboxSetupBuild | undefined {
  return builds.find(
    (build) =>
      build.os === os &&
      build.state === "built" &&
      build.buildNumber !== null &&
      build.versionId !== approved.versionId &&
      build.approvalNumber < approved.approvalNumber,
  );
}
