import { useState } from "react";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { Button } from "@/components/ui/button";
import { useFixSandboxSetup } from "@/hooks/sandbox-setup/use-fix-sandbox-setup";
import { SandboxSetupError } from "./sandbox-setup-cards";
import { SandboxSetupLogDialog } from "./sandbox-setup-log-dialog";
import { SandboxSetupWorking } from "./sandbox-setup-version-card";

export function SandboxSetupBuildControls(props: {
  readonly environmentId: string;
  readonly build: SandboxSetupBuild;
  readonly canFix: boolean;
  readonly beforeFixOpen: (() => void) | null;
}) {
  const [logBuildId, setLogBuildId] = useState<string | null>(null);
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => setLogBuildId(props.build.buildId)}
      >
        Open log
      </Button>
      {props.canFix ? <FixSandboxSetup {...props} /> : null}
      {logBuildId !== null ? (
        <SandboxSetupLogDialog
          environmentId={props.environmentId}
          buildId={logBuildId}
          onClose={() => setLogBuildId(null)}
        />
      ) : null}
    </>
  );
}

function FixSandboxSetup(props: {
  readonly environmentId: string;
  readonly build: SandboxSetupBuild;
  readonly beforeFixOpen: (() => void) | null;
}) {
  const { fixFor, pendingBuildId, failedBuildId } = useFixSandboxSetup(props);
  const fix = fixFor(props.build);
  if (fix === null) return null;
  const isPending = pendingBuildId !== null;
  return (
    <>
      <Button
        type="button"
        size="sm"
        disabled={isPending}
        aria-busy={isPending}
        onClick={fix}
      >
        Fix with an agent
        {isPending ? <SandboxSetupWorking /> : null}
      </Button>
      {failedBuildId === null ? null : <SandboxSetupError operation="load" />}
    </>
  );
}
