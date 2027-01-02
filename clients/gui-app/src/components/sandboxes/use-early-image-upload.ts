import { useEffect } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import {
  createAttachmentsByHashSupported,
  planAttachmentsByHash,
} from "@/lib/composer/attachments-by-hash";
import {
  guardedBlobClient,
  putDraftBlobs,
  type DraftBlobClient,
} from "@/lib/drafts/draft-blob-transport";
import { appLogger, describeLogError } from "@/lib/logger";
import { sendsAsQueueOwner } from "@/lib/auth/queued-write-owner";
import type { HostRpcRegistry } from "@/lib/host";
import { stagedSandboxOwnerChanged } from "@/lib/sandboxes/sandbox-owner-change";
import type { StagedSandbox } from "@/stores/composer/staged-sandbox-store";
import type { PendingSandboxSend } from "@/stores/sandboxes/pending-sandbox-send-store";

/** `client`, sending only while the message's account and sandbox owner last. */
export function queueOwnerBlobClient(
  client: HostClient<HostRpcRegistry>,
  ownerUserId: string | null,
  stage: Pick<StagedSandbox, "createdHostId" | "target">,
): DraftBlobClient {
  return guardedBlobClient(
    client,
    () =>
      sendsAsQueueOwner(client, ownerUserId) &&
      !stagedSandboxOwnerChanged(stage),
  );
}

/** Delivery adds these as inline images, and one inline image inlines them all. */
function hasCaptureImage(send: PendingSandboxSend): boolean {
  if (send.request.kind !== "chat") return false;
  const annotations = send.request.browserAnnotations ?? [];
  return annotations.some(
    ({ imageHash, imageFileName }) =>
      imageHash !== null && imageFileName !== null,
  );
}

/**
 * Sends a held message's images to its new personal sandbox while the settings
 * still apply there. Delivery asks for the same images by hash: it skips one that
 * arrived, sends one that had failed by then, and joins one on its way. If one
 * it joined then fails, that image's bytes go inside the message.
 *
 * A team's sandbox, or an existing one, gets none early: the image would stay on
 * its disk after a Stop or a settings failure, where a teammate's agent may
 * read it.
 */
export function useEarlyImageUpload(
  send: PendingSandboxSend,
  stage: StagedSandbox,
  client: HostClient<HostRpcRegistry> | null,
): void {
  const { content, userId } = send;
  const { createdHostId: hostId, target } = stage;
  const applying =
    stage.target.kind === "new" &&
    stage.target.configuration.kind === "personal" &&
    stage.phase === "creating" &&
    stage.step === "applying" &&
    stage.failure === null;
  const captured = hasCaptureImage(send);
  // `null` until this window's first handshake with the sandbox.
  const createVersion = useHostMethodSchemaVersion(hostId, "epic.createChat");
  useEffect(() => {
    if (
      !applying ||
      captured ||
      client === null ||
      hostId === null ||
      createVersion === null ||
      !createAttachmentsByHashSupported(hostId, "epic.createChat")
    )
      return;
    const plan = planAttachmentsByHash(content);
    if (plan.hasInlineHashedNode) return;
    void putDraftBlobs(
      hostId,
      queueOwnerBlobClient(client, userId, { createdHostId: hostId, target }),
      plan.eligible,
      userId,
    ).catch((error: unknown) => {
      appLogger.warn("[pending-send] early image upload failed", {
        error: describeLogError(error),
      });
    });
  }, [
    applying,
    captured,
    client,
    content,
    createVersion,
    hostId,
    target,
    userId,
  ]);
}
