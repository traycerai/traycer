/**
 * `sender → receiver` for one A2A row.
 *
 * Shared by both detail panels ON PURPOSE. The canvas edge is undirected, so
 * these lists are the ONLY places direction is expressed - if they rendered it
 * differently, a reader moving between them would have to re-learn it. One
 * component, one shape.
 *
 * BOTH ENDPOINTS ARE REACHABLE, and the affordance says WHICH KIND of
 * reachable. Two link species exist and they must not share one look - the
 * live pass proved that when they do, every link is read as the stronger one
 * and the weaker one reads as broken navigation:
 *
 * - a SCROLL link (plain underline-on-hover name) opens the agent's chat AND
 *   lands somewhere specific - a delivered message, a resolved "Sent message"
 *   card, the transcript's start or end. Its `scrollSuffix` names the landing
 *   in the accessible label.
 * - a PLAIN OPEN (name + ↗) only focuses the agent's tile. The glyph is the
 *   same "opens elsewhere" cue the detail panel's header button uses.
 *
 * An endpoint with no id, or one the task holds no record of, renders as plain
 * text: a dead-looking link is the one wrong answer.
 */
import type { RefCallback } from "react";
import { ArrowUpRight } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * What one endpoint does when clicked. `onOpen: null` renders plain text;
 * `scrollSuffix: null` is a plain tile open (↗); a non-null suffix names the
 * scroll landing (" and scroll to this message" / " to the start" / ...).
 */
export interface CommGraphEndpointAction {
  readonly onOpen: (() => void) | null;
  readonly scrollSuffix: string | null;
}

export interface CommGraphDirectionLabelProps {
  readonly labelRef: RefCallback<HTMLSpanElement>;
  readonly senderLabel: string;
  readonly receiverLabel: string;
  readonly className: string | undefined;
  readonly senderAction: CommGraphEndpointAction;
  readonly receiverAction: CommGraphEndpointAction;
  /** Disambiguates the two endpoint controls' test ids per row. */
  readonly testIdPrefix: string | undefined;
}

/** How many letters of a name are never given up to the other. */
const LEAST_LETTERS = 4;

function leastOf(label: string): string {
  const letters = Array.from(label);
  if (letters.length <= LEAST_LETTERS) return label;
  return `${letters.slice(0, LEAST_LETTERS).join("")}\u2026`;
}

/**
 * A name, cut off where it finds no room. It asks for its first letters at
 * least, in whatever font it is drawn: the line it stands in is laid out by the
 * invisible ones.
 */
function CommGraphEndpointName(props: { readonly label: string }) {
  const { label } = props;
  return (
    <span className="grid min-w-0 overflow-hidden">
      <span
        aria-hidden
        data-least={leastOf(label)}
        className="invisible col-start-1 row-start-1 h-0 whitespace-nowrap before:content-[attr(data-least)]"
      />
      {/* May break anywhere, so that it asks for no width of its own. */}
      <span className="col-start-1 row-start-1 line-clamp-1 break-all">
        {label}
      </span>
    </span>
  );
}

const ENDPOINT_CLASS =
  "flex min-w-0 items-center rounded-sm text-left font-medium underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring";

function CommGraphEndpoint(props: {
  readonly label: string;
  readonly action: CommGraphEndpointAction;
  readonly testId: string | undefined;
}) {
  const { action, label, testId } = props;
  if (action.onOpen === null) {
    return (
      <span className="flex min-w-0 font-medium">
        <CommGraphEndpointName label={label} />
      </span>
    );
  }
  return (
    <button
      type="button"
      className={ENDPOINT_CLASS}
      aria-label={`Open ${label}${action.scrollSuffix ?? ""}`}
      data-testid={testId}
      onClick={action.onOpen}
    >
      <CommGraphEndpointName label={label} />
      {action.scrollSuffix === null ? (
        <ArrowUpRight
          aria-hidden
          className="size-3 shrink-0 text-muted-foreground/70"
        />
      ) : null}
    </button>
  );
}

/**
 * One end of the label. The two have a line together where the least of both
 * fits, and share what is left of it; else each has a line of its own.
 */
const END_CLASS =
  "flex min-w-0 max-w-max flex-[1_1_min-content] items-center gap-1";

export function CommGraphDirectionLabel(props: CommGraphDirectionLabelProps) {
  const {
    className,
    labelRef,
    receiverAction,
    receiverLabel,
    senderAction,
    senderLabel,
    testIdPrefix,
  } = props;
  return (
    <span
      ref={labelRef}
      className={cn("flex min-w-0 flex-wrap items-center gap-x-1", className)}
    >
      <span className={END_CLASS}>
        <CommGraphEndpoint
          label={senderLabel}
          action={senderAction}
          testId={
            testIdPrefix === undefined ? undefined : `${testIdPrefix}-sender`
          }
        />
      </span>
      <span className={END_CLASS}>
        <span aria-hidden className="shrink-0 text-muted-foreground">
          →
        </span>
        <CommGraphEndpoint
          label={receiverLabel}
          action={receiverAction}
          testId={
            testIdPrefix === undefined ? undefined : `${testIdPrefix}-receiver`
          }
        />
      </span>
    </span>
  );
}
