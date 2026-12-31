import type { MessageSegment } from "@/stores/composer/chat-store";
import { ChatBlockNavigationAnchor } from "@/components/chat/chat-navigation-highlight";
import { use, type ReactNode } from "react";
import { CourierBotExchangeLine } from "@/components/courier/courier-bot-exchange-line";
import { courierExchangeOf } from "@/components/courier/courier-bot-exchanges";
import { CourierConnectorLine } from "@/components/courier/courier-connector-line";
import { courierConnectorLineOf } from "@/components/courier/courier-connector-lines";
import { CourierDocumentsLine } from "@/components/courier/courier-documents-line";
import { courierDocumentsOf } from "@/components/courier/courier-documents";
import { courierLineFindUnitId } from "@/components/courier/courier-find-units";
import {
  courierSkillChangesOf,
  type CourierSkillChange,
} from "@/components/courier/courier-skills";
import { useCourierChatScope } from "@/components/courier/courier-chat-scope";
import { CourierChatIdContext } from "@/components/courier/courier-thread-context";
import { ConnectorPlaceLine } from "@/components/chat/segments/connector-place-line";
import { SkillsLine } from "@/components/chat/segments/skills-line";
import type { AcceptedProposal } from "@/components/chat/segments/skill-change-standing";
import { WorkerSkillChangesContext } from "@/components/chat/worker-skill-changes-context";
import { courierPlaceOf } from "@/components/courier/courier-places";
import { useWorkerSkillChangesReadAt } from "@/hooks/skill-store/use-worker-skill-changes";
import { useServerClockSkew } from "@/lib/clock/use-server-clock-skew";

/**
 * The line a projected segment or row stands for, or `null` for one that is
 * no line (see `isCourierLine`).
 */
export function CourierLine(props: {
  readonly item: MessageSegment;
}): ReactNode {
  const line = courierLineContent(props);
  if (!props.item.blockAddresses || !line) return line;
  return (
    <ChatBlockNavigationAnchor blockId={props.item.id} segment={props.item}>
      {line}
    </ChatBlockNavigationAnchor>
  );
}
function courierLineContent(props: {
  readonly item: MessageSegment;
}): ReactNode {
  const findUnitId = courierLineFindUnitId(props.item.id);
  const exchange = courierExchangeOf(props.item);
  if (exchange !== null)
    return (
      <CourierBotExchangeLine exchange={exchange} findUnitId={findUnitId} />
    );
  const documents = courierDocumentsOf(props.item);
  if (documents !== null)
    return (
      <CourierDocumentsLine lineId={props.item.id} documents={documents} />
    );
  const place = courierPlaceOf(props.item);
  if (place !== null) return <ConnectorPlaceLine line={place} />;
  const connectorLine = courierConnectorLineOf(props.item);
  if (connectorLine !== null)
    return (
      <CourierConnectorLine segmentId={props.item.id} line={connectorLine} />
    );
  const skillChanges = courierSkillChangesOf(props.item);
  return skillChanges === null ? null : (
    <CourierSkillsLine lineId={props.item.id} changes={skillChanges} />
  );
}

/**
 * A skills line of the conversation. It has a line for every change its own
 * agent made, loaded or not, and for those of its workers that were read. A
 * change of another agent of its bot can be one of those, until they are read
 * again: an accept that said so meanwhile would go when that line comes.
 */
function CourierSkillsLine(props: {
  readonly lineId: string;
  readonly changes: readonly CourierSkillChange[];
}): ReactNode {
  const chatId = use(CourierChatIdContext);
  const scope = useCourierChatScope();
  const workerChanges = [...use(WorkerSkillChangesContext).values()].flat();
  // By the store's clock, as the accept is, which this computer's can be off.
  const workersReadAt =
    useWorkerSkillChangesReadAt(scope) + (useServerClockSkew().offsetMs ?? 0);
  const drawsProposal = (proposal: AcceptedProposal): boolean => {
    if (chatId !== null && proposal.chatId === chatId) return true;
    // The line of one made in another environment may never tell this person.
    if (
      workerChanges.some(
        ({ change }) =>
          change.version === proposal.version &&
          change.environmentId === props.changes[0].environmentId,
      )
    )
      return true;
    return (
      scope !== null &&
      proposal.botChatId === scope.botChatId &&
      proposal.at > workersReadAt
    );
  };
  return <SkillsLine {...props} drawsProposal={drawsProposal} />;
}
