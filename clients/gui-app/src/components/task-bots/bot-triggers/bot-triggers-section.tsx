import { useLayoutEffect, useRef, type RefObject } from "react";
import { MessageSquare, Plus } from "lucide-react";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import type {
  ConnectorBindingDetails,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import { BotTriggerService } from "@/components/task-bots/bot-triggers/bot-trigger-service";
import { ListeningTriggers } from "@/components/task-bots/bot-triggers/listening-triggers";
import { StandingList } from "@/components/task-bots/bot-triggers/standing-list";
import { TriggerServiceList } from "@/components/task-bots/bot-triggers/trigger-service-list";
import { SandboxRemovedLine } from "@/components/task-bots/sandbox-removed-line";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  bindingDirty,
  removedDraft,
} from "@/hooks/bot-triggers/bot-trigger-model";
import {
  useListeningTriggers,
  type ListeningTriggersRead,
} from "@/hooks/bot-triggers/use-listening-triggers";
import {
  serviceDraftKey,
  type BotTriggersController,
  type OpenTriggerForm,
  type PickedTriggerService,
} from "@/hooks/bot-triggers/use-bot-triggers";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { botConnectorQueryKeys } from "@/lib/query-keys";

export function BotTriggersSection(props: {
  readonly onAsk?: (() => void) | null;
  readonly controller: BotTriggersController;
  /** The bot's computer. */
  readonly hostId: string;
  readonly bot: ConnectorBotKey | null;
  readonly sandboxRemoved?: boolean;
  /** Whether a trigger's GitLab project is off the Connectors list. */
  readonly projectOff: (binding: ConnectorBindingDetails) => boolean;
  readonly onConnectors: (provider: ConnectorProviderId) => void;
}) {
  const { controller } = props;
  const { adding, form, setAdding } = controller;
  const sandboxRemoved = props.sandboxRemoved === true;
  const bot = props.bot;
  const section = useRef<HTMLElement>(null);
  const formRoot = useRef<HTMLDivElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  useFormFocus({
    section,
    formRoot,
    addButton,
    formKey: form === null ? null : openFormKey(form),
    choosing: adding === "choose",
  });
  const choosing = listsServices(controller);
  const viewer = useBotConnectorViewer();
  const listening = useListeningTriggers(bot, "slack");
  const listKey = controller.bindings
    .map((binding) => `${binding.id}:${binding.updatedAt}`)
    .join("|");
  return (
    <section
      ref={section}
      aria-label="Triggers"
      aria-busy={controller.phase === "loading" || controller.saving}
      className="flex flex-col gap-3"
      data-testid="bot-triggers"
    >
      {/* An open form stands in for the list; the list keeps its state. */}
      <TriggerHeading
        hidden={form !== null}
        addButton={addButton}
        onAsk={props.onAsk}
        controller={controller}
        empty={controller.bindings.length === 0 && listening.none}
        canAdd={!sandboxRemoved}
        choosing={choosing}
        onToggle={() => setAdding(choosing ? null : "choose")}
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
      {choosing && !sandboxRemoved ? (
        <TriggerServiceList
          services={controller.services}
          disabled={controller.saving}
          onPick={setAdding}
          onAdd={controller.addAtOnce}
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
              hostId={props.hostId}
              bot={bot}
              controller={controller}
              sandboxRemoved={sandboxRemoved}
              projectOff={props.projectOff}
              listKey={listKey}
              formRef={formRoot}
              onRemove={(binding, descriptor) =>
                controller.setExisting(removedDraft(binding, descriptor))
              }
              onConnectors={props.onConnectors}
            />
          ))
        : null}
      {bot === null ? null : (
        <div hidden={form !== null} className="contents">
          <ListeningTriggers bot={bot} provider="slack" rows={listening.rows} />
        </div>
      )}
      {form === null ? <HeldEdits controller={controller} /> : null}
      {bot === null ? null : (
        <div hidden={form !== null} className="contents">
          <StandingList bot={bot} disabled={!controller.canEdit} />
        </div>
      )}
    </section>
  );
}

/**
 * Whether the list of services is open. It stays while an Add in it is saved,
 * though the window takes the right to edit away for that time.
 */
function listsServices({
  adding,
  canEdit,
  saving,
}: BotTriggersController): boolean {
  return adding === "choose" && (canEdit || saving);
}

function openFormKey(form: OpenTriggerForm): string {
  return form.kind === "edit" ? form.binding.id : form.serviceKey;
}

/**
 * What was pressed to open a form is gone or hidden once it is open, and the
 * form is gone once it closes, so focus moves with them: into the form, then
 * to its trigger's Edit, or to Add by hand where there is none. That is also
 * where it goes from a service that was added at once. A person who is
 * somewhere else in the window by then stays there.
 */
function useFormFocus(input: {
  readonly section: RefObject<HTMLElement | null>;
  readonly formRoot: RefObject<HTMLElement | null>;
  readonly addButton: RefObject<HTMLElement | null>;
  readonly formKey: string | null;
  /** The list of services is open. */
  readonly choosing: boolean;
}): void {
  const { section, formRoot, addButton, formKey, choosing } = input;
  const seen = useRef({ formKey, choosing });
  useLayoutEffect(() => {
    const { formKey: closed, choosing: chose } = seen.current;
    seen.current = { formKey, choosing };
    if (closed === formKey && (choosing || !chose)) return;
    const { activeElement } = document;
    const lost = activeElement === null || activeElement === document.body;
    if (formKey !== null) {
      const here = section.current?.contains(activeElement) === true;
      if (lost || here) formRoot.current?.focus();
      return;
    }
    if (!lost) return;
    // The row is drawn anew, so its button is another one than was pressed.
    const edit = [
      ...(section.current?.querySelectorAll<HTMLButtonElement>(
        "button[data-trigger-edit]",
      ) ?? []),
    ].find((button) => button.dataset.triggerEdit === closed);
    (edit?.disabled === false ? edit : addButton.current)?.focus();
  }, [formKey, choosing, section, formRoot, addButton]);
}

function cardKey({ provider, installKey }: PickedTriggerService): string {
  return serviceDraftKey(provider, installKey ?? provider);
}

/** The held changes of the list, which no open form saves. */
function HeldEdits(props: { readonly controller: BotTriggersController }) {
  const { controller } = props;
  const changed = controller.bindings.some((binding) =>
    controller.drafts.some(
      (draft) => draft.bindingId === binding.id && bindingDirty(draft, binding),
    ),
  );
  return (
    <>
      {controller.saveFailed ? (
        <p className="text-ui-xs text-destructive">
          Couldn't save Triggers. Save again to retry.
        </p>
      ) : null}
      {changed ? (
        <Button
          type="button"
          size="sm"
          className="self-end"
          disabled={!controller.canSave || controller.saving}
          onClick={() => void controller.save()}
        >
          Save
          {controller.saving ? (
            <AgentSpinningDots
              className="ml-1"
              testId="bot-triggers-save-spinner"
              variant={undefined}
            />
          ) : null}
        </Button>
      ) : null}
    </>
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

function LoadFailed(props: {
  readonly controller: BotTriggersController;
  readonly listening: ListeningTriggersRead;
}) {
  const { controller, listening } = props;
  if (!controller.loadFailed && !listening.failed) return null;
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
  hidden,
  addButton,
  onAsk,
  controller,
  empty,
  canAdd,
  choosing,
  onToggle,
}: {
  readonly hidden: boolean;
  readonly addButton: RefObject<HTMLButtonElement | null>;
  readonly onAsk: (() => void) | null | undefined;
  readonly controller: BotTriggersController;
  readonly empty: boolean;
  readonly canAdd: boolean;
  readonly choosing: boolean;
  readonly onToggle: () => void;
}) {
  const adds = choosing && controller.saving;
  return (
    <div
      hidden={hidden}
      className="flex flex-wrap items-center justify-between gap-2"
    >
      <h2 className="text-ui-sm font-medium text-foreground">
        {onAsk !== undefined && controller.phase === "ready" && empty
          ? "No triggers"
          : "Event triggers"}
      </h2>
      {canAdd &&
      (controller.canEdit || choosing) &&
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
            ref={addButton}
            type="button"
            size="sm"
            variant="outline"
            aria-expanded={choosing}
            disabled={adds}
            onClick={onToggle}
          >
            <Plus aria-hidden /> Add by hand
          </Button>
        </div>
      ) : null}
    </div>
  );
}
