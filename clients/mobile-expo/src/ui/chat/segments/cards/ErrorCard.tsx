import type { ReactNode } from "react";
import {
  isSandboxFrozenRefusal,
  type SandboxRefusalCopy,
  sandboxRefusalCopyFor,
} from "@traycer/protocol/host/agent/gui/sandbox-refusal-copy";
import {
  BOT_COULD_NOT_REPLY,
  errorRowPresentation,
} from "@/components/chat/segments/error-row-words";
import {
  teamFrozenRefusalCopy,
  unknownPayerFrozenRefusalCopy,
} from "@/components/chat/segments/sandbox-refusal-copy";
import { visibleErrorMessage } from "@/stores/chats/hidden-transcript-notices";
import type { MessageSegment } from "@/stores/composer/chat-store";
import { AppText } from "../../../parts";
import { useLiveSegment, useTranscriptState } from "../context";
import type { TurnInfo } from "../types";
import { Disclosure } from "./kit";
import { useComputerPlace } from "./place";
import { Problem } from "./Problem";
import { ProviderFix } from "./ProviderFix";
import { Recovery } from "./Recovery";
import { RoutingSettled } from "./RoutingSettled";

export type ErrorSegment = Extract<MessageSegment, { kind: "error" }>;

interface ErrorProps {
  readonly segment: ErrorSegment;
  readonly turn: TurnInfo;
}

/** A turn that failed or was interrupted, and what the person can do next. */
export function ErrorCard({ segment, turn }: ErrorProps) {
  const { turnId, routingSettledNoticeId } = turn;
  if (segment.id !== turn.manualRungAnchorId || turnId === null)
    return <Failed segment={segment} turn={turn} recovery={null} />;
  const recovery = <Recovery turnId={turnId} />;
  return routingSettledNoticeId === null ? (
    <Failed segment={segment} turn={turn} recovery={recovery} />
  ) : (
    <Settled
      segment={segment}
      turn={turn}
      noticeId={routingSettledNoticeId}
      recovery={recovery}
    />
  );
}

function Settled({
  noticeId,
  recovery,
  ...failed
}: ErrorProps & { noticeId: string; recovery: ReactNode }) {
  const notice = useLiveSegment(noticeId);
  return notice?.kind === "provider_notice" && notice.receipt !== null ? (
    <RoutingSettled
      title={notice.title}
      message={notice.message}
      steps={notice.receipt.steps}
    >
      {recovery}
    </RoutingSettled>
  ) : (
    <Failed {...failed} recovery={recovery} />
  );
}

function Failed({
  segment,
  turn,
  recovery,
}: ErrorProps & { recovery: ReactNode }) {
  const { focused } = useTranscriptState();
  const { code } = segment;
  const refusal = sandboxRefusalCopyFor(code, segment.message);
  if (refusal !== null) {
    const Row = isSandboxFrozenRefusal(code, segment.message)
      ? Frozen
      : Refused;
    return <Row copy={refusal} recovery={recovery} />;
  }
  const { presentation, headline } = errorRowPresentation(
    segment.failure?.reason ?? null,
    code,
  );
  const interrupted = presentation === "interrupted" && headline !== null;
  const broken = focused
    ? BOT_COULD_NOT_REPLY
    : turn.harnessId === "codex"
      ? "Codex turn failed"
      : "Error";
  const words = (
    <AppText kind="subhead" selectable>
      {visibleErrorMessage(code, segment.message)}
    </AppText>
  );
  return (
    <Problem
      interrupted={interrupted}
      headline={interrupted ? headline : broken}
      aside={null}
    >
      {focused ? <Disclosure label="Details">{words}</Disclosure> : words}
      {focused || interrupted || !code ? null : (
        <AppText kind="footnote" tone="muted" selectable>
          {code}
        </AppText>
      )}
      <ProviderFix code={code} harnessId={turn.harnessId} />
      {recovery}
    </Problem>
  );
}

interface RefusedProps {
  readonly copy: SandboxRefusalCopy;
  readonly recovery: ReactNode;
}

/** A turn a sandbox refused or paused, in words of its own. */
function Refused({ copy, recovery }: RefusedProps) {
  return (
    <Problem interrupted headline={copy.headline} aside={null}>
      <AppText kind="subhead" selectable>
        {copy.description}
      </AppText>
      {copy.hostDetail === null ? null : (
        <AppText kind="footnote" tone="muted" selectable>
          {`Last setup status: ${copy.hostDetail}`}
        </AppText>
      )}
      {recovery}
    </Problem>
  );
}

/** Out of credits, worded for whoever pays for this sandbox. */
function Frozen({ copy, recovery }: RefusedProps) {
  const { host, environments } = useComputerPlace("once");
  const payer = host?.kind === "sandbox" ? host.owner : undefined;
  if (payer === undefined)
    return (
      <Refused copy={unknownPayerFrozenRefusalCopy(copy)} recovery={recovery} />
    );
  if (payer.kind === "user") return <Refused copy={copy} recovery={recovery} />;
  const buysCredits =
    environments?.some(
      (row) =>
        row.kind === "team" &&
        row.ownerId === payer.id &&
        row.effectiveRole === "admin",
    ) ?? false;
  return (
    <Refused
      copy={teamFrozenRefusalCopy(copy, payer.name, buysCredits)}
      recovery={recovery}
    />
  );
}
