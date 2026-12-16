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
  // A last-copy notice's newlines and indentation ARE the guarantee - the
  // store went to some trouble to keep the bytes verbatim, and default HTML
  // whitespace collapsing undoes all of it on screen and on copy. Rendering
  // it pre-wrap is what makes the byte promise reach the user. Ordinary
  // notices stay plain strings; nothing about them needs preserving, except
  // the line break a removed-account notice puts after "Was removed".
  const message: ReactNode =
    noticeCarriesOnlyCopy(notice) || keepsLineBreaks ? (
      <span className="whitespace-pre-wrap break-words">{text}</span>
    ) : (
      text
    );
  // A `SEND_NOT_RECORDED` notice INLINES the user's message body because the
  // client was its last holder (see `unrecoverableSendNotice`). Letting that
  // expire on the default timer would put the only remaining copy of someone's
  // text on a few-second fuse - so it stays until dismissed. The `Toaster`
  // renders a close button by default, so this can always be dismissed.
  //
  // Its report affordance moves to the ACTION slot, and the CANCEL slot is
  // explicitly emptied. Sonner dismisses unconditionally on a cancel click, so
  // the auto-added "Report issue" cancel destroyed the very text it was
  // reporting about: the report draft does not carry the notice body, and
  // `rememberErrorNotice` has already retained this id so nothing replays it.
  // See `createRetainingReportAction`.
  //
  // A toast with no lifetime needs an owner: the app-level `<Toaster />` sits
  // outside the auth-dependent tree, so without one this outlives sign-out and
  // shows the previous account's draft to the next person on the machine. The
  // id is registered so the identity boundary can take it down, and dropped
  // again when the toast goes on its own.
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
