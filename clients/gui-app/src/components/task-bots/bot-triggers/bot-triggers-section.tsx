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
import {
  BotWebhookRequests,
  BotWebhooks,
  WebhookAddFailure,
  WebhookServiceRow,
  type LeaveSettings,
} from "@/components/task-bots/bot-triggers/webhook/bot-webhooks";
import type { BotWebhooksForm } from "@/components/task-bots/bot-triggers/webhook/use-bot-webhooks-form";
import { SandboxRemovedLine } from "@/components/task-bots/sandbox-removed-line";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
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

export function BotTriggersSection(props: {
  readonly onAsk?: (() => void) | null;
  readonly controller: BotTriggersController;
  /** Null for a bot the server does not know. */
  readonly webhooks: BotWebhooksForm | null;
  /** Asks to close the settings with `close`, for a chat a webhook leads to. */
  readonly onLeave: LeaveSettings;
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
  const { controller, webhooks } = props;
  const { adding, setAdding } = controller;
  const sandboxRemoved = props.sandboxRemoved === true;
  const bot = props.bot;
  const justPicked = useRef<string | null>(null);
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
  if (webhooks !== null && webhooks.requestsOf !== null) {
    return (
      <BotWebhookRequests
        form={webhooks}
        webhook={webhooks.requestsOf}
        onLeave={props.onLeave}
      />
    );
  }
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
        webhooks={webhooks}
        empty={hasNoTriggers(controller, webhooks, listening)}
        canAdd={offersTriggers(props)}
        choosing={adding === "choose"}
        onToggle={() => setAdding(adding === "choose" ? null : "choose")}
      />
      {sandboxRemoved ? <SandboxRemovedLine /> : null}
      <LoadFailed
        controller={controller}
        webhooks={webhooks}
        listening={listening}
        noRight={props.noRight === true}
      />
      {isLoading(controller, webhooks) ? (
        <AgentSpinningDots
          className={undefined}
          testId="bot-triggers-loading"
          variant={undefined}
          tone="muted"
        />
      ) : null}
      <UnavailableEdits controller={controller} />
      {adding === "choose" && offersTriggers(props) ? (
        <TriggerServiceList
          first={
            <WebhookServiceRow
              form={webhooks}
              disabled={controller.saving}
              onAdded={() => setAdding(null)}
            />
          }
          services={controller.canEdit ? controller.services : []}
          disabled={controller.saving}
          onPick={(picked) => {
            justPicked.current = cardKey(picked);
            setAdding(picked);
          }}
          onConnect={props.onConnectors}
        />
      ) : null}
      {webhooks === null ? null : (
        <>
          <WebhookAddFailure form={webhooks} />
          <BotWebhooks form={webhooks} onLeave={props.onLeave} />
        </>
      )}
      {bot !== null
        ? controller.services.map((service) => (
            <BotTriggerService
              key={cardKey(service)}
              service={service}
              bot={bot}
              controller={controller}
              sandboxRemoved={sandboxRemoved}
              readOnly={right.readOnly}
              readsHeld={right.readsHeld}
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
      <AskAdminLine shown={right.asksAdmin} />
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

function isLoading(
  controller: BotTriggersController,
  webhooks: BotWebhooksForm | null,
): boolean {
  return controller.phase === "loading" || webhooks?.loading === true;
}

/** Whether every read answered, and with no trigger at all. */
function hasNoTriggers(
  controller: BotTriggersController,
  webhooks: BotWebhooksForm | null,
  listening: ListeningTriggersRead,
): boolean {
  if (isLoading(controller, webhooks) || controller.loadFailed) return false;
  if (webhooks !== null && (webhooks.failed || webhooks.webhooks.length > 0)) {
    return false;
  }
  return controller.bindings.length === 0 && listening.none;
}

/** How the tab stands for a person the server refuses every change. */
function triggerRight(
  props: {
    readonly noRight?: boolean;
    readonly rightUnread?: boolean;
    readonly controller: BotTriggersController;
    readonly webhooks: BotWebhooksForm | null;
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
    // This read is refused to a person without the right.
    readsHeld: readOnly || props.rightUnread === true,
    asksAdmin: readOnly && nothingListed && noWebhook(props.webhooks),
  };
}

/** No webhook to show, to wait for or to add. */
function noWebhook(webhooks: BotWebhooksForm | null): boolean {
  if (webhooks === null) return true;
  return (
    !webhooks.loading &&
    !webhooks.failed &&
    !webhooks.offered &&
    webhooks.webhooks.length === 0
  );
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

/** Whether the person can add a trigger here: a webhook, or another service's. */
function offersTriggers(props: {
  readonly controller: BotTriggersController;
  readonly webhooks: BotWebhooksForm | null;
  readonly sandboxRemoved?: boolean;
}): boolean {
  const { controller, webhooks } = props;
  return (
    props.sandboxRemoved !== true &&
    (webhooks?.offered === true ||
      (controller.canEdit && controller.services.length > 0))
  );
}

function AskAdminLine(props: { readonly shown: boolean }) {
  if (!props.shown) return null;
  return (
    <p className="text-ui-xs text-muted-foreground">
      Ask a team admin to change the triggers.
    </p>
  );
}

/** Which of the tab's reads failed, among those this person makes. */
function failedReads(props: {
  readonly controller: BotTriggersController;
  readonly webhooks: BotWebhooksForm | null;
  readonly listening: ListeningTriggersRead;
  readonly noRight: boolean;
}) {
  const { controller, webhooks, listening } = props;
  // Someone who can only look at the bot is refused the other services'
  // triggers. An owner without the connector right still reads them.
  const readsServices = webhooks?.canEdit !== false || props.noRight;
  // A refused list says it all, unless something else is also out.
  const listeningSays = controller.loadFailed || !controller.refused;
  return {
    servicesFailed: controller.loadFailed && readsServices,
    webhooksFailed: webhooks?.failed === true,
    listeningFailed: listening.failed && readsServices && listeningSays,
  };
}

function LoadFailed(props: {
  readonly controller: BotTriggersController;
  readonly webhooks: BotWebhooksForm | null;
  readonly listening: ListeningTriggersRead;
  readonly noRight: boolean;
}) {
  const { controller, webhooks, listening } = props;
  const { servicesFailed, webhooksFailed, listeningFailed } =
    failedReads(props);
  if (!servicesFailed && !webhooksFailed && !listeningFailed) return null;
  const fetching =
    (servicesFailed && controller.loadFetching) ||
    (webhooksFailed && webhooks?.fetching === true) ||
    (listeningFailed && listening.fetching);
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
          if (servicesFailed) controller.retryLoad();
          if (webhooksFailed) webhooks?.retry();
          if (listeningFailed) listening.retry();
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
  webhooks,
  empty,
  canAdd,
  choosing,
  onToggle,
}: {
  readonly onAsk: (() => void) | null | undefined;
  readonly controller: BotTriggersController;
  readonly webhooks: BotWebhooksForm | null;
  readonly empty: boolean;
  readonly canAdd: boolean;
  readonly choosing: boolean;
  readonly onToggle: () => void;
}) {
  // What is typed in a webhook's open row comes first.
  const typing = webhooks !== null && webhooks.draft !== null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-ui-sm font-medium text-foreground">
        {onAsk !== undefined && empty ? "No triggers" : "Event triggers"}
      </h2>
      {canAdd ? (
        <div className="flex w-full gap-2 sm:w-auto">
          {onAsk !== undefined ? (
            <Button
              type="button"
              size="default-touch"
              variant={empty ? "default" : "outline"}
              className="flex-1 sm:flex-none"
              disabled={onAsk === null || controller.saving || typing}
              onClick={onAsk ?? undefined}
            >
              <MessageSquare aria-hidden /> Ask in chat
            </Button>
          ) : null}
          <Button
            type="button"
            size="default-touch"
            variant="outline"
            className="flex-1 sm:flex-none"
            aria-expanded={choosing}
            disabled={typing}
            onClick={onToggle}
          >
            {choosing ? (
              "Done"
            ) : (
              <>
                <Plus aria-hidden /> Add by hand
              </>
            )}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
