import type { ReactNode } from "react";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import { chatFindConnectorLineUnitId } from "@/components/chat/chat-find";
import { RequestShell } from "@/components/chat/segments/request-shell";
import { rowProvider } from "@/components/chat/segments/trigger-row-words";
import {
  TriggerWatchCard,
  type WatchedRow,
} from "@/components/chat/segments/trigger-watch-card";
import { CourierChangeLine } from "@/components/courier/courier-change-line";
import { CourierHandedCard } from "@/components/courier/courier-handed-card";
import { CourierTriggerLine } from "@/components/courier/courier-trigger-line";
import {
  handedOver,
  type DrawnConnectorLine,
} from "@/components/courier/courier-connector-lines";
import {
  useCardFind,
  type CardFind,
} from "@/stores/chats/chat-find-force-store-context";

/**
 * What a call says about one of the bot's services: in place of the call in
 * the bot view, under it in the Detailed view.
 */
export function CourierConnectorLine(props: {
  readonly segmentId: string;
  readonly line: DrawnConnectorLine;
}): ReactNode {
  const { line } = props;
  const findUnitId = chatFindConnectorLineUnitId(props.segmentId);
  switch (line.kind) {
    case "changed":
      return <CourierChangeLine change={line} findUnitId={findUnitId} />;
    case "watching": {
      const provider = rowProvider(line.provider);
      return provider === null ? (
        <CourierTriggerLine line={line} findUnitId={findUnitId} />
      ) : (
        <WatchingCard
          segmentId={props.segmentId}
          provider={provider}
          line={line}
        />
      );
    }
    case "receiver": {
      const handed = handedOver(line);
      return handed === null ? (
        <CourierTriggerLine line={line} findUnitId={findUnitId} />
      ) : (
        <CourierHandedCard handed={handed} findUnitId={findUnitId} />
      );
    }
  }
}

/** A trigger the bot set by itself: the card a person's Allow leaves. */
function WatchingCard(props: {
  readonly segmentId: string;
  readonly provider: ConnectorProviderId;
  readonly line: Extract<DrawnConnectorLine, { kind: "watching" }>;
}): ReactNode {
  const { segmentId, provider, line } = props;
  const find = useCardFind(segmentId);
  return (
    <TriggerWatchCard
      provider={provider}
      bindingId={line.bindingId}
      originRef={line.originRef}
      line={line.line}
      found={null}
      findUnitId={chatFindConnectorLineUnitId(segmentId)}
      draw={watchCardFor(find)}
    />
  );
}

function watchCardFor(find: CardFind | null) {
  return ({ content }: WatchedRow): ReactNode => (
    <RequestShell
      readOnly
      label="Trigger"
      kind="Trigger"
      askedAt={null}
      aside={null}
      footer={null}
      settled={null}
      find={find}
    >
      {content}
    </RequestShell>
  );
}
