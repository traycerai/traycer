import { ArrowRight, Check, ChevronDown, Copy, ListStart } from "lucide-react";
import { type ReactNode } from "react";
import { useStore } from "zustand";
import type { ChatNextStepOffer } from "@traycer/protocol/host/agent/gui/chat-next-steps";
import type { ToolInputDetail } from "@traycer/protocol/persistence/epic/content-blocks";
import { Button } from "@/components/ui/button";
import { DrawerContent, DrawerTitle } from "@/components/ui/drawer";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { useMessageTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { useResolvedTheme } from "@/providers/use-resolved-theme";
import { useScopedChatSession } from "./use-open-chat-requests";

export interface LiveNextStepActions {
  readonly canSend: boolean;
  readonly onSend: (setId: string, stepIndex: number, step: string) => void;
  readonly onDismiss: (setId: string) => void;
}

export function NextStepsDrawerContent(props: {
  readonly children: ReactNode;
}): ReactNode {
  const { resolvedTheme, themePreset } = useResolvedTheme();
  return (
    <DrawerContent
      data-theme={themePreset}
      className={cn(resolvedTheme === "dark" && "dark")}
    >
      <DrawerTitle className="sr-only">Next steps</DrawerTitle>
      <div className="pb-safe-bottom-gutter">{props.children}</div>
    </DrawerContent>
  );
}

function NextStepRow(props: {
  readonly step: string;
  readonly disabled: boolean;
  readonly onSend: () => void;
}): ReactNode {
  const { copied, copy } = useClipboardCopy({
    resetMs: 1600,
    onSuccess: null,
    onError: null,
  });
  return (
    <li className="group/step flex min-w-0 items-center gap-1 rounded-md hover:bg-foreground/5 active:bg-foreground/8">
      <button
        type="button"
        disabled={props.disabled}
        onClick={props.onSend}
        className="flex min-w-0 flex-1 items-start gap-2 rounded-md p-2 text-start text-ui wrap-break-word outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 pointer-coarse:min-h-11"
      >
        <ArrowRight className="mt-1 size-3.5 shrink-0" aria-hidden />
        <span className="min-w-0 whitespace-pre-wrap">{props.step}</span>
      </button>
      <TooltipWrapper
        label={copied ? "Copied" : "Copy next step"}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="opacity-0 group-hover/step:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
          aria-label={copied ? "Copied" : `Copy next step: ${props.step}`}
          onClick={() => copy(props.step)}
        >
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
        </Button>
      </TooltipWrapper>
    </li>
  );
}

export function NextStepsList(props: {
  readonly offer: ChatNextStepOffer;
  readonly actions: LiveNextStepActions;
  readonly listId: string;
}): ReactNode {
  const { offer, actions } = props;
  const phone = useIsMobileViewport();
  const stepOccurrences = new Map<string, number>();
  return (
    <section
      id={props.listId}
      data-testid="chat-next-steps-list"
      aria-labelledby={`${props.listId}-heading`}
      className="min-w-0 px-3 pt-1 pb-2"
    >
      <div
        className={cn(
          "flex items-center gap-2 py-1",
          phone ? "justify-end" : "justify-between",
        )}
      >
        <h3
          id={`${props.listId}-heading`}
          className={
            phone ? "sr-only" : "text-ui-xs font-medium text-muted-foreground"
          }
        >
          Next steps
        </h3>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={!actions.canSend}
          onClick={() => actions.onDismiss(offer.id)}
        >
          Dismiss
        </Button>
      </div>
      <ul className="max-h-[40svh] min-w-0 list-none space-y-1 overflow-y-auto overscroll-contain p-0">
        {offer.steps.map((step, index) => {
          const occurrences = stepOccurrences.get(step) ?? 0;
          stepOccurrences.set(step, occurrences + 1);
          return (
            <NextStepRow
              key={JSON.stringify([step, occurrences])}
              step={step}
              disabled={!actions.canSend}
              onSend={() => actions.onSend(offer.id, index, step)}
            />
          );
        })}
      </ul>
    </section>
  );
}

export function NextStepRecord(props: {
  readonly id: string;
  readonly input: ToolInputDetail | null;
  readonly offeredAt?: number;
}): ReactNode {
  const store = useScopedChatSession();
  const outcome = useStore(store, (state) => state.nextStepOutcomes[props.id]);
  const live = useStore(store, (state) => state.liveNextSteps?.id === props.id);
  if (props.input?.kind !== "fields" || props.input.entries.length === 0)
    return null;
  const steps = props.input.entries;
  const fallbackVerdict = live ? "On offer" : "Offered";
  const verdict =
    outcome === undefined
      ? fallbackVerdict
      : {
          replaced: "Replaced",
          takenBack: "Taken back",
          dismissed: "Dismissed",
          used: "You chose",
        }[outcome.outcome];
  const chosenStep =
    outcome?.outcome === "used"
      ? steps.at(outcome.stepIndex)?.value
      : undefined;
  const count =
    steps.length === 1 ? "1 next step" : `${steps.length} next steps`;
  const at = outcome?.at ?? props.offeredAt;
  return (
    <details
      className="group/record min-w-0 rounded-md text-ui-sm text-muted-foreground"
      data-testid="chat-next-steps-record"
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md py-1 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
        <ListStart className="size-3.5 shrink-0" aria-hidden />
        <span className="shrink-0 font-medium text-foreground/80">
          {verdict}
        </span>
        <span className="min-w-0 flex-1 wrap-break-word">
          {chosenStep ?? count}
        </span>
        {at === undefined ? null : <NextStepTime at={at} />}
        <ChevronDown
          className="size-3.5 shrink-0 -rotate-90 group-open/record:rotate-0"
          aria-hidden
        />
      </summary>
      <ol className="mt-2 list-decimal space-y-1 ps-6">
        {steps.map(({ key, value }, index) => (
          <li key={key} className="whitespace-pre-wrap wrap-break-word">
            {value}
            {outcome?.outcome === "used" && outcome.stepIndex === index ? (
              <span className="ms-2 font-medium">Chosen</span>
            ) : null}
          </li>
        ))}
      </ol>
    </details>
  );
}

function NextStepTime(props: { readonly at: number }): ReactNode {
  const label = useMessageTime(props.at);
  return (
    <time
      data-find-skip=""
      dateTime={new Date(props.at).toISOString()}
      className="shrink-0 text-ui-xs whitespace-nowrap tabular-nums"
    >
      {label}
    </time>
  );
}
