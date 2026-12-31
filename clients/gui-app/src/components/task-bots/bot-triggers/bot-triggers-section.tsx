import { FailedLine } from "@/components/task-bots/bot-triggers/read-lines";
import { AskAdminLine } from "@/components/task-bots/bot-triggers/ask-admin-line";
import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { MessageSquare, Plus } from "lucide-react";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import type {
  ConnectorBindingDetails,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import { BotTriggerService } from "@/components/task-bots/bot-triggers/bot-trigger-service";
import { ListeningTriggers } from "@/components/task-bots/bot-triggers/listening-triggers";
import { PagerDutyServiceChoice } from "@/components/task-bots/bot-triggers/pagerduty-service-choice";
import { StandingList } from "@/components/task-bots/bot-triggers/standing-list";
import { TriggerList } from "@/components/task-bots/bot-triggers/trigger-list";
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
  canAddTrigger,
  eventBindings,
  serviceOf,
} from "@/hooks/bot-triggers/bot-trigger-model";
import {
  serviceDraftKey,
  type BotTriggersController,
  type OpenTriggerForm,
  type PickedTriggerService,
} from "@/hooks/bot-triggers/use-bot-triggers";
import {
  useListeningTriggers,
  type ListeningTriggersRead,
} from "@/hooks/bot-triggers/use-listening-triggers";
import { useListedTriggers } from "@/hooks/bot-triggers/use-listed-triggers";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { cn } from "@/lib/utils";

interface SectionProps {
  readonly localServices?: ReactNode;
  readonly onAsk?: (() => void) | null;
  readonly controller: BotTriggersController;
  /** Null for a bot the server does not know. */
  readonly webhooks: BotWebhooksForm | null;
  /** Asks to close the settings with `close`, for a chat a webhook leads to. */
  readonly onLeave: LeaveSettings;
  /** The bot's computer. */
  readonly hostId: string;
  readonly bot: ConnectorBotKey | null;
  readonly sandboxRemoved?: boolean;
  /** The server says this person may not change what the bot is connected to. */
  readonly noRight?: boolean;
  /** Whether that is still unread. */
  readonly rightUnread?: boolean;
  /** Whether the section is on the screen. */
  readonly shown: boolean;
  /** Whether a trigger's GitLab project is off the Connectors list. */
  readonly projectOff: (binding: ConnectorBindingDetails) => boolean;
  /** Where a new trigger starts, for a bot that is kept to one place. */
  readonly startScope: (provider: ConnectorProviderId) => string | null;
  readonly onConnectors: (provider: ConnectorProviderId) => void;
  /** Connects a service again whose access ended. */
  readonly onReconnect: (provider: ConnectorProviderId) => void;
}

export function BotTriggersSection(props: SectionProps) {
  const { bot, controller, webhooks } = props;
  const requestsOf = webhooks?.requestsOf ?? null;
  return (
    <>
      {webhooks === null || requestsOf === null ? null : (
        <BotWebhookRequests
          form={webhooks}
          webhook={requestsOf}
          onLeave={props.onLeave}
        />
      )}
      {/* The requests stand in for the triggers, whose list keeps its state. */}
      <section
        aria-label="Triggers"
        aria-busy={controller.phase === "loading" || controller.saving}
        data-testid="bot-triggers"
        hidden={requestsOf !== null}
      >
        {bot === null ? null : <BotTriggers {...props} bot={bot} />}
      </section>
    </>
  );
}

function BotTriggers(props: SectionProps & { readonly bot: ConnectorBotKey }) {
  const { bot, controller, webhooks } = props;
  const { form, services, setAdding } = controller;
  const sandboxRemoved = props.sandboxRemoved === true;
  const section = useRef<HTMLDivElement>(null);
  const formRoot = useRef<HTMLDivElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  useFormFocus({
    section,
    formRoot,
    addButton,
    formKey: openFormKey(form),
  });
  const phone = useBotEditorSheet();
  const { triggers, change } = useListedTriggers(
    bot,
    [
      ...eventBindings(services, controller.bindings),
      ...controller.bindings.filter(
        (binding) =>
          controller.unread(binding.provider) &&
          serviceOf(services, binding) === undefined,
      ),
    ],
    controller.bindingsSettled,
  );
  const listening = useListeningTriggers(bot, "slack");
  const empty = readNothing(props) && triggers.length === 0 && listening.none;
  const offers = offersTriggers(props);
  const right = triggerRight(props, listening, triggers.length);
  const listKey = controller.bindings
    .map((binding) => `${binding.id}:${binding.updatedAt}`)
    .join("|");
  const choosing = isChoosing(props);
  const { account, setAccount } = useServiceChoice(controller, choosing);
  useChoosingFocus({
    choosing,
    picking: account !== null,
    backButton,
    addButton,
  });
  const listHidden = form !== null || choosing;
  const addButtons =
    choosing || !offers ? null : (
      <AddButtons
        buttonRef={addButton}
        onAsk={askOverTyped(props)}
        controller={controller}
        first={empty}
        wide={phone}
      />
    );
  return (
    <div ref={section} className="flex flex-col gap-3">
      {/* An open form stands in for the list; the list keeps its state. */}
      <SectionHead
        hidden={form !== null || account !== null}
        choosing={choosing}
        empty={props.onAsk !== undefined && empty}
        saving={controller.saving}
        backRef={backButton}
        onBack={() => setAdding(null)}
      >
        {phone ? null : addButtons}
      </SectionHead>
      <SectionNotices
        controller={controller}
        webhooks={webhooks}
        listening={listening}
        sandboxRemoved={sandboxRemoved}
        loading={isLoading(props)}
        noRight={props.noRight === true}
      />
      {choosing ? (
        <ServiceChooser
          bot={bot}
          account={account}
          onPagerDuty={setAccount}
          controller={controller}
          webhooks={webhooks}
          startScope={props.startScope}
          onConnectors={props.onConnectors}
        />
      ) : null}
      {webhooks === null || form !== null ? null : (
        <WebhookAddFailure form={webhooks} />
      )}
      <div hidden={listHidden} className="flex flex-col gap-3 empty:hidden">
        {webhooks === null ? null : (
          <BotWebhooks form={webhooks} onLeave={props.onLeave} />
        )}
        <TriggerList
          bot={bot}
          hostId={props.hostId}
          controller={controller}
          triggers={triggers}
          shown={props.shown}
          readOnly={right.readOnly}
          readsHeld={right.readsHeld}
          sandboxRemoved={sandboxRemoved}
          projectOff={props.projectOff}
          stacked={phone}
          onChange={(binding, pressed) => void change(binding, pressed)}
          onReconnect={props.onReconnect}
          onFocusLost={() => addButton.current?.focus()}
        />
        <ListeningTriggers bot={bot} provider="slack" rows={listening.rows} />
        {props.localServices}
        {phone ? addButtons : null}
      </div>
      {controller.available.map((service) => (
        <BotTriggerService
          key={cardKey(service)}
          service={service}
          hostId={props.hostId}
          bot={bot}
          controller={controller}
          sandboxRemoved={sandboxRemoved}
          choosing={choosing}
          readOnly={right.readOnly}
          readsHeld={right.readsHeld}
          listKey={listKey}
          formRef={formRoot}
          onChange={(binding, pressed) => void change(binding, pressed)}
          onConnectors={props.onConnectors}
        />
      ))}
      {right.readOnly ? null : (
        <div hidden={listHidden} className="contents">
          <StandingList bot={bot} disabled={!controller.canEdit} />
        </div>
      )}
      <AskAdminLine shown={right.asksAdmin} className={undefined} />
    </div>
  );
}

function useServiceChoice(
  controller: BotTriggersController,
  choosing: boolean,
) {
  const [account, setAccount] = useState<string | null>(null);
  const current =
    choosing &&
    controller.available.some(
      (service) =>
        service.provider === "pagerduty" &&
        service.installKey === account &&
        service.connected,
    );
  if (account !== null && !current) setAccount(null);
  return { account, setAccount };
}

function isLoading({ controller, webhooks }: SectionProps): boolean {
  return controller.phase === "loading" || webhooks?.loading === true;
}

/** Whether the services' reads answered, and the webhooks' with none. */
function readNothing(props: SectionProps): boolean {
  const { controller, webhooks } = props;
  return (
    !isLoading(props) &&
    !controller.loadFailed &&
    (webhooks === null || (!webhooks.failed && webhooks.webhooks.length === 0))
  );
}

/** How the tab stands for a person the server refuses every change. */
function triggerRight(
  props: SectionProps,
  listening: ListeningTriggersRead,
  listed: number,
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
        listed === 0;
  return {
    readOnly,
    // Place names are refused to a person without the right.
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

/** Ask in chat closes the settings, so what is typed in a webhook is asked about first. */
function askOverTyped({
  onAsk,
  webhooks,
}: SectionProps): (() => void) | null | undefined {
  if (!onAsk || webhooks === null) return onAsk;
  return () => webhooks.leave(onAsk, null);
}

/** Whether the person can add a trigger here: a webhook, or another service's. */
function offersTriggers(props: SectionProps): boolean {
  if (props.localServices) return false;
  const { controller, webhooks } = props;
  return (
    props.sandboxRemoved !== true &&
    (webhooks?.offered === true ||
      (controller.canEdit && controller.available.some(canAddTrigger)))
  );
}

/** Whether the services stand open. An Add there ends the offer until it saved. */
function isChoosing(props: SectionProps): boolean {
  const { adding, saving } = props.controller;
  return (
    adding === "choose" &&
    (offersTriggers(props) || (saving && props.sandboxRemoved !== true))
  );
}

function SectionNotices(props: {
  readonly controller: BotTriggersController;
  readonly webhooks: BotWebhooksForm | null;
  readonly listening: ListeningTriggersRead;
  readonly sandboxRemoved: boolean;
  readonly loading: boolean;
  readonly noRight: boolean;
}) {
  const { controller } = props;
  return (
    <>
      {props.sandboxRemoved ? <SandboxRemovedLine /> : null}
      <LoadFailed
        controller={controller}
        webhooks={props.webhooks}
        listening={props.listening}
        noRight={props.noRight}
      />
      {props.loading ? (
        <AgentSpinningDots
          className={undefined}
          testId="bot-triggers-loading"
          variant={undefined}
          tone="muted"
        />
      ) : null}
      {controller.form === null &&
      controller.saveFailed &&
      controller.loadFailed ? (
        <FailedLine text="Couldn't save" className={undefined} />
      ) : null}
      <UnavailableEdits controller={controller} />
    </>
  );
}

/** What a trigger can be added for by hand: a webhook, or another service. */
function ServiceChooser(props: {
  readonly bot: ConnectorBotKey;
  readonly account: string | null;
  readonly onPagerDuty: (installKey: string | null) => void;
  readonly controller: BotTriggersController;
  readonly webhooks: BotWebhooksForm | null;
  readonly startScope: SectionProps["startScope"];
  readonly onConnectors: (provider: ConnectorProviderId) => void;
}) {
  const { controller, account } = props;
  if (account !== null)
    return (
      <PagerDutyServiceChoice
        bot={props.bot}
        installKey={account}
        saving={controller.saving}
        onBack={() => props.onPagerDuty(null)}
        onPick={(id) => controller.addAtOnce(account, id)}
      />
    );
  return (
    <TriggerServiceList
      first={
        <WebhookServiceRow form={props.webhooks} disabled={controller.saving} />
      }
      services={
        controller.canEdit || controller.saving
          ? controller.available.filter(canAddTrigger)
          : []
      }
      disabled={controller.saving}
      onPick={(picked) => {
        const { provider, installKey } = picked;
        if (provider === "pagerduty" && installKey !== null) {
          props.onPagerDuty(installKey);
          return;
        }
        const scopeKey = props.startScope(provider);
        if (scopeKey !== null && installKey !== null)
          controller.setNewScopeKey(
            serviceDraftKey(provider, installKey),
            scopeKey,
          );
        controller.setAdding(picked);
      }}
      onConnect={props.onConnectors}
    />
  );
}

function SectionHead(props: {
  readonly hidden: boolean;
  readonly choosing: boolean;
  readonly empty: boolean;
  readonly saving: boolean;
  readonly backRef: Ref<HTMLButtonElement>;
  readonly onBack: () => void;
  readonly children: ReactNode;
}) {
  const { hidden, choosing, empty, saving, backRef, onBack, children } = props;
  return (
    <div
      hidden={hidden}
      className="flex flex-wrap items-center justify-between gap-2"
    >
      <h2 className="text-ui-sm font-medium text-foreground">
        {headingOf(choosing, empty)}
      </h2>
      {choosing ? (
        <Button
          ref={backRef}
          type="button"
          size="sm"
          variant="ghost"
          disabled={saving}
          onClick={onBack}
        >
          Back
        </Button>
      ) : null}
      {children}
    </div>
  );
}

function headingOf(choosing: boolean, empty: boolean): string {
  if (choosing) return "Add by hand";
  return empty ? "No triggers" : "Event triggers";
}

function openFormKey(form: OpenTriggerForm | null): string | null {
  if (form === null) return null;
  return form.kind === "edit" ? form.binding.id : form.serviceKey;
}

/**
 * What was pressed to open a form is gone or hidden once it is open, and the
 * form is gone once it closes, so focus moves with them: into the form, then
 * to its trigger's Edit, or to Add by hand where there is none. A person who
 * is somewhere else in the window by then stays there.
 */
function useFormFocus(input: {
  readonly section: RefObject<HTMLElement | null>;
  readonly formRoot: RefObject<HTMLElement | null>;
  readonly addButton: RefObject<HTMLElement | null>;
  readonly formKey: string | null;
}): void {
  const { section, formRoot, addButton, formKey } = input;
  const seen = useRef(formKey);
  useLayoutEffect(() => {
    const closed = seen.current;
    if (closed === formKey) return;
    seen.current = formKey;
    const { activeElement } = document;
    const lost = focusLost();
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
  }, [formKey, section, formRoot, addButton]);
}

/** Add by hand and Back take each other's place, and the focus with it. */
function useChoosingFocus(input: {
  readonly choosing: boolean;
  readonly picking: boolean;
  readonly backButton: RefObject<HTMLElement | null>;
  readonly addButton: RefObject<HTMLElement | null>;
}): void {
  const { choosing, picking, backButton, addButton } = input;
  const step = picking ? "picking" : choosing;
  const seen = useRef(step);
  useLayoutEffect(() => {
    if (seen.current === step) return;
    seen.current = step;
    if (step === "picking") return;
    if (focusLost()) (choosing ? backButton : addButton).current?.focus();
  }, [step, choosing, backButton, addButton]);
}

/** Whether what had the focus is gone from the page. */
function focusLost(): boolean {
  const { activeElement } = document;
  return activeElement === null || activeElement === document.body;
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

function AddButtons(props: {
  readonly buttonRef: Ref<HTMLButtonElement>;
  readonly onAsk: (() => void) | null | undefined;
  readonly controller: BotTriggersController;
  /** Whether the bot has no trigger yet. */
  readonly first: boolean;
  /** Each as wide as the other, across the whole width. */
  readonly wide: boolean;
}) {
  const { buttonRef, onAsk, controller, first, wide } = props;
  const grow = wide ? "min-h-11 flex-1" : undefined;
  return (
    <div className={cn("flex flex-wrap gap-2", wide && "w-full")}>
      {onAsk === undefined ? null : (
        <Button
          type="button"
          size="sm"
          variant={first ? "default" : "outline"}
          className={grow}
          disabled={onAsk === null || controller.saving}
          onClick={onAsk ?? undefined}
        >
          <MessageSquare aria-hidden /> Ask in chat
        </Button>
      )}
      <Button
        ref={buttonRef}
        type="button"
        size="sm"
        variant="outline"
        className={grow}
        onClick={() => controller.setAdding("choose")}
      >
        <Plus aria-hidden /> Add by hand
      </Button>
    </div>
  );
}
