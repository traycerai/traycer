import { toast } from "sonner";
import type { BotTelegram } from "@/hooks/bot-connectors/use-bot-telegram";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { writeClipboardTextWhenReady } from "@/lib/native-clipboard";

/** Copies a link that creates the bot and, unlike the code, names no person. */
export function useCopyTelegramLink(telegram: BotTelegram): () => void {
  const clipboard = useClipboardCopy({
    resetMs: 0,
    onSuccess: () => toast.success("Copied"),
    onError: () => toast.error("Couldn’t copy the link. Try again."),
  });
  return () =>
    clipboard.copyWith(() => writeClipboardTextWhenReady(telegram.plainLink()));
}
