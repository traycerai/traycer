import type { ChatService } from "@traycer/protocol/environment/connector-chat-services";
import { mentionText, type MentionService } from "./mention-model";
import type { ServiceRowStatus } from "./service-row";
import type { MentionNames } from "./use-mention-names";

/** What the bot answers to there: "@traycerai Reviewer". Null while unread. */
export function linearHandle(
  service: MentionService,
  names: Pick<MentionNames, "display" | "failed">,
): string | null {
  const handles = new Set(
    service.workspaces.flatMap((workspace) =>
      names.failed.has(workspace.id)
        ? []
        : (mentionText("linear", names.display(workspace)) ?? []),
    ),
  );
  return handles.size === 0 ? null : [...handles].join(", ");
}

/** The teams whose every comment the bot gets, said after its handle. */
function everyComment(teams: readonly string[]): string {
  if (teams.length === 0) return "";
  const [name] = teams;
  const where =
    teams.length > 1
      ? `${teams.length.toLocaleString()} teams`
      : name || "a team";
  return ` · all comments in ${where}`;
}

/** The line under Linear's name while the bot is there. */
export function linearStatus(
  handle: string | null,
  /** The bot's name is being read or registered. */
  waiting: boolean,
  service: ChatService | null,
): ServiceRowStatus {
  if (handle !== null)
    return {
      text: `${handle}${everyComment(service?.everything ?? [])}`,
      tone: "plain",
    };
  return waiting
    ? { text: "", tone: "waiting" }
    : { text: "Name unavailable", tone: "plain" };
}
