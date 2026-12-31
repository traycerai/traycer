import { useState, type ReactNode } from "react";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { useIsNarrowWindow } from "@/hooks/ui/use-narrow-window";
import {
  SandboxSetupBuildControls,
  type ImageActionProps,
} from "./sandbox-setup-build-controls";
import { SandboxSetupImageRow } from "./sandbox-setup-image-row";
import type {
  SandboxSetupBuildRun,
  SandboxSetupImageStatus,
} from "./sandbox-setup-image-status";
import { SandboxSetupLogDialog } from "./sandbox-setup-log-dialog";

/** A saved version's image, with its log and what can be done about it. */
export function SandboxSetupVersionImage(props: {
  readonly environmentId: string;
  readonly build: SandboxSetupBuild | undefined;
  readonly image: SandboxSetupImageStatus;
  readonly usual: SandboxSetupBuildRun | null;
  readonly effect: ReactNode;
  /** `null` for a viewer who cannot edit setup, or with a newer one saved. */
  readonly edit: Pick<ImageActionProps, "name" | "inUse" | "actions"> | null;
}) {
  const { environmentId, image, usual, edit } = props;
  const narrow = useIsNarrowWindow();
  // Held here so a log being read stays open when a rebuild takes its button.
  const [logBuildId, setLogBuildId] = useState<string | null>(null);
  return (
    <>
      <SandboxSetupImageRow
        image={image}
        usual={usual}
        effect={props.effect}
        controls={imageControls({
          build: props.build,
          image: image.kind,
          edit:
            edit === null
              ? null
              : { ...edit, image: image.kind, usual, narrow },
          openLog: setLogBuildId,
        })}
      />
      {logBuildId === null ? null : (
        <SandboxSetupLogDialog
          environmentId={environmentId}
          buildId={logBuildId}
          onClose={() => setLogBuildId(null)}
        />
      )}
    </>
  );
}

/** `null` with neither a log to open nor anything to do about the image. */
function imageControls(input: {
  readonly build: SandboxSetupBuild | undefined;
  readonly image: SandboxSetupImageStatus["kind"];
  readonly edit: ImageActionProps | null;
  readonly openLog: (buildId: string) => void;
}): ReactNode {
  const { build, image, edit, openLog } = input;
  if (build === undefined) return null;
  // A build that never started has written nothing.
  const hasLog = build.startedAt !== null || image === "failed";
  const settled = image === "ready" || image === "replaced";
  if (!hasLog && (edit === null || settled)) return null;
  return (
    <SandboxSetupBuildControls
      onOpenLog={hasLog ? () => openLog(build.buildId) : null}
      edit={edit}
    />
  );
}
