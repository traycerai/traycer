import { useState } from "react";
import type {
  SandboxSetupBuild,
  SandboxSetupBuildLogPage,
} from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { Button } from "@/components/ui/button";
import {
  useDraftsPutFileBlob,
  usePutFileBlob,
} from "@/hooks/drafts/use-drafts-put-file-blob-mutation";
import { useComposerPlacement } from "@/hooks/host/use-composer-placement";
import { useOpenSandboxSetupDraft } from "@/hooks/sandbox-setup/use-open-sandbox-setup-draft";
import { useSandboxSetupIdentity } from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { storeComposerFileAttachment } from "@/lib/composer/file-attachment-upload";
import { sandboxSetupQueryKeys } from "@/lib/query-keys/sandbox-setup-query-keys";
import { SandboxSetupError } from "./sandbox-setup-cards";
import { SandboxSetupLogDialog } from "./sandbox-setup-log-dialog";
import { SandboxSetupWorking } from "./sandbox-setup-version-card";

const maxAttachmentBytes = 64 * 1024;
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

function FixSandboxSetup(props: {
  readonly environmentId: string;
  readonly build: SandboxSetupBuild;
  readonly beforeFixOpen: (() => void) | null;
}) {
  const { environmentId, build, beforeFixOpen } = props;
  const { auth } = useSandboxSetupIdentity();
  const { submitTarget } = useComposerPlacement(null);
  const { resolvedHostId: hostId, client } = submitTarget;
  const putMutation = useDraftsPutFileBlob();
  const put = usePutFileBlob(putMutation);
  const openFor = useOpenSandboxSetupDraft(environmentId, beforeFixOpen);
  const open = openFor(build.os);
  const fix = usePressCapturedMutation(
    () => {
      if (auth === null || hostId === null || client === null)
        throw new Error("Could not load setup.");
      return {
        auth,
        cloud: auth.environmentCloud(),
        target: { hostId, client },
      };
    },
    {
      mutationKey: sandboxSetupQueryKeys.action(environmentId, "fix"),
      mutationFn: async (_input: void, { auth, cloud, target }) => {
        const file = await readBuildLogEnd(build, async (before) => {
          const result = await auth.readSandboxSetupBuildLog(
            environmentId,
            build.buildId,
            before,
          );
          if (result.kind !== "ok") throw new Error("Could not load setup.");
          return result.value;
        });
        if (!cloud.onOriginSignIn()) throw new Error("Could not load setup.");
        const attachment = await storeComposerFileAttachment({
          file,
          target,
          put,
          signal: new AbortController().signal,
        });
        if (attachment === null || !cloud.onOriginSignIn())
          throw new Error("Could not load setup.");
        return attachment;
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

async function readBuildLogEnd(
  build: SandboxSetupBuild,
  read: (before: string | null) => Promise<SandboxSetupBuildLogPage>,
): Promise<File> {
  const header = `${JSON.stringify({ versionId: build.versionId, buildId: build.buildId })}\n\n`;
  const encoder = new TextEncoder();
  const capacity = maxAttachmentBytes - encoder.encode(header).length;
  if (capacity <= 0) throw new Error("Could not load setup.");
  let before: string | null = null;
  let tail = "";
  do {
    const page = await read(before);
    tail = page.text + tail;
    const bytes = encoder.encode(tail);
    if (bytes.length >= capacity) {
      let start = bytes.length - capacity;
      while ((bytes[start] & 0xc0) === 0x80) start += 1;
      tail = new TextDecoder().decode(bytes.subarray(start));
      break;
    }
    before = page.before;
  } while (before !== null);
  return new File([header, tail], "build-log.txt", { type: "text/plain" });
}
