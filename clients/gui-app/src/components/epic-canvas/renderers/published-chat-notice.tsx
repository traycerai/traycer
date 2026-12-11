import type { ReactNode } from "react";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { createReportIssueContext } from "@/lib/report-issue-context";
import type { CloudChatTranscriptState } from "@/lib/chats/cloud-chat-transcript-state";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { chatNoun } from "@/lib/display-title";

/**
 * What a published chat shows when there is no transcript to show.
 *
 * Replaces the tile body rather than sitting above an empty one: unlike a live
 * chat, there is no cached history underneath to keep reading. Each arm has its
 * own remedy, which is why they are not collapsed into one "unavailable" - a
 * host that is too old, a cloud that could not be reached, and a chat this
 * viewer may not read are three different next actions.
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
    // Deliberately not "could not reach" - nothing was attempted, and the
    // remedy is a sign-in rather than a retry. Saying "check your connection"
    // here sends someone to debug a network that is very likely fine, which
    // is the same wrong conclusion the bounded host load used to draw.
    return {
      title: "Sign in to read this published copy",
      body: `Your session could not be verified, so this device is not asking the cloud for anything. Local work is unaffected; sign in again to read the copy ${props.ownerLabel} published.`,
    };
  }
  if (props.refusal !== null) return props.refusal;
  // `loading` never reaches here (the tile renders its skeleton for that), and
  // `ready` is the whole point of the surface - so this is the refusal arm
  // whose outcome produced no copy the reader can act on.
  return {
    title: `This ${chatNoun(props.chatKind)} has no published copy yet`,
    body: `${props.ownerLabel} has not published this ${chatNoun(props.chatKind)}, so there is nothing to read from here.`,
  };
}
