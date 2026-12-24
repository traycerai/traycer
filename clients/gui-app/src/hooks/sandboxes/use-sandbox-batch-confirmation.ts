import { useLayoutEffect, useRef, useState } from "react";
import {
  mayChangeConfiguration,
  useConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import {
  useSandboxDestroyBatch,
  type SandboxBatchResult,
  type SandboxBatchTarget,
} from "@/hooks/sandboxes/use-sandbox-destroy-batch-mutation";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { signedInUserId } from "@/lib/sandboxes/sandbox-account-fence";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * Whether the person's role lets them destroy the sandboxes of the
 * configuration on the page. A Destroy goes out on their own sign-in, so the
 * computer the window is on has no say.
 */
export function useRoleMayDestroySandboxes(): boolean {
  const source = useConfigurationSource();
  return source.kind === "host" || mayChangeConfiguration(source.effectiveRole);
}

/**
 * What every batch Destroy confirmation does behind its own words: it sends
 * the batch once a press, keeps each target's outcome, sends only the failed
 * ones again, and answers only to the account and the edit right it opened
 * under. A press sends `targets` as they are drawn then.
 */
export function useSandboxBatchConfirmation(
  targets: readonly SandboxBatchTarget[],
  canEdit: boolean,
  onOpenChange: (open: boolean) => void,
): {
  /** By sandbox id, of the targets that have one. `null` until a batch ends. */
  readonly results: ReadonlyMap<string, SandboxBatchResult> | null;
  /** What a press sends: every target, then the ones that failed. */
  readonly pending: readonly SandboxBatchTarget[];
  /** Nothing to send, or not this viewer's to send. */
  readonly refused: boolean;
  readonly sending: boolean;
  readonly send: () => void;
} {
  const [results, setResults] = useState<ReadonlyMap<
    string,
    SandboxBatchResult
  > | null>(null);
  const batch = useSandboxDestroyBatch();
  const write = useWriteSlot<"destroy-batch">();
  const life = useRef(0);
  useLayoutEffect(() => {
    return () => {
      life.current += 1;
    };
  }, []);
  const [startedBy] = useState(signedInUserId);
  const viewerUserId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  useLayoutEffect(() => {
    if (!canEdit && write.holder === null && results === null) {
      onOpenChange(false);
    }
  }, [canEdit, onOpenChange, results, write.holder]);
  const pending = targets.filter(
    (target) =>
      results === null ||
      results.get(target.sandboxId)?.outcome.kind === "failed",
  );
  const refused =
    !canEdit || viewerUserId !== startedBy || pending.length === 0;
  return {
    results,
    pending,
    refused,
    sending: write.holder !== null,
    send: () => {
      if (refused) return;
      const release = write.take("destroy-batch");
      if (release === null) return;
      const sentIn = life.current;
      void batch
        .mutateAsync({ targets: pending, startedBy })
        .then((next) => {
          if (life.current !== sentIn) return;
          setResults(
            (previous) =>
              new Map([
                ...(previous ?? []),
                ...next.map((result) => [result.sandboxId, result] as const),
              ]),
          );
        })
        .catch(() => undefined)
        .finally(release);
    },
  };
}
