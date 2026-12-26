import {
  use,
  useCallback,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { FileText, LayoutGrid } from "lucide-react";
import { useFileLinkDragSource } from "@/components/chat/use-file-link-drag-source";
import { artifactEpicIdFromLinkPath } from "../links/artifact-link-path";
import {
  MarkdownLinkContext,
  type MarkdownFileLink,
} from "../links/markdown-link-context";
import type { TrailingArtifactPathKind } from "../plugins/rehype-traycer-artifact-references";
import {
  UnfinishedArtifactTailContext,
  matchesUnfinishedArtifactTail,
} from "../unfinished-artifact-tail";
import { artifactReferenceLabel } from "./artifact-reference-label";
import { TraycerReferenceChip } from "./traycer-reference-chip";
import { extractText } from "./extract-react-node-text";
import { spriteSheetDraftOf } from "@/lib/task-bots/sprite-sheet-draft";
import { SpriteSheetDraftReference } from "./sprite-sheet-draft-reference";

type SettledBlockStore = {
  element: HTMLElement | null;
  settled: boolean;
  readonly listeners: Set<() => void>;
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => boolean;
};

function createSettledBlockStore(): SettledBlockStore {
  const store: SettledBlockStore = {
    element: null,
    settled: false,
    listeners: new Set<() => void>(),
    subscribe(listener) {
      store.listeners.add(listener);
      return () => {
        store.listeners.delete(listener);
      };
    },
    getSnapshot: () => store.settled,
  };
  return store;
}

function syncSettledBlockStore(store: SettledBlockStore): void {
  if (store.element === null) return;
  const next = store.element.closest("[data-md-streaming]") === null;
  if (next !== store.settled) {
    store.settled = next;
    for (const listener of store.listeners) listener();
  }
}

function observeSettledBlockElement(
  store: SettledBlockStore,
  element: HTMLElement | null,
): void {
  store.element = element;
  syncSettledBlockStore(store);
}

export function ArtifactPathReference(props: Record<string, unknown>) {
  const trailing = props["data-trailing-path"];
  if (trailing === "bare" || trailing === "code") {
    return (
      <TrailingArtifactPathReference props={props} trailingKind={trailing} />
    );
  }
  return <ResolvedArtifactPathReference {...props} />;
}

function TrailingArtifactPathReference({
  props,
  trailingKind,
}: {
  readonly props: Record<string, unknown>;
  readonly trailingKind: TrailingArtifactPathKind;
}) {
  const [store] = useState(createSettledBlockStore);
  const inSettledBlock = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
  if (inSettledBlock) {
    return <ResolvedArtifactPathReference {...props} />;
  }
  return (
    <StreamingTrailingArtifactPathReference
      props={props}
      store={store}
      trailingKind={trailingKind}
    />
  );
}

function StreamingTrailingArtifactPathReference({
  props,
  store,
  trailingKind,
}: {
  readonly props: Record<string, unknown>;
  readonly store: SettledBlockStore;
  readonly trailingKind: TrailingArtifactPathKind;
}) {
  const unfinishedTail = use(UnfinishedArtifactTailContext);
  const measureElement = useCallback(
    (element: HTMLElement | null) => {
      observeSettledBlockElement(store, element);
    },
    [store],
  );
  useLayoutEffect(() => {
    syncSettledBlockStore(store);
  }, [store, unfinishedTail]);
  const blockSignature =
    typeof props["data-trailing-block"] === "string"
      ? props["data-trailing-block"]
      : "";
  const matchesTail = matchesUnfinishedArtifactTail(
    unfinishedTail,
    trailingKind,
    blockSignature,
  );

  const children = props.children as ReactNode;
  if (matchesTail) {
    return trailingKind === "code" ? (
      <code ref={measureElement}>{children}</code>
    ) : (
      <span ref={measureElement}>{children}</span>
    );
  }
  return <ResolvedArtifactPathReference {...props} />;
}

function ResolvedArtifactPathReference(props: Record<string, unknown>) {
  const policy = use(MarkdownLinkContext);
  const path = props["data-artifact-path"];
  const children = props.children as ReactNode;
  const link: MarkdownFileLink | null =
    typeof path === "string"
      ? {
          path,
          line:
            typeof props["data-line"] === "number" ? props["data-line"] : null,
          col: typeof props["data-col"] === "number" ? props["data-col"] : null,
          isDirectory: /[/\\]$/u.test(path),
          mustExist: false,
        }
      : null;
  const { isDraggable, setNodeRef, listeners, isDragging, onPointerEnter } =
    useFileLinkDragSource(link);
  if (typeof path !== "string" || link === null || policy === null) {
    return <>{children}</>;
  }
  const label = artifactReferenceLabel(path, extractText(children));
  const taskFiles = policy.taskArtifactFiles ?? null;
  const draft = spriteSheetDraftOf(path);
  const chip = (icon: ReactNode, chipLabel: string): ReactNode => (
    <TraycerReferenceChip
      icon={icon}
      title={path}
      refKind="artifact"
      sameEpicNodeRef={null}
      epicId={undefined}
      drag={isDraggable ? { ref: setNodeRef, listeners, isDragging } : null}
      onPointerEnter={onPointerEnter}
      onOpen={(event) => {
        event.preventDefault();
        event.stopPropagation();
        const opened = policy.openFileLink(link);
        if (!opened) toast("Couldn’t open link");
      }}
    >
      {chipLabel}
    </TraycerReferenceChip>
  );
  // A sheet drafted in the surface's own task: its files are the ones read.
  if (
    draft !== null &&
    taskFiles !== null &&
    artifactEpicIdFromLinkPath(path) === taskFiles.taskId
  ) {
    return (
      <SpriteSheetDraftReference
        taskId={taskFiles.taskId}
        draft={draft}
        file={() => taskFiles.find(path)}
      >
        {chip(
          <LayoutGrid className="size-3.5" />,
          // A link written as its own path reads as the sheet's title.
          label === artifactReferenceLabel(path, path) ? draft.title : label,
        )}
      </SpriteSheetDraftReference>
    );
  }
  return chip(<FileText className="size-3.5" />, label);
}
