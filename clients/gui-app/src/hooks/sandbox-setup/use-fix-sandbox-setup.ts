import { v4 as uuidv4 } from "uuid";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { useOpenSandboxSetupDraft } from "@/hooks/sandbox-setup/use-open-sandbox-setup-draft";
import { useSandboxSetupIdentity } from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { sha256Hex } from "@/lib/composer/landing-image-store";
import {
  BUILD_LOG_FILE_NAME,
  setupFixFileBytes,
} from "@/lib/sandboxes/sandbox-setup-fix-file";
import { sandboxSetupQueryKeys } from "@/lib/query-keys/sandbox-setup-query-keys";

const fixPrompt = "The build of this environment's setup failed. Fix it.";

export interface SandboxSetupFix {
  /** The press that fixes a build; null while no task can be opened for it. */
  readonly fixFor: (build: SandboxSetupBuild) => (() => void) | null;
  readonly pendingBuildId: string | null;
  readonly failedBuildId: string | null;
}

/**
 * Opens a new task that fixes a failed build, with the build's log attached.
 * The task opens only if the caller is still mounted once the log is ready. A
 * caller runs one fix at a time: a second press drops the first one's task.
 */
export function useFixSandboxSetup(input: {
  readonly environmentId: string;
  readonly beforeFixOpen: (() => void) | null;
}): SandboxSetupFix {
  const { environmentId, beforeFixOpen } = input;
  const { auth } = useSandboxSetupIdentity();
  const openFor = useOpenSandboxSetupDraft(environmentId, beforeFixOpen);
  const fix = usePressCapturedMutation(
    () => {
      if (auth === null) throw new Error("Could not load setup.");
      return auth;
    },
    {
      mutationKey: sandboxSetupQueryKeys.action(environmentId, "fix"),
      mutationFn: async (build: SandboxSetupBuild, auth) => {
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
  return {
    fixFor: (build) => {
      const open = openFor(build.os);
      if (open === null) return null;
      return () =>
        fix.mutate(build, {
          onSuccess: (attachment) => open(fixPrompt, null, attachment),
        });
    },
    pendingBuildId: fix.isPending ? fix.variables.buildId : null,
    failedBuildId: fix.isError ? fix.variables.buildId : null,
  };
}
