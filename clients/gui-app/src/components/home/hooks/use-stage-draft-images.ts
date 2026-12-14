import { useEffect } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  resolveLandingPlacement,
  type LandingPlacementTarget,
} from "@/lib/composer/landing-placement";
import {
  createAttachmentsByHashSupported,
  exceedsCreateAttachmentHashCap,
  planAttachmentsByHash,
} from "@/lib/composer/attachments-by-hash";
import {
  currentDraftBlobOwnerId,
  putDraftBlobsWithProgress,
} from "@/lib/drafts/draft-blob-transport";
import { draftMirrorAttemptSignal } from "@/lib/drafts/draft-mirror-write-lifetime";
import {
  blobClientOnPress,
  useWritePress,
  writePressEnded,
} from "@/hooks/use-write-press";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import type { LandingDraftIntro } from "@/stores/home/landing-draft-intro";
import type { LandingComposerActions } from "./use-landing-composer-actions";

/** A marked draft stays private to this device. Only stage eligible images,
 * on the same validated computer that will receive the first message. */
export function useStageDraftImages(input: {
  readonly draftId: string | null;
  readonly intro: LandingDraftIntro | undefined;
  readonly target: LandingPlacementTarget;
  readonly content: JsonContent;
  readonly active: boolean;
  readonly staged: boolean;
  readonly admit: LandingComposerActions["admitIntroDraft"];
}): void {
  const { draftId, intro, target, content, active, staged, admit } = input;
  const takePress = useWritePress();
  const owner = useAuthStore((state) =>
    authorizesCloudCapability(state.status)
      ? (state.contextMetadata?.userId ?? null)
      : null,
  );
  // Text edits never restart a transfer. Each digest is a SHA-256 hex string.
  const plan =
    active && !staged && intro !== undefined
      ? planAttachmentsByHash(content)
      : null;
  const hashes =
    plan === null ||
    plan.hasInlineHashedNode ||
    exceedsCreateAttachmentHashCap(plan.eligible)
      ? ""
      : plan.eligible.filter((hash) => /^[a-f0-9]{64}$/u.test(hash)).join(",");
  useEffect(() => {
    if (
      hashes === "" ||
      draftId === null ||
      owner === null ||
      intro?.accountId !== owner ||
      intro.provisional === true ||
      intro.environment.bucket === "local" ||
      intro.hostId !== target.resolvedHostId
    )
      return;
    const placement = resolveLandingPlacement(target);
    if (
      placement.kind !== "ready" ||
      !createAttachmentsByHashSupported(placement.hostId, "epic.create")
    )
      return;
    const controller = new AbortController();
    const writeSignal = draftMirrorAttemptSignal(controller.signal);
    const press = takePress();
    const stage = async (): Promise<void> => {
      if (
        (await admit(draftId, null)) !== null ||
        writeSignal.aborted ||
        writePressEnded(press) ||
        currentDraftBlobOwnerId() !== owner ||
        placement.client.getActiveHostId() !== placement.hostId
      )
        return;
      await putDraftBlobsWithProgress({
        hostId: placement.hostId,
        client: blobClientOnPress(press, placement.client),
        ownerUserId: owner,
        hashes: hashes.split(","),
        writeSignal,
        onProgress: null,
      });
    };
    // A speculative miss is retried by the submit's normal hash/inline path.
    void stage().catch(() => undefined);
    return () => controller.abort();
  }, [draftId, owner, hashes, intro, target, admit, takePress]);
}
