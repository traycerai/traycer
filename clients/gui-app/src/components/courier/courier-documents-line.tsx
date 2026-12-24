import { Fragment, useId, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import {
  FileArtifactIcon,
  StaticEpicNodeIcon,
} from "@/components/epic-canvas/epic-node-tab-icon";
import {
  courierDocumentDisplayInput,
  type CourierDocumentChange,
  type CourierDocumentDisplayInput,
  type CourierDocuments,
} from "@/components/courier/courier-documents";
import { CourierDocumentOpenButton } from "@/components/courier/courier-document-open-button";
import { CourierDocumentsList } from "@/components/courier/courier-documents-list";
import { courierLineFindUnitId } from "@/components/courier/courier-find-units";
import { useCourierDisclosure } from "@/components/courier/use-courier-disclosure";
import { courierDocumentsRows } from "@/components/courier/courier-documents-rows";
import {
  sessionlessArtifactRowDisplay,
  type ArtifactRowDisplay,
} from "@/components/chat/segments/use-artifact-row-display";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useCardFind } from "@/stores/chats/chat-find-force-store-context";
import { useCourierDocumentDisplay } from "@/components/courier/use-courier-document-display";
import { EpicSessionGate } from "@/providers/epic-session-gate";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

/**
 * Where a bot created, edited or deleted documents of the task, in its
 * conversation: one quiet activity row on the bot's side, as the "Messaged"
 * row is, in place of a card per change. A row per kind of change: "Created" names each new
 * document by its mark and title, which opens it; "Updated" and "Deleted"
 * name a single document and count several. A deleted document does not open.
 * Each row never wraps: titles shorten instead. The line is itself a button,
 * behind its names, that opens the list of its documents under it and closes
 * it again; its caret says so, on hover and focus as every activity row's
 * does, and always on touch or while the list is open.
 */
export function CourierDocumentsLine(props: {
  /** The line's segment id, which stays as later changes join the line. */
  readonly lineId: string;
  readonly documents: CourierDocuments;
}): ReactNode {
  const [chosenOpen, setOpen] = useCourierDisclosure(
    `courier-documents:${props.lineId}`,
  );
  const find = useCardFind(props.lineId);
  const open = chosenOpen || find?.forcedOpen === true;
  const listId = useId();
  const rows = courierDocumentsRows(props.documents.documents);
  if (rows.length === 0) return null;
  const stacked = rows.length > 1;
  const { documents } = props.documents;
  return (
    <div
      data-courier-documents-line=""
      // On touch each name gets a finger-sized hit area, the line's height
      // unchanged.
      data-mobile-shell-touch-scope=""
      // On touch the names' taller hit areas reach past the line into the
      // bubble drawn after it, so the line stands above that bubble there.
      className="flex w-full flex-col items-start py-0.5 pointer-coarse:relative pointer-coarse:z-10"
    >
      <div className="group/documents relative flex max-w-full min-w-0">
        {/* The whole line opens the list; the names, drawn above it, open
            their own documents. */}
        <Button
          type="button"
          variant="muted"
          size="activity-row"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-label={
            documents.length === 1
              ? "Show this document"
              : `Show these ${String(documents.length)} documents`
          }
          onClick={() => {
            find?.release();
            setOpen(!open);
          }}
          className="absolute inset-0"
        />
        <div
          data-chat-find-unit={courierLineFindUnitId(props.lineId)}
          className={cn(
            "pointer-events-none flex max-w-full min-w-0 flex-col items-start gap-1 px-1 py-1 text-left text-ui-sm text-muted-foreground",
            // Stacked on touch, each row is a finger's height, which its
            // names' hit areas fill, so no row's names reach into another's.
            stacked && "pointer-coarse:gap-0",
          )}
        >
          {rows.map((row, index) => (
            <p
              key={row.verb}
              className={cn(
                "m-0 flex max-w-full min-w-0 items-center gap-x-1 whitespace-nowrap",
                stacked && "pointer-coarse:min-h-11",
              )}
            >
              <span data-find-skip="" className="shrink-0">
                {row.verb}
              </span>
              {"count" in row ? (
                <span
                  data-find-skip=""
                  className="shrink-0 text-foreground/75 underline decoration-foreground/30 underline-offset-2"
                >
                  {row.count} {row.noun}
                </span>
              ) : (
                <DocumentNames
                  named={row.named}
                  others={row.others}
                  stacked={stacked}
                />
              )}
              {index === rows.length - 1 ? (
                <ChevronRight
                  className={cn(
                    "size-3.5 shrink-0 -translate-x-1 opacity-0 transition-[opacity,transform] group-hover/documents:translate-x-0 group-hover/documents:opacity-100 group-has-focus-visible/documents:translate-x-0 group-has-focus-visible/documents:opacity-100 pointer-coarse:translate-x-0 pointer-coarse:opacity-100",
                    open && "translate-x-0 rotate-90 opacity-100",
                  )}
                  aria-hidden
                />
              ) : null}
            </p>
          ))}
        </div>
      </div>
      {open ? (
        <CourierDocumentsList
          id={listId}
          lineId={props.lineId}
          documents={documents}
        />
      ) : null}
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
              <span data-find-skip="" className="shrink-0">
                and
              </span>
            ) : null}
            <span className="inline-flex min-w-0 items-center">
              <DocumentName document={document} stacked={stacked} />
              {comma ? (
                <span data-find-skip="" className="shrink-0">
                  ,
                </span>
              ) : null}
            </span>
          </Fragment>
        );
      })}
      {others === 0 ? null : (
        <span data-find-skip="" className="shrink-0">
          and {others} others
        </span>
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
  const input = courierDocumentDisplayInput(props.document);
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

interface LiveDocumentNameProps {
  readonly input: CourierDocumentDisplayInput;
  readonly stacked: boolean;
}

function LiveDocumentName(props: LiveDocumentNameProps): ReactNode {
  return (
    <DocumentNameView
      display={useCourierDocumentDisplay(props.input)}
      stacked={props.stacked}
    />
  );
}

function DocumentNameView(props: {
  readonly display: ArtifactRowDisplay;
  readonly stacked: boolean;
}): ReactNode {
  const { display, stacked } = props;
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
    <CourierDocumentOpenButton
      display={display}
      // Stacked on touch, a name's hit area fills its own 44px row: its 20px
      // line and 12px above and below, so no name reaches into the next row.
      ownHitArea={stacked}
      className={cn(
        "pointer-events-auto relative max-w-80 min-w-0 shrink",
        stacked &&
          "pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-3 pointer-coarse:after:content-['']",
      )}
    >
      {mark}
      {title}
    </CourierDocumentOpenButton>
  );
}
