import { useMemo } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import {
  DiffContentFrame,
  DiffContentPrimitive,
} from "@/components/diff/diff-content-primitive";
import { useSnapshotDiffQuery } from "@/hooks/snapshots/use-snapshot-diff-query";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import {
  FILE_EDIT_REASON_COPY,
  documentFileDiffCopy,
} from "@/lib/chat/file-edit-reason-copy";
import { documentAssetKindOf } from "@/lib/assets/image-extension-allowlist";
import { buildSnapshotUnifiedPatch } from "@/lib/diff/snapshot-diff-patch";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useChatComputerOutOfReach } from "@/hooks/chats/use-chat-computer-out-of-reach";
import { SnapshotOnComputerLine } from "./snapshot-on-computer-line";

/**
 * Inline merged diff rendered straight from a pair of snapshot hashes, reusing
 * the same `@pierre/diffs` pipeline as the file-change rows. Unlike
 * `FileChangeInlineDiff` (which keys off a `file_change` segment's
 * `sourceBlockIds`), this takes the before/after hashes directly - the shape
 * artifacts carry (they have no `file_change` block). Mounts only when expanded,
 * so the (common) collapsed case fetches nothing. `create` shows the file as all
 * additions (`beforeHash` null), `delete` as all deletions (`afterHash` null).
 *
 * Pure diff content with no internal scroll/cap: it grows to its full height and
 * scrolls with the chat, while the card / row's sticky header keeps the title +
 * "open full diff" control pinned. The full-diff affordance lives in that header
 * (`OpenFullDiffControl`), not here.
 */
export function SnapshotHashInlineDiff(props: SnapshotHashInlineDiffProps) {
  if (useChatComputerOutOfReach()) return <SnapshotOnComputerLine />;
  return <SnapshotHashInlineDiffContent {...props} />;
}

interface SnapshotHashInlineDiffProps {
  readonly filePath: string;
  readonly beforeHash: string | null;
  readonly afterHash: string | null;
  readonly cacheScope: string;
}

function SnapshotHashInlineDiffContent(props: SnapshotHashInlineDiffProps) {
  // A document row always renders the copy line below - keep the blob
  // download from ever starting, not just its result from rendering.
  const documentKind = documentAssetKindOf(props.filePath);
  const query = useSnapshotDiffQuery({
    // Mounted only from artifact rows/cards inside a chat TILE, and the blobs
    // these hashes address are that tab host's (D15).
    client: useTabHostClient(),
    beforeHash: props.beforeHash,
    afterHash: props.afterHash,
    enabled: documentKind === null,
  });

  const diffPreferences = useSettingsStore(
    (state) => state.diffViewerPreferences,
  );
  const patch = useMemo(() => {
    if (query.data === undefined || query.data.reason !== "snapshot") {
      return null;
    }
    return buildSnapshotUnifiedPatch({
      filePath: props.filePath,
      beforeContent: query.data.beforeContent,
      afterContent: query.data.afterContent,
      ignoreWhitespace: false,
    });
  }, [query.data, props.filePath]);

  if (documentKind !== null) {
    return (
      <div className="text-ui-sm text-muted-foreground">
        {documentFileDiffCopy(documentKind)}
      </div>
    );
  }

  if (query.isLoading) {
    return (
      <div className="flex items-center gap-2 text-ui-sm text-muted-foreground">
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
        Loading diff…
      </div>
    );
  }
  if (patch === null) {
    return (
      <div className="text-ui-sm text-muted-foreground">
        {query.data === undefined
          ? "Couldn’t load the diff."
          : FILE_EDIT_REASON_COPY[query.data.reason]}
      </div>
    );
  }
  return (
    <div className="min-w-0">
      <DiffContentFrame
        sizing="content"
        banner={null}
        scrollContainerRef={null}
        onScroll={null}
        fileIdentity={null}
      >
        <DiffContentPrimitive
          patch={patch}
          cacheScope={props.cacheScope}
          mode="unified"
          wordWrap={false}
          backgrounds={diffPreferences.backgrounds}
          lineNumbers={diffPreferences.lineNumbers}
          indicatorStyle={diffPreferences.indicatorStyle}
          fileHeaders={false}
          isEmptyFile={false}
        />
      </DiffContentFrame>
    </div>
  );
}
