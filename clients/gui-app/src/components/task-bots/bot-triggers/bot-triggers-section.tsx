import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { BotTriggerService } from "@/components/task-bots/bot-triggers/bot-trigger-service";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  serviceDraftKey,
  type BotTriggersController,
} from "@/hooks/bot-triggers/use-bot-triggers";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { botConnectorQueryKeys } from "@/lib/query-keys";

export function BotTriggersSection(props: {
  readonly controller: BotTriggersController;
  readonly bot: ConnectorBotKey | null;
  readonly saveMode: "button" | "hint" | "none";
  readonly onConnectors: () => void;
}) {
  const { controller } = props;
  const bot = props.bot;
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
      <h2 className="text-ui-sm font-medium text-foreground">Triggers</h2>
      {controller.needsSetup ? (
        <p className="text-ui-xs text-muted-foreground">
          In Connectors, select Personal or this bot’s team before connecting a
          service.
        </p>
      ) : null}
      {props.saveMode === "hint" ? (
        <p role="status" className="text-ui-xs text-muted-foreground">
          Select Save to apply your trigger changes.
        </p>
      ) : null}
      {controller.loadFailed ? (
        <LoadFailed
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
      {controller.discardUnavailableEdits !== null ? (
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
      ) : null}
      {bot !== null
        ? controller.services.map((service) => (
            <BotTriggerService
              // The bot's single webhook gains an install on Create. Keep its
              // one-time view mounted only within the same bot and session.
              key={
                service.provider === "webhook"
                  ? hashAppQueryKey(botConnectorQueryKeys.webhook(viewer, bot))
                  : serviceDraftKey(
                      service.provider,
                      service.installKey ?? service.provider,
                    )
              }
              service={service}
              bot={bot}
              controller={controller}
              listKey={listKey}
              onConnectors={props.onConnectors}
            />
          ))
        : null}
      {showSave && controller.saveFailed ? (
        <p className="text-ui-xs text-destructive">
          Couldn't save Triggers. Save again to retry.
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

function LoadFailed(props: {
  readonly fetching: boolean;
  readonly onRetry: () => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-ui-xs text-destructive">
        Couldn't load Triggers.
      </span>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        disabled={props.fetching}
        onClick={props.onRetry}
      >
        Retry
        {props.fetching ? (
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
