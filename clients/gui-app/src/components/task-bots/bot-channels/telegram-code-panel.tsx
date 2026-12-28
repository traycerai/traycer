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
import { useCopyTelegramLink } from "@/hooks/bot-connectors/use-copy-telegram-link";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import type { LinkKind } from "@/lib/links/link-kind";
import { useOpenLink } from "@/lib/links/open-link";
import { BotEditorOverlay } from "../bot-editor-overlay";
import { ChannelTitle } from "./channel-row";
import { ChannelSubmenu } from "./channel-submenu";

const SCAN = "Or scan with your phone";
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

/** A link into Telegram, for this computer or a phone; null while it is made. */
export function TelegramScan(props: {
  readonly title: string;
  readonly url: string | null;
  readonly kind: LinkKind;
  /** What stands beside the button that opens the link. */
  readonly children: ReactNode;
}): ReactNode {
  const { kind, url } = props;
  const openLink = useOpenLink();
  return (
    <div className="flex flex-col items-center gap-4 py-2">
      <p className="text-center text-ui font-medium text-foreground">
        {props.title}
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        <Button
          type="button"
          size="sm"
          disabled={url === null}
          onClick={() => {
            if (url !== null) void openLink(url, kind, null);
          }}
        >
          Open Telegram
          <ArrowUpRight aria-hidden />
        </Button>
        {props.children}
      </div>
      <p className="text-center text-ui-sm text-muted-foreground">{SCAN}</p>
      <div className="relative aspect-square w-full max-w-52">
        {url === null ? (
          <Skeleton className="flex size-full items-center justify-center">
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          </Skeleton>
        ) : (
          <LinkQrCode url={url} label={SCAN} />
        )}
      </div>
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
  const copyLink = useCopyTelegramLink(props.telegram);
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
        title="Create your Telegram bot"
        url={code === null ? null : code.url}
        kind="auth"
      >
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={code === null}
          onClick={copyLink}
        >
          Copy link
        </Button>
      </TelegramScan>
    </TelegramPanel>
  );
}
