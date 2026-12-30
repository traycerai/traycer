import type { ReactNode } from "react";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import type { ConnectorUse } from "../connector-list-model";

export interface ServiceBulkRemoval {
  /** Under the question's title, in the words the single removal uses, for all bots together. Null while it is being read. */
  readonly body: ReactNode | null;
  /** What it changes couldn't be read: Remove stays off. */
  readonly failed: {
    readonly message: string;
    readonly retry: () => void;
  } | null;
  /** Removes one bot with the single removal's own call. Rejects with an Error whose message is shown. */
  readonly remove: (bot: ConnectorUsageBot) => Promise<void>;
}

export type UseServiceBulkRemoval = (input: {
  readonly usedBy: ConnectorUse;
  readonly bots: readonly ConnectorUsageBot[];
  /** The question is open. Read nothing before. */
  readonly open: boolean;
}) => ServiceBulkRemoval;
