import { Bot } from "lucide-react";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { Button } from "@/components/ui/button";
import type { SandboxSetupFix } from "@/hooks/sandbox-setup/use-fix-sandbox-setup";
import { SandboxSetupWorking } from "./sandbox-setup-version-card";

/** Absent while no task can be opened for the build. */
export function SandboxSetupFixButton(props: {
  readonly build: SandboxSetupBuild;
  readonly fix: SandboxSetupFix;
}) {
  const { build, fix } = props;
  const onFix = fix.fixFor(build);
  if (onFix === null) return null;
  const working = fix.pendingBuildId === build.buildId;
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={fix.pendingBuildId !== null}
      aria-busy={working}
      onClick={onFix}
    >
      <Bot aria-hidden />
      Fix with an agent
      {working ? <SandboxSetupWorking /> : null}
    </Button>
  );
}
