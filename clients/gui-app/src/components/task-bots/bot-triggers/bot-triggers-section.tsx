import { useRef } from "react";
import { MessageSquare, Plus } from "lucide-react";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import type {
  ConnectorBindingDetails,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import { BotTriggerService } from "@/components/task-bots/bot-triggers/bot-trigger-service";
import { TriggerServiceList } from "@/components/task-bots/bot-triggers/trigger-service-list";
import { ConnectorLoadFailed } from "@/components/task-bots/connector-load-failed";
import { SandboxRemovedLine } from "@/components/task-bots/sandbox-removed-line";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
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
  readonly saveMode: "button" | "none";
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
  const showSave = props.saveMode === "button" && controller.phase === "ready";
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
        canAdd={!sandboxRemoved}
        choosing={adding === "choose"}
        onToggle={() => setAdding(adding === "choose" ? null : "choose")}
      />
      {sandboxRemoved ? <SandboxRemovedLine /> : null}
      {controller.loadFailed ? (
        <ConnectorLoadFailed
          message="Couldn't load triggers."
          fetching={controller.loadFetching}
          onRetry={controller.retryLoad}
        />
      ) : null}
      {controller.phase === "loading" ? (
        <AgentSpinningDots
          className={undefined}
          testId="bot-triggers-loading"
          variant={undefined}
          tone="muted"
        />
      ) : null}
      {props.sandboxRemoved === true ? null : (
        <NothingToTrigger controller={controller} />
      )}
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
      {showSave && controller.saveFailed ? (
        <p className="text-ui-xs text-destructive">
          Couldn't save triggers. Save again to retry.
        </p>
      ) : null}
      {showSave ? (
        <Button
          type="button"
          size="sm"
          disabled={!controller.canSave || controller.saving}
          data-testid="bot-triggers-save"
          onClick={() => {
            void controller.save();
          }}
        >
          {controller.saving ? (
            <AgentSpinningDots
              className={undefined}
              testId="bot-triggers-save-spinner"
              variant={undefined}
              tone="inherit"
            />
          ) : null}
          Save
        </Button>
      ) : null}
    </section>
  );
}

function cardKey({ provider, installKey }: PickedTriggerService): string {
  return serviceDraftKey(provider, installKey ?? provider);
}

/** Why the tab holds no trigger, so an empty one does not read as loading. */
function NothingToTrigger(props: {
  readonly controller: BotTriggersController;
}) {
  const { controller } = props;
  if (controller.loadFailed || controller.phase === "loading") return null;
  if (controller.phase === "ready" && controller.bindings.length > 0)
    return null;
  const offered = controller.services.length > 0;
  if (offered)
    return (
      <p className="text-ui-sm text-muted-foreground">
        Start this bot when something happens in a service you connect.
      </p>
    );
  return (
    // Services to connect are listed with their own Connect, so none here means
    // none is offered, and Connectors has nothing to add.
    <div className="flex flex-col gap-1 text-ui-sm">
      <p className="font-medium text-foreground">No services yet</p>
      <p className="text-pretty text-muted-foreground">
        A trigger starts this bot when something happens in a service. No
        service is offered here yet.
      </p>
    </div>
  );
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

function TriggerHeading({
  onAsk,
  controller,
  canAdd,
  choosing,
  onToggle,
}: {
  readonly onAsk: (() => void) | null | undefined;
  readonly controller: BotTriggersController;
  readonly canAdd: boolean;
  readonly choosing: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-ui-sm font-medium text-foreground">
        {onAsk !== undefined &&
        controller.phase === "ready" &&
        controller.bindings.length === 0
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
              variant={controller.bindings.length === 0 ? "default" : "outline"}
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
