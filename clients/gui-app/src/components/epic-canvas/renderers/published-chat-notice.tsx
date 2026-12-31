import type { ReactNode } from "react";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { createReportIssueContext } from "@/lib/report-issue-context";
import type { CloudChatTranscriptState } from "@/lib/chats/cloud-chat-transcript-state";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { chatNoun } from "@/lib/display-title";

/**
 * With no transcript underneath, replace the body and give the remedy
 * specific to the host version, connection or access failure.
 */
export interface PublishedChatNoticeProps {
  readonly state: CloudChatTranscriptState;
  readonly ownerLabel: string;
  /** The chat's kind, which the notice names it by ("this bot"). */
  readonly chatKind: ChatTitleKind;
  /** Resolved refusal copy, when the read settled on a refusal. */
  readonly refusal: { readonly title: string; readonly body: string } | null;
}

export function PublishedChatNotice(
  props: PublishedChatNoticeProps,
): ReactNode {
  const notice = describe(props);
  return (
    <div
      className="flex h-full w-full flex-col items-center justify-center gap-3 bg-canvas px-6 text-center text-ui-sm text-muted-foreground"
      data-testid="published-chat-notice"
    >
      <p className="max-w-md font-medium text-foreground">{notice.title}</p>
      {notice.body.length > 0 && <p className="max-w-md">{notice.body}</p>}
      <ReportIssueAction
        context={createReportIssueContext({
          title: "Published agent could not be opened",
          message: notice.title,
          code: null,
          source: "Agent",
        })}
        presentation="text"
        className={undefined}
      />
    </div>
  );
}

function describe(props: PublishedChatNoticeProps): {
  readonly title: string;
  readonly body: string;
} {
  if (props.state.kind === "unsupported") {
    return {
      title: "This device's Traycer is too old to read published agents",
      body: `Update Traycer here to read the copy ${props.ownerLabel} published.`,
    };
  }
  if (props.state.kind === "failed") {
    return {
      title: "Could not reach the cloud",
      body: `The published copy could not be fetched. Check your connection and reopen this ${chatNoun(props.chatKind)}.`,
    };
  }
  if (props.state.kind === "unauthorized") {
    // No cloud read was attempted. Sign-in is required before retrying.
    return {
      title: "Sign in to read this published copy",
      body: `Your session could not be verified, so this device is not asking the cloud for anything. Local work is unaffected; sign in again to read the copy ${props.ownerLabel} published.`,
    };
  }
  if (props.refusal !== null) return props.refusal;
  // The caller handles loading and ready copies before showing a notice.
  return {
    title: `This ${chatNoun(props.chatKind)} has no published copy yet`,
    body: `${props.ownerLabel} has not published this ${chatNoun(props.chatKind)}, so there is nothing to read from here.`,
  };
}
