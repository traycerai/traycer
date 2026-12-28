import type { ReactNode } from "react";
import { useDropPlaces } from "@/components/chat-role-change/use-drop-places";
import {
  useChatOnComputer,
  type ChatOnComputer,
} from "@/components/chat-role-change/use-offered-places";
import type { NowGroup } from "@/components/migration-lesson/before-now-pairs";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";

/** Says that a worker can be pulled while one can, also a folded one. */
export function PullLine(props: {
  /** What is shown under Now. */
  readonly groups: readonly NowGroup[];
}): ReactNode {
  // A worker whose upper chat is missing stands at the top.
  const chatIds = props.groups.flatMap(({ top, workers }) => [
    top.id,
    ...workers.map(({ chat }) => chat.id),
  ]);
  return useCoarsePointer() ? null : <LineOfFirst chatIds={chatIds} />;
}

/** The line of the first of them that can be pulled. */
function LineOfFirst(props: {
  readonly chatIds: readonly string[];
}): ReactNode {
  const { chatIds } = props;
  const row = useChatOnComputer(chatIds.at(0) ?? null);
  if (chatIds.length === 0) return null;
  const next = <LineOfFirst chatIds={chatIds.slice(1)} />;
  return row === null ? next : <LineOf row={row} otherwise={next} />;
}

function LineOf(props: {
  readonly row: ChatOnComputer;
  readonly otherwise: ReactNode;
}): ReactNode {
  return useDropPlaces(props.row) === null ? (
    props.otherwise
  ) : (
    <p className="text-muted-foreground">Drag a worker to change it</p>
  );
}
