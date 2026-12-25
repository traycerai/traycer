import type { ReactNode } from "react";
import { chatFindConnectorLineUnitId } from "@/components/chat/chat-find";
import { CourierChangeLine } from "@/components/courier/courier-change-line";
import { CourierTriggerLine } from "@/components/courier/courier-trigger-line";
import type { DrawnConnectorLine } from "@/components/courier/courier-connector-lines";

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
    case "watching":
    case "receiver":
      return <CourierTriggerLine line={line} findUnitId={findUnitId} />;
  }
}
