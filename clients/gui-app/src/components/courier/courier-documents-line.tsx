import { Fragment, type ReactNode } from "react";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import {
  FileArtifactIcon,
  StaticEpicNodeIcon,
} from "@/components/epic-canvas/epic-node-tab-icon";
import type {
  CourierDocumentChange,
  CourierDocuments,
} from "@/components/courier/courier-documents";
import { courierDocumentsRows } from "@/components/courier/courier-documents-rows";
import { useClickNotDrag } from "@/components/chat/use-click-not-drag";
import {
  sessionlessArtifactRowDisplay,
  useArtifactRowDisplay,
  type ArtifactRowDisplay,
} from "@/components/chat/segments/use-artifact-row-display";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { EpicSessionGate } from "@/providers/epic-session-gate";
import { useEpicDeletedArtifact } from "@/lib/epic-selectors";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

/**
 * Where a bot created, edited or deleted documents of the task, in its
 * conversation: one quiet centred line, as the "Messaged" line is, in place
 * of a card per change. A row per kind of change: "Created" names each new
 * document by its mark and title, which opens it; "Updated" and "Deleted"
 * name a single document and count several. A deleted document does not open.
 * Each row never wraps: titles shorten instead.
 */
export function CourierDocumentsLine(props: {
  readonly documents: CourierDocuments;
}): ReactNode {
  const rows = courierDocumentsRows(props.documents.documents);
  if (rows.length === 0) return null;
  const stacked = rows.length > 1;
  return (
    <div
      data-courier-documents-line=""
      // On touch each name gets a finger-sized hit area, the line's height
      // unchanged.
      data-mobile-shell-touch-scope=""
      // On touch the names' taller hit areas reach past the line into the
      // bubble drawn after it, so the line stands above that bubble there.
      className="flex w-full justify-center px-4 py-1.5 pointer-coarse:relative pointer-coarse:z-10"
    >
      <div
        className={cn(
          "flex max-w-full min-w-0 flex-col items-center gap-1 text-center text-ui-xs text-muted-foreground",
          // Stacked on touch, each row is a finger's height, which its names'
          // hit areas fill, so no row's names reach into another's.
          stacked && "pointer-coarse:gap-0",
        )}
      >
        {rows.map((row) => (
          <p
            key={row.verb}
            className={cn(
              "m-0 flex max-w-full min-w-0 items-center justify-center gap-x-1 whitespace-nowrap",
              stacked && "pointer-coarse:min-h-11",
            )}
          >
            <span className="shrink-0">{row.verb}</span>
            {"count" in row ? (
              <span className="shrink-0">
                {row.count} {row.noun}
              </span>
            ) : (
              <DocumentNames
                named={row.named}
                others={row.others}
                stacked={stacked}
              />
            )}
          </p>
        ))}
      </div>
    </div>
  );
}

function DocumentNames(props: {
  readonly named: ReadonlyArray<CourierDocumentChange>;
  readonly others: number;
  readonly stacked: boolean;
}): ReactNode {
  const { named, others, stacked } = props;
  return (
    <>
      {named.map((document, index) => {
        const last = index === named.length - 1;
        // A comma after every name but the last two, and "and" before the
        // last; past three, a comma after each name before the count.
        const comma = others === 0 ? index < named.length - 2 : !last;
        return (
          <Fragment key={document.artifactId}>
            {index > 0 && last && others === 0 ? (
              <span className="shrink-0">and</span>
            ) : null}
            <span className="inline-flex min-w-0 items-center">
              <DocumentName document={document} stacked={stacked} />
              {comma ? <span className="shrink-0">,</span> : null}
            </span>
          </Fragment>
        );
      })}
      {others === 0 ? null : (
        <span className="shrink-0">and {others} others</span>
      )}
    </>
  );
}

/**
 * A document's mark and title, its live one inside the task: one that is
 * still there opens it, as its card did.
 */
function DocumentName(props: {
  readonly document: CourierDocumentChange;
  readonly stacked: boolean;
}): ReactNode {
  const { document } = props;
  const input: DocumentNameInput = {
    artifactId: document.artifactId,
    artifactKind: document.artifactKind,
    fallbackTitle: document.title,
    operation: document.change === "deleted" ? "delete" : "edit",
  };
  return (
    <EpicSessionGate
      fallback={
        <DocumentNameView
          display={sessionlessArtifactRowDisplay(input)}
          stacked={props.stacked}
        />
      }
    >
      <LiveDocumentName input={input} stacked={props.stacked} />
    </EpicSessionGate>
  );
}

/** What resolves a document's live title and its opener. */
interface DocumentNameInput {
  readonly artifactId: string;
  readonly artifactKind: EpicArtifactKind;
  readonly fallbackTitle: string | null;
  readonly operation: "edit" | "delete";
}

function LiveDocumentName(props: {
  readonly input: DocumentNameInput;
  readonly stacked: boolean;
}): ReactNode {
  const display = useArtifactRowDisplay(props.input);
  // A document deleted since keeps the title it was deleted with and does
  // not open, as its card did.
  const tombstone = useEpicDeletedArtifact(props.input.artifactId);
  return (
    <DocumentNameView
      display={
        tombstone === null
          ? display
          : {
              ...display,
              title:
                nonEmpty(tombstone.title) ??
                nonEmpty(props.input.fallbackTitle) ??
                display.title,
              isDeleted: true,
              canOpen: false,
            }
      }
      stacked={props.stacked}
    />
  );
}

function nonEmpty(value: string | null): string | null {
  return value !== null && value.length > 0 ? value : null;
}

function DocumentNameView(props: {
  readonly display: ArtifactRowDisplay;
  readonly stacked: boolean;
}): ReactNode {
  const { display, stacked } = props;
  const press = useClickNotDrag(() => {
    display.openArtifact();
  });
  const mark =
    display.displayKind === "file" ? (
      <FileArtifactIcon viewer={display.fileViewer} className="size-3.5" />
    ) : (
      <StaticEpicNodeIcon type={display.displayKind} className="size-3.5" />
    );
  const title = (
    <span className="min-w-0 truncate font-normal text-foreground/75">
      {display.title}
    </span>
  );
  if (!display.canOpen) {
    return (
      <span className="inline-flex max-w-80 min-w-0 shrink items-center gap-1">
        {mark}
        {title}
      </span>
    );
  }
  return (
    <Button
      type="button"
      variant="plain-link"
      size="inline-xs"
      {...press}
      aria-label={`Open ${display.title}`}
      // Stacked on touch, a name's hit area fills its own 44px row.
      data-own-hit-area={stacked ? "" : undefined}
      className={cn(
        "relative max-w-80 min-w-0 shrink",
        stacked &&
          "pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-3.5 pointer-coarse:after:content-['']",
      )}
    >
      {mark}
      {title}
    </Button>
  );
}
