import type { ChatState } from "./Avatar";
import {
  botLines,
  DEFAULT_VIEW,
  workerLines,
  type ChatLine,
  type Line,
  type TaskModel,
} from "../../task/lists";

export function stateOf(line: ChatLine): ChatState {
  if (line.asks !== null) return "needs-you";
  if (line.failed) return "failed";
  if (line.activity === "working") return "working";
  if (line.activity === "waiting") return "waiting";
  return line.unread ? "unread" : null;
}

/**
 * Every bot in the person's order, then the threads and workers that are open
 * on this phone or wait on the person.
 */
export function switcherLines(
  model: TaskModel,
  open: ReadonlySet<string>,
): readonly Line[] {
  const chats = [
    ...botLines(model, DEFAULT_VIEW),
    ...workerLines(model, DEFAULT_VIEW),
  ].filter((line) => line.type === "chat");
  const bots = chats.filter((line) => line.role === "bot");
  const others = chats
    .filter(
      (line) =>
        line.role !== "bot" && (open.has(line.id) || line.asks !== null),
    )
    .map((line) => ({ ...line, depth: 0 }));
  return others.length === 0
    ? bots
    : [
        ...bots,
        { type: "heading", key: "open", title: "Open chats", count: null },
        ...others,
      ];
}
