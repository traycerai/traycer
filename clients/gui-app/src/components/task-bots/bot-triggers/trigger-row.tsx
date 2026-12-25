import type {
  ConnectorBindingSchema,
  ConnectorProviderId,
} from "@traycer/protocol/environment/connector-bindings";
import type { ConnectorBindingDetails } from "@traycer/protocol/environment/connector-bot-settings";
import { PROJECT_OFF_NOTE } from "@/components/task-bots/bot-channels/mention-model";
import { TriggerReceiver } from "@/components/task-bots/bot-triggers/trigger-receiver";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  keptMentions,
  shownLabel,
  unnamedPlace,
  type ExistingBindingDraft,
} from "@/hooks/bot-triggers/bot-trigger-model";
import type { SharedRowText } from "@/hooks/bot-triggers/trigger-row-text";
import type { BotTriggerScopeOptions } from "@/hooks/bot-triggers/use-bot-connector-options";
import { useCollaboratorDisplayName } from "@/hooks/epics/use-collaborator-display-name";

export function TriggerRow(props: {
  readonly binding: ConnectorBindingDetails;
  readonly allowPause: boolean;
  readonly draft: ExistingBindingDraft;
  readonly projectOff: boolean;
  readonly descriptor: ConnectorBindingSchema;
  readonly options: BotTriggerScopeOptions["options"];
  /** For a service whose events have their filters in common. */
  readonly text: SharedRowText | null;
  readonly disabled: boolean;
  readonly removeDisabled: boolean;
  readonly onDraft: (draft: ExistingBindingDraft) => void;
  readonly onEdit: () => void;
  readonly onRemove: () => void;
}) {
  const { binding, draft, descriptor } = props;
  const webhook = binding.provider === "webhook";
  const label =
    props.text?.places ??
    scopeLabel(binding.provider, props.options, draft.scopeKey);
  const mentions = keptMentions(descriptor, binding);
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-lg border border-border/60 p-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <TriggerSummary
          binding={binding}
          draft={draft}
          descriptor={descriptor}
          label={label}
          lines={props.text?.lines ?? null}
        />
        {props.projectOff ? (
          <span className="text-ui-xs text-muted-foreground">
            {PROJECT_OFF_NOTE}
          </span>
        ) : null}
        {draft.paused ? (
          <span className="text-ui-xs text-muted-foreground">Paused</span>
        ) : null}
        {props.allowPause ? (
          <Switch
            aria-label={`${draft.paused ? "Resume" : "Pause"} ${label}`}
            checked={!draft.paused}
            disabled={props.disabled}
            onCheckedChange={(enabled) =>
              props.onDraft({ ...draft, paused: !enabled })
            }
          />
        ) : null}
        {!webhook ? (
          <>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={props.disabled}
              aria-label={`Edit ${label}`}
              data-trigger-edit={binding.id}
              onClick={props.onEdit}
            >
              Edit
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              // Keeping the mention is an edit, so it is locked as the others are.
              disabled={
                mentions === null ? props.removeDisabled : props.disabled
              }
              aria-label={`Remove ${label}`}
              data-testid={`bot-trigger-remove-${draft.bindingId}`}
              onClick={props.onRemove}
            >
              Remove
            </Button>
          </>
        ) : null}
      </div>
    </div>
  );
}

function TriggerSummary({
  binding,
  draft,
  descriptor,
  label,
  lines,
}: {
  readonly binding: ConnectorBindingDetails;
  readonly draft: ExistingBindingDraft;
  readonly descriptor: ConnectorBindingSchema;
  readonly label: string;
  /** Said in place of the events alone. */
  readonly lines: readonly string[] | null;
}) {
  const webhook = binding.provider === "webhook";
  const author = useCollaboratorDisplayName(
    binding.taskId,
    binding.createdByUserId,
  );
  const events = draft.triggers
    .filter(
      (trigger) =>
        !descriptor.triggers.some(
          (def) => def.kind === trigger.kind && def.addressesBot,
        ),
    )
    .map(
      (trigger) =>
        descriptor.triggers.find((def) => def.kind === trigger.kind)?.label ??
        trigger.kind,
    );
  const origin = binding.origin === "chat" ? "From chat" : "By hand";
  const receiverChatId = binding.receiverChatId ?? null;
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className="truncate text-ui-sm font-medium">{label}</span>
      {webhook
        ? null
        : (lines ?? [events.join(", ")]).map((line) => (
            <span key={line} className="text-ui-xs wrap-anywhere">
              {line}
            </span>
          ))}
      {receiverChatId === null ? null : (
        <TriggerReceiver taskId={binding.taskId} chatId={receiverChatId} />
      )}
      <span className="text-ui-xs text-muted-foreground">
        {author === null ? origin : `${origin} · ${author}`}
      </span>
    </div>
  );
}

function scopeLabel(
  provider: ConnectorProviderId,
  options: BotTriggerScopeOptions["options"],
  key: string,
): string {
  if (provider === "webhook") return "Incoming webhook";
  const match = options.find((option) => option.key === key);
  return shownLabel(match?.label ?? "", unnamedPlace(provider, key));
}
