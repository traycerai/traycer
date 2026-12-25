import { useState } from "react";
import type { BotTelegram } from "@/hooks/bot-connectors/use-bot-telegram";
import { useTelegramInstalledQuery } from "@/hooks/bot-connectors/use-telegram-installed-query";
import { analyticsPlatform } from "@/lib/analytics";
import { useOpenLink } from "@/lib/links/open-link";
import { isMobileApp } from "@/lib/mobile-app";

const STORE_URLS = {
  android:
    "https://play.google.com/store/apps/details?id=org.telegram.messenger",
  ios: "https://apps.apple.com/app/telegram-messenger/id686449807",
} as const;

export interface TelegramCodePress {
  /** The code is to be drawn, in `TelegramCodePanel`. */
  readonly open: boolean;
  /**
   * Starts a setup, or returns to the one that waits: the code on a computer,
   * Telegram itself on a phone. `overLimit` goes past the number of bots
   * Telegram lets a person make.
   */
  readonly press: (overLimit: boolean) => void;
  /** Opens the phone's store on Telegram; the setup waits meanwhile. */
  readonly getApp: () => void;
  readonly close: () => void;
}

export function useTelegramCodePress(telegram: BotTelegram): TelegramCodePress {
  const openLink = useOpenLink();
  const installed = useTelegramInstalledQuery();
  const [shown, setShown] = useState(false);
  // A code that ended takes its panel with it, so that the next one, which may
  // be for someone else's setup, opens nothing here.
  const drawn = telegram.claiming || telegram.code !== null;
  if (shown && !drawn) setShown(false);

  const code = (overLimit: boolean) =>
    overLimit ? telegram.tryAnyway() : telegram.openCode();
  return {
    open: shown && drawn,
    press: (overLimit) => {
      if (!isMobileApp()) {
        setShown(true);
        void code(overLimit);
        return;
      }
      if (installed.data === false) {
        telegram.needApp();
        return;
      }
      void code(overLimit).then((made) => {
        if (made !== null) void openLink(made.url, "auth", null);
      });
    },
    getApp: () => {
      void telegram.openCode();
      void openLink(
        analyticsPlatform() === "android" ? STORE_URLS.android : STORE_URLS.ios,
        "app",
        null,
      );
    },
    close: () => setShown(false),
  };
}
