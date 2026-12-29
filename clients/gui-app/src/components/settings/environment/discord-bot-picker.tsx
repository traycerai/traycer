import type { ReactNode } from "react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ServiceBotList } from "./service-bot-list";
import { Button } from "@/components/ui/button";
import { ConnectorLine } from "./connector-list-row";
import type { DiscordListing } from "./discord-connection-model";

export function DiscordBotPicker(props: {
  readonly picker: DiscordListing["picker"];
  readonly locked: boolean;
}): ReactNode {
  const { picker } = props;
  const { bots, retry } = picker;
  const pick = (next: () => void) => () => {
    if (!picker.open) return;
    picker.onOpenChange(false);
    next();
  };
  return (
    <Dialog open={picker.open} onOpenChange={picker.onOpenChange}>
      <DialogContent
        className="sm:max-w-lg"
        aria-describedby={undefined}
        returnFocusTo={picker.opener}
      >
        <ServiceBotList
          service="Discord"
          notice={bots === null ? <BotsUnread retry={retry} /> : null}
          bots={(bots ?? []).map((bot) => ({
            ...bot,
            disabled: props.locked,
            onPick: pick(() => picker.onPick(bot)),
          }))}
          onNewBot={bots === null ? null : pick(picker.onNewBot)}
        />
      </DialogContent>
    </Dialog>
  );
}

function BotsUnread(props: { readonly retry: (() => void) | null }): ReactNode {
  const { retry } = props;
  return (
    <div role="status" className="flex min-h-11 items-center gap-3 px-3 py-2.5">
      {retry === null ? (
        <ConnectorLine tone="busy">Loading bots</ConnectorLine>
      ) : (
        <>
          <ConnectorLine tone="failed">Couldn't load bots.</ConnectorLine>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="ml-auto"
            onClick={retry}
          >
            Retry
          </Button>
        </>
      )}
    </div>
  );
}
