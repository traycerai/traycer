import { plural } from "./task-move-dependencies";
import type { MoveFacts } from "./task-move-facts";
import type { TaskMoveRefusalCode } from "@traycer/protocol/host/epic/task-move-cloud";

export {
  INITIAL_MOVE_CHOICES,
  namesOf,
  type MoveChat,
  type MoveChoices,
  type MoveDestinationAccess,
  type MoveDirection,
  type MoveInputs,
  type SourceComputer,
  type TargetComputer,
} from "./task-move-facts";

export type MovePlaceLabel =
  | { readonly kind: "team" | "personal" | "person"; readonly name: string }
  | { readonly kind: "loading" };

export function teamPlace(
  name: string | null | undefined,
): MovePlaceLabel | null {
  if (name === undefined) return { kind: "loading" };
  return name ? { kind: "team", name } : null;
}

export function personalMovePlace(
  userId: string,
  viewerId: string,
  names: ReadonlyMap<string, string>,
): MovePlaceLabel | null {
  if (!userId) return null;
  if (userId === viewerId) return { kind: "personal", name: "Personal" };
  const name = names.get(userId);
  return name ? { kind: "person", name } : null;
}

export function listWords(words: ReadonlyArray<string>): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

export function taskMoveRefusalSentence(
  code: TaskMoveRefusalCode,
  teamName: string,
): string {
  switch (code) {
    case "NOT_OWNER":
      return "Only the task's owner can move it.";
    case "ADMIN_REQUIRED":
      return "Only an Admin of the team that owns this task can move it.";
    case "SEAT_REQUIRED":
      return `You need an Admin or Editor seat in ${teamName} to move a task there.`;
    case "PLAN_REQUIRED":
      return `${teamName} needs a paid plan to take this task.`;
    case "CO_OWNER_OUTSIDE_TEAM":
      return `A co-owner of this task is not in ${teamName}. Add them to ${teamName} or remove them as owner, then move.`;
    case "TASK_MOVING":
      return "This task already has a move or a request in progress. Cancel it first, or wait for it to end.";
    case "TASK_LOCAL_ONLY":
      return "Open this task once, then move it.";
    case "TARGET_HOST_INVALID":
      return "That computer can't take this task. Pick another one.";
    case "CANCEL_NOT_ALLOWED":
      return "This move can't be cancelled now.";
    case "NOT_RECIPIENT":
      return "Only the person asked can answer this request.";
    case "MOVE_ENDED":
      return "This move has already ended.";
    case "FEATURE_OFF":
      return "Moving tasks isn't available yet.";
    case "CHAT_NOT_MOVABLE":
      return "A bot can't move right now. Check the list below, then try again.";
    case "TOO_MANY_CHATS":
      return "This task has more than 1,000 chats. A task this large can't be moved yet.";
    case "UNKNOWN":
      return "This task can't be moved right now.";
  }
}

const REQUEST_REFUSAL_SENTENCES: Readonly<
  Partial<Record<TaskMoveRefusalCode, (teamName: string) => string>>
> = {
  MOVE_ENDED: () => "This request is no longer open.",
  NOT_RECIPIENT: (teamName) =>
    `You can’t answer this request. It was sent to someone else, or you are no longer in ${teamName}.`,
  ADMIN_REQUIRED: () =>
    "The person who asked can no longer move this task. Ask a team Admin to send it again.",
};

/** Whether `code` means the request is no longer this person's to answer. */
export function endsTaskMoveRequest(code: TaskMoveRefusalCode): boolean {
  return code in REQUEST_REFUSAL_SENTENCES;
}

export function taskMoveRequestRefusalSentence(
  code: TaskMoveRefusalCode,
  teamName: string,
): string {
  return (
    REQUEST_REFUSAL_SENTENCES[code]?.(teamName) ??
    taskMoveRefusalSentence(code, teamName)
  );
}

export function savedOn(date: number | null): string {
  if (date === null) return "as saved";
  return `as saved on ${savedDate(date)}`;
}

export function savedDate(date: number): string {
  const saved = new Date(date);
  return saved.toLocaleString("en-GB", {
    year:
      saved.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function dirty(
  folder: MoveFacts["work"][number]["folders"][number],
): boolean {
  return folder.uncommittedFiles > 0 || folder.unpushedCommits > 0;
}

export function onlyViewerBots(facts: MoveFacts): boolean {
  return (
    facts.otherPrivateChats === 0 &&
    facts.trees.every((tree) => tree.owner === "viewer")
  );
}

export function staySummary(facts: MoveFacts) {
  const source = facts.now.owners?.[0];
  const others = facts.otherPrivateChats ?? 0;
  const shared = others > 0 || facts.trees.some((t) => t.owner === "other");
  const fallback = shared ? "Stays behind" : "Stays with you";
  const peopleKeepBots = facts.trees.some(
    (tree) =>
      tree.owner !== "source-team" &&
      tree.fate.kind === "stays" &&
      tree.fate.reason === "choice",
  );
  let title = fallback;
  if (source?.kind === "team" && source.name)
    title = peopleKeepBots ? "Stays" : `Stays in ${source.name}`;
  const folders = facts.work.flatMap((c) => c.folders).filter(dirty);
  const computers = facts.work.map((c) => c.label ?? "another computer");
  const files = computers.length
    ? `Bot folders and files on ${computers.length > 2 ? String(computers.length) + " computers" : listWords(computers)}`
    : null;
  const privateCount =
    others > 0
      ? plural(
          others,
          "private chat stays with its owner",
          "private chats stay with their owners",
        )
      : null;
  return { title, folders, files, privateCount, others, peopleKeepBots };
}
