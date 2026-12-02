import { useState } from "react";
import { v4 as uuidv4 } from "uuid";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { Button } from "@/components/ui/button";
import { useOpenSandboxSetupDraft } from "@/hooks/sandbox-setup/use-open-sandbox-setup-draft";
import { useSandboxSetupIdentity } from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { sha256Hex } from "@/lib/composer/landing-image-store";
import {
  BUILD_LOG_FILE_NAME,
  setupFixFileBytes,
} from "@/lib/sandboxes/sandbox-setup-fix-file";
import { sandboxSetupQueryKeys } from "@/lib/query-keys/sandbox-setup-query-keys";
import { SandboxSetupError } from "./sandbox-setup-cards";
import { SandboxSetupLogDialog } from "./sandbox-setup-log-dialog";
import { SandboxSetupWorking } from "./sandbox-setup-version-card";

const fixPrompt = "The build of this environment's setup failed. Fix it.";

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

export function FixSandboxSetup(props: {
  readonly environmentId: string;
  readonly build: SandboxSetupBuild;
  readonly beforeFixOpen: (() => void) | null;
}) {
  const { environmentId, build, beforeFixOpen } = props;
  const { auth } = useSandboxSetupIdentity();
  const openFor = useOpenSandboxSetupDraft(environmentId, beforeFixOpen);
  const open = openFor(build.os);
  const fix = usePressCapturedMutation(
    () => {
      if (auth === null) throw new Error("Could not load setup.");
      return auth;
    },
    {
      mutationKey: sandboxSetupQueryKeys.action(environmentId, "fix"),
      mutationFn: async (_input: void, auth) => {
        const cloud = auth.environmentCloud();
        const source = {
          environmentId,
          buildId: build.buildId,
          versionId: build.versionId,
          nodeId: uuidv4(),
        };
        const bytes = await setupFixFileBytes(auth, source);
        const hash = await sha256Hex(bytes);
        if (!cloud.onOriginSignIn()) throw new Error("Could not load setup.");
        return {
          source,
          attrs: {
            id: source.nodeId,
            hash,
            fileName: BUILD_LOG_FILE_NAME,
            mediaType: "text/plain",
            size: bytes.length,
            uploadState: null,
          },
        };
      },
    },
  );
  if (open === null) return null;
  return (
    <>
      <Button
        type="button"
        size="sm"
        disabled={fix.isPending}
        aria-busy={fix.isPending}
        onClick={() =>
          fix.mutate(undefined, {
            onSuccess: (attachment) => open(fixPrompt, null, attachment),
          })
        }
      >
        Fix with an agent
        {fix.isPending ? <SandboxSetupWorking /> : null}
      </Button>
      {fix.isError ? <SandboxSetupError operation="load" /> : null}
    </>
  );
}
