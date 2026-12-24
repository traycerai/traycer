import type { ReactNode } from "react";
import { CourierBotExchangeLine } from "@/components/courier/courier-bot-exchange-line";
import { courierExchangeOf } from "@/components/courier/courier-bot-exchanges";
import { CourierDocumentsLine } from "@/components/courier/courier-documents-line";
import { courierDocumentsOf } from "@/components/courier/courier-documents";
import { courierLineFindUnitId } from "@/components/courier/courier-find-units";
import { courierSkillChangeOf } from "@/components/courier/courier-skills";
import { SkillChangeCard } from "@/components/chat/segments/skill-change-card";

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
  const skillChange = courierSkillChangeOf(props.item);
  return skillChange === null ? null : (
    <SkillChangeCard change={skillChange} findUnitId={findUnitId} look="line" />
  );
}
