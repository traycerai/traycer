import { toast } from "sonner";
import {
  TelegramLinkCancelledError,
  type BotTelegram,
} from "@/hooks/bot-connectors/use-bot-telegram";
import { appLogger } from "@/lib/logger";
import { writeClipboardTextWhenReady } from "@/lib/native-clipboard";

/** Copies a link that creates the bot and, unlike the code, names no person. */
export function useCopyTelegramLink(telegram: BotTelegram): () => void {
  return () => {
    void writeClipboardTextWhenReady(telegram.plainLink()).then(
      () => toast.success("Copied"),
      (error: unknown) => {
        if (error instanceof TelegramLinkCancelledError) return;
        appLogger.error(
          "[clipboard] copying a Telegram link failed",
          {},
          error,
        );
        toast.error("Couldn’t copy the link. Try again.");
      },
    );
  };
}
