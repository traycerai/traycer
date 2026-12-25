import type { SFSymbol } from "expo-symbols";
import { useMemo, useSyncExternalStore } from "react";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import { STATUS_LABELS } from "@/components/epic-canvas/sidebar/epic-sidebar-tree-shared";
import { EPIC_NODE_LABELS } from "@/lib/artifacts/node-display";
import { taskArtifacts } from "../../../resources/artifacts/live";
import type { Artifact } from "../../../resources/records";
import { useTranscript } from "../context";

export const artifactSymbols: Record<EpicArtifactKind, SFSymbol> = {
  spec: "doc.text",
  ticket: "checkmark.square",
  story: "book",
  review: "checklist",
  html: "globe",
  canvas: "rectangle.3.group",
  file: "doc",
};

/** An artifact as the task has it now, else as the chat recorded it. */
export interface ShownArtifact {
  readonly kind: EpicArtifactKind;
  readonly title: string;
  readonly deleted: boolean;
  readonly opens: boolean;
  /** A ticket's status in words. */
  readonly status: string | null;
}

/** `gone` once the task's whole list is in and does not hold it. */
type Live = Artifact | "gone" | null;

function useLiveArtifact(artifactId: string): Live {
  const { computer, taskId } = useTranscript();
  const { remote } = computer;
  const source = useMemo(() => {
    if (remote === null)
      return { subscribe: () => () => undefined, get: (): Live => null };
    const store = taskArtifacts(remote, taskId);
    return {
      subscribe: store.subscribe,
      get: (): Live => {
        const { records } = store.get();
        if (records === null) return null;
        const found = records.artifacts.find((item) => item.id === artifactId);
        return found ?? (records.synced ? "gone" : null);
      },
    };
  }, [artifactId, remote, taskId]);
  return useSyncExternalStore(source.subscribe, source.get);
}

export function useShownArtifact({
  artifactId,
  artifactKind,
  title,
  deleted,
}: {
  artifactId: string;
  artifactKind: EpicArtifactKind;
  title: string | null;
  /** The chat recorded its deletion. */
  deleted: boolean;
}): ShownArtifact {
  const live = useLiveArtifact(artifactId);
  const found = live === "gone" ? null : live;
  const kind = found?.kind ?? artifactKind;
  const missing = deleted || live === "gone";
  return {
    kind,
    title: found?.title || title || EPIC_NODE_LABELS[kind],
    deleted: missing,
    opens: found !== null && !missing,
    status:
      found?.kind === "ticket" ? (STATUS_LABELS[found.status] ?? null) : null,
  };
}
