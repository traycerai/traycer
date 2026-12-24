import { useState, type ReactNode } from "react";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { SandboxSetupBuildControls } from "./sandbox-setup-build-controls";
import { SandboxSetupImageRow } from "./sandbox-setup-image-row";
import type {
  SandboxSetupBuildRun,
  SandboxSetupImageStatus,
} from "./sandbox-setup-image-status";
import { SandboxSetupLogDialog } from "./sandbox-setup-log-dialog";

/** A saved version's image, with the log of one that did not build. */
export function SandboxSetupVersionImage(props: {
  readonly environmentId: string;
  readonly build: SandboxSetupBuild | undefined;
  readonly image: SandboxSetupImageStatus;
  readonly usual: SandboxSetupBuildRun | null;
  readonly effect: ReactNode;
  readonly canFix: boolean;
}) {
  const { environmentId, build, image } = props;
  // Held here so a log being read stays open when a rebuild takes its button.
  const [logBuildId, setLogBuildId] = useState<string | null>(null);
  return (
    <>
      <SandboxSetupImageRow
        image={image}
        usual={props.usual}
        effect={props.effect}
        controls={
          image.kind === "failed" && build !== undefined ? (
            <SandboxSetupBuildControls
              environmentId={environmentId}
              build={build}
              canFix={props.canFix}
              beforeFixOpen={null}
              onOpenLog={setLogBuildId}
            />
          ) : null
        }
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
