import { useEffect, useEffectEvent, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { LinkQrCode } from "@/components/settings/panels/link-phone-qr-tile";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type {
  BotTelegram,
  TelegramCode,
} from "@/hooks/bot-connectors/use-bot-telegram";
import { useTelegramInstalledQuery } from "@/hooks/bot-connectors/use-telegram-installed-query";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { useOpenLink } from "@/lib/links/open-link";
import { BotEditorOverlay } from "../bot-editor-overlay";
import { ChannelTitle } from "./channel-row";
import { ChannelSubmenu } from "./channel-submenu";

const MINUTE_MS = 60_000;
/** Between two codes, whatever the two clocks say. */
const SOONEST_RENEWAL_MS = MINUTE_MS;
const LATEST_RENEWAL_MS = 9 * MINUTE_MS;
/** Between two tries, while a code that can be renewed isn't. */
const RENEWAL_RETRY_MS = 25_000;

/** Telegram's panel: beside its anchor in a window, a sheet on a phone. */
export function TelegramPanel(props: {
  /** Null while its row is being drawn, and unused for a sheet. */
  readonly anchor: HTMLElement | null;
  readonly title: ReactNode;
  readonly onClose: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const sheet = useBotEditorSheet();
  if (sheet)
    return (
      <BotEditorOverlay title={props.title} onClose={props.onClose}>
        {props.children}
      </BotEditorOverlay>
    );
  return props.anchor === null ? null : (
    <ChannelSubmenu
      anchor={props.anchor}
      name="Telegram"
      title={props.title}
      footer={null}
      onClose={props.onClose}
    >
      {props.children}
    </ChannelSubmenu>
  );
}

/** A link to scan with a phone, or a place for one that is on its way. */
export function TelegramScan(props: {
  readonly text: string;
  readonly url: string | null;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="flex flex-col items-center gap-4 py-2">
      <p className="text-center text-ui font-medium text-foreground">
        {props.text}
      </p>
      <div className="relative aspect-square w-full max-w-62">
        {props.url === null ? (
          <Skeleton className="flex size-full items-center justify-center">
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          </Skeleton>
        ) : (
          <LinkQrCode url={props.url} label={props.text} />
        )}
      </div>
      {props.children}
    </div>
  );
}

/** A minute before the code ends: a later claim would start another setup. */
function renewsIn({ claimedAt, endsAt }: TelegramCode): number {
  const lasts = Math.min(endsAt - MINUTE_MS - claimedAt, LATEST_RENEWAL_MS);
  return claimedAt + Math.max(lasts, SOONEST_RENEWAL_MS) - Date.now();
}

/**
 * The code that creates a bot's Telegram bot. While it is on screen a new one
 * takes its place before it ends, for as long as the setup lasts; one already
 * scanned keeps working.
 */
export function TelegramCodePanel(props: {
  readonly telegram: BotTelegram;
  readonly anchor: HTMLElement | null;
  readonly onClose: () => void;
}): ReactNode {
  const { anchor } = props;
  const { code, renewCode } = props.telegram;
  const openLink = useOpenLink();
  const installed = useTelegramInstalledQuery();
  const renew = useEffectEvent(renewCode);
  useEffect(() => {
    if (code === null || code.endsAt >= code.setupEndsAt) return;
    const attempt = (): void => {
      renew();
      timer = window.setTimeout(attempt, RENEWAL_RETRY_MS);
    };
    let timer = window.setTimeout(attempt, Math.max(0, renewsIn(code)));
    return () => window.clearTimeout(timer);
  }, [code]);
  useEffect(() => {
    const controls = anchor?.parentElement;
    return () => {
      // The setup ended with the focus in here, and the row has other controls.
      if (anchor?.isConnected === false)
        controls?.querySelector("button")?.focus({ preventScroll: true });
    };
  }, [anchor]);
  return (
    <TelegramPanel
      anchor={anchor}
      title={<ChannelTitle provider="telegram" />}
      onClose={props.onClose}
    >
      <TelegramScan
        text="Scan to create your Telegram bot"
        url={code === null ? null : code.url}
      >
        {installed.data === true ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={code === null}
            onClick={() => {
              if (code !== null) void openLink(code.url, "auth", null);
            }}
          >
            Open on this computer
            <ArrowUpRight aria-hidden />
          </Button>
        ) : null}
      </TelegramScan>
    </TelegramPanel>
  );
}
