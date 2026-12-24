import { useLayoutEffect, useRef, type ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { HostSessionsPreview } from "@/components/hosts/sandbox-reported-sessions";
import { Button } from "@/components/ui/button";
import type { SandboxSessionReport } from "@/lib/sandboxes/sandbox-row-lines";
import {
  requestSandboxPage,
  RETURN_TO_SANDBOXES,
} from "@/stores/sandboxes/sandbox-page-request-store";

/** The menu's first item, repeated in the fold-out of a row that needs it. */
export interface SandboxRowFix {
  readonly label: string;
  /** Something sent from the row is in flight, as on its "⋯". */
  readonly busy: boolean;
  readonly run: () => void;
}

/**
 * What a row folds out to: what it needs from the person and the fix, else the
 * sessions on it, and the way to the rest. It stands on the list's columns, so
 * it starts under the row's name.
 */
export function SandboxRowQuickLook(props: {
  readonly id: string;
  readonly sandboxId: string;
  readonly hostId: string;
  /** `sandboxRowNeed`. */
  readonly need: string | null;
  readonly fix: SandboxRowFix | null;
  readonly focusRow: () => void;
  readonly sessions: SandboxSessionReport;
}): ReactNode {
  const { need, fix, sessions, sandboxId } = props;
  return (
    <div
      id={props.id}
      data-testid="sandboxes-row-quick-look"
      className="col-span-full grid grid-cols-subgrid px-3.5 pb-3 @min-[34rem]/sandboxes:px-4"
    >
      <div className="-col-start-4 -col-end-1 flex min-w-0 flex-col gap-1 @min-[34rem]/sandboxes:-col-start-5">
        {need === null && sessions.kind === "live" ? (
          <HostSessionsPreview
            hostId={props.hostId}
            sessions={sessions.sessions}
          >
            {({ list, showAll }) => (
              <>
                {list}
                <QuickLookFoot sandboxId={sandboxId}>{showAll}</QuickLookFoot>
              </>
            )}
          </HostSessionsPreview>
        ) : (
          <>
            {need === null ? null : (
              <p className="max-w-160 text-ui-sm text-muted-foreground">
                {need}
              </p>
            )}
            <QuickLookFoot sandboxId={sandboxId}>
              {need === null || fix === null ? null : (
                <FixButton fix={fix} focusRow={props.focusRow} />
              )}
            </QuickLookFoot>
          </>
        )}
      </div>
    </div>
  );
}

function QuickLookFoot(props: {
  readonly sandboxId: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="flex min-h-7 items-center justify-between gap-3">
      <div>{props.children}</div>
      <Button
        type="button"
        variant="link"
        size="inline-xs"
        onClick={() => requestSandboxPage(props.sandboxId, RETURN_TO_SANDBOXES)}
      >
        More in Hosts
        <ArrowRight aria-hidden />
      </Button>
    </div>
  );
}

function FixButton(props: {
  readonly fix: SandboxRowFix;
  readonly focusRow: () => void;
}): ReactNode {
  const { fix, focusRow } = props;
  const ref = useRef<HTMLButtonElement | null>(null);
  // It goes once there is nothing left to fix, and would take focus with it.
  useLayoutEffect(() => {
    const button = ref.current;
    return () => {
      if (button !== null && document.activeElement === button) focusRow();
    };
  }, [focusRow]);
  return (
    <Button
      ref={ref}
      type="button"
      variant="outline"
      size="sm"
      aria-disabled={fix.busy}
      className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
      onClick={() => {
        if (!fix.busy) fix.run();
      }}
    >
      {fix.label}
    </Button>
  );
}
