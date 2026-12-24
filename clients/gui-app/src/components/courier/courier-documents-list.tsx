import type { ReactNode } from "react";
import { artifactDiffRenderable } from "@traycer/protocol/host/agent/gui/artifact-diff-renderable";
import { CourierDocumentOpenButton } from "@/components/courier/courier-document-open-button";
import {
  courierDocumentDisplayInput,
  type CourierDocumentChange,
  type CourierDocumentDisplayInput,
} from "@/components/courier/courier-documents";
import {
  courierDocumentsListOrder,
  courierDocumentTag,
  documentsNamedInLine,
} from "@/components/courier/courier-documents-rows";
import { courierDocumentsListFindUnitId } from "@/components/courier/courier-find-units";
import {
  FileArtifactIcon,
  StaticEpicNodeIcon,
} from "@/components/epic-canvas/epic-node-tab-icon";
import { ArtifactDiffToggle } from "@/components/chat/segments/artifact-card-segment";
import { OpenFullDiffControl } from "@/components/chat/segments/open-full-diff-control";
import { SnapshotHashInlineDiff } from "@/components/chat/segments/snapshot-hash-inline-diff";
import {
  sessionlessArtifactRowDisplay,
  type ArtifactRowDisplay,
} from "@/components/chat/segments/use-artifact-row-display";
import { useCourierDocumentDisplay } from "@/components/courier/use-courier-document-display";
import { cn } from "@/lib/utils";
import { EpicSessionGate } from "@/providers/epic-session-gate";
import { useCourierDisclosure } from "@/components/courier/use-courier-disclosure";

/**
 * The list a documents line opens, under it: each document once, with its
 * mark and title, which opens it, what the runs did to it, and the toggle that
 * shows everything they changed in it, as its card did.
 */
export function CourierDocumentsList(props: {
  readonly id: string;
  readonly lineId: string;
  readonly documents: ReadonlyArray<CourierDocumentChange>;
}): ReactNode {
  const namedInLine = documentsNamedInLine(props.documents);
  return (
    <ul
      id={props.id}
      data-chat-find-unit={courierDocumentsListFindUnitId(props.lineId)}
      aria-label="Documents"
      className="m-0 mt-1.5 flex w-full max-w-108 list-none flex-col rounded-2xl border border-input bg-card p-1 text-left"
    >
      {courierDocumentsListOrder(props.documents).map((document) => (
        <DocumentListRow
          key={document.artifactId}
          lineId={props.lineId}
          document={document}
          namedInLine={namedInLine.includes(document)}
        />
      ))}
    </ul>
  );
}

interface DocumentListRowProps {
  readonly lineId: string;
  readonly document: CourierDocumentChange;
  /** The line above names it too, where find counts it. */
  readonly namedInLine: boolean;
}

function DocumentListRow(props: DocumentListRowProps): ReactNode {
  const { document } = props;
  const input = courierDocumentDisplayInput(document);
  return (
    <EpicSessionGate
      fallback={
        <DocumentListRowView
          {...props}
          display={sessionlessArtifactRowDisplay(input)}
          diffShown={false}
        />
      }
    >
      <LiveDocumentListRow {...props} input={input} />
    </EpicSessionGate>
  );
}

function LiveDocumentListRow({
  input,
  ...row
}: DocumentListRowProps & {
  readonly input: CourierDocumentDisplayInput;
}): ReactNode {
  return (
    <DocumentListRowView
      {...row}
      display={useCourierDocumentDisplay(input)}
      diffShown
    />
  );
}

function DocumentListRowView(
  props: DocumentListRowProps & {
    readonly display: ArtifactRowDisplay;
    /** Whether the row can show its changes: only inside the task. */
    readonly diffShown: boolean;
  },
): ReactNode {
  const { document, display } = props;
  const [diffChosen, setDiffOpen] = useCourierDisclosure(
    `courier-documents:${props.lineId}:${document.artifactId}`,
  );
  // A diff shows only while every change of the run was captured whole; a
  // row whose diff lapses closes it, viewers and all.
  const diff =
    props.diffShown &&
    document.diff !== null &&
    artifactDiffRenderable({
      operation: DIFF_OPERATIONS[document.change],
      beforeHash: document.diff.beforeHash,
      afterHash: document.diff.afterHash,
    })
      ? document.diff
      : null;
  const diffOpen = diffChosen && diff !== null;
  const mark =
    display.displayKind === "file" ? (
      <FileArtifactIcon
        viewer={display.fileViewer}
        className="size-3.5 shrink-0"
      />
    ) : (
      <StaticEpicNodeIcon
        type={display.displayKind}
        className="size-3.5 shrink-0"
      />
    );
  const title = (
    <span
      data-find-skip={props.namedInLine ? "" : undefined}
      className={cn(
        "min-w-0 truncate text-foreground/90",
        display.isDeleted && "text-muted-foreground line-through",
      )}
    >
      {display.title}
    </span>
  );
  return (
    <li className="flex flex-col">
      <div className="flex min-h-8 items-center gap-2 rounded-md py-0.5 pr-1 pl-2 text-ui-sm hover:bg-foreground/5 pointer-coarse:min-h-11">
        {display.canOpen ? (
          <CourierDocumentOpenButton
            display={display}
            ownHitArea={false}
            className="min-w-0 flex-1 justify-start font-normal"
          >
            {mark}
            {title}
          </CourierDocumentOpenButton>
        ) : (
          <span className="flex min-w-0 flex-1 items-center gap-2">
            {mark}
            {title}
          </span>
        )}
        <span
          data-find-skip=""
          className={cn(
            "shrink-0 text-ui-xs whitespace-nowrap text-muted-foreground",
            document.change === "created" &&
              "font-semibold text-success-foreground",
          )}
        >
          {courierDocumentTag(document)}
        </span>
        {diff === null ? null : (
          // On touch the toggle stands in a finger-sized box, which its hit
          // area fills. The touch scope's own vertical-only slop is unlayered
          // CSS, so the box overrides it with important utilities.
          <span className="flex shrink-0 items-center justify-center pointer-coarse:size-11 pointer-coarse:[&_button]:relative pointer-coarse:[&_button]:after:absolute pointer-coarse:[&_button]:after:-inset-3! pointer-coarse:[&_button]:after:h-auto! pointer-coarse:[&_button]:after:transform-none! pointer-coarse:[&_button]:after:content-['']">
            <ArtifactDiffToggle
              open={diffOpen}
              onToggle={() => {
                setDiffOpen(!diffOpen);
              }}
              subject={display.title}
            />
          </span>
        )}
        {diffOpen ? (
          // In the row, beside its toggle, rather than floating over a diff
          // that may be shorter than it. On touch it stands in a finger-sized
          // box, which its hit area fills.
          <span className="flex shrink-0 items-center justify-center pointer-coarse:size-11 [&_[role=button]]:relative! [&_[role=button]]:top-auto! [&_[role=button]]:right-auto! [&_[role=button]]:mt-0! pointer-coarse:[&_[role=button]]:after:absolute pointer-coarse:[&_[role=button]]:after:-inset-2 pointer-coarse:[&_[role=button]]:after:content-['']">
            <OpenFullDiffControl
              filePath="index.md"
              beforeHash={diff.beforeHash}
              afterHash={diff.afterHash}
              title={display.title}
              subject={display.title}
            />
          </span>
        ) : null}
      </div>
      {diffOpen ? (
        <div data-find-skip="" className="px-2 py-2">
          <SnapshotHashInlineDiff
            filePath="index.md"
            beforeHash={diff.beforeHash}
            afterHash={diff.afterHash}
            cacheScope={`courier-documents:${document.artifactId}`}
          />
        </div>
      ) : null}
    </li>
  );
}

const DIFF_OPERATIONS = {
  created: "create",
  edited: "update",
  deleted: "delete",
} as const;
