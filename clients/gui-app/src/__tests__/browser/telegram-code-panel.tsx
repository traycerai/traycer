import { useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { Dialog } from "radix-ui";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { PromotableModalFrame } from "@/components/layout/dialogs/promotable-modal-frame";
import { TelegramSetupActions } from "@/components/task-bots/bot-channels/telegram-setup-actions";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { BotTelegram } from "@/hooks/bot-connectors/use-bot-telegram";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

const NOTHING = (): void => undefined;
const NOW = Date.now();
const HOUR_MS = 3_600_000;

const WAITING: BotTelegram = {
  standing: { kind: "waiting" },
  reading: false,
  removalRead: "ready",
  isFetchedAfterMount: true,
  unread: null,
  unreadSinceMount: null,
  notices: [],
  canEdit: true,
  code: {
    url: "https://t.me/newbot/fixture",
    setupId: "setup",
    endsAt: NOW + HOUR_MS,
    setupEndsAt: NOW + HOUR_MS,
    claimedAt: NOW,
  },
  claiming: false,
  busy: false,
  finishing: false,
  removing: false,
  openCode: () => Promise.resolve(null),
  tryAnyway: () => Promise.resolve(null),
  renewCode: NOTHING,
  plainLink: () => Promise.resolve("https://t.me/newbot/fixture"),
  needApp: NOTHING,
  cancel: NOTHING,
  finish: NOTHING,
  dismiss: NOTHING,
  dismissWith: NOTHING,
  setEnabled: NOTHING,
  enableGroups: NOTHING,
  remove: NOTHING,
};

/** A row as wide as Settings, with a bot's Telegram setup that waits. */
export function SettingsRow(): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex w-full items-center justify-between gap-4 self-start p-6">
      <span>Waiting for Telegram</span>
      <span className="flex items-center gap-2">
        <TelegramSetupActions
          telegram={WAITING}
          press={{
            open,
            press: () => setOpen(true),
            getApp: NOTHING,
            close: () => setOpen(false),
          }}
          locked={false}
        />
      </span>
    </div>
  );
}

const runner = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

const root = document.getElementById("root");
if (root === null) throw new Error("The page has no root.");
createRoot(root).render(
  <QueryClientProvider client={createPageQueryClient()}>
    <RunnerHostProvider runnerHost={runner}>
      <TooltipProvider>
        <Dialog.Root open modal>
          <PromotableModalFrame
            icon={null}
            title="Settings"
            contentClassName="h-[80vh] w-[80vw] max-w-[min(95vw,80rem)] max-md:h-safe-dvh max-md:w-safe-dvw max-md:max-w-none max-md:rounded-none"
            dataAttributes={{}}
            headerActions={null}
            promote={null}
            closeTestId="close"
            onClose={NOTHING}
            onEscapeKeyDown={NOTHING}
            focusOnOpen
          >
            <SettingsRow />
          </PromotableModalFrame>
        </Dialog.Root>
      </TooltipProvider>
    </RunnerHostProvider>
  </QueryClientProvider>,
);
