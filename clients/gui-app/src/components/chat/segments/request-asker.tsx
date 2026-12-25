import type { ReactNode } from "react";
import {
  externalSenderName,
  outsidePlaceLabel,
} from "@/components/chat/external-sender-label";
import { useOutsideAsk } from "@/components/chat/segments/use-request-session";
import { placeName } from "@/components/task-bots/bot-channels/listening/listening-names";
import { ExternalProviderMark } from "@/components/task-bots/external-provider-mark";
import { Button } from "@/components/ui/button";
import { useOpenLink } from "@/lib/links/open-link";

/**
 * Who asked for what a request is about, where somebody did in Discord:
 * "Priya K asked for it in #web", which opens the message there.
 */
export function RequestAsker(props: {
  /** The outside message the request answers. */
  readonly messageId: string | null;
}): ReactNode {
  const ask = useOutsideAsk(props.messageId);
  if (ask?.sender.provider !== "discord") return null;
  const { place, sender } = ask;
  const { kind, url } = place;
  const where = placeName(
    kind === "direct" ? "" : outsidePlaceLabel(place, sender.provider),
    kind,
  );
  return (
    <p className="m-0 min-w-0 text-ui-sm wrap-anywhere">
      {externalSenderName(sender)} asked for it in{" "}
      <span className="inline-flex max-w-full items-center gap-1.5 align-bottom">
        <ExternalProviderMark provider={sender.provider} />
        {url === null ? (
          <span className="min-w-0 truncate">{where}</span>
        ) : (
          <PlaceLink url={url} where={where} />
        )}
      </span>
    </p>
  );
}

function PlaceLink(props: {
  readonly url: string;
  readonly where: string;
}): ReactNode {
  const openLink = useOpenLink();
  return (
    <Button
      type="button"
      variant="link"
      size="inline"
      className="min-w-0"
      onClick={(event) => void openLink(props.url, "app", event)}
    >
      <span className="truncate">{props.where}</span>
    </Button>
  );
}
