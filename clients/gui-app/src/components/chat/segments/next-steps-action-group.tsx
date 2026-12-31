import type { TriedEvent } from "@traycer/protocol/persistence/epic/outside-conversation";
import { ArrowRight, Check, Copy } from "lucide-react";
import { useCallback } from "react";
import { ChatSendButton } from "@/components/chat/chat-send-button";
import { useChatSendOffReason } from "@/components/chat/chat-send-off-reason-context";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import type { ImageBytes } from "@/lib/attachments/image-bytes";
import type { ComposerFileAttachmentAttrs } from "@/lib/composer/file-attachments";
import type { TraycerNextStepOption } from "@/markdown/traycer-next-steps";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import { SPOKEN_CONTROL_ATTR } from "@/lib/speech/spoken-reply-dom";
import { cn } from "@/lib/utils";

export interface NextStepSend extends TraycerNextStepOption {
  /** Sent after the prompt. */
  readonly file?:
    | {
        readonly attrs: ComposerFileAttachmentAttrs;
        readonly bytes: ImageBytes;
      }
    | undefined;
  /** The past event the prompt has the bot try. */
  readonly tried?: TriedEvent | undefined;
}

export interface NextStepActionHandler {
  readonly canSend: boolean;
  /**
   * Whether it was sent. A promise where the chat first sees to the file or asks
   * the person, which settles with the answer.
   */
  readonly onSend: (step: NextStepSend) => boolean | Promise<boolean>;
}

interface NextStepsActionGroupProps {
  readonly blockId: string;
  readonly options: ReadonlyArray<TraycerNextStepOption>;
  readonly complete: boolean;
  readonly lockedOptionIds: ReadonlySet<string>;
  readonly actionHandler: NextStepActionHandler | null;
  readonly onLockOption: (blockId: string, optionId: string) => void;
  /**
   * The rows' corner when they stand beside a shape whose corner they match
   * (a bot's bubble); `null` keeps the button's own.
   */
  readonly rowCorner: string | null;
  /** The find unit the steps are, `null` for steps inside a message's own. */
  readonly findUnitId: string | null;
}

const COPIED_RESET_MS = 1600;

const handleCopyError = (): void => {
  reportableErrorToast("Couldn't copy to clipboard.", undefined, {
    title: "Could not copy to clipboard",
    message: null,
    code: null,
    source: "Clipboard",
  });
};

export function NextStepsActionGroup(props: NextStepsActionGroupProps) {
  const actionHandler = props.actionHandler;
  const sendOffReason = useChatSendOffReason();
  const actionsDisabled =
    !props.complete || actionHandler === null || !actionHandler.canSend;

  return (
    <div
      className="not-prose mt-2 flex flex-col items-stretch gap-2"
      data-testid="traycer-next-steps"
      data-chat-find-unit={props.findUnitId ?? undefined}
      data-next-steps-complete={props.complete ? "true" : "false"}
      data-quote-exclude=""
    >
      {props.options.map((option) => {
        const locked = props.lockedOptionIds.has(option.id);
        return (
          <NextStepAction
            key={option.id}
            option={option}
            complete={props.complete}
            disabled={actionsDisabled || locked}
            offReason={
              props.complete && actionHandler !== null && !locked
                ? sendOffReason
                : null
            }
            actionHandler={actionHandler}
            blockId={props.blockId}
            onLockOption={props.onLockOption}
            corner={props.rowCorner}
          />
        );
      })}
    </div>
  );
}

interface NextStepActionProps {
  readonly option: TraycerNextStepOption;
  readonly complete: boolean;
  readonly disabled: boolean;
  /** Why it is off, where the person can do something about it. */
  readonly offReason: string | null;
  readonly actionHandler: NextStepActionHandler | null;
  readonly blockId: string;
  readonly onLockOption: (blockId: string, optionId: string) => void;
  readonly corner: string | null;
}

function NextStepAction(props: NextStepActionProps) {
  const { option } = props;
  const { copied, copy } = useClipboardCopy({
    resetMs: COPIED_RESET_MS,
    onSuccess: null,
    onError: handleCopyError,
  });
  const handleCopy = useCallback(
    () => copy(option.prompt),
    [copy, option.prompt],
  );
  const copyLabel = copied ? "Copied" : `Copy next step: ${option.prompt}`;

  return (
    <div className="group/next-step relative flex w-full">
      <ChatSendButton
        type="button"
        label={null}
        variant="outline"
        size="sm"
        className={cn(
          "h-auto min-h-7 w-full min-w-0 items-start justify-start whitespace-normal py-2 pr-10 pl-1 text-left",
          props.corner,
        )}
        disabled={props.disabled}
        data-find-include="true"
        offReason={props.offReason}
        // Read aloud with the reply: the label is the step's prose.
        {...{ [SPOKEN_CONTROL_ATTR]: "" }}
        onClick={() => {
          if (props.actionHandler === null || props.disabled) return;
          const lockIfSent = (sent: boolean): void => {
            if (sent) props.onLockOption(props.blockId, option.id);
          };
          const sent = props.actionHandler.onSend(option);
          if (typeof sent === "boolean") lockIfSent(sent);
          else void sent.then(lockIfSent, () => undefined);
        }}
      >
        <ArrowRight data-icon="inline-start" aria-hidden className="mt-0.5" />
        <span className="min-w-0 whitespace-normal wrap-break-word">
          {option.prompt}
        </span>
      </ChatSendButton>
      <TooltipWrapper
        label={copied ? "Copied" : "Copy next step"}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <Button
          type="button"
          variant="muted"
          size="icon-sm"
          className="pointer-events-none absolute top-1/2 right-1.5 z-10 -translate-y-1/2 bg-muted/80 opacity-0 transition-opacity group-hover/next-step:pointer-events-auto group-hover/next-step:opacity-100 group-focus-within/next-step:pointer-events-auto group-focus-within/next-step:opacity-100 hover:bg-muted focus-visible:pointer-events-auto focus-visible:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100"
          disabled={!props.complete}
          aria-label={copyLabel}
          onClick={handleCopy}
        >
          {copied ? (
            <Check className="size-3.5" aria-hidden />
          ) : (
            <Copy className="size-3.5" aria-hidden />
          )}
        </Button>
      </TooltipWrapper>
    </div>
  );
}
