import { useId, type ReactNode } from "react";
import type { BotChannel } from "@traycer/protocol/environment/connector-bot-settings";
import { LinkQrCode } from "@/components/settings/panels/link-phone-qr-tile";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { useOpenLink } from "@/lib/links/open-link";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import type { BotChannelsForm } from "./use-bot-channels-form";

export function TelegramChannel(props: {
  readonly form: BotChannelsForm;
  readonly entry: BotChannel;
  readonly locked: boolean;
  readonly switchLocked: boolean;
}): ReactNode {
  const { form, entry, locked } = props;
  const dmId = useId();
  const phone = useBotEditorSheet();
  const openLink = useOpenLink();
  const clipboard = useClipboardCopy({
    resetMs: 2000,
    onSuccess: null,
    onError: null,
  });
  if (entry.state === "connected" && entry.provider === "telegram") {
    const handle = entry.handle.replace(/^@/u, "");
    return (
      <>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0 truncate">@{handle}</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => clipboard.copy(`https://t.me/${handle}`)}
          >
            {clipboard.copied ? "Copied" : "Copy link"}
          </Button>
        </div>
        <label
          htmlFor={dmId}
          className="flex items-center justify-between gap-3"
        >
          Direct messages
          <Switch
            id={dmId}
            checked={form.installs.telegram?.enabled ?? entry.enabled}
            disabled={props.switchLocked}
            onCheckedChange={(enabled) =>
              form.setInstall(entry, {
                provider: "telegram",
                installKey: entry.installKey,
                enabled,
              })
            }
          />
        </label>
      </>
    );
  }
  const url = form.claimUrl;
  if (url !== null)
    return (
      <div className="flex flex-col items-center gap-3">
        {!phone ? (
          <div className="relative aspect-square w-1/2">
            <LinkQrCode url={url} label="Open Telegram QR code" />
          </div>
        ) : null}
        <Button
          type="button"
          size="sm"
          onClick={() => void openLink(url, "auth", null)}
        >
          Open Telegram
        </Button>
        <span role="status" className="text-ui-xs text-muted-foreground">
          Waiting for Telegram
        </span>
      </div>
    );
  return (
    <>
      <Button
        type="button"
        size="sm"
        className="self-start"
        disabled={locked}
        aria-disabled={form.claimPending}
        onClick={form.pressTelegram}
      >
        Create bot
        {form.claimPending ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
        ) : null}
      </Button>
      {form.claimFailed ? (
        <p role="alert" className="text-ui-xs text-destructive">
          Couldn’t create bot. Try again.
        </p>
      ) : null}
    </>
  );
}
