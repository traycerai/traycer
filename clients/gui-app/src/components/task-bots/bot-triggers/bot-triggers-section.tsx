import { useRef } from "react";
import { MessageSquare, Plus } from "lucide-react";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import type {
  ConnectorBindingDetails,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import {
  BotTriggerService,
  TriggerSaveButton,
} from "@/components/task-bots/bot-triggers/bot-trigger-service";
import { ListeningTriggers } from "@/components/task-bots/bot-triggers/listening-triggers";
import { TriggerServiceList } from "@/components/task-bots/bot-triggers/trigger-service-list";
import { SandboxRemovedLine } from "@/components/task-bots/sandbox-removed-line";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  bindingDirty,
  listedBindings,
} from "@/hooks/bot-triggers/bot-trigger-model";
import {
  useListeningTriggers,
  type ListeningTriggersRead,
} from "@/hooks/bot-triggers/use-listening-triggers";
import {
  hasNewDraftEdit,
  serviceDraftKey,
  type BotTriggersController,
  type PickedTriggerService,
} from "@/hooks/bot-triggers/use-bot-triggers";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { botConnectorQueryKeys } from "@/lib/query-keys";

export function BotTriggersSection(props: {
  readonly onAsk?: (() => void) | null;
  readonly controller: BotTriggersController;
  readonly bot: ConnectorBotKey | null;
  readonly sandboxRemoved?: boolean;
  /** The server says this person may not change what the bot is connected to. */
  readonly noRight?: boolean;
  /** Whether that is still unread. */
  readonly rightUnread?: boolean;
  /** Whether a trigger's GitLab project is off the Connectors list. */
  readonly projectOff: (binding: ConnectorBindingDetails) => boolean;
  readonly onConnectors: (provider: ConnectorProviderId) => void;
}) {
  const { controller } = props;
  const { adding, setAdding } = controller;
  const sandboxRemoved = props.sandboxRemoved === true;
  const bot = props.bot;
  const justPicked = useRef<string | null>(null);
  const viewer = useBotConnectorViewer();
  const listening = useListeningTriggers(bot, "slack");
  const right = triggerRight(props, listening);
  const changed = controller.bindings.some((binding) =>
    controller.drafts.some(
      (draft) => draft.bindingId === binding.id && bindingDirty(draft, binding),
    ),
  );
  const onlyAdding =
    !changed && Object.values(controller.newDrafts).some(hasNewDraftEdit);
  const listKey = controller.bindings
    .map((binding) => `${binding.id}:${binding.updatedAt}`)
    .join("|");
  return (
    <section
      aria-label="Triggers"
      aria-busy={controller.phase === "loading" || controller.saving}
      className="flex flex-col gap-3"
      data-testid="bot-triggers"
    >
      <TriggerHeading
        onAsk={props.onAsk}
        controller={controller}
        empty={controller.bindings.length === 0 && listening.none}
        canAdd={!sandboxRemoved}
        choosing={adding === "choose"}
        onToggle={() => setAdding(adding === "choose" ? null : "choose")}
      />
      {sandboxRemoved ? <SandboxRemovedLine /> : null}
      <LoadFailed controller={controller} listening={listening} />
      {controller.phase === "loading" ? (
        <AgentSpinningDots
          className={undefined}
          testId="bot-triggers-loading"
          variant={undefined}
          tone="muted"
        />
      ) : null}
      <UnavailableEdits controller={controller} />
      {adding === "choose" && controller.canEdit && !sandboxRemoved ? (
        <TriggerServiceList
          services={controller.services}
          disabled={controller.saving}
          onPick={(picked) => {
            justPicked.current = cardKey(picked);
            setAdding(picked);
          }}
          onConnect={props.onConnectors}
        />
      ) : null}
      {bot !== null
        ? controller.services.map((service) => (
            <BotTriggerService
              // The bot's single webhook gains an install on Create. Keep its
              // one-time view mounted only within the same bot and session.
              key={
                service.provider === "webhook"
                  ? hashAppQueryKey(botConnectorQueryKeys.webhook(viewer, bot))
                  : cardKey(service)
              }
              service={service}
              bot={bot}
              controller={controller}
              sandboxRemoved={sandboxRemoved}
              readOnly={right.readOnly}
              webhookHeld={right.webhookHeld}
              projectOff={props.projectOff}
              listKey={listKey}
              // The pressed service leaves with the list, so focus moves on.
              newTriggerRef={(node) => {
                if (node === null || justPicked.current !== cardKey(service))
                  return;
                justPicked.current = null;
                node.focus();
              }}
              onConnectors={props.onConnectors}
            />
          ))
        : null}
      {bot === null ? null : (
        <ListeningTriggers bot={bot} provider="slack" rows={listening.rows} />
      )}
      {right.asksAdmin ? (
        <p className="text-ui-xs text-muted-foreground">
          Ask a team admin to change the triggers.
        </p>
      ) : null}
      {controller.saveFailed ? (
        <p className="text-ui-xs text-destructive">
          Couldn't save Triggers. {onlyAdding ? "Add" : "Save"} again to retry.
        </p>
      ) : null}
      {changed ? (
        <TriggerSaveButton
          controller={controller}
          label="Save"
          onSaved={null}
        />
      ) : null}
    </section>
  );
}

/** How the tab stands for a person the server refuses every change. */
function triggerRight(
  props: {
    readonly noRight?: boolean;
    readonly rightUnread?: boolean;
    readonly controller: BotTriggersController;
  },
  listening: ListeningTriggersRead,
) {
  const { controller } = props;
  const readOnly = props.noRight === true || controller.refused;
  // A refused list has nothing in it; otherwise it is empty once read.
  const nothingListed =
    controller.refused && !controller.loadFailed
      ? listening.rows.length === 0
      : listening.none &&
        controller.phase !== "loading" &&
        !controller.loadFailed &&
        !controller.services.some(
          (service) => listedBindings(controller.bindings, service).length > 0,
        );
  return {
    readOnly,
    // The webhook's read is refused to a person without the right.
    webhookHeld: readOnly || props.rightUnread === true,
    asksAdmin: readOnly && nothingListed,
  };
}

function cardKey({ provider, installKey }: PickedTriggerService): string {
  return serviceDraftKey(provider, installKey ?? provider);
}

function UnavailableEdits(props: {
  readonly controller: BotTriggersController;
}) {
  const { controller } = props;
  if (controller.discardUnavailableEdits === null) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-ui-xs text-muted-foreground">
        Some trigger edits can’t be saved right now.
      </span>
      <Button
        type="button"
        size="xs"
        variant="outline"
        disabled={controller.saving || !controller.canEdit}
        onClick={controller.discardUnavailableEdits}
      >
        Discard unavailable edits
      </Button>
    </div>
  );
}

function LoadFailed(props: {
  readonly controller: BotTriggersController;
  readonly listening: ListeningTriggersRead;
}) {
  const { controller, listening } = props;
  // A refused list says it all, unless something else is also out.
  if (!controller.loadFailed && (controller.refused || !listening.failed))
    return null;
  const fetching = controller.loadFetching || listening.fetching;
  return (
    <div className="flex items-center gap-2">
      <span className="text-ui-xs text-destructive">
        Couldn't load Triggers.
      </span>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        disabled={fetching}
        onClick={() => {
          if (controller.loadFailed) controller.retryLoad();
          if (listening.failed) listening.retry();
        }}
      >
        Retry
        {fetching ? (
          <AgentSpinningDots
            className="ml-1"
            testId={undefined}
            variant={undefined}
          />
        ) : null}
      </Button>
    </div>
  );
}

function TriggerHeading({
  onAsk,
  controller,
  empty,
  canAdd,
  choosing,
  onToggle,
}: {
  readonly onAsk: (() => void) | null | undefined;
  readonly controller: BotTriggersController;
  readonly empty: boolean;
  readonly canAdd: boolean;
  readonly choosing: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-ui-sm font-medium text-foreground">
        {onAsk !== undefined && controller.phase === "ready" && empty
          ? "No triggers"
          : "Event triggers"}
      </h2>
      {canAdd &&
      controller.canEdit &&
      controller.services.some((service) => service.provider !== "webhook") ? (
        <div className="flex flex-wrap gap-2">
          {onAsk !== undefined ? (
            <Button
              type="button"
              size="sm"
              variant={empty ? "default" : "outline"}
              disabled={onAsk === null || controller.saving}
              onClick={onAsk ?? undefined}
            >
              <MessageSquare aria-hidden /> Ask in chat
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-expanded={choosing}
            onClick={onToggle}
          >
            <Plus aria-hidden /> Add by hand
          </Button>
        </div>
      ) : null}
    </div>
  );
}
