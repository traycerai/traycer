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

/**
 * Opens a new task that fixes a failed build, with the build's log attached.
 * `fix` is null while no task can be opened for the build's platform.
 */
export function useFixSandboxSetup(input: {
  readonly environmentId: string;
  readonly build: SandboxSetupBuild;
  readonly beforeFixOpen: (() => void) | null;
}): {
  readonly fix: (() => void) | null;
  readonly isPending: boolean;
  readonly isError: boolean;
} {
  const { environmentId, build, beforeFixOpen } = input;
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
  return {
    fix:
      open === null
        ? null
        : () =>
            fix.mutate(undefined, {
              onSuccess: (attachment) => open(fixPrompt, null, attachment),
            }),
    isPending: fix.isPending,
    isError: fix.isError,
  };
}
