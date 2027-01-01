import type { ReactNode } from "react";
import { toast, type ExternalToast } from "sonner";
import {
  CHAT_NOT_CHECKED_CODE,
  OTHER_PERSON_IN_CUT_CODE,
  type ChatErrorNotice,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { uncheckedReportContext } from "@/lib/bots-in-tasks/chat-powers";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import {
  createReportIssueContext,
  type ReportIssueContext,
} from "@/lib/report-issue-context";
import {
  createRetainingReportAction,
  reportableErrorToast,
  reportableWarningToast,
} from "@/lib/reportable-error-toast";
import {
  forgetRetainedDraftToast,
  rememberRetainedDraftToast,
} from "@/lib/toast/retained-draft-toasts";
import { noticeCarriesOnlyCopy } from "@/stores/chats/chat-queue-reconciler";
import { TOO_MANY_ATTACHMENTS_CODE } from "@traycer/protocol/common/file-attachment";

export const CHAT_ACTION_REPORT_CONTEXT = createReportIssueContext({
  title: "Agent action failed",
  message: null,
  code: null,
  source: "Agent",
});

/**
 * `keepsLineBreaks`: built from the removed-account code, whose app words follow "Was removed" on the next line.
 * `chatKind`: the kind of the chat the notice is about, which its report names it by.
 */
export function showErrorNoticeToast(
  notice: ChatErrorNotice,
  keepsLineBreaks: boolean,
  chatKind: ChatTitleKind,
): void {
  const text = notice.message.length > 0 ? notice.message : "Action failed.";
  // A send or a queued message over the per-message file cap. The person's
  // message is over a limit, not something broken, so it is said plainly and
  // offers no report; the host's text says how many and what to do.
  if (notice.code === TOO_MANY_ATTACHMENTS_CODE) {
    toast.warning("Too many files attached", { description: text });
    return;
  }
  // An edit or a delete-from-here across another person's message. A rule,
  // not a fault: the host's sentence alone, with no report.
  if (notice.code === OTHER_PERSON_IN_CUT_CODE) {
    toast.warning(text);
    return;
  }
  // Preserve indentation and newlines when displaying or copying the only
  // remaining draft, and the line break in a removed-account notice.
  const message: ReactNode =
    noticeCarriesOnlyCopy(notice) || keepsLineBreaks ? (
      <span className="whitespace-pre-wrap break-words">{text}</span>
    ) : (
      text
    );
  // Keep the only copy of a failed send until dismissed. The toaster
  // provides a close button.
  //
  // Its report affordance moves to the ACTION slot, and the CANCEL slot is
  // explicitly emptied. Sonner dismisses unconditionally on a cancel click, so
  // the auto-added "Report issue" cancel destroyed the very text it was
  // reporting about: the report draft does not carry the notice body, and
  // `rememberErrorNotice` has already retained this id so nothing replays it.
  // See `createRetainingReportAction`.
  //
  // The app-level toaster survives sign-out. Track a toast that holds the
  // only copy of a draft until dismissal so the identity boundary can
  // remove it before someone else signs in.
  const retained = noticeCarriesOnlyCopy(notice);
  const options: ExternalToast | undefined = retained
    ? {
        duration: Number.POSITIVE_INFINITY,
        cancel: null,
        action: createRetainingReportAction(CHAT_ACTION_REPORT_CONTEXT),
        onDismiss: (shown) => forgetRetainedDraftToast(shown.id),
        onAutoClose: (shown) => forgetRetainedDraftToast(shown.id),
      }
    : undefined;
  // A write refused because the chat's host could not check it is reported
  // as that chat, as its tile's notice reports it.
  const report =
    notice.code === CHAT_NOT_CHECKED_CODE
      ? uncheckedReportContext(chatKind)
      : CHAT_ACTION_REPORT_CONTEXT;
  const shownId = showToastForSeverity(notice.severity, message, {
    options,
    report,
  });
  if (retained) rememberRetainedDraftToast(shownId);
}

function showToastForSeverity(
  severity: ChatErrorNotice["severity"],
  message: ReactNode,
  shown: {
    readonly options: ExternalToast | undefined;
    readonly report: ReportIssueContext;
  },
): string | number {
  const { options, report } = shown;
  if (severity === "error")
    return reportableErrorToast(message, options, report);
  if (severity === "warning")
    return reportableWarningToast(message, options, report);
  return toast(message, options);
}
