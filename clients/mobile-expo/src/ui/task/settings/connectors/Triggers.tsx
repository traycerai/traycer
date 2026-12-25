import type { ConnectorBindingSchema } from "@traycer/protocol/environment/connector-bindings";
import type { ConnectorBindingDetails } from "@traycer/protocol/environment/connector-bot-settings";
import { connectorCatalogueIdForProvider } from "@traycer/protocol/environment/connector-catalogue";
import { useEffect, useMemo, useState, type ReactElement } from "react";
import {
  ActivityIndicator,
  FlatList,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import {
  isProjectOff,
  PROJECT_OFF_NOTE,
} from "@/components/task-bots/bot-channels/mention-model";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  ALL_SCOPE,
  bindingBelongsToCard,
  canPauseBinding,
  serviceLabels,
  shownLabel,
  triggerParameterLabel,
  unnamedPlace,
  withParameter,
  withTriggerToggled,
  type BotTriggerServiceAdvertisement,
  type TriggerDraft,
} from "@/hooks/bot-triggers/bot-trigger-model";
import {
  hasNewDraftEdit,
  serviceDraftKey,
} from "@/hooks/bot-triggers/use-bot-triggers";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import type { Readable } from "../../../../live/directory/plane";
import { useReadable } from "../../../../live/directory/use-readable";
import { useAppearance } from "../../../appearance";
import { useBar } from "../../../shell/bar";
import { AppText, EmptyState, haptic } from "../../../shell/controls";
import { useNavigator } from "../../../shell/navigator";
import { Group, Row, SkeletonRows } from "../../../shell/rows";
import type { NameOf } from "../../published/names";
import { SandboxRemoved } from "./Channels";
import {
  useConnectorPages,
  useConnectorView,
  useShared,
  type ConnectorPages,
  type ConnectorView,
} from "./forms";
import {
  ConnectRow,
  Field,
  pageProps,
  Problem,
  ServiceMark,
  SwitchRow,
} from "./parts";
import {
  eventNames,
  hasEvents,
  isPicked,
  mentionsKept,
  placeName,
  useServiceState,
  type ServiceState,
} from "./scope";
import { Webhook } from "./Webhook";

const nothing = () => undefined;

function cardKey({
  provider,
  installKey,
}: Pick<BotTriggerServiceAdvertisement, "provider" | "installKey">): string {
  return serviceDraftKey(provider, installKey ?? provider);
}

function connectTo(
  pages: ConnectorPages,
  { provider }: BotTriggerServiceAdvertisement,
  then: () => void,
) {
  pages.connect(provider, {
    reconnect: false,
    onConnected: () => {
      pages.view.get().triggers.setAdding({ provider, installKey: null });
      then();
    },
    onCancelled: nothing,
  });
}

/** What starts the bot without a message from a person. */
export function Triggers({
  view,
  nameOf,
  onAsk,
}: {
  view: ConnectorView;
  nameOf: NameOf;
  /**
   * Asks the bot to add one in its chat. Null while something is unsaved,
   * undefined on a computer whose bots cannot.
   */
  onAsk: (() => void) | null | undefined;
}) {
  const pages = useConnectorPages();
  const viewer = useBotConnectorViewer();
  const { triggers, saving, sandboxRemoved } = view;
  // Save locks the tab with the rest of the sheet.
  const controller = {
    ...triggers,
    saving: triggers.saving || saving,
    canEdit: triggers.canEdit && !saving,
  };
  const { bot } = view.channels;
  const none = controller.phase === "ready" && controller.bindings.length === 0;
  const canAdd =
    !sandboxRemoved &&
    controller.canEdit &&
    controller.services.some((service) => service.provider !== "webhook");
  const listKey = controller.bindings
    .map((binding) => `${binding.id}:${binding.updatedAt}`)
    .join("|");
  return (
    <>
      {sandboxRemoved && <SandboxRemoved />}
      {controller.loadFailed && (
        <Problem
          line="Couldn’t load Triggers."
          tone="error"
          action={{
            label: "Retry",
            disabled: controller.loadFetching,
            onPress: controller.retryLoad,
          }}
        />
      )}
      {controller.phase === "loading" && (
        <Group>
          <SkeletonRows count={2} />
        </Group>
      )}
      {controller.discardUnavailableEdits !== null && (
        <Problem
          line="Some trigger edits can’t be saved right now."
          tone="muted"
          action={{
            label: "Discard unavailable edits",
            disabled: controller.saving || !controller.canEdit,
            onPress: controller.discardUnavailableEdits,
          }}
        />
      )}
      {(canAdd || none) && (
        <Group title={none ? "No triggers" : "Event triggers"}>
          {canAdd && onAsk !== undefined && (
            <Row
              title="Ask in chat"
              symbol="bubble.left"
              tone="accent"
              disabled={onAsk === null || controller.saving}
              onPress={onAsk ?? undefined}
            />
          )}
          {canAdd && (
            <Row
              title="Add by hand"
              symbol="plus"
              tone="accent"
              trailing="chevron"
              disabled={controller.saving}
              onPress={() => {
                controller.setAdding("choose");
                pages.push("Add by hand", <ServiceList />, () => {
                  const { triggers: left } = pages.view.get();
                  if (left.adding === "choose") left.setAdding(null);
                });
              }}
            />
          )}
        </Group>
      )}
      {controller.services.map((service) => (
        <Service
          // The one webhook gains an install on Create, and its key is shown
          // only while it stays mounted for the same bot and sign-in.
          key={
            service.provider === "webhook"
              ? hashAppQueryKey(botConnectorQueryKeys.webhook(viewer, bot))
              : cardKey(service)
          }
          service={service}
          view={{ ...view, triggers: controller }}
          listKey={listKey}
          nameOf={nameOf}
        />
      ))}
    </>
  );
}

/** The services a trigger can come from, one row for each account. */
function ServiceList() {
  const pages = useConnectorPages();
  const go = useNavigator();
  const { triggers, saving } = useConnectorView();
  const disabled = triggers.saving || saving || !triggers.canEdit;
  return (
    <ScrollView {...pageProps}>
      <Group>
        {triggers.services
          .filter((service) => service.provider !== "webhook")
          .map((service) => {
            const { provider, installKey } = service;
            const {
              provider: name,
              account,
              serviceName,
            } = serviceLabels(service);
            const mark = connectorCatalogueIdForProvider(provider) ?? provider;
            return service.connected ? (
              <Row
                key={cardKey(service)}
                title={name}
                subtitle={account || undefined}
                leading={<ServiceMark provider={mark} />}
                trailing="chevron"
                disabled={disabled}
                onPress={() => {
                  triggers.setAdding({ provider, installKey });
                  go.back();
                }}
              />
            ) : (
              <ConnectRow
                key={cardKey(service)}
                provider={mark}
                title={serviceName}
                disabled={disabled}
                onPress={() => connectTo(pages, service, () => go.back())}
              />
            );
          })}
      </Group>
    </ScrollView>
  );
}

function Service({
  service,
  view,
  listKey,
  nameOf,
}: {
  service: BotTriggerServiceAdvertisement;
  view: ConnectorView;
  listKey: string;
  nameOf: NameOf;
}) {
  const pages = useConnectorPages();
  const { triggers: controller, sandboxRemoved, mentions } = view;
  const { bot } = view.channels;
  const state = useServiceState(bot, service, controller, sandboxRemoved);
  const shared = useShared(state);
  const { newDraft, places, scope, serviceName } = state;
  const { descriptor, provider } = service;
  const stored = controller.bindings.filter(
    (binding) =>
      bindingBelongsToCard(binding, service) && hasEvents(descriptor, binding),
  );
  const adding =
    (!sandboxRemoved && isPicked(controller.adding, service)) ||
    (newDraft !== null && hasNewDraftEdit(newDraft));
  if (!adding && !stored.length && !state.showWebhook && !state.closed)
    return null;

  const rows = stored.flatMap((binding) => {
    const draft = controller.drafts.find(
      (item) => item.bindingId === binding.id,
    );
    if (draft === undefined || draft.removed) return [];
    const name = placeName(provider, places, draft.scopeKey);
    const author = nameOf(binding.createdByUserId);
    const origin = binding.origin === "chat" ? "From chat" : "By hand";
    const off = mentions.services.some(
      (row) => row.provider === provider && isProjectOff(row, binding),
    );
    const notes = [
      ...(author === null ? [origin] : [origin, author]),
      ...(off ? [PROJECT_OFF_NOTE] : []),
      ...(draft.paused ? ["Paused"] : []),
    ];
    const pausable =
      state.allowPause &&
      canPauseBinding(service, binding.triggers) &&
      canPauseBinding(service, draft.triggers);
    return [
      <SwitchRow
        key={binding.id}
        title={name}
        leading={null}
        toggle={
          pausable
            ? {
                label: `${draft.paused ? "Resume" : "Pause"} ${name}`,
                on: !draft.paused,
                disabled: state.editDisabled,
                onChange: (on) =>
                  controller.setExisting({ ...draft, paused: !on }),
              }
            : null
        }
        onPress={
          provider === "webhook" || state.removeDisabled
            ? null
            : () =>
                pages.push(
                  name,
                  <StoredTrigger shared={shared} id={binding.id} />,
                  nothing,
                )
        }
      >
        {provider !== "webhook" && (
          <AppText kind="footnote">
            {eventNames(descriptor, draft.triggers)}
          </AppText>
        )}
        <AppText kind="footnote" tone="muted">
          {notes.join(" · ")}
        </AppText>
      </SwitchRow>,
    ];
  });
  return (
    <>
      {state.showWebhook && (
        <Webhook
          bot={bot}
          canEdit={controller.canEdit}
          canCreate={!sandboxRemoved}
          pending={controller.webhookPending}
          setAwaitingDisplay={controller.setWebhookAwaitingDisplay}
          installKey={service.installKey}
        />
      )}
      {(rows.length > 0 || state.showConnect) && (
        <Group title={provider === "webhook" ? undefined : serviceName}>
          {rows}
          {state.showConnect && (
            <ConnectRow
              provider={connectorCatalogueIdForProvider(provider) ?? provider}
              title={serviceName}
              disabled={!controller.canEdit || controller.saving}
              onPress={() => connectTo(pages, service, nothing)}
            />
          )}
        </Group>
      )}
      {adding && state.ready && newDraft !== null && !state.closed && (
        <Group title={`New ${serviceName} trigger`} footer={scopeNote(state)}>
          <Row
            title={
              newDraft.scopeKey === null
                ? state.prompt
                : placeName(provider, places, newDraft.scopeKey)
            }
            tone={
              newDraft.scopeKey === null && hasNewDraftEdit(newDraft)
                ? "error"
                : undefined
            }
            trailing={
              scope.status === "loading" ? <ActivityIndicator /> : "chevron"
            }
            disabled={
              controller.saving || !controller.canEdit || noPlaces(state)
            }
            onPress={() =>
              pages.push(state.prompt, <PlacePage shared={shared} />, nothing)
            }
          />
          {editorRows({
            descriptor,
            triggers: newDraft.triggers,
            disabled: controller.saving || !controller.canEdit,
            listKey,
            onTriggers: (triggers) =>
              controller.setNewTriggers(state.draftKey, triggers),
          })}
        </Group>
      )}
    </>
  );
}

function noPlaces({ scope, places }: ServiceState): boolean {
  return scope.status === "ready" && places.length === 0 && !scope.hasMore;
}

function scopeNote(state: ServiceState): string | undefined {
  if (noPlaces(state))
    return `No ${state.plural} available. Check your access.`;
  return state.scope.status === "unavailable"
    ? `Couldn’t load ${state.plural}.`
    : undefined;
}

/** Where a new trigger listens. A service can list thousands of places. */
function PlacePage({ shared }: { shared: Readable<ServiceState> }) {
  const state = useReadable(shared);
  const go = useNavigator();
  const { colors } = useAppearance();
  const [query, setQuery] = useState("");
  const { service, newDraft, scope, places, controller, draftKey } = state;
  const { provider } = service;
  const chosen = newDraft?.scopeKey ?? null;
  const options = useMemo(() => {
    // One picked before the list was read again can be missing from it.
    const known =
      chosen === null ||
      chosen === ALL_SCOPE ||
      scope.status !== "ready" ||
      places.some((place) => place.key === chosen);
    const all = known
      ? places
      : [{ key: chosen, label: unnamedPlace(provider, chosen) }, ...places];
    const wanted = query.trim().toLowerCase();
    return wanted === ""
      ? all
      : all.filter(({ label }) => label.toLowerCase().includes(wanted));
  }, [chosen, places, provider, query, scope.status]);
  useBar({
    title: state.prompt,
    ...(places.length > 8
      ? {
          search: {
            placeholder: `Search ${state.plural}`,
            onChange: setQuery,
          },
        }
      : {}),
  });
  const disabled = controller.saving || !controller.canEdit;
  return (
    <FlatList
      {...pageProps}
      data={options}
      keyExtractor={(option) => option.key}
      style={{ backgroundColor: colors.row }}
      ItemSeparatorComponent={Divider}
      renderItem={({ item }) => (
        <Row
          title={shownLabel(item.label, unnamedPlace(provider, item.key))}
          trailing={item.key === chosen ? "check" : undefined}
          disabled={disabled}
          onPress={() => {
            haptic("tap");
            controller.setNewScopeKey(draftKey, item.key);
            go.back();
          }}
        />
      )}
      ListEmptyComponent={
        scope.status === "loading" ? (
          <SkeletonRows count={6} />
        ) : (
          <EmptyState
            symbol="magnifyingglass"
            title={`No ${state.plural} found`}
          />
        )
      }
      ListFooterComponent={
        scope.status === "unavailable" ? (
          <Row
            title={`Couldn’t load ${state.plural}.`}
            tone="error"
            trailing={
              scope.retry === null ? undefined : (
                <AppText kind="body" tone="accent">
                  Retry
                </AppText>
              )
            }
            disabled={disabled}
            onPress={scope.retry ?? undefined}
          />
        ) : scope.hasMore ? (
          <Row
            title="More"
            tone="accent"
            trailing={scope.loadingMore ? <ActivityIndicator /> : undefined}
            disabled={disabled || scope.loadingMore}
            onPress={() => void scope.loadMore()}
          />
        ) : undefined
      }
    />
  );
}

function Divider() {
  const { colors } = useAppearance();
  return <View style={[styles.divider, { backgroundColor: colors.border }]} />;
}

/** The events of one saved trigger, and its removal. */
function StoredTrigger({
  shared,
  id,
}: {
  shared: Readable<ServiceState>;
  id: string;
}) {
  const go = useNavigator();
  const { service, controller, editDisabled, removeDisabled } =
    useReadable(shared);
  const { descriptor } = service;
  const binding = controller.bindings.find((row) => row.id === id);
  const draft = controller.drafts.find((row) => row.bindingId === id);
  const gone = binding === undefined || draft === undefined || draft.removed;
  useEffect(() => {
    if (gone) go.back();
  }, [gone, go]);
  if (gone) return null;
  const mentions = mentionsKept(descriptor, binding);
  return (
    <ScrollView {...pageProps}>
      <Group
        title="Events"
        footer={
          !editDisabled && draft.triggers.length === 0
            ? "Select at least one event or remove this trigger."
            : undefined
        }
      >
        {editorRows({
          descriptor,
          triggers: draft.triggers,
          disabled: editDisabled,
          listKey: `${binding.id}:${binding.updatedAt}`,
          onTriggers: (triggers) =>
            controller.setExisting({ ...draft, triggers }),
        })}
      </Group>
      <Group>
        <Row
          title="Remove"
          symbol="trash"
          tone="error"
          // Keeping the mention is an edit, so it is locked as the others are.
          disabled={mentions === null ? removeDisabled : editDisabled}
          onPress={() => {
            controller.setExisting(
              mentions === null
                ? { ...draft, removed: true }
                : { ...draft, triggers: mentions },
            );
            if (mentions !== null) go.back();
          }}
        />
      </Group>
    </ScrollView>
  );
}

interface EditorProps {
  readonly descriptor: ConnectorBindingSchema;
  readonly triggers: readonly TriggerDraft[];
  readonly disabled: boolean;
  /** Changes when the saved triggers do, which resets a typed list. */
  readonly listKey: string;
  readonly onTriggers: (triggers: readonly TriggerDraft[]) => void;
}

/** The events of a service with what each one asks for, as rows of a group. */
function editorRows({
  descriptor,
  triggers,
  disabled,
  listKey,
  onTriggers,
}: EditorProps): readonly ReactElement[] {
  return descriptor.triggers
    .filter((def) => !def.addressesBot)
    .flatMap(({ kind, label, parameters }) => {
      const trigger = triggers.find((item) => item.kind === kind);
      const event = (
        <Row
          key={kind}
          title={shownLabel(label, kind)}
          trailing={trigger === undefined ? undefined : "check"}
          disabled={disabled}
          onPress={() =>
            onTriggers(
              withTriggerToggled(triggers, kind, trigger === undefined),
            )
          }
        />
      );
      if (trigger === undefined) return [event];
      return [
        event,
        ...parameters.map(({ key, type }) => (
          <Parameter
            key={`${kind}.${key}`}
            label={triggerParameterLabel(key)}
            type={type}
            value={trigger.parameters[key]}
            disabled={disabled}
            listKey={listKey}
            onValue={(value) =>
              onTriggers(withParameter(triggers, kind, key, value))
            }
          />
        )),
      ];
    });
}

type ParameterType =
  ConnectorBindingSchema["triggers"][number]["parameters"][number]["type"];
type ParameterValue = string | number | boolean | readonly string[] | undefined;

function Parameter({
  label,
  type,
  value,
  disabled,
  listKey,
  onValue,
}: {
  label: string;
  type: ParameterType;
  value: ConnectorBindingDetails["triggers"][number]["parameters"][string];
  disabled: boolean;
  listKey: string;
  onValue: (value: ParameterValue) => void;
}) {
  switch (type) {
    case "boolean":
      return (
        <Row
          title={label}
          disabled={disabled}
          toggle={{ on: value === true, onChange: onValue }}
        />
      );
    case "string-list":
      return (
        <ListParameter
          key={listKey}
          label={label}
          value={
            Array.isArray(value)
              ? value.filter((item) => typeof item === "string")
              : []
          }
          disabled={disabled}
          onValue={onValue}
        />
      );
    case "number":
      return (
        <Field
          label={label}
          prefix={label}
          editable={!disabled}
          keyboardType="numbers-and-punctuation"
          value={typeof value === "number" ? String(value) : ""}
          onChangeText={(raw) => {
            const parsed = Number(raw);
            onValue(
              raw.trim() === "" || !Number.isFinite(parsed)
                ? undefined
                : parsed,
            );
          }}
        />
      );
    case "string":
      return (
        <Field
          label={label}
          prefix={label}
          editable={!disabled}
          value={typeof value === "string" ? value : ""}
          onChangeText={onValue}
        />
      );
  }
}

/** Keeps the text as typed, since its commas are not in the saved list. */
function ListParameter({
  label,
  value,
  disabled,
  onValue,
}: {
  label: string;
  value: readonly string[];
  disabled: boolean;
  onValue: (value: readonly string[]) => void;
}) {
  const [typed, setTyped] = useState(() => value.join(", "));
  return (
    <Field
      label={label}
      prefix={label}
      editable={!disabled}
      value={typed}
      onChangeText={(next) => {
        setTyped(next);
        onValue(
          next
            .split(",")
            .map((part) => part.trim())
            .filter((part) => part.length > 0),
        );
      }}
    />
  );
}

const styles = StyleSheet.create({
  divider: { height: StyleSheet.hairlineWidth, marginLeft: 16 },
});
