import { useMemo, type ReactNode } from "react";
import {
  ThreadStartAnswerContext,
  type ThreadStartTile,
} from "@/components/courier/thread-start-tile-context";
import { useThreadStartRead } from "@/components/courier/use-thread-start";

/**
 * Reads the start of the thread a chat tile shows once, and hands that one
 * answer to everything drawn inside the tile: the header and the opening
 * line, in either view, show the same answer from the same read.
 */
export function ThreadStartTileScope(props: {
  readonly taskId: string;
  readonly chatId: string;
  readonly tile: ThreadStartTile;
  readonly visible: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const { taskId, chatId, tile, visible } = props;
  const { start, message } = useThreadStartRead({
    taskId,
    chatId,
    tile,
    visible,
  });
  const answer = useMemo(
    () => ({ chatId, start, message }),
    [chatId, message, start],
  );
  return (
    <ThreadStartAnswerContext value={answer}>
      {props.children}
    </ThreadStartAnswerContext>
  );
}
