import type { ReactNode } from "react";
import { CourierBotExchangeLine } from "@/components/courier/courier-bot-exchange-line";
import { courierExchangeOf } from "@/components/courier/courier-bot-exchanges";
import { CourierConnectorLine } from "@/components/courier/courier-connector-line";
import { courierConnectorLineOf } from "@/components/courier/courier-connector-lines";
import { CourierDocumentsLine } from "@/components/courier/courier-documents-line";
import { courierDocumentsOf } from "@/components/courier/courier-documents";
import { courierLineFindUnitId } from "@/components/courier/courier-find-units";
import { courierSkillChangesOf } from "@/components/courier/courier-skills";
import { ConnectorPlaceLine } from "@/components/chat/segments/connector-place-line";
import { SkillsLine } from "@/components/chat/segments/skills-line";
import { courierPlaceOf } from "@/components/courier/courier-places";

/**
 * The line a projected segment or row stands for, or `null` for one that is
 * no line (see `isCourierLine`).
 */
export function CourierLine(props: {
  readonly item: { readonly id: string };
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
    <SkillsLine lineId={props.item.id} changes={skillChanges} />
  );
}
