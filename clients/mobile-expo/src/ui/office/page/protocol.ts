import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type {
  CommGraphEvent,
  CommGraphHostState,
} from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphAgentNode } from "@/lib/comm-graph/comm-graph-model";
import type { CommGraphTimeCursor } from "@/lib/comm-graph/comm-graph-timeline";
import type { AgentActivityTier } from "@/lib/epic-selectors";
import type { CommGraphTileViewState } from "@/stores/epics/canvas/types";
import type { OfficeViewId } from "@/lib/comm-graph/office/office-types";
import type { SharedCommand } from "../../tools/page/types";

export type AgentMark = "bot" | "thread" | "agent" | null;

export interface AgentLook {
  readonly mark: AgentMark;
  /** A bot's saved face. Null draws the one its id determines. */
  readonly appearance: ChatAppearance | null;
}

/** All the page knows of the task besides what its agents said. */
export interface OfficeFacts {
  readonly agents: readonly CommGraphAgentNode[];
  readonly looks: Readonly<Record<string, AgentLook>>;
  readonly activity: Readonly<Record<string, AgentActivityTier>>;
  /** Agents with an unread notice, as `attention:<id>` or `failure:<id>`. */
  readonly flags: readonly string[];
  readonly hostNames: Readonly<Record<string, string>>;
}

/** The recorded exchanges, which only ever grow. */
export interface OfficeLog {
  readonly events: readonly CommGraphEvent[];
  readonly hosts: readonly CommGraphHostState[];
  readonly initialHistoryCaughtUp: boolean;
  readonly lastArrival: CommGraphEvent | null;
}

export interface PageOptions {
  readonly taskId: string;
  readonly view: CommGraphTileViewState;
  /** The office a person without a choice of their own sees. */
  readonly defaultOffice: OfficeViewId;
}

/** App to page. */
export type Command =
  | SharedCommand
  | { readonly type: "facts"; readonly facts: OfficeFacts }
  /** Only the events the page does not hold yet. */
  | { readonly type: "log"; readonly log: OfficeLog; readonly fresh: boolean }
  | { readonly type: "detailsClosed" };

/** What the person tapped. */
export type DetailsOf =
  | { readonly kind: "agent"; readonly agentId: string }
  | { readonly kind: "pair"; readonly agentIds: readonly [string, string] };

/** Page to app. */
export type PageEvent =
  | { readonly type: "view"; readonly view: CommGraphTileViewState }
  | {
      readonly type: "details";
      readonly of: DetailsOf;
      /** The moment playback stands at. Null while it follows what happens. */
      readonly until: CommGraphTimeCursor | null;
    };
