import { ENVIRONMENT_SPEND_LIMIT_CODE } from "@traycer/protocol/host/agent/gui/agent-runtime";
import { useCallback, type ReactNode } from "react";
import type { RoutingSettledNotice } from "@/components/chat/fallback/routing-settled-card";
import { routingSettledReportText } from "@/components/chat/fallback/routing-receipt";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { createReportIssueContext } from "@/lib/report-issue-context";
import { buildReportIssueDraftContext } from "@/lib/report-issue-draft-context";
import { capturePersistedAgentError } from "@/lib/report-issue-error-capture";
import type { ErrorSegment } from "@/stores/composer/chat-store";

/** The debug icon of one failed turn, wherever its error is drawn. */
export function ErrorReportAction(props: {
  readonly error: Pick<
    ErrorSegment,
    "code" | "message" | "recoverable" | "hostTimestamp"
  >;
  /** The Host turn the error is of, or `null` where it has none. */
  readonly turnId: string | null;
  readonly settledNotice: RoutingSettledNotice | null;
  readonly className: string | undefined;
}): ReactNode {
  const { turnId, settledNotice } = props;
  const { code, message, recoverable, hostTimestamp } = props.error;
  // Built at CLICK time, never at render. Both `buildReportIssueDraftContext`
  // and `capturePersistedAgentError` snapshot the support registry, which
  // describes the FOCUSED chat as it is now. This row is durable transcript:
  // it can be drawn while another pane has the focus, and it stays mounted while
  // its chat's model or account changes. The harness id doubles as the
  // fingerprint's `causalProvider`, so building at render could file the
  // report under another chat and cluster it under the wrong provider. The
  // press focuses this row's pane first, so report time is the only moment the
  // registry is known to describe this row's chat. Deferring also keeps the
  // draft honest when the runtime accumulator replaces a same-blockId error
  // under a MOUNTED row (blockId is this row's React key) - the click reads
  // today's props.
  //
  // The real message/code reach ONLY the private diagnostics branch - the
  // public prefill stays null-bodied because both fields are host/harness-
  // supplied free text and the public context does no redaction (see the
  // hostile transcript-code test).
  //
  // On a settled row the routing record rides the same private message: the
  // settled card draws none of it, so the report is the only place the raw
  // hops and detail rows still go. Appended to the message rather than given
  // a field of its own because `PrivateErrorCause` is the fixed shape desktop
  // main forwards.
  //
  // The row's own identity - the Host's time on it and its turn - rides the
  // private cause beside the click time, so the report can be found in the
  // Host log however long after the failure it was filed. Neither reaches the
  // public prefill.
  const buildReportContext = useCallback(
    () =>
      buildReportIssueDraftContext(
        createReportIssueContext({
          title: "Agent error",
          message: null,
          code: null,
          source: "Agent",
        }),
        capturePersistedAgentError({
          message:
            settledNotice === null
              ? message
              : `${message}\n\n${routingSettledReportText(settledNotice)}`,
          code,
          recoverable,
          hostTimestamp,
          turnId,
        }),
      ),
    [code, hostTimestamp, message, recoverable, turnId, settledNotice],
  );
  if (code === ENVIRONMENT_SPEND_LIMIT_CODE) return null;
  return (
    <ReportIssueAction
      context={buildReportContext}
      presentation="icon"
      className={props.className}
    />
  );
}
