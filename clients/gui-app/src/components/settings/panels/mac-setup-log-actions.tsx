import { useLayoutEffect, useRef, useState } from "react";
import { v4 as uuidv4 } from "uuid";
import { useNavigate } from "@tanstack/react-router";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { SandboxSetupError } from "@/components/sandbox-setup/sandbox-setup-cards";
import { SandboxSetupLogDialog } from "@/components/sandbox-setup/sandbox-setup-log-dialog";
import { Button } from "@/components/ui/button";
import {
  useDraftsPutFileBlob,
  usePutFileBlob,
} from "@/hooks/drafts/use-drafts-put-file-blob-mutation";
import { installHostLandingDraft } from "@/hooks/host/use-start-host-landing-draft";
import { useSandboxSetupIdentity } from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import { promptWithFileContent } from "@/lib/composer/file-attachments";
import { bytesToBase64Async } from "@/lib/composer/image-base64";
import { sha256Hex } from "@/lib/composer/landing-image-store";
import { openLandingDraft } from "@/lib/drafts/open-landing-draft";
import type { HostRpcRegistry } from "@/lib/host";
import {
  macSetupTime,
  type MacSetupFailure,
} from "@/lib/sandboxes/mac-setup-runtime";
import { setupLogTail } from "@/lib/sandboxes/sandbox-setup-fix-file";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

interface LogActionProps {
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string;
  readonly environmentId: string;
  readonly userId: string;
  readonly name: string;
  readonly run: MacSetupFailure;
  readonly now: number;
  readonly current: () => boolean;
}

/** Read only on a gesture. Never put output on the attempts query or in the draft document. */
export function MacSetupLogActions(props: LogActionProps) {
  const { run, client, hostId, environmentId, userId } = props;
  const [open, setOpen] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const lifetime = useRef<AbortController | null>(null);
  const { auth } = useSandboxSetupIdentity();
  const navigate = useNavigate();
  const { close } = useSystemTabModalActions();
  const put = usePutFileBlob(useDraftsPutFileBlob());
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, [client, auth, run.canEdit]);
  if (unavailable) return null;
  function current() {
    return (
      props.current() &&
      client.getRequestContextUserId() === userId &&
      lifetime.current?.signal.aborted === false
    );
  }
  async function read(before: string | null) {
    if (!current()) throw new Error("Could not load setup.");
    const page = await client.request("environment.setup.log", {
      environmentId,
      attemptId: run.attemptId,
      before,
    });
    if ("unavailable" in page || !current()) {
      setUnavailable(true);
      throw new Error("Could not load setup.");
    }
    return page;
  }
  async function fix() {
    const signal = lifetime.current?.signal;
    if (!auth || !signal || !run.canEdit || busy || !current()) return;
    const chosen = auth.chosenSignIn();
    const valid = () =>
      !signal.aborted && current() && auth.signInCurrent(chosen);
    setFailed(false);
    setBusy(true);
    try {
      const bytes = await setupLogTail(
        { versionId: run.versionId, attemptId: run.attemptId },
        read,
      );
      const hash = await sha256Hex(bytes);
      const fileName = "Setup log · " + macSetupTime(run.endedAt, props.now);
      const bytesBase64 = await bytesToBase64Async(bytes);
      if (!valid()) return;
      const mediaType = "text/plain";
      const reply = await put({
        target: { hostId, client },
        signal,
        request: {
          kind: "file",
          fileName,
          mediaType,
          sha256: hash,
          bytesBase64,
        },
      });
      if (!valid()) return;
      if (!reply.ok) {
        setFailed(true);
        return;
      }
      const content = promptWithFileContent(
        "Setup failed on " + props.name + ". Fix it.",
        {
          id: uuidv4(),
          hash,
          fileName,
          mediaType,
          size: bytes.length,
          uploadState: null,
        },
      );
      const id = installHostLandingDraft({
        hostId,
        content,
        requirePublishedLease: true,
        restoreWorkspace: false,
      });
      if (id === null) setFailed(true);
      else {
        close();
        openLandingDraft(navigate, id);
      }
    } catch {
      // A failed read or upload must never produce a draft without the promised attachment.
      if (valid()) setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div
      data-sandbox-row-control=""
      className="flex min-w-0 basis-full flex-wrap items-center gap-1"
    >
      <Button
        variant="ghost"
        type="button"
        size="xs"
        onClick={() => setOpen(true)}
      >
        Log
      </Button>
      {run.canEdit ? (
        <Button
          variant="outline"
          type="button"
          size="xs"
          disabled={busy}
          onClick={() => void fix()}
        >
          Ask the bot to fix
        </Button>
      ) : null}
      {failed ? <SandboxSetupError operation="ask" /> : null}
      {open ? (
        <SandboxSetupLogDialog
          environmentId={environmentId}
          attemptId={run.attemptId}
          read={read}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </div>
  );
}
