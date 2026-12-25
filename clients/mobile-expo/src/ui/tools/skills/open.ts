import { readSkillPlaces } from "@/lib/skill-store/skill-store-call";
import type { BotPick } from "@/lib/skill-store/skills-pick";
import {
  armSkillPageOpenIntent,
  armSkillReviewOpenIntent,
  type SkillOpened,
} from "@/stores/tabs/settings-open-intent-store";
import type { ComputerClient } from "../../../client";
import { authService } from "../../auth/session";
import { toast } from "../../parts";
import { fleetOf } from "../../settings/machine/fleet";
import type { Navigator } from "../../shell/navigator";

type Remote = NonNullable<ComputerClient["remote"]>;

/**
 * Opens an environment's Settings › Skills at one skill, at a change waiting
 * on it, or at a version in its history.
 */
export function openSkill(
  go: Navigator,
  computer: ComputerClient,
  environmentId: string,
  skill: { readonly skillId: string; readonly opens: SkillOpened },
): void {
  if (computer.remote !== null) fleetOf(computer).picked.set(environmentId);
  armSkillReviewOpenIntent({ environmentId, ...skill });
  go.openSettings("skills");
}

/** Opens Settings › Skills on the skills one bot gets. */
export async function openBotSkills(
  go: Navigator,
  computer: ComputerClient,
  bot: {
    readonly taskId: string;
    readonly chatId: string;
    /** The computer it runs on, null where its task names none. */
    readonly hostId: string | null;
  },
): Promise<void> {
  const { remote } = computer;
  const pick =
    remote === null ? null : await findBot(remote, bot).catch(() => null);
  if (remote?.signal.aborted) return;
  if (pick === null) {
    toast({ message: "Couldn't open this bot's skills.", tone: "error" });
    return;
  }
  const { environmentId } = pick.environment;
  fleetOf(computer).picked.set(environmentId);
  armSkillPageOpenIntent({
    environmentId,
    opens: { skillsOf: pick, hostId: bot.hostId },
  });
  go.openSettings("skills");
}

/** The search among the task's bots says which environment the bot is in. */
async function findBot(
  { userId, signal }: Remote,
  { taskId, chatId }: { readonly taskId: string; readonly chatId: string },
): Promise<BotPick | null> {
  let cursor: string | null = null;
  do {
    const page = await readSkillPlaces(
      authService,
      userId,
      { query: "", kind: "bots", environmentId: null, taskId },
      cursor,
    );
    signal.throwIfAborted();
    const found = page.rows.find(
      (row): row is BotPick => row.kind === "bot" && row.chatId === chatId,
    );
    if (found !== undefined) return found;
    cursor = page.nextCursor;
  } while (cursor !== null);
  return null;
}
