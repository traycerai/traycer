import { use, useEffect, useRef, useMemo } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { queryClient as appQueryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys";
import { useHostOwner } from "@/hooks/sandboxes/use-on-team-sandbox";
import { withHostMutationErrorBoundary } from "@/lib/query/host-query-error-boundary";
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
 * on the same validated computer that will receive the first message, and only
 * where a person owns it: a team's computer gets nothing before Send. */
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
  const personal = useHostOwner(target.resolvedHostId)?.kind === "user";
  const queryClient = use(QueryClientContext) ?? appQueryClient;
  const owner = useAuthStore((state) =>
    authorizesCloudCapability(state.status)
      ? (state.contextMetadata?.userId ?? null)
      : null,
  );
  // Text edits never restart a transfer. Each digest is a SHA-256 hex string.
  const hashes = useMemo(() => {
    if (staged || !personal || intro === undefined) return "";
    const plan = planAttachmentsByHash(content);
    return plan.hasInlineHashedNode ||
      exceedsCreateAttachmentHashCap(plan.eligible)
      ? ""
      : plan.eligible.filter((hash) => /^[a-f0-9]{64}$/u.test(hash)).join(",");
  }, [content, staged, personal, intro]);
  // One transfer lifetime per image. Pasting another screenshot must not
  // cancel the ones already on the wire.
  const transfers = useRef(new Map<string, AbortController>());
  useEffect(() => {
    const live = transfers.current;
    return () => {
      for (const transfer of live.values()) transfer.abort();
      live.clear();
    };
  }, [
    owner,
    draftId,
    intro,
    target.client,
    target.resolvedHostId,
    target.namedHostDead,
  ]);
  useEffect(() => {
    const wanted = new Set(hashes.split(",").filter(Boolean));
    const live = transfers.current;
    for (const [hash, transfer] of live) {
      if (!wanted.has(hash)) {
        transfer.abort();
        live.delete(hash);
      }
    }
    if (
      wanted.size === 0 ||
      draftId === null ||
      owner === null ||
      intro?.accountId !== owner ||
      intro.hostId !== target.resolvedHostId
    )
      return;
    // Switching tabs only delays new work. A Send may already be waiting on a transfer.
    if (!active) return;
    const placement = resolveLandingPlacement(target);
    if (
      placement.kind !== "ready" ||
      !createAttachmentsByHashSupported(placement.hostId, "epic.create")
    )
      return;
    const press = takePress();
    const stage = async (
      hash: string,
      controller: AbortController,
    ): Promise<void> => {
      const writeSignal = draftMirrorAttemptSignal(controller.signal);
      if ((await admit(draftId, null)) !== null || writeSignal.aborted) return;
      // The shared blob transport owns byte reads, joining and the upload
      // deadline. Keep just the digest in Query and release it on settlement.
      const upload = queryClient.getMutationCache().build(queryClient, {
        mutationKey: hostQueryKeys.methodScope(
          placement.hostId,
          "drafts.putBlob",
        ),
        gcTime: 0,
        retry: false,
        networkMode: "always",
        mutationFn: (digest: string) =>
          withHostMutationErrorBoundary("drafts.putBlob", async () => {
            if (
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
              hashes: [digest],
              writeSignal,
              onProgress: null,
            });
          }),
      });
      await upload.execute(hash);
    };
    // A speculative miss is retried by the submit's normal hash/inline path.
    for (const hash of wanted) {
      if (live.has(hash)) continue;
      const controller = new AbortController();
      live.set(hash, controller);
      void stage(hash, controller).catch(() => undefined);
    }
  }, [
    active,
    draftId,
    owner,
    hashes,
    intro,
    target,
    admit,
    takePress,
    queryClient,
  ]);
}
