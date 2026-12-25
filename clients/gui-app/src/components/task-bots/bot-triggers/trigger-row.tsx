import { useState } from "react";
import type {
  ConnectorBindingSchema,
  ConnectorProviderId,
} from "@traycer/protocol/environment/connector-bindings";
import type { ConnectorBindingDetails } from "@traycer/protocol/environment/connector-bot-settings";
import { PROJECT_OFF_NOTE } from "@/components/task-bots/bot-channels/mention-model";
import { TriggerEditor } from "@/components/task-bots/bot-triggers/trigger-form";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  shownLabel,
  unnamedPlace,
  type ExistingBindingDraft,
} from "@/hooks/bot-triggers/bot-trigger-model";
import type { BotTriggerScopeOptions } from "@/hooks/bot-triggers/use-bot-connector-options";
import { useCollaboratorDisplayName } from "@/hooks/epics/use-collaborator-display-name";

export function TriggerRow(props: {
  readonly binding: ConnectorBindingDetails;
  readonly allowPause: boolean;
  readonly draft: ExistingBindingDraft;
  readonly projectOff: boolean;
  readonly descriptor: ConnectorBindingSchema;
  readonly options: BotTriggerScopeOptions["options"];
  readonly disabled: boolean;
  readonly removeDisabled: boolean;
  readonly listKey: string;
  readonly onDraft: (draft: ExistingBindingDraft) => void;
}) {
  const [editing, setEditing] = useState(false);
  const { binding, draft, descriptor } = props;
  const webhook = binding.provider === "webhook";
  const label = scopeLabel(binding.provider, props.options, draft.scopeKey);
  const mentions = mixedMentions(descriptor, binding);
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-lg border border-border/60 p-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <TriggerSummary
          binding={binding}
          draft={draft}
          descriptor={descriptor}
          label={label}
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
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={props.removeDisabled}
            aria-expanded={editing}
            onClick={() => setEditing(!editing)}
          >
            {editing ? "Done" : "Edit"}
          </Button>
        ) : null}
      </div>
      {editing && !webhook ? (
        <>
          <TriggerEditor
            descriptor={descriptor}
            triggers={props.draft.triggers}
            disabled={props.disabled}
            idPrefix={props.draft.bindingId}
            listKey={props.listKey}
            onTriggers={(triggers) =>
              props.onDraft({ ...props.draft, triggers })
            }
          />
          {!props.disabled && props.draft.triggers.length === 0 ? (
            <p role="status" className="text-ui-xs text-muted-foreground">
              Select at least one event or remove this trigger.
            </p>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="destructive-ghost"
            className="self-start"
            // Keeping the mention is an edit, so it is locked as the others are.
            disabled={mentions === null ? props.removeDisabled : props.disabled}
            data-testid={`bot-trigger-remove-${draft.bindingId}`}
            onClick={() =>
              props.onDraft(
                mentions !== null
                  ? { ...draft, triggers: mentions }
                  : { ...draft, removed: true },
              )
            }
          >
            Remove
          </Button>
        </>
      ) : null}
    </div>
  );
}

function TriggerSummary({
  binding,
  draft,
  descriptor,
  label,
}: {
  readonly binding: ConnectorBindingDetails;
  readonly draft: ExistingBindingDraft;
  readonly descriptor: ConnectorBindingSchema;
  readonly label: string;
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
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className="truncate text-ui-sm font-medium">{label}</span>
      {!webhook ? (
        <span className="text-ui-xs wrap-anywhere">{events.join(", ")}</span>
      ) : null}
      <span className="text-ui-xs text-muted-foreground">
        {author === null ? origin : `${origin} · ${author}`}
      </span>
    </div>
  );
}

function mixedMentions(
  descriptor: ConnectorBindingSchema,
  binding: ConnectorBindingDetails,
) {
  const mentions = binding.triggers.filter((trigger) =>
    descriptor.triggers.some(
      (def) => def.kind === trigger.kind && def.addressesBot,
    ),
  );
  return mentions.length > 0 && mentions.length < binding.triggers.length
    ? mentions
    : null;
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
