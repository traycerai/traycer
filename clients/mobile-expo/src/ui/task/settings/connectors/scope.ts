import type {
  ConnectorBindingSchema,
  ConnectorProviderId,
} from "@traycer/protocol/environment/connector-bindings";
import type {
  ConnectorBindingDetails,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import { useLayoutEffect } from "react";
import {
  ALL_SCOPE,
  installReady,
  linksToConnectors,
  serviceLabels,
  shownLabel,
  unnamedPlace,
  type BotTriggerServiceAdvertisement,
} from "@/hooks/bot-triggers/bot-trigger-model";
import {
  useBotTriggerScopeOptions,
  type BotTriggerScopeOption,
  type BotTriggerScopeOptions,
} from "@/hooks/bot-triggers/use-bot-connector-options";
import {
  serviceDraftKey,
  type AddingTrigger,
  type BotTriggersController,
  type NewTriggerDraft,
} from "@/hooks/bot-triggers/use-bot-triggers";

/** One service's part of the Triggers tab, as its pages read it. */
export interface ServiceState {
  readonly service: BotTriggerServiceAdvertisement;
  readonly controller: BotTriggersController;
  readonly newDraft: NewTriggerDraft | null;
  readonly draftKey: string;
  readonly scope: BotTriggerScopeOptions;
  readonly places: readonly BotTriggerScopeOption[];
  readonly plural: string;
  readonly prompt: string;
  readonly serviceName: string;
  readonly ready: boolean;
  /** The service said that it is no longer connected. */
  readonly closed: boolean;
  readonly editDisabled: boolean;
  readonly removeDisabled: boolean;
  readonly allowPause: boolean;
  readonly showWebhook: boolean;
  readonly showConnect: boolean;
}

export function useServiceState(
  bot: ConnectorBotKey,
  service: BotTriggerServiceAdvertisement,
  controller: BotTriggersController,
  sandboxRemoved: boolean,
): ServiceState {
  const { provider, installKey, descriptor } = service;
  const ready = installReady(service);
  const draftKey =
    installKey === null ? "" : serviceDraftKey(provider, installKey);
  const newDraft = Object.hasOwn(controller.newDrafts, draftKey)
    ? controller.newDrafts[draftKey]
    : null;
  const scopeKind = placeKind(descriptor);
  const scope = useBotTriggerScopeOptions({
    bot,
    provider,
    installKey: installKey ?? "",
    scopeKind,
    enabled: ready && newDraft !== null && scopeKind.length > 0,
  });
  const places = placesOf(descriptor, scope);
  useDraftScope({
    provider,
    installKey,
    scope,
    places,
    draftScopeKey: newDraft?.scopeKey ?? null,
    controller,
  });
  const closed = scope.status === "not_connected";
  const removeDisabled =
    controller.saving || !service.connected || closed || !controller.canEdit;
  return {
    service,
    controller,
    newDraft,
    draftKey,
    scope,
    places,
    ...scopeLabels(scopeKind),
    serviceName: serviceLabels(service).serviceName,
    ready,
    closed,
    removeDisabled,
    editDisabled: removeDisabled || sandboxRemoved,
    allowPause: controller.supportsPause && !closed && !sandboxRemoved,
    showWebhook:
      provider === "webhook" && !(sandboxRemoved && installKey === null),
    showConnect:
      !sandboxRemoved &&
      linksToConnectors(provider) &&
      (!service.connected || closed),
  };
}

/** Tells the form when the places a new trigger can watch hold Save back. */
function useDraftScope({
  installKey,
  provider,
  scope,
  places,
  draftScopeKey,
  controller,
}: {
  readonly installKey: string | null;
  readonly provider: string;
  readonly scope: BotTriggerScopeOptions;
  readonly places: readonly BotTriggerScopeOption[];
  readonly draftScopeKey: string | null;
  readonly controller: BotTriggersController;
}): void {
  const { setProviderClosed, setScopeUnavailable, setNewScopeKey } = controller;
  const closed = scope.status === "not_connected";
  const complete = scope.status === "ready" && !scope.hasMore;
  const blocked =
    draftScopeKey !== null &&
    ((complete && places.length === 0) ||
      (draftScopeKey !== ALL_SCOPE && scope.status === "unavailable"));
  const onlyPlace =
    draftScopeKey === null && complete && places.length === 1
      ? places[0].key
      : null;
  useLayoutEffect(() => {
    if (installKey === null) return;
    const key = serviceDraftKey(provider, installKey);
    setProviderClosed(key, closed);
    setScopeUnavailable(key, blocked);
    return () => {
      setProviderClosed(key, false);
      setScopeUnavailable(key, false);
    };
  }, [
    blocked,
    closed,
    installKey,
    provider,
    setProviderClosed,
    setScopeUnavailable,
  ]);
  useLayoutEffect(() => {
    if (installKey === null || onlyPlace === null) return;
    setNewScopeKey(serviceDraftKey(provider, installKey), onlyPlace);
  });
}

function scopeLabels(kind: string): {
  readonly prompt: string;
  readonly plural: string;
} {
  switch (kind) {
    case "project":
      return { prompt: "Choose a project", plural: "projects" };
    case "repo":
      return { prompt: "Choose a repository", plural: "repositories" };
    case "team":
      return { prompt: "Choose a team", plural: "teams" };
    case "service":
      return { prompt: "Choose a service", plural: "services" };
    default:
      return { prompt: "Choose a scope", plural: "scopes" };
  }
}

/** The kind a service's places are listed by. */
function placeKind({ scopeKinds }: ConnectorBindingSchema): string {
  return (
    scopeKinds.find((kind) => kind !== ALL_SCOPE) ?? scopeKinds.at(0) ?? ""
  );
}

/**
 * The places a trigger can watch, "All" first where the service offers it.
 * A service that has none to list has nothing for "All" to cover.
 */
function placesOf(
  descriptor: ConnectorBindingSchema,
  scope: BotTriggerScopeOptions,
): readonly BotTriggerScopeOption[] {
  const { options } = scope;
  if (
    !descriptor.scopeKinds.includes(ALL_SCOPE) ||
    (scope.status === "ready" && options.length === 0 && !scope.hasMore)
  )
    return options;
  const all = options.find((option) => option.key === ALL_SCOPE) ?? {
    key: ALL_SCOPE,
    label:
      descriptor.mentionScope?.label ??
      `All ${scopeLabels(placeKind(descriptor)).plural}`,
  };
  return [all, ...options.filter((option) => option.key !== ALL_SCOPE)];
}

/** A service that lost its install stays open, so its Connect does too. */
export function isPicked(
  adding: AddingTrigger,
  { provider, installKey }: BotTriggerServiceAdvertisement,
): boolean {
  return (
    adding !== null &&
    adding !== "choose" &&
    adding.provider === provider &&
    (adding.installKey === null ||
      installKey === null ||
      adding.installKey === installKey)
  );
}

export function placeName(
  provider: ConnectorProviderId,
  places: readonly BotTriggerScopeOption[],
  key: string,
): string {
  if (provider === "webhook") return "Incoming webhook";
  const match = places.find((option) => option.key === key);
  return shownLabel(match?.label ?? "", unnamedPlace(provider, key));
}

function addressesBot(
  { triggers }: ConnectorBindingSchema,
  kind: string,
): boolean {
  return triggers.some((def) => def.kind === kind && def.addressesBot);
}

/** Whether a stored row starts the bot on anything but its own mention. */
export function hasEvents(
  descriptor: ConnectorBindingSchema,
  { triggers }: ConnectorBindingDetails,
): boolean {
  return triggers.some(({ kind }) => !addressesBot(descriptor, kind));
}

/** What the trigger's row says it starts on. */
export function eventNames(
  descriptor: ConnectorBindingSchema,
  triggers: readonly { readonly kind: string }[],
): string {
  return triggers
    .filter(({ kind }) => !addressesBot(descriptor, kind))
    .map(
      ({ kind }) =>
        descriptor.triggers.find((def) => def.kind === kind)?.label ?? kind,
    )
    .join(", ");
}

/**
 * The mentions a row keeps beside its events. Removing such a trigger takes
 * the events alone, so the bot is still mentioned there.
 */
export function mentionsKept(
  descriptor: ConnectorBindingSchema,
  { triggers }: ConnectorBindingDetails,
): ConnectorBindingDetails["triggers"] | null {
  const mentions = triggers.filter(({ kind }) =>
    addressesBot(descriptor, kind),
  );
  return mentions.length > 0 && mentions.length < triggers.length
    ? mentions
    : null;
}
