import { useCallback, type ReactNode, type RefCallback } from "react";
import { useMacRowSetup } from "./mac-setup-context";
import { ArrowRight } from "lucide-react";
import type { HostStatusSessions } from "@traycer/protocol/host/status/contracts";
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
  /** Whose credits it uses, where it makes a new sandbox. */
  readonly payer: string | null;
  /** Something sent from the row is in flight, as on its "⋯". */
  readonly busy: boolean;
  readonly run: () => void;
}

/** For a row with no live report, so the preview around it stays mounted. */
const NO_SESSIONS: HostStatusSessions = { agents: [], terminals: [] };

/**
 * What a row folds out to: what it needs from the person and the fix, else the
 * sessions on it, and the way to the rest. It stands on the list's columns, so
 * it starts under the row's name. "More in Hosts" and "Show all" outlast a
 * change from one to the other, which happens by itself.
 */
export function SandboxRowQuickLook(props: {
  readonly id: string;
  readonly sandboxId: string;
  readonly hostId: string;
  readonly need: string | null;
  readonly fix: SandboxRowFix | null;
  readonly focusRow: () => void;
  readonly sessions: SandboxSessionReport;
}): ReactNode {
  const { need, fix, sessions } = props;
  const passing = usePassingPart(props.focusRow);
  const setup = useMacRowSetup();
  return (
    <div
      id={props.id}
      data-testid="sandboxes-row-quick-look"
      className="col-span-full grid grid-cols-subgrid px-3.5 pb-3 @min-[36rem]/sandboxes:px-4"
    >
      <div className="-col-start-4 -col-end-1 flex min-w-0 flex-col gap-1 @min-[36rem]/sandboxes:-col-start-5">
        {setup?.detail ? (
          <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-2 text-ui-sm">
            <dt className="text-muted-foreground">Setup</dt>
            <dd className="wrap-anywhere">{setup.detail}</dd>
          </dl>
        ) : null}
        <HostSessionsPreview
          hostId={props.hostId}
          sessions={sessions.kind === "live" ? sessions.sessions : NO_SESSIONS}
          itemRef={passing}
          unnamed
        >
          {({ list, toggle }) => (
            <>
              {need !== null ? (
                <p className="max-w-160 text-ui-sm text-muted-foreground">
                  {need}
                </p>
              ) : null}
              {need === null ? list : null}
              <div className="flex min-h-7 items-center gap-3">
                {need === null && toggle !== null ? (
                  <div ref={passing}>{toggle}</div>
                ) : null}
                {need !== null && fix !== null ? (
                  <div
                    ref={passing}
                    className="flex min-w-0 flex-wrap items-center gap-2"
                  >
                    <FixButton fix={fix} />
                    {fix.payer === null ? null : (
                      <span className="min-w-0 text-ui-xs wrap-anywhere text-muted-foreground">
                        {fix.payer}
                      </span>
                    )}
                  </div>
                ) : null}
                <Button
                  type="button"
                  variant="link"
                  size="inline-xs"
                  className="ml-auto"
                  onClick={() =>
                    requestSandboxPage(props.sandboxId, RETURN_TO_SANDBOXES)
                  }
                >
                  More in Hosts
                  <ArrowRight aria-hidden />
                </Button>
              </div>
            </>
          )}
        </HostSessionsPreview>
      </div>
    </div>
  );
}

/** A part that can go by itself, and would take focus with it: the row gets it. */
function usePassingPart(focusRow: () => void): RefCallback<HTMLElement> {
  return useCallback(
    (part: HTMLElement | null) => () => {
      if (part?.contains(document.activeElement)) focusRow();
    },
    [focusRow],
  );
}

function FixButton(props: { readonly fix: SandboxRowFix }): ReactNode {
  const { fix } = props;
  return (
    <Button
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
