import type { ConnectorTone } from "@/components/settings/environment/connector-list-row";
import type { ServiceRowStatus } from "./service-row";

/** Bot rows call a running operation "waiting" and a person's turn "asked". */
export const ATTEMPT_TONES: Readonly<
  Record<ConnectorTone, ServiceRowStatus["tone"]>
> = {
  plain: "plain",
  done: "done",
  busy: "waiting",
  waiting: "asked",
  asked: "asked",
  attention: "attention",
  failed: "failed",
};
