import type { TelegramSetupStanding } from "@/hooks/bot-connectors/use-bot-telegram";
import type { ServiceRowStatus } from "./service-row";

/** The line under Telegram's name until the bot is connected. */
export function telegramSetupStatus(
  standing: TelegramSetupStanding,
): ServiceRowStatus {
  switch (standing.kind) {
    case "waiting":
      return { text: "Waiting for Telegram", tone: "waiting" };
    case "ran_out":
      return { text: "The code ran out.", tone: "plain" };
    case "unfinished":
      return { text: "Created in Telegram, not connected.", tone: "failed" };
    case "gone":
      return { text: "Deleted in Telegram", tone: "plain" };
    case "no_app":
      return { text: "Telegram isn’t on this phone", tone: "plain" };
    case "no_code":
      return { text: "Couldn’t make a code.", tone: "failed" };
    case "limit":
      return {
        text: `You have ${standing.count} Telegram bots. Delete one in Telegram first.`,
        tone: "failed",
      };
  }
}
