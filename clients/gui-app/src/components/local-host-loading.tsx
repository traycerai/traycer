import { useEffect, useId, useRef, type ReactNode } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useHostBootDetailsStore } from "@/stores/host/host-boot-details-store";
import { useRunnerTraycerHostStatusQuery } from "@/hooks/runner/use-runner-traycer-host-status-query";

/**
 * Poll cadence for the bootstrap.log tail while details are open. Tight
 * enough to feel live; only runs while the disclosure is expanded so the
 * CLI subprocess cost is paid only when the user is actively watching.
 */
const BOOTSTRAP_TAIL_POLL_MS = 1500;

export interface BootstrapLogDisclosureProps {
  readonly onConfigureShell: () => void;
}

/**
 * The bootstrap.log tail and the "Configure shell…" shortcut, behind one text
 * toggle.
 *
 * Only for a start that has settled in failure: the log is the one thing that
 * lets a person take a stuck startup somewhere else.
 */
export function BootstrapLogDisclosure(
  props: BootstrapLogDisclosureProps,
): ReactNode {
  const runnerHost = useRunnerHost();
  // Store-backed, not component state: the gate's card and the narrator's can
  // replace each other during one failed launch. See `useHostBootDetailsStore`.
  const showDetails = useHostBootDetailsStore((state) => state.open);
  const setShowDetails = useHostBootDetailsStore((state) => state.setOpen);
  // Only poll while the disclosure is open. Cache stays warm if the user
  // toggles closed-then-open quickly.
  const status = useRunnerTraycerHostStatusQuery({
    pollIntervalMs: showDetails ? BOOTSTRAP_TAIL_POLL_MS : null,
    onMount: "when-stale",
  });
  if (runnerHost.traycerCli === null) return null;
  return (
    <DetailsDisclosure
      open={showDetails}
      onToggle={() => {
        setShowDetails(!showDetails);
      }}
      tail={status.data?.bootstrapLogTail ?? ""}
      onConfigureShell={props.onConfigureShell}
    />
  );
}

/**
 * The one alignment contract for a failed start's body: every child sits in this
 * centred column, so no leaf decides its own alignment.
 */
export function LocalHostBodyShell(props: {
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div
      data-testid="local-host-body"
      // align-ok: the boot card is centred (see `HostBootCard`) - this column
      // inherits that decision rather than fighting it from one level down.
      className="flex w-full flex-col items-center gap-4 text-center"
    >
      {props.children}
    </div>
  );
}

interface DetailsDisclosureProps {
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly tail: string;
  readonly onConfigureShell: () => void;
}

/**
 * Tucks the bootstrap.log tail and the "Configure shell…" affordance behind a
 * single text toggle, so the card shows them only when asked.
 */
function DetailsDisclosure(props: DetailsDisclosureProps) {
  const Icon = props.open ? ChevronUp : ChevronDown;
  // The toggle names the region it expands. Kept in the DOM with `hidden`
  // rather than unmounted so the id `aria-controls` points at always resolves -
  // a dangling `aria-controls` is worse than none, since assistive tech reports
  // a control that operates nothing. `hidden` is `display: none`, so a closed
  // region contributes no gap to the column either.
  const regionId = useId();
  return (
    <div className="flex w-full flex-col items-center gap-3">
      <button
        type="button"
        onClick={props.onToggle}
        aria-expanded={props.open}
        aria-controls={regionId}
        data-testid="local-host-loading-toggle-details"
        className="inline-flex items-center gap-1 text-ui-xs text-muted-foreground hover:text-foreground"
      >
        <span>{props.open ? "Hide details" : "Show details"}</span>
        <Icon className="size-3" />
      </button>
      <div
        id={regionId}
        hidden={!props.open}
        className="flex w-full flex-col gap-3"
      >
        {props.open ? (
          <>
            <BootstrapLogTail tail={props.tail} />
            {/* align-ok: a lone control centred under the log it belongs to. */}
            <div className="flex justify-center">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={props.onConfigureShell}
                data-testid="local-host-open-shell-settings"
              >
                Configure shell…
              </Button>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}

interface BootstrapLogTailProps {
  readonly tail: string;
}

/**
 * Live tail of `~/.traycer/bootstrap.log`. Auto-scrolls to the bottom on
 * every refresh so the most recent line stays visible - same UX as a
 * `tail -f` in a terminal pane.
 */
function BootstrapLogTail(props: BootstrapLogTailProps) {
  const ref = useRef<HTMLPreElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (el === null) return;
    el.scrollTop = el.scrollHeight;
  }, [props.tail]);

  if (props.tail.length === 0) {
    return (
      <p
        data-testid="local-host-loading-empty-tail"
        // `text-left`, decided rather than inherited. This was `text-center`,
        // which made it the last leaf overriding the body's one-alignment
        // contract - and it is the SAME SLOT as the `<pre>` below, which is
        // `text-left`, so the two states of one region disagreed about where
        // their text starts. Content appearing to shift for a reason unrelated
        // to the content is what that reads as.
        //
        // Not a rare branch, either: on the ∅ arm the host never reported ready,
        // so an empty tail is the EXPECTED reading, not an edge case - and it is
        // the one branch the alignment harness does not enter.
        //
        // ⚠ NOTHING EVALUATES THE WAIVER BELOW, and that is a property of THIS
        // FILE rather than of the waiver. `muted-fill-on-raised-surface-lint`
        // walks imports DOWNWARD from a file that spells a raised-surface token;
        // this component is a dialog body composed by its CALLER and passed in as
        // a prop, so the edge runs the other way and no hop count reaches it -
        // measured out of scope at 1, 2 AND 3 hops. Both waivers in this file are
        // therefore a claim NOBODY CHECKS. They are kept because they are true
        // (both fills are /30 behind their own border, which the guard's own
        // `isLoadBearing` would clear anyway), and because a reader who deletes
        // them will assume the sweep covers this file. It does not. A fill added
        // here is guarded by the AGENTS.md rule and a human, and by nothing else.
        //
        // The waiver stays LAST, adjacent to the class list it excuses: the
        // muted-fill guard only looks a few lines back, so prose inserted between
        // the two silently orphans it. That is what happened here - the comment
        // above was added later and pushed the marker out of range. Kept in force
        // for the day this file does come into scope.
        // align-ok: a log slot reads left-to-right inside its own bordered
        // box - and it must match the <pre> that replaces it, or the two
        // states of one region would start their text in different places.
        // muted-fill-ok: weak tint delimited by its own border-border/60
        className="rounded-md border border-border/60 bg-muted/30 px-3 py-2 text-left text-ui-xs text-muted-foreground"
      >
        Waiting for bootstrap output…
      </p>
    );
  }

  return (
    <pre
      ref={ref}
      data-testid="local-host-loading-log-tail"
      // The second of this file's two unevaluated waivers - see the note on the
      // empty-tail branch above for why nothing in CI reads either of them.
      // align-ok: log output is left-to-right by nature; centring a tail
      // would make every line start at a different column.
      // muted-fill-ok: weak tint delimited by its own border-border/60
      className="max-h-72 w-full overflow-auto rounded-md border border-border/60 bg-muted/30 px-3 py-2 text-left font-mono text-code-xs text-muted-foreground"
    >
      {props.tail}
    </pre>
  );
}
