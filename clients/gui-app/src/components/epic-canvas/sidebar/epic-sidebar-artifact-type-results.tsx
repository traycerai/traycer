import { FileText, LocateFixed, SearchX } from "lucide-react";
import { useSyncExternalStore, type ReactNode, type Ref } from "react";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { EpicArtifactIcon } from "@/components/epic-canvas/epic-node-tab-icon";
import { SidebarPanelEmptyState } from "@/components/epic-canvas/sidebar/sidebar-panel-empty-state";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type { TileOpenGesture } from "@/lib/canvas/tile-open/intent";
import { displayTitle } from "@/lib/display-title";
import { cn } from "@/lib/utils";
import {
  FINGER_ARTIFACT_RESULT_CLASS,
  useArtifactTreeSurface,
} from "./artifact-tree-surface";
import type {
  ArtifactTypeHit,
  ArtifactTypeResults,
} from "./use-artifact-type-results";

export function ArtifactSearchStatus({
  scopeNotice,
  message,
}: {
  readonly scopeNotice: string | null;
  readonly message: string;
}) {
  return (
    <p
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className={
        scopeNotice === null
          ? "sr-only"
          : "px-3 py-1 text-ui-xs text-muted-foreground"
      }
    >
      {scopeNotice === null ? (
        message
      ) : (
        <>
          {scopeNotice} <span className="sr-only">{message}</span>
        </>
      )}
    </p>
  );
}

export function ArtifactResultRevealButton({
  title,
  disabled,
  onClick,
}: {
  readonly title: string;
  readonly disabled: boolean;
  readonly onClick: () => void;
}) {
  return (
    <TooltipWrapper
      label="Reveal in tree"
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <Button
        type="button"
        aria-label={`Reveal ${title} in tree`}
        variant="muted"
        size="icon-sm"
        className="shrink-0"
        disabled={disabled}
        onClick={onClick}
      >
        <LocateFixed aria-hidden />
      </Button>
    </TooltipWrapper>
  );
}

interface ArtifactTypeResultsRegionProps {
  readonly epicId: string;
  readonly page: ArtifactTypeResults;
  readonly listboxId: string;
  readonly combobox: boolean;
  readonly activeIndex: number;
  readonly onActivate: (hit: ArtifactTypeHit, gesture: TileOpenGesture) => void;
  readonly onReveal: (artifactId: string) => void;
  readonly onHoverIndex: (index: number) => void;
  readonly staleArtifactId: string | null;
  /** The results are only drawn: the index does not stand, so none is revealed. */
  readonly held: boolean;
}

export function ArtifactTypePage({
  page,
  children,
}: {
  readonly page: ArtifactTypeResults;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <TypePageBody page={page}>{children}</TypePageBody>
      {page.hasPreviousPage || page.hasNextPage ? (
        <div className="flex shrink-0 items-center justify-between gap-2 px-2 py-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={page.previousPage}
            disabled={!page.hasPreviousPage || !page.canTurnPage}
          >
            {page.previousPageLabel}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={page.nextPage}
            disabled={!page.hasNextPage || !page.canTurnPage || page.isFetching}
          >
            Next
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function ArtifactReadError(props: {
  readonly retry: (() => void) | null;
  readonly testId: string;
}) {
  return (
    <SidebarPanelEmptyState
      icon={SearchX}
      title={
        props.retry === null
          ? "Artifacts aren’t available yet."
          : "Couldn’t load artifacts."
      }
      description={null}
      action={
        props.retry === null ? null : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={props.retry}
          >
            Retry
          </Button>
        )
      }
      testId={props.testId}
    />
  );
}

const noPageSubscription = () => () => undefined;

export function PagedArtifactReadError({
  session,
  fallback,
  ref,
}: {
  readonly session: ArtifactIndexSession;
  readonly fallback: ReactNode;
  readonly ref?: Ref<HTMLDivElement>;
}) {
  const { pages } = session;
  const failed = useSyncExternalStore(
    pages?.store.subscribe ?? noPageSubscription,
    () => pages?.store.getState().status === "unavailable",
  );
  return (
    <div ref={ref} className="shrink-0 [overflow-anchor:none]">
      {pages !== undefined && failed ? (
        <div
          role="status"
          data-testid="epic-artifact-page-read-error"
          className="flex items-center justify-between gap-2 px-1 pb-1 text-ui-sm text-muted-foreground"
        >
          <span>Couldn’t load artifacts.</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => pages.refresh()}
          >
            Retry
          </Button>
        </div>
      ) : (
        fallback
      )}
    </div>
  );
}

function TypePageBody({
  page,
  children,
}: {
  readonly page: ArtifactTypeResults;
  readonly children: ReactNode;
}): ReactNode {
  if (page.state === "loading") {
    return (
      <div
        className="flex flex-1 items-center justify-center py-8"
        role="status"
      >
        <span className="sr-only">Loading artifacts…</span>
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
          tone="muted"
        />
      </div>
    );
  }
  if (page.state === "error" || page.state === "unavailable")
    return (
      <ArtifactReadError
        retry={page.state === "error" ? page.retry : null}
        testId="epic-artifact-type-results-error"
      />
    );
  if (page.state !== "ready") return null;
  if (page.results.length === 0) {
    return (
      <SidebarPanelEmptyState
        icon={FileText}
        title="No matching artifacts"
        description={null}
        action={null}
        testId="epic-artifact-type-results-empty"
      />
    );
  }
  return children;
}

export function ArtifactTypeResultsRegion(
  props: ArtifactTypeResultsRegionProps,
) {
  const { page } = props;
  return (
    <ArtifactTypePage page={page}>
      <ul
        id={props.listboxId}
        role={props.combobox ? "listbox" : undefined}
        aria-label="Artifact type results"
        aria-busy={page.isFetching}
        className="no-scrollbar min-h-0 flex-1 space-y-0.5 overflow-auto px-2 pb-2"
        data-testid="epic-artifact-type-results"
      >
        {page.results.map((hit, index) => (
          <TypeResultRow
            key={hit.artifactId}
            epicId={props.epicId}
            optionId={`${props.listboxId}-option-${index}`}
            combobox={props.combobox}
            hit={hit}
            active={index === props.activeIndex}
            stale={props.staleArtifactId === hit.artifactId}
            held={props.held}
            onActivate={props.onActivate}
            onReveal={props.onReveal}
            onActivateIndex={() => props.onHoverIndex(index)}
          />
        ))}
      </ul>
    </ArtifactTypePage>
  );
}

function TypeResultRow(props: {
  readonly epicId: string;
  readonly optionId: string;
  readonly combobox: boolean;
  readonly hit: ArtifactTypeHit;
  readonly active: boolean;
  readonly stale: boolean;
  readonly held: boolean;
  readonly onActivate: ArtifactTypeResultsRegionProps["onActivate"];
  readonly onReveal: ArtifactTypeResultsRegionProps["onReveal"];
  readonly onActivateIndex: () => void;
}) {
  const { hit, active, stale, combobox } = props;
  const fingerSized = useArtifactTreeSurface()?.revealRowControls ?? false;
  const title = displayTitle(hit.title, hit.kind);
  const breadcrumb = hit.breadcrumb.join(" › ");
  return (
    <li
      role={combobox ? "presentation" : undefined}
      className={cn(
        "flex min-w-0",
        fingerSized ? "items-center" : "items-start",
      )}
    >
      <button
        type="button"
        id={props.optionId}
        role={combobox ? "option" : undefined}
        aria-selected={combobox ? active : undefined}
        aria-disabled={stale}
        tabIndex={combobox ? -1 : undefined}
        className={cn(
          "min-w-0 flex-1 cursor-pointer rounded-md px-2 py-1.5 text-left focus-visible:ring-2 focus-visible:ring-ring",
          fingerSized && FINGER_ARTIFACT_RESULT_CLASS,
          active ? "bg-accent" : "hover:bg-accent/50",
          stale && "opacity-60",
        )}
        onClick={(event) =>
          props.onActivate(hit, event.detail === 0 ? "explicit" : "single")
        }
        onFocus={props.onActivateIndex}
        onMouseEnter={props.onActivateIndex}
        data-testid={`epic-artifact-type-result-${hit.artifactId}`}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <EpicArtifactIcon
            epicId={props.epicId}
            artifactId={hit.artifactId}
            kind={hit.kind}
            className="size-3.5 shrink-0"
          />
          <span className="min-w-0 flex-1 truncate text-ui-sm text-foreground">
            {title}
          </span>
        </span>
        {breadcrumb.length > 0 ? (
          <TooltipWrapper
            label={breadcrumb}
            side="top"
            sideOffset={undefined}
            align={undefined}
          >
            <span className="block truncate pl-5 text-ui-xs text-muted-foreground/70">
              {breadcrumb}
            </span>
          </TooltipWrapper>
        ) : null}
        {stale ? (
          <span className="block pl-5 text-ui-xs text-destructive">
            This artifact no longer exists.
          </span>
        ) : null}
      </button>
      <ArtifactResultRevealButton
        title={title}
        disabled={props.held}
        onClick={() => props.onReveal(hit.artifactId)}
      />
    </li>
  );
}
