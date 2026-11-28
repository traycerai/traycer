import type { ReactNode } from "react";
import {
  botAppearanceSchema,
  type BotAppearance,
} from "@traycer/protocol/host/bot/schemas";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { BotMascotFrame } from "@/components/bots/bot-mascot-frame";
import type { IdentityAvatarSize } from "@/components/bots/bot-mascot-frame";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { botMascot, MASCOT_AT_REST } from "@/lib/bots/mascot-mark";
import { cn } from "@/lib/utils";

/** A bot's mascot; a thread passes its bot's id and look. */
export function TaskBotAvatar(props: {
  readonly chatId: string;
  readonly appearance: ChatAppearance | undefined;
  readonly size: IdentityAvatarSize;
}): ReactNode {
  return (
    <BotMascotFrame
      mascot={botMascot(props.chatId, drawableLook(props.appearance), false)}
      pose={MASCOT_AT_REST}
      size={props.size}
      testId={`task-bot-mascot-${props.chatId}`}
    />
  );
}

/** The look a chat names, when it names one this build can draw. */
function drawableLook(
  appearance: ChatAppearance | undefined,
): BotAppearance | null {
  if (appearance === undefined) return null;
  const parsed = botAppearanceSchema.safeParse(appearance);
  return parsed.success ? parsed.data : null;
}

/** A section's uppercase label, its count and, when given, its action. */
export function PanelGroupHeading(props: {
  readonly label: string;
  readonly count: number | null;
  readonly action: ReactNode;
}): ReactNode {
  return (
    <div className="flex min-h-7 items-center gap-1.5 px-2 pt-2.5 pb-1 text-ui-xs tracking-wider text-muted-foreground uppercase">
      <span className="truncate">{props.label}</span>
      {props.count === null ? null : (
        <span className="tracking-normal normal-case tabular-nums">
          {String(props.count)}
        </span>
      )}
      {props.action === null ? null : (
        <span className="ms-auto flex shrink-0">{props.action}</span>
      )}
    </div>
  );
}

/** A small icon control, for a heading's plus and a row's hover actions. */
export function PanelIconButton(props: {
  readonly label: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <TooltipWrapper
      label={props.label}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={props.label}
        onClick={(event) => {
          event.stopPropagation();
          props.onClick();
        }}
      >
        {props.children}
      </Button>
    </TooltipWrapper>
  );
}

/** A two-line list row: lead, title over a quieter line, and a right column. */
export function PanelRow(props: {
  readonly lead: ReactNode;
  readonly title: ReactNode;
  readonly bold: boolean;
  readonly subtitle: ReactNode;
  readonly right: ReactNode;
  readonly active: boolean;
  readonly onClick: () => void;
  readonly testId: string | undefined;
}): ReactNode {
  return (
    <button
      type="button"
      data-testid={props.testId}
      className={cn(
        "flex w-full min-w-0 items-start gap-2.5 rounded-lg px-2 py-1.5 text-start outline-none hover:bg-foreground/6 focus-visible:ring-3 focus-visible:ring-ring/50",
        props.active && "bg-foreground/6",
      )}
      onClick={props.onClick}
    >
      {props.lead === null ? null : (
        <span className="mt-0.5 flex shrink-0 text-muted-foreground">
          {props.lead}
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          className={cn(
            "min-w-0 truncate text-ui-sm text-foreground",
            props.bold && "font-semibold",
          )}
        >
          {props.title}
        </span>
        {props.subtitle === null ? null : (
          <span className="flex min-w-0 items-center gap-1 truncate text-ui-xs text-muted-foreground">
            {props.subtitle}
          </span>
        )}
      </span>
      {props.right === null ? null : (
        <span className="mt-0.5 flex shrink-0 items-center gap-1.5 text-ui-xs text-muted-foreground tabular-nums">
          {props.right}
        </span>
      )}
    </button>
  );
}

export function PanelEmpty(props: { readonly text: string }): ReactNode {
  return (
    <p className="px-2 py-3 text-ui-xs text-muted-foreground">{props.text}</p>
  );
}
