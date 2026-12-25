import type { ReactNode } from "react";
import { CourierBotExchangeLine } from "@/components/courier/courier-bot-exchange-line";
import { courierExchangeOf } from "@/components/courier/courier-bot-exchanges";
import { CourierConnectorLine } from "@/components/courier/courier-connector-line";
import { courierConnectorLineOf } from "@/components/courier/courier-connector-lines";
import { CourierDocumentsLine } from "@/components/courier/courier-documents-line";
import { courierDocumentsOf } from "@/components/courier/courier-documents";
import { courierSkillChangesOf } from "@/components/courier/courier-skills";
import { chatFindSegmentUnitId } from "@/components/chat/chat-find";
import { SkillsLine } from "@/components/chat/segments/skills-line";

/**
 * The line a projected segment or row stands for, or `null` for one that is
 * no line (see `isCourierLine`).
 */
export function CourierLine(props: {
  readonly item: { readonly id: string };
}): ReactNode {
  const exchange = courierExchangeOf(props.item);
  if (exchange !== null) return <CourierBotExchangeLine exchange={exchange} />;
  const documents = courierDocumentsOf(props.item);
  if (documents !== null)
    return (
      <CourierDocumentsLine lineId={props.item.id} documents={documents} />
    );
  const connectorLine = courierConnectorLineOf(props.item);
  if (connectorLine !== null)
    return (
      <CourierConnectorLine segmentId={props.item.id} line={connectorLine} />
    );
  const skillChanges = courierSkillChangesOf(props.item);
  return skillChanges === null ? null : (
    <SkillsLine
      changes={skillChanges}
      findUnitId={chatFindSegmentUnitId(props.item.id)}
    />
  );
}
