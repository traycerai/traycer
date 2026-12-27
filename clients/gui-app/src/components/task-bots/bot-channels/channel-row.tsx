import { useChannelDestination } from "./channel-destination";
import { useRef, useId, type ReactNode } from "react";
import { Check, ChevronRight, Copy } from "lucide-react";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import type { BotChannelProvider } from "@traycer/protocol/environment/connector-bot-settings";
import { ConnectorMarkImage } from "@/components/settings/environment/connector-mark";
import { ExternalProviderMark } from "@/components/task-bots/external-provider-mark";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import type { ServicePause } from "@/hooks/bot-connectors/use-bot-places";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { cn } from "@/lib/utils";
import type { MentionProvider } from "./mention-model";

export type ChannelService = BotChannelProvider | MentionProvider | "gitlab";

export function ChannelTitle(props: {
  readonly provider: ChannelService;
}): ReactNode {
  return (
    <span className="flex items-center gap-2 text-ui-sm font-medium text-foreground">
      <span aria-hidden className="contents">
        <ConnectorMarkImage
          id={props.provider}
          className="size-3.5"
          fallback={<ExternalProviderMark provider={props.provider} />}
        />
      </span>
      {connectorProviderLabel(props.provider)}
    </span>
  );
}

/** What a row opens when it is pressed. */
export interface ChannelRowMenu {
  /** Shared by every row for the bot in this service. */
  readonly pause?: ServicePause | null;
  readonly expanded: boolean;
  readonly disabled: boolean;
  /** Takes the open row's button: the menu hangs from it. */
  readonly setAnchor: (element: HTMLButtonElement | null) => void;
  readonly onPress: () => void;
}

function RowButton(
  props: ChannelRowMenu & { readonly provider: ChannelService },
): ReactNode {
  const { provider, expanded } = props;
  return (
    <button
      type="button"
      data-check-mention=""
      className="flex items-center gap-1 text-left outline-none after:absolute after:inset-0 after:rounded-lg hover:after:bg-foreground/5 focus-visible:after:ring-2 focus-visible:after:ring-ring aria-expanded:after:bg-foreground/6"
      aria-label={connectorProviderLabel(provider)}
      aria-current={expanded}
      aria-expanded={expanded}
      ref={expanded ? props.setAnchor : undefined}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      <ChannelTitle provider={provider} />
      <ChevronRight
        aria-hidden
        className="size-3.5 shrink-0 text-muted-foreground"
      />
    </button>
  );
}

/**
 * One service: its mark and name, then whatever `children` draws. The name's
 * button covers the row, so a control among `children` must be `relative` to
 * sit above it.
 */
export function ChannelRow(props: {
  readonly provider: ChannelService;
  readonly menu: ChannelRowMenu | null;
  readonly children: ReactNode;
}): ReactNode {
  const { menu, provider } = props;
  const row = useRef<HTMLDivElement>(null);
  useChannelDestination(provider, null, row, undefined);
  return (
    <div
      ref={row}
      tabIndex={-1}
      className="relative flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 p-3 pointer-coarse:min-h-11"
    >
      {menu === null ? (
        <ChannelTitle provider={provider} />
      ) : (
        <RowButton {...menu} provider={provider} />
      )}
      {props.children}
    </div>
  );
}

/** Between the name and the switch; on a phone, a line of its own below. */
export function ChannelRowDetails(props: {
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="order-last flex min-w-0 basis-full flex-wrap items-center gap-1 sm:order-none sm:flex-1 sm:basis-0 sm:justify-end">
      {props.children}
    </div>
  );
}

export function ChannelSwitch(props: {
  readonly provider: ChannelService;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onChange: (on: boolean) => void;
}): ReactNode {
  const id = useId();
  return (
    // The label is the finger's target; the switch keeps its size.
    <label
      htmlFor={id}
      className="relative ml-auto flex shrink-0 items-center justify-end pointer-coarse:-my-3 pointer-coarse:min-h-11 pointer-coarse:min-w-11"
    >
      <Switch
        id={id}
        data-check-mention=""
        aria-label={connectorProviderLabel(props.provider)}
        checked={props.checked}
        disabled={props.disabled}
        onCheckedChange={props.onChange}
      />
    </label>
  );
}

/** What a person types to reach the bot. */
export function TypedText(props: { readonly text: string }): ReactNode {
  const phone = useBotEditorSheet();
  const clipboard = useClipboardCopy({
    resetMs: 2000,
    onSuccess: null,
    onError: null,
  });
  return (
    <span className="flex min-w-0 items-center gap-0.5">
      <span className="min-w-0 text-ui-xs wrap-anywhere">{props.text}</span>
      <span className={cn("relative flex shrink-0", phone && "-my-2.5")}>
        <Button
          type="button"
          variant="ghost"
          size={phone ? "icon-sm-touch" : "icon-xs"}
          aria-label={clipboard.copied ? "Copied" : `Copy ${props.text}`}
          onClick={() => clipboard.copy(props.text)}
        >
          {clipboard.copied ? <Check aria-hidden /> : <Copy aria-hidden />}
        </Button>
      </span>
    </span>
  );
}
