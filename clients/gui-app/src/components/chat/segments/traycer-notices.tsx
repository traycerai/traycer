import { Fragment, type ReactNode } from "react";
import { Info } from "lucide-react";
import { InterviewMarkdown } from "./interview-visuals";
import { useA2AMessagePeer } from "@/hooks/agent/use-a2a-message-peer";
import {
  summarizeTraycerNotice,
  type TraycerNoticeSummary,
} from "@/lib/chat/traycer-notice-text";
import { traycerNoticeOf } from "@/stores/chats/traycer-notice-fold";
import type { ChatMessage, TraycerNotice } from "@/stores/composer/chat-store";
import { peerSenderTitle } from "@traycer/protocol/agent/agent-sender-reservation";
import { OutcomeLine } from "./request-shell";

type NoticeAgent = NonNullable<TraycerNoticeSummary["agent"]>;

/**
 * What Traycer told the agent, outside a person's answers: one notice is a
 * line that says what happened, and several in a row are one line that opens
 * to a line each. A notice opens to the whole text the agent was given.
 */
export function TraycerNotices(props: {
  readonly message: ChatMessage;
}): ReactNode {
  const { message } = props;
  const notices = message.traycerNotices ?? [traycerNoticeOf(message)];
  if (notices.length === 1) {
    return <NoticeLine notice={notices[0]} />;
  }
  const agents = notices.map(
    (notice) => summarizeTraycerNotice(notice.text).agent,
  );
  const named = [
    ...new Map(
      agents.flatMap((agent) => (agent === null ? [] : [[agent.id, agent]])),
    ).values(),
  ];
  return (
    <OutcomeLine
      initiallyOpen={false}
      find={null}
      detailsMount="with-line"
      findUnitId={null}
      icon={Info}
      tone="muted"
      verdict={
        agents.includes(null)
          ? `${notices.length} notices from Traycer`
          : `${notices.length} agent updates`
      }
      verdictKind="words"
      subject={named.map((agent, index) => (
        <Fragment key={agent.id}>
          {index === 0 ? null : ", "}
          <NoticeAgentName agent={agent} />
        </Fragment>
      ))}
      subjectFit="cut"
      mono={false}
      at={notices[notices.length - 1].sentAt}
      details={
        <div className="flex min-w-0 flex-col">
          {notices.map((notice) => (
            <NoticeLine key={notice.id} notice={notice} />
          ))}
        </div>
      }
      action={null}
      notice={null}
    />
  );
}

function NoticeLine(props: { readonly notice: TraycerNotice }): ReactNode {
  const { agent, what } = summarizeTraycerNotice(props.notice.text);
  return agent === null ? (
    <NamedNoticeLine notice={props.notice} name="From Traycer" what={what} />
  ) : (
    <AgentNoticeLine notice={props.notice} agent={agent} what={what} />
  );
}

function AgentNoticeLine(props: {
  readonly notice: TraycerNotice;
  readonly agent: NoticeAgent;
  readonly what: string;
}): ReactNode {
  const name = useNoticeAgentName(props.agent);
  return (
    <NamedNoticeLine notice={props.notice} name={name} what={props.what} />
  );
}

function NamedNoticeLine(props: {
  readonly notice: TraycerNotice;
  readonly name: string;
  readonly what: string;
}): ReactNode {
  return (
    <OutcomeLine
      initiallyOpen={false}
      find={null}
      detailsMount="with-line"
      findUnitId={null}
      icon={Info}
      tone="muted"
      verdict={props.name}
      verdictKind="name"
      subject={props.what}
      subjectFit="cut"
      mono={false}
      at={props.notice.sentAt}
      details={
        <InterviewMarkdown
          quotable={false}
          markdown={props.notice.text}
          className="text-ui-xs text-muted-foreground"
        />
      }
      action={null}
      notice={null}
    />
  );
}

function NoticeAgentName(props: { readonly agent: NoticeAgent }): ReactNode {
  return useNoticeAgentName(props.agent);
}

/** The agent's title now, else the one it had, else the start of its id. */
function useNoticeAgentName(agent: NoticeAgent): string {
  const peer = useA2AMessagePeer(agent.id, null);
  return (
    peer?.title ?? peerSenderTitle(agent.title) ?? `${agent.id.slice(0, 8)}…`
  );
}
