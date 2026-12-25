import type { ReactNode } from "react";
import { CourierBotExchangeLine } from "@/components/courier/courier-bot-exchange-line";
import { courierExchangeOf } from "@/components/courier/courier-bot-exchanges";
import { CourierDocumentsLine } from "@/components/courier/courier-documents-line";
import { courierDocumentsOf } from "@/components/courier/courier-documents";
import { courierSkillChangesOf } from "@/components/courier/courier-skills";
import { chatFindSegmentUnitId } from "@/components/chat/chat-find";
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
  const exchange = courierExchangeOf(props.item);
  if (exchange !== null) return <CourierBotExchangeLine exchange={exchange} />;
  const documents = courierDocumentsOf(props.item);
  if (documents !== null)
    return (
      <CourierDocumentsLine lineId={props.item.id} documents={documents} />
    );
  const place = courierPlaceOf(props.item);
  if (place !== null) return <ConnectorPlaceLine line={place} />;
  const skillChanges = courierSkillChangesOf(props.item);
  return skillChanges === null ? null : (
    <SkillsLine
      changes={skillChanges}
      findUnitId={chatFindSegmentUnitId(props.item.id)}
    />
  );
}
