import type { CommGraphSortKey } from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphTimeCursor } from "@/lib/comm-graph/comm-graph-timeline";
import type {
  OfficeAgentInput,
  OfficeAppearance,
} from "@/lib/comm-graph/office/office-types";

const APPEARANCE: OfficeAppearance = {
  skin: "#e0b08a",
  hair: "#3a2a1a",
  hairStyle: 0,
  shirt: "#3b6fd6",
  pants: "#22262b",
  accent: "#7fd6ff",
};

/** An agent of no host, created at 0, with whatever a case says otherwise. */
export function officeAgent(
  overrides: Partial<OfficeAgentInput> & { readonly id: string },
): OfficeAgentInput {
  return {
    name: overrides.id,
    kind: "chat",
    hostId: null,
    archivedAt: null,
    modelTier: "medium",
    harnessId: null,
    model: null,
    parentId: null,
    archived: false,
    createdAt: 0,
    appearance: APPEARANCE,
    ...overrides,
  };
}

/** A position at a time, before every message of that millisecond. */
export function positionAt(timestamp: number): CommGraphTimeCursor {
  return { timestamp, hostId: "", id: 0 };
}

/** Since when each of `ids` has been there, for ones there from the start. */
export function shownFromTheStart(
  ids: Iterable<string>,
): ReadonlyMap<string, CommGraphSortKey> {
  return new Map(Array.from(ids, (id) => [id, positionAt(0)]));
}
