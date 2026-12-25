import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { ChevronDown, ChevronRight, Webhook } from "lucide-react";
import type { ConnectorWebhook } from "@traycer/protocol/environment/connector-webhooks";
import { useWebhookActions } from "@/components/task-bots/bot-triggers/webhook/use-webhook-actions";
import type { BotWebhooksForm } from "@/components/task-bots/bot-triggers/webhook/use-bot-webhooks-form";
import { useNextToCopy } from "@/components/task-bots/bot-triggers/webhook/use-next-to-copy";
import {
  draftOver,
  type WebhookSaveFailure,
} from "@/components/task-bots/bot-triggers/webhook/use-webhook-draft";
import type { WebhookActions } from "@/components/task-bots/bot-triggers/webhook/webhook-actions";
import { WebhookAddressAndKey } from "@/components/task-bots/bot-triggers/webhook/webhook-copy-field";
import {
  WebhookDialogs,
  type WebhookDialog,
} from "@/components/task-bots/bot-triggers/webhook/webhook-dialogs";
import { WebhookMenu } from "@/components/task-bots/bot-triggers/webhook/webhook-menu";
import type { WebhookCopyPart } from "@/components/task-bots/bot-triggers/webhook/webhook-press-store";
import {
  WebhookStatusLine,
  WebhookWords,
} from "@/components/task-bots/bot-triggers/webhook/webhook-status-line";
import { WebhookTextFields } from "@/components/task-bots/bot-triggers/webhook/webhook-text-fields";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";

/** Who gets the webhook's requests where that is not the bot itself. */
export interface WebhookReceiver {
  readonly name: string;
  /** Null for someone who cannot open it. */
  readonly onOpen: ((opener: HTMLElement) => void) | null;
}

export function WebhookMark() {
  return (
    <span
      aria-hidden
      className="flex size-9 shrink-0 items-center justify-center rounded-md bg-foreground/8"
    >
      <Webhook className="size-4.5" />
    </span>
  );
}

function RowTitle(props: {
  readonly webhook: ConnectorWebhook;
  readonly receiver: WebhookReceiver | null;
  readonly computer: string | null;
  readonly onOpenRequests: ((opener: HTMLElement) => void) | null;
}) {
  const { webhook, receiver } = props;
  const openReceiver = receiver?.onOpen ?? null;
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
      <p className="flex min-w-0 items-baseline gap-2">
        <span className="min-w-0 truncate text-ui-sm font-medium">
          {webhook.name}
        </span>
        {/* Truncating clips a press area too: the padding makes room for it. */}
        <span className="min-w-0 shrink truncate text-ui-xs text-muted-foreground pointer-coarse:-mt-4 pointer-coarse:pt-4">
          {receiver === null ? (
            ORIGIN[webhook.origin]
          ) : (
            <>
              goes to{" "}
              {openReceiver === null ? (
                receiver.name
              ) : (
                <button
                  type="button"
                  className="relative z-2 rounded-sm underline underline-offset-3 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-top-4 pointer-coarse:after:bottom-0"
                  onClick={(event) => openReceiver(event.currentTarget)}
                >
                  {receiver.name}
                </button>
              )}
            </>
          )}
        </span>
      </p>
      <WebhookStatusLine
        webhook={webhook}
        computer={props.computer}
        onOpenRequests={props.onOpenRequests}
      />
    </div>
  );
}

const ORIGIN = { chat: "From chat", manual: "By hand" } as const;

interface WebhookRowProps {
  readonly webhook: ConnectorWebhook;
  readonly receiver: WebhookReceiver | null;
  readonly computer: string | null;
}

/** What someone who can only look sees: no address, no key, nothing to press. */
export function WebhookViewerRow(props: WebhookRowProps) {
  const { webhook } = props;
  return (
    <section aria-label={webhook.name} className={CARD}>
      <div className="flex min-w-0 items-center gap-3 p-3">
        <WebhookMark />
        <RowTitle {...props} onOpenRequests={null} />
      </div>
      {webhook.instruction === "" ? null : (
        <div className="flex min-w-0 flex-col gap-1.5 px-3 pb-3">
          <span className="text-ui-xs text-muted-foreground">What to do</span>
          <p className="text-ui-sm wrap-anywhere whitespace-pre-wrap">
            {webhook.instruction}
          </p>
        </div>
      )}
    </section>
  );
}

const CARD = "min-w-0 rounded-lg border border-border/60";

/** One webhook: its line, and while open its text, address and key. */
export function WebhookRow(
  props: WebhookRowProps & {
    readonly form: BotWebhooksForm;
    /** Takes the focus once the webhook is removed. */
    readonly focusList: () => void;
  },
) {
  const { webhook, form } = props;
  const { bindingId } = webhook;
  const actions = useWebhookActions(form.bot, webhook, form.canEdit);
  const [shown, setShown] = useState<{
    readonly dialog: WebhookDialog | null;
    readonly opener: HTMLElement | null;
  }>({ dialog: null, opener: null });
  const toggle = useRef<HTMLButtonElement | null>(null);
  const removed = useRef(false);
  const takesFocus = form.focusId === bindingId;
  const { rowFocused } = form;
  useEffect(() => {
    if (!takesFocus) return;
    toggle.current?.focus();
    rowFocused();
  }, [takesFocus, rowFocused]);
  const bodyId = useId();
  const open = form.openId === bindingId && !form.removalsOnly;
  const showRequests = (opener: HTMLElement): void =>
    form.leave(() => form.showRequests(bindingId), opener);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <section aria-label={webhook.name} className={CARD}>
      <div className="relative flex min-w-0 items-center gap-2.5 p-3">
        {form.removalsOnly ? null : (
          <button
            ref={toggle}
            type="button"
            aria-expanded={open}
            aria-controls={open ? bodyId : undefined}
            aria-label={webhook.name}
            className="shrink-0 text-muted-foreground outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-3 focus-visible:after:ring-ring/50"
            onClick={(event) => form.toggle(bindingId, event.currentTarget)}
          >
            <Chevron aria-hidden className="size-3.5" />
          </button>
        )}
        <WebhookMark />
        <RowTitle
          webhook={webhook}
          receiver={props.receiver}
          computer={props.computer}
          onOpenRequests={form.removalsOnly ? null : showRequests}
        />
        {form.removalsOnly ? null : (
          <ReceiveSwitch webhook={webhook} actions={actions} />
        )}
        <WebhookMenu
          name={webhook.name}
          removalsOnly={form.removalsOnly}
          busy={actions.writing !== null}
          onRequests={showRequests}
          onDialog={(dialog, opener) => setShown({ dialog, opener })}
        />
      </div>
      {open ? (
        <WebhookRowBody
          id={bodyId}
          webhook={webhook}
          form={form}
          actions={actions}
        />
      ) : null}
      <WebhookDialogs
        webhook={webhook}
        actions={actions}
        dialog={shown.dialog}
        opener={shown.opener}
        onClose={() => setShown((was) => ({ ...was, dialog: null }))}
        onReplaced={() => {
          if (form.openId !== bindingId) form.toggle(bindingId, shown.opener);
        }}
        onRemoved={() => {
          removed.current = true;
          form.dropDraft(bindingId);
        }}
        onCloseAutoFocus={(event) => {
          if (!removed.current) return;
          event.preventDefault();
          props.focusList();
        }}
      />
    </section>
  );
}

/** On and off at once. It moves with the press, and back if that failed. */
function ReceiveSwitch(props: {
  readonly webhook: ConnectorWebhook;
  readonly actions: WebhookActions;
}) {
  const { webhook, actions } = props;
  const id = useId();
  const { writing } = actions;
  const moving = writing === "pause" || writing === "resume";
  const receiving = moving ? writing === "resume" : webhook.state === "active";
  return (
    // The label is the target; the switch keeps its size.
    <label
      htmlFor={id}
      className="relative z-1 me-0.5 flex min-h-8 shrink-0 items-center justify-center pointer-coarse:min-h-11 pointer-coarse:min-w-11"
    >
      <Switch
        id={id}
        aria-label={`Receive requests for ${webhook.name}`}
        checked={receiving}
        disabled={writing !== null && !moving}
        aria-disabled={moving ? true : undefined}
        onCheckedChange={actions.setReceiving}
      />
    </label>
  );
}

function WebhookRowBody(props: {
  readonly id: string;
  readonly webhook: ConnectorWebhook;
  readonly form: BotWebhooksForm;
  readonly actions: WebhookActions;
}) {
  const { webhook, form, actions } = props;
  const draft = form.draft?.bindingId === webhook.bindingId ? form.draft : null;
  const typed = draft === null ? null : draftOver(draft, webhook);
  const text = typed?.text ?? webhook;
  const failure = draft?.failure ?? null;
  const saving = actions.writing === "save";
  const fields = useRef<HTMLFormElement | null>(null);
  const toCopy = useNextToCopy(webhook);
  useClearOfFooter(fields, typed === null ? null : toCopy);
  const blank = text.name.trim() === "";
  const save = (): void => {
    if (draft === null || typed === null || blank || actions.writing !== null)
      return;
    const { from } = typed;
    form.draftSent(draft, from);
    void actions
      .save(from, { name: text.name.trim(), instruction: text.instruction })
      .then((outcome) => {
        if (outcome === "held") return;
        form.draftAnswered(draft, outcome);
        if (outcome === "done") form.focusRow(webhook.bindingId);
      });
  };
  return (
    <form
      ref={fields}
      id={props.id}
      className="flex min-w-0 flex-col gap-3 px-3 pb-3"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <WebhookTextFields
        text={text}
        readOnly={saving}
        onChange={(next) => form.type(webhook, next)}
      />
      <div className="[&_:is(button,input)]:scroll-mb-20">
        <WebhookAddressAndKey webhook={webhook} actions={actions} />
      </div>
      {typed === null ? (
        <TestButton webhook={webhook} actions={actions} />
      ) : (
        <RowFooter>
          {failure === null ? null : (
            <div role="alert" className="me-auto">
              <WebhookWords tone="bad">{SAVE_FAILED[failure]}</WebhookWords>
            </div>
          )}
          <Button
            type="button"
            size="default-touch"
            variant="ghost"
            disabled={saving}
            onClick={(event) =>
              form.leave(
                () => form.focusRow(webhook.bindingId),
                event.currentTarget,
              )
            }
          >
            Cancel
          </Button>
          <Button
            type="submit"
            size="default-touch"
            disabled={blank || (actions.writing !== null && !saving)}
            aria-disabled={saving ? true : undefined}
          >
            {saving ? (
              <AgentSpinningDots
                className={undefined}
                testId="webhook-saving"
                variant={undefined}
                tone="inherit"
              />
            ) : null}
            {saving ? "Saving" : "Save"}
          </Button>
        </RowFooter>
      )}
    </form>
  );
}

const SAVE_FAILED = {
  offline: "Couldn’t save · no connection",
  changed: "Couldn’t save · someone changed it",
  refused: "Couldn’t save",
} as const satisfies Record<WebhookSaveFailure, string>;

/**
 * Keeps the field being typed in and the Copy to press next clear of Cancel
 * and Save when they appear over them, and when a phone's keyboard takes the
 * room. Where both don't fit, the field stays.
 */
function useClearOfFooter(
  form: RefObject<HTMLFormElement | null>,
  toCopy: WebhookCopyPart | null,
): void {
  useEffect(() => {
    const element = form.current;
    const surface = element?.closest('[role="dialog"]');
    if (!element || !surface) return;
    const observer = new ResizeObserver(() => {
      if (toCopy !== null)
        element
          .querySelector(`[data-copy="${toCopy}"]`)
          ?.scrollIntoView({ block: "nearest" });
      const active = document.activeElement;
      if (element.contains(active))
        active?.scrollIntoView({ block: "nearest" });
    });
    observer.observe(element);
    observer.observe(surface);
    return () => observer.disconnect();
  }, [form, toCopy]);
}

/** Stays in reach while the text above it scrolls, and above a phone's keyboard. */
function RowFooter(props: { readonly children: ReactNode }) {
  return (
    <div className="sticky bottom-0 z-2 -mx-3 -mb-3 flex flex-wrap items-center justify-end gap-2 rounded-b-lg border-t border-border/60 bg-popover px-3 py-2.5">
      {props.children}
    </div>
  );
}

/**
 * Sends a request to the webhook's own address. A paused webhook would not
 * pass it on, and only the tool can sign with its own secret.
 */
function TestButton(props: {
  readonly webhook: ConnectorWebhook;
  readonly actions: WebhookActions;
}) {
  const { webhook, actions } = props;
  if (webhook.state === "paused" || webhook.keyKind === "tool") return null;
  return (
    <Button
      type="button"
      size="default-touch"
      variant="outline"
      className="self-end"
      disabled={actions.writing !== null}
      aria-disabled={actions.testing ? true : undefined}
      onClick={actions.test}
    >
      {actions.testing ? (
        <AgentSpinningDots
          className={undefined}
          testId="webhook-testing"
          variant={undefined}
          tone="inherit"
        />
      ) : null}
      Test
    </Button>
  );
}
