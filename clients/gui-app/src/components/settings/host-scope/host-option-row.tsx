import type { ReactNode, Ref } from "react";
import { HOST_FROZEN_WORD } from "@traycer/protocol/host/host-status";
import { Badge } from "@/components/ui/badge";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { HostGlyph } from "@/components/settings/host-scope/host-glyph";
import {
  hostOptionKindLabel,
  hostOptionStatusWord,
  hostOptionUpdateBadge,
  type HostPickIntent,
  type HostRowSurfaceState,
} from "@/components/settings/host-scope/host-option-model";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type { FleetUpdateView } from "@/lib/host/fleet-update/fleet-update-view";
import { cn } from "@/lib/utils";

interface StandaloneHostRowProps {
  readonly host: HostScopeOption;
  /** The row this surface is currently pointed at. */
  readonly picked: boolean;
  /** The app-wide active host — where new work lands. */
  readonly active: boolean;
  readonly intent: HostPickIntent;
  /**
   * What this surface is saying about the row, as one value — see
   * `HostRowSurfaceState`. A union so "inert" and "refused with a word" cannot
   * both be true of one row.
   */
  readonly surfaceState: HostRowSurfaceState;
  /** Use only an existing observation. Drawing a row must never dial a host. */
  readonly updateView: FleetUpdateView | null;
  /**
   * The name's element, for a surface that tells when its width has cut the
   * name (the account menu's tooltip), or `null`.
   */
  readonly nameRef: Ref<HTMLSpanElement>;
  readonly environmentLabel: string | null;
}

/** The shared picker owns the cue, full details and check. The account menu owns its own marks. */
export function HostOptionRow(
  props:
    | StandaloneHostRowProps
    | { readonly host: HostScopeOption; readonly choiceName: string },
): ReactNode {
  if ("choiceName" in props) {
    return (
      <span className="flex min-w-0 flex-1 items-center gap-2 text-start">
        <HostGlyph
          host={props.host}
          className="size-3.5 text-muted-foreground"
        />
        <span data-slot="host-choice-name" className="min-w-0 flex-1 truncate">
          {props.choiceName}
        </span>
      </span>
    );
  }
  const {
    host,
    picked,
    active,
    intent,
    surfaceState,
    updateView,
    nameRef,
    environmentLabel,
  } = props;
  const statusWord = hostOptionStatusWord(host, surfaceState);
  // An inert surface owns the explanation for all its unavailable rows.
  const updateBadge =
    updateView === null || surfaceState.kind === "inert"
      ? null
      : hostOptionUpdateBadge(updateView);
  // The ACTIVE tag exists to separate two marks that can disagree: what you are
  // VIEWING versus what this window runs on. Under `bind` they are the same
  // fact by definition, so the tag would restate the check it sits next to.
  const showActiveTag = intent === "view" && active;
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <HostGlyph
        host={host}
        className="size-4 shrink-0 text-muted-foreground"
      />
      <span className="sr-only">{hostOptionKindLabel(host)}</span>
      <span className="flex min-w-0 flex-1 items-center gap-2 text-start">
        <TooltipWrapper
          label={nameRef === null ? host.name : null}
          side="top"
          sideOffset={6}
          align={undefined}
        >
          {/*
            `flex-1` bases the name at zero, and `min-w-[8ch]` is the floor
            (about eight characters at the row's font). The name gives space
            back down to that floor before the marks group shrinks.
          */}
          <span ref={nameRef} className="min-w-[8ch] flex-1 truncate">
            {host.name}
          </span>
        </TooltipWrapper>
        {picked && intent === "view" ? (
          <span className="sr-only">Currently viewing</span>
        ) : null}
        <HostOptionMarks
          host={host}
          statusWord={statusWord}
          updateBadge={updateBadge}
          environmentLabel={environmentLabel}
          showActiveTag={showActiveTag}
        />
      </span>
    </span>
  );
}

/**
 * A capped mark. `max-w-32` is the ceiling, `min-w-0` lets it go below that
 * ceiling when the marks group shrinks, and the tooltip carries the full text.
 */
function CappedHostMark(props: {
  readonly text: string;
  readonly testId: string;
}): ReactNode {
  return (
    <TooltipWrapper
      label={props.text}
      side="top"
      sideOffset={6}
      align={undefined}
    >
      <span className="min-w-0 max-w-32 truncate" data-testid={props.testId}>
        {props.text}
      </span>
    </TooltipWrapper>
  );
}

/**
 * Marks stay on one line beside the name. The status word, frozen badge and
 * active tag stay whole. The terminal note, environment label and update
 * badge are capped, and each tooltip carries that mark's full text. The group
 * shrinks below those caps only after the name has reached its floor.
 */
function HostOptionMarks(props: {
  readonly host: HostScopeOption;
  readonly statusWord: string | null;
  readonly updateBadge: string | null;
  readonly environmentLabel: string | null;
  readonly showActiveTag: boolean;
}): ReactNode {
  const { host, statusWord, updateBadge, environmentLabel, showActiveTag } =
    props;
  if (
    !showActiveTag &&
    environmentLabel === null &&
    updateBadge === null &&
    statusWord === null &&
    host.terminalRunNote === null
  )
    return null;
  return (
    <span className="flex min-w-0 items-center gap-2 text-ui-xs whitespace-nowrap text-muted-foreground">
      {host.terminalRunNote === null ? null : (
        <CappedHostMark
          text={host.terminalRunNote}
          testId={`host-option-terminal-run-${host.hostId}`}
        />
      )}
      {statusWord === null ? null : (
        <span className="shrink-0">{statusWord}</span>
      )}
      {statusWord !== null && host.sandbox?.frozen ? (
        <Badge variant="warning">{HOST_FROZEN_WORD}</Badge>
      ) : null}
      {showActiveTag ? <ActiveTag /> : null}
      {environmentLabel === null ? null : (
        <CappedHostMark
          text={environmentLabel}
          testId={`host-option-environment-${host.hostId}`}
        />
      )}
      {updateBadge === null ? null : (
        <CappedHostMark
          text={updateBadge}
          testId={`host-option-update-badge-${host.hostId}`}
        />
      )}
    </span>
  );
}

/**
 * The accent is reserved for the BINDING — which host this window uses. It
 * never marks the viewing selection, so the two can always be told apart at a
 * glance even when they happen to be the same host.
 */
function ActiveTag(): ReactNode {
  return (
    <span
      className={cn(
        "shrink-0 rounded-sm bg-primary/15 px-1 py-px",
        "text-[0.625rem] font-medium uppercase tracking-wide text-primary",
      )}
    >
      Active
    </span>
  );
}
