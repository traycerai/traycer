import {
  connectorCatalogueIdForProvider,
  connectorOffered,
} from "@traycer/protocol/environment/connector-catalogue";
import {
  connectorBindingWriteSchema,
  type ConnectorBindingDetails,
  type ConnectorBindingRead,
  type ConnectorBindingWrite,
  type ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import {
  connectorProviderIdSchema,
  type ConnectorBindingSchema,
  type ConnectorProviderId,
} from "@traycer/protocol/environment/connector-bindings";
import { connectorMentionProviderSchema } from "@traycer/protocol/environment/connector-mentions";
import type { ConnectorTriggerDescriptors } from "@traycer/protocol/environment/connector-trigger-descriptors";
import {
  connectorHeaderLabel,
  connectorProviderLabel,
} from "@traycer/protocol/environment/connector-provider-labels";
import { unnamedGithubRepository } from "@traycer/protocol/environment/connector-github-bot";
import { UNNAMED_GITLAB_PROJECT } from "@traycer/protocol/environment/gitlab-projects";

const CHANNEL_PROVIDERS: ReadonlySet<string> = new Set([
  "slack",
  "telegram",
  "teams",
  "discord",
]);

/** The scope key, and the scope kind, of every place a service has. */
export const ALL_SCOPE = "all";

export type BotTriggerServiceAdvertisement = {
  readonly provider: ConnectorProviderId;
  readonly installKey: string | null;
  readonly accountName: string | null;
  readonly connected: boolean;
  readonly descriptor: ConnectorBindingSchema;
};

/**
 * Cards for one descriptor answer. A listed provider with no installs is
 * still offered, disconnected, so a stored row can draw without an install
 * entry. A provider the answer omits is not offered.
 */
export function advertisementsFromDescriptors(
  providers: ConnectorTriggerDescriptors["providers"],
): readonly BotTriggerServiceAdvertisement[] {
  const cards: BotTriggerServiceAdvertisement[] = [];
  for (const entry of providers) {
    if (entry.installs.length === 0) {
      cards.push({
        provider: entry.provider,
        installKey: null,
        accountName: null,
        connected: false,
        descriptor: entry.bindingSchema,
      });
      continue;
    }
    for (const install of entry.installs) {
      cards.push({
        provider: entry.provider,
        installKey: install.installKey,
        accountName: install.accountDisplayName,
        connected: true,
        descriptor: entry.bindingSchema,
      });
    }
  }
  return cards;
}

export type TriggerDraft = ConnectorBindingRead["triggers"][number];

export type ExistingBindingDraft = {
  readonly bindingId: string;
  readonly baseUpdatedAt: string;
  readonly scopeKey: string;
  readonly triggers: readonly TriggerDraft[];
};

export function isIdentifier(value: string): boolean {
  return value.length >= 1 && value.length <= 255;
}

export function isBotKey(bot: ConnectorBotKey): boolean {
  return (
    isIdentifier(bot.taskId) &&
    isIdentifier(bot.botOwnerKey) &&
    isIdentifier(bot.botChatId)
  );
}

export function triggerProvider(provider: string): boolean {
  return !CHANNEL_PROVIDERS.has(provider) && provider !== "webhook";
}

/** A person adds and edits such a trigger. A Traycer trigger only the bot does. */
export function setByHand(provider: string): boolean {
  return triggerProvider(provider) && provider !== "traycer";
}

/**
 * The server filters bindings to the environment's current installs.
 * Channel providers have a separate section in the dialog, and a bot's
 * webhooks are drawn from their own read (`BotWebhooks`).
 */
export function visibleTriggerServices(
  services: readonly BotTriggerServiceAdvertisement[],
): readonly BotTriggerServiceAdvertisement[] {
  return services.filter(
    (service) =>
      connectorProviderIdSchema.safeParse(service.provider).success &&
      triggerProvider(service.provider) &&
      service.descriptor.triggers.some((def) => !def.addressesBot),
  );
}

/**
 * Descriptors can refresh before bindings. GitHub has one card per account
 * and no retained install after disconnect. Sentry retains its settings
 * while disconnected, but a replacement install must not inherit them.
 */
export function bindingBelongsToCard(
  binding: Pick<ConnectorBindingRead, "provider" | "installKey">,
  service: BotTriggerServiceAdvertisement,
): boolean {
  if (binding.provider !== service.provider) return false;
  if (
    service.provider === "github" ||
    (service.provider === "sentry" && service.connected)
  ) {
    return binding.installKey === service.installKey;
  }
  return true;
}

/** The bot's triggers a service's card lists: those a post can set off without naming it. */
export function listedBindings(
  bindings: readonly ConnectorBindingDetails[],
  service: BotTriggerServiceAdvertisement,
): readonly ConnectorBindingDetails[] {
  return bindings.filter(
    (binding) =>
      bindingBelongsToCard(binding, service) &&
      binding.triggers.some(
        (trigger) =>
          !service.descriptor.triggers.some(
            (def) => def.kind === trigger.kind && def.addressesBot,
          ),
      ),
  );
}

export function serviceLabels(service: BotTriggerServiceAdvertisement) {
  const provider = connectorProviderLabel(service.provider);
  const account =
    service.provider === "github"
      ? connectorHeaderLabel(service.accountName ?? "")
      : "";
  const serviceName = account === "" ? provider : `${provider} (${account})`;
  return { provider, account, serviceName };
}

/** A saved trigger can still need Reconnect when a new one can't be added. */
export function canAddTrigger({
  provider,
  connected,
}: BotTriggerServiceAdvertisement): boolean {
  return (
    connected ||
    connectorOffered(connectorCatalogueIdForProvider(provider) ?? provider)
  );
}

/** A disconnected service can show the rows it retained. */
export function showsStoredTriggers(
  service: BotTriggerServiceAdvertisement,
): boolean {
  if (!service.connected) return true;
  return service.installKey !== null && isIdentifier(service.installKey);
}

/** Only an installed service with editable bindings gets a scope picker and a draft. */
export function installReady(service: BotTriggerServiceAdvertisement): boolean {
  return service.connected && showsStoredTriggers(service);
}

/** Pause affects the whole row, including every event on older mixed rows. */
export function canPauseBinding(
  service: BotTriggerServiceAdvertisement,
  triggers: readonly TriggerDraft[],
): boolean {
  return (
    service.connected &&
    triggers.length > 0 &&
    triggers.every((trigger) =>
      service.descriptor.triggers.some(
        (def) => def.kind === trigger.kind && !def.addressesBot,
      ),
    )
  );
}

/** Whether an event is a mention of the bot, which Channels answers for. */
export function isMention(
  descriptor: ConnectorBindingSchema,
  kind: string,
): boolean {
  return descriptor.triggers.some(
    (def) => def.kind === kind && def.addressesBot,
  );
}

/**
 * The events of a trigger that also answers mentions which stay when the rest
 * is removed; null for a trigger that is removed whole.
 */
export function keptMentions(
  descriptor: ConnectorBindingSchema,
  binding: Pick<ConnectorBindingRead, "triggers">,
): readonly TriggerDraft[] | null {
  const mentions = binding.triggers.filter(({ kind }) =>
    isMention(descriptor, kind),
  );
  return mentions.length > 0 && mentions.length < binding.triggers.length
    ? mentions
    : null;
}

/**
 * What removing a trigger leaves of it: the mentions it also answers, or
 * nothing. Null where this app can't tell which of its events are mentions,
 * so it can't be removed here.
 */
export function removalOf(
  binding: Pick<ConnectorBindingRead, "provider" | "triggers">,
  descriptor: ConnectorBindingSchema,
): { readonly keep: readonly TriggerDraft[] | null } | null {
  const known = (kind: string) =>
    descriptor.triggers.some((def) => def.kind === kind);
  if (
    connectorMentionProviderSchema.safeParse(binding.provider).success &&
    !binding.triggers.every(({ kind }) => known(kind))
  )
    return null;
  return { keep: keptMentions(descriptor, binding) };
}

/** The service a trigger is drawn under. */
export function serviceOf(
  services: readonly BotTriggerServiceAdvertisement[],
  binding: Pick<ConnectorBindingRead, "provider" | "installKey">,
): BotTriggerServiceAdvertisement | undefined {
  return services.find((service) => bindingBelongsToCard(binding, service));
}

/** The bindings that listen to an event, and not to mentions alone, by service. */
export function eventBindings(
  services: readonly BotTriggerServiceAdvertisement[],
  bindings: readonly ConnectorBindingDetails[],
): readonly ConnectorBindingDetails[] {
  return services.flatMap((service) =>
    bindings.filter(
      (binding) =>
        serviceOf(services, binding) === service &&
        binding.triggers.some(
          ({ kind }) => !isMention(service.descriptor, kind),
        ),
    ),
  );
}

export function draftFromBinding(
  binding: ConnectorBindingDetails,
): ExistingBindingDraft {
  return {
    bindingId: binding.id,
    baseUpdatedAt: binding.updatedAt,
    scopeKey: binding.scopeKey,
    triggers: draftTriggers(binding.provider, binding.triggers),
  };
}

/** The triggers as a draft of them starts. */
export function draftTriggers(
  provider: ConnectorProviderId,
  triggers: readonly TriggerDraft[],
): readonly TriggerDraft[] {
  return triggers.map(({ kind, parameters }) => ({
    kind,
    parameters: draftParameters(provider, kind, parameters),
  }));
}

/** Leave stored empty filters out so only a list emptied in the editor blocks Save. */
function draftParameters(
  provider: ConnectorProviderId,
  kind: string,
  parameters: TriggerDraft["parameters"],
): TriggerDraft["parameters"] {
  if (provider === "linear" && kind === "issue.status_changed") {
    const { statusNames, ...rest } = parameters;
    if (Array.isArray(statusNames) && statusNames.length === 0) return rest;
  }
  if (provider !== "pagerduty" && provider !== "jira") return { ...parameters };
  return Object.fromEntries(
    Object.entries(parameters).filter(
      ([, value]) => !Array.isArray(value) || value.length > 0,
    ),
  );
}

export function sameTriggers(
  left: readonly TriggerDraft[],
  right: readonly TriggerDraft[],
): boolean {
  if (left.length !== right.length) return false;
  return left.every((trigger, index) => {
    const other = right[index];
    return (
      trigger.kind === other.kind &&
      JSON.stringify(trigger.parameters) === JSON.stringify(other.parameters)
    );
  });
}

export function contentDirty(
  draft: ExistingBindingDraft,
  binding: ConnectorBindingDetails,
): boolean {
  return (
    draft.scopeKey !== binding.scopeKey ||
    !sameTriggers(draft.triggers, draftFromBinding(binding).triggers)
  );
}

export function selectionComplete(
  triggers: readonly TriggerDraft[],
  descriptor: ConnectorBindingSchema,
): boolean {
  if (triggers.length === 0) return false;
  return triggers.every((trigger) => {
    const definition = descriptor.triggers.find(
      (candidate) => candidate.kind === trigger.kind,
    );
    // A kind this form does not show is stored as the server sent it.
    if (definition === undefined) return true;
    return definition.parameters.every((parameter) => {
      if (!parameter.required) return true;
      if (!Object.hasOwn(trigger.parameters, parameter.key)) return false;
      return parameterValueMatches(
        parameter.type,
        trigger.parameters[parameter.key],
      );
    });
  });
}

function parameterValueMatches(
  type: ConnectorBindingSchema["triggers"][number]["parameters"][number]["type"],
  value: TriggerDraft["parameters"][string] | undefined,
): boolean {
  if (value === undefined) return false;
  if (type === "string") return typeof value === "string";
  if (type === "number")
    return typeof value === "number" && Number.isFinite(value);
  if (type === "boolean") return typeof value === "boolean";
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
}

export function bindingWrite(
  binding: ConnectorBindingRead,
  scopeKey: string,
  triggers: readonly TriggerDraft[],
): ConnectorBindingWrite | null {
  const parsed = connectorBindingWriteSchema.safeParse({
    id: binding.id,
    provider: binding.provider,
    installKey: binding.installKey,
    taskId: binding.taskId,
    botOwnerKey: binding.botOwnerKey,
    botChatId: binding.botChatId,
    createdByUserId: binding.createdByUserId,
    createdAt: binding.createdAt,
    scopeKey,
    triggers: triggers.map((trigger) => ({
      kind: trigger.kind,
      parameters: { ...trigger.parameters },
    })),
    updatedAt: binding.updatedAt,
  });
  return parsed.success ? parsed.data : null;
}

export function createBindingWrite(input: {
  readonly id: string;
  readonly bot: ConnectorBotKey;
  readonly viewerUserId: string;
  readonly provider: ConnectorProviderId;
  readonly installKey: string;
  readonly scopeKey: string;
  readonly triggers: readonly TriggerDraft[];
  readonly now: string;
}): ConnectorBindingWrite | null {
  const parsed = connectorBindingWriteSchema.safeParse({
    id: input.id,
    provider: input.provider,
    installKey: input.installKey,
    taskId: input.bot.taskId,
    botOwnerKey: input.bot.botOwnerKey,
    botChatId: input.bot.botChatId,
    scopeKey: input.scopeKey,
    triggers: input.triggers.map((trigger) => ({
      kind: trigger.kind,
      parameters: { ...trigger.parameters },
    })),
    createdByUserId: input.viewerUserId,
    createdAt: input.now,
    updatedAt: input.now,
  });
  return parsed.success ? parsed.data : null;
}

export function shownLabel(label: string, fallback: string): string {
  const cleaned = connectorHeaderLabel(label);
  return cleaned.length > 0 ? cleaned : fallback;
}

const UNNAMED_PLACES: Readonly<Record<string, string>> = {
  channel: "1 channel",
  project: "1 project",
  repo: "1 repository",
  service: "1 service",
  team: "1 team",
};

/** What to call a place whose name can't be read: never its key. */
export function unnamedPlace(provider: string, scopeKey: string): string {
  const project = /^project:([0-9]+)$/u.exec(scopeKey);
  if (project !== null && provider === "gitlab") return UNNAMED_GITLAB_PROJECT;
  if (project !== null && provider === "sentry") return `Project ${project[1]}`;
  const repository =
    provider === "github" ? /^repo:([0-9]+)$/u.exec(scopeKey) : null;
  if (repository !== null) return unnamedGithubRepository(repository[1]);
  if (scopeKey === ALL_SCOPE) return "All places";
  const kind = scopeKey.slice(0, Math.max(scopeKey.indexOf(":"), 0));
  return Object.hasOwn(UNNAMED_PLACES, kind) ? UNNAMED_PLACES[kind] : "1 place";
}

const TRIGGER_PARAMETER_LABELS: Readonly<Record<string, string>> = {
  assigneeAccountIds: "Assignee",
  toStatuses: "New status",
  stateTypes: "State type",
  statusNames: "Changed to",
  urgencies: "Urgency",
  priorityIds: "Priority",
  levels: "Level",
  rules: "Rule",
  emoji: "Emoji",
};

/** A parameter Traycer fills in by itself, which no person sets. */
export function isFilledParameter(parameter: {
  readonly key: string;
  readonly filled?: boolean;
}): boolean {
  return parameter.filled === true;
}

export function triggerParameterLabel(key: string): string {
  if (Object.hasOwn(TRIGGER_PARAMETER_LABELS, key)) {
    return TRIGGER_PARAMETER_LABELS[key];
  }
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0)
    .map((word, index) => formatParameterWord(word.toLowerCase(), index === 0));
  return shownLabel(words.join(" "), "Filter");
}

function formatParameterWord(word: string, first: boolean): string {
  if (word === "id") return "ID";
  if (word === "ids") return "IDs";
  return first ? word.charAt(0).toUpperCase() + word.slice(1) : word;
}

/**
 * The checkbox is the kind. Turning it on adds one instance only when none
 * is stored, and leaves every stored instance of that kind alone. Turning it
 * off removes every instance of that kind, so an unchecked box never leaves
 * one active. Other kinds, and parameters of kinds left on, stay as stored.
 */
export function withTriggerToggled(
  triggers: readonly TriggerDraft[],
  kind: string,
  selected: boolean,
): readonly TriggerDraft[] {
  if (!selected) return triggers.filter((trigger) => trigger.kind !== kind);
  if (triggers.some((trigger) => trigger.kind === kind)) return triggers;
  return [...triggers, { kind, parameters: {} }];
}

export function withParameter(
  triggers: readonly TriggerDraft[],
  kind: string,
  key: string,
  value: string | number | boolean | readonly string[] | undefined,
): readonly TriggerDraft[] {
  let edited = false;
  return triggers.map((trigger) => {
    if (edited || trigger.kind !== kind) return trigger;
    edited = true;
    const parameters: TriggerDraft["parameters"] = { ...trigger.parameters };
    if (value === undefined) {
      delete parameters[key];
    } else if (typeof value === "string") {
      parameters[key] = value;
    } else if (typeof value === "number") {
      parameters[key] = value;
    } else if (typeof value === "boolean") {
      parameters[key] = value;
    } else {
      parameters[key] = [...value];
    }
    return { kind: trigger.kind, parameters };
  });
}

/**
 * A stored value the person set, or a key they cleared. Only touched keys
 * are kept: every other key follows the row read most recently.
 */
export type ParameterTouch =
  | { readonly op: "set"; readonly value: TriggerDraft["parameters"][string] }
  | { readonly op: "clear" };

/**
 * The person's edits of one binding. A newer row supplies everything this
 * does not name.
 */
export type BindingTouch = {
  readonly scopeKey: string | null;
  readonly kindsOff: readonly string[];
  readonly kindsOn: readonly string[];
  readonly parameters: Readonly<
    Record<string, Readonly<Record<string, ParameterTouch>>>
  >;
};

export function touchAt(
  touches: Readonly<Record<string, BindingTouch>>,
  bindingId: string,
): BindingTouch | null {
  if (!Object.hasOwn(touches, bindingId)) return null;
  return touches[bindingId];
}

/** The row as shown: the read row, with the person's touches laid on it. */
export function applyBindingTouch(
  binding: ConnectorBindingDetails,
  touch: BindingTouch | null,
): ExistingBindingDraft {
  const base = draftFromBinding(binding);
  if (touch === null) return base;
  return {
    ...base,
    scopeKey: touch.scopeKey === null ? base.scopeKey : touch.scopeKey,
    triggers: applyFieldTouch(base.triggers, touch),
  };
}

/**
 * The touches that still differ from the stored row. An edit put back to
 * that baseline leaves no touch, so a later reread cannot replay it over a
 * concurrent change.
 */
export function retouch(
  baseline: ExistingBindingDraft,
  next: ExistingBindingDraft,
): BindingTouch | null {
  const baseKinds = kindsOf(baseline.triggers);
  const nextKinds = kindsOf(next.triggers);
  const kindsOff: string[] = [];
  const kindsOn: string[] = [];
  const parameters: Record<
    string,
    Readonly<Record<string, ParameterTouch>>
  > = {};
  for (const kind of baseKinds) {
    if (!nextKinds.has(kind)) kindsOff.push(kind);
  }
  for (const kind of nextKinds) {
    const touched = parameterTouches(
      baselineParameters(baseline.triggers, kind, baseKinds),
      firstTrigger(next.triggers, kind).parameters,
    );
    if (!baseKinds.has(kind)) kindsOn.push(kind);
    if (Object.keys(touched).length > 0) parameters[kind] = touched;
  }
  if (
    kindsOff.length === 0 &&
    kindsOn.length === 0 &&
    Object.keys(parameters).length === 0 &&
    next.scopeKey === baseline.scopeKey
  ) {
    return null;
  }
  return {
    scopeKey: next.scopeKey === baseline.scopeKey ? null : next.scopeKey,
    kindsOff,
    kindsOn,
    parameters,
  };
}

/**
 * The checkbox turns a kind back on by appending an empty instance, because
 * the shown row no longer has it. That is the stored kind again, not a
 * parameter clear. Put the stored instances back so the touch can collapse.
 */
export function touchFromEdit(
  baseline: ExistingBindingDraft,
  shown: ExistingBindingDraft,
  next: ExistingBindingDraft,
): BindingTouch | null {
  return retouch(baseline, undoRetoggledKinds(baseline, shown, next));
}

function undoRetoggledKinds(
  baseline: ExistingBindingDraft,
  shown: ExistingBindingDraft,
  next: ExistingBindingDraft,
): ExistingBindingDraft {
  const turnedBack = kindsTurnedBack(
    baseline.triggers,
    shown.triggers,
    next.triggers,
  );
  if (turnedBack.size === 0) return next;
  return {
    ...next,
    triggers: mergeTurnedBackKinds(
      baseline.triggers,
      next.triggers,
      turnedBack,
    ),
  };
}

function kindsTurnedBack(
  baseline: readonly TriggerDraft[],
  shown: readonly TriggerDraft[],
  next: readonly TriggerDraft[],
): ReadonlySet<string> {
  const shownKinds = kindsOf(shown);
  const baseKinds = kindsOf(baseline);
  const turned = new Set<string>();
  for (const trigger of next) {
    if (shownKinds.has(trigger.kind) || !baseKinds.has(trigger.kind)) continue;
    turned.add(trigger.kind);
  }
  return turned;
}

function mergeTurnedBackKinds(
  baseline: readonly TriggerDraft[],
  next: readonly TriggerDraft[],
  turnedBack: ReadonlySet<string>,
): readonly TriggerDraft[] {
  const pending = pendingByKind(next, turnedBack);
  const merged: TriggerDraft[] = [];
  for (const trigger of baseline) {
    if (turnedBack.has(trigger.kind)) {
      merged.push(copyTrigger(trigger));
      continue;
    }
    const kept = takePending(pending, trigger.kind);
    if (kept !== null) merged.push(kept);
  }
  for (const trigger of leftoverPending(pending)) merged.push(trigger);
  return merged;
}

function pendingByKind(
  triggers: readonly TriggerDraft[],
  turnedBack: ReadonlySet<string>,
): Map<string, TriggerDraft[]> {
  const pending = new Map<string, TriggerDraft[]>();
  for (const trigger of triggers) {
    if (turnedBack.has(trigger.kind)) continue;
    const list = pending.get(trigger.kind);
    if (list === undefined) {
      pending.set(trigger.kind, [trigger]);
    } else {
      list.push(trigger);
    }
  }
  return pending;
}

function takePending(
  pending: Map<string, TriggerDraft[]>,
  kind: string,
): TriggerDraft | null {
  const list = pending.get(kind);
  if (list === undefined || list.length === 0) return null;
  const item = list.shift();
  if (item === undefined) return null;
  return item;
}

function leftoverPending(
  pending: Map<string, TriggerDraft[]>,
): readonly TriggerDraft[] {
  const leftover: TriggerDraft[] = [];
  for (const list of pending.values()) {
    for (const trigger of list) leftover.push(trigger);
  }
  return leftover;
}

function applyFieldTouch(
  triggers: readonly TriggerDraft[],
  touch: BindingTouch,
): readonly TriggerDraft[] {
  let result: readonly TriggerDraft[] = triggers
    .filter((trigger) => !touch.kindsOff.includes(trigger.kind))
    .map(copyTrigger);
  for (const kind of touch.kindsOn) {
    if (result.some((trigger) => trigger.kind === kind)) continue;
    result = [...result, { kind, parameters: {} }];
  }
  for (const kind of Object.keys(touch.parameters)) {
    if (touch.kindsOff.includes(kind)) continue;
    if (!result.some((trigger) => trigger.kind === kind)) continue;
    result = patchKind(result, kind, kindTouches(touch.parameters, kind));
  }
  return result;
}

function parameterTouches(
  baseline: TriggerDraft["parameters"],
  next: TriggerDraft["parameters"],
): Readonly<Record<string, ParameterTouch>> {
  const touched: Record<string, ParameterTouch> = {};
  const keys = new Set([...Object.keys(baseline), ...Object.keys(next)]);
  for (const key of keys) {
    const baselineValue = readParameter(baseline, key);
    const nextValue = readParameter(next, key);
    if (sameParameter(baselineValue, nextValue)) continue;
    if (nextValue === undefined) {
      touched[key] = { op: "clear" };
    } else {
      touched[key] = { op: "set", value: copyParameter(nextValue) };
    }
  }
  return touched;
}

function patchKind(
  triggers: readonly TriggerDraft[],
  kind: string,
  touches: Readonly<Record<string, ParameterTouch>>,
): readonly TriggerDraft[] {
  let patched = false;
  return triggers.map((trigger) => {
    if (patched || trigger.kind !== kind) return trigger;
    patched = true;
    const parameters: TriggerDraft["parameters"] = { ...trigger.parameters };
    for (const key of Object.keys(touches)) {
      const touch = touches[key];
      if (touch.op === "clear") {
        delete parameters[key];
      } else {
        parameters[key] = copyParameter(touch.value);
      }
    }
    return { kind: trigger.kind, parameters };
  });
}

function kindTouches(
  parameters: Readonly<
    Record<string, Readonly<Record<string, ParameterTouch>>>
  >,
  kind: string,
): Readonly<Record<string, ParameterTouch>> {
  if (!Object.hasOwn(parameters, kind)) return {};
  return parameters[kind];
}

function kindsOf(triggers: readonly TriggerDraft[]): ReadonlySet<string> {
  return new Set(triggers.map((trigger) => trigger.kind));
}

function firstTrigger(
  triggers: readonly TriggerDraft[],
  kind: string,
): TriggerDraft {
  for (const trigger of triggers) {
    if (trigger.kind === kind) return trigger;
  }
  return { kind, parameters: {} };
}

function baselineParameters(
  triggers: readonly TriggerDraft[],
  kind: string,
  baseKinds: ReadonlySet<string>,
): TriggerDraft["parameters"] {
  if (!baseKinds.has(kind)) return {};
  return firstTrigger(triggers, kind).parameters;
}

function copyTrigger(trigger: TriggerDraft): TriggerDraft {
  return { kind: trigger.kind, parameters: { ...trigger.parameters } };
}

function readParameter(
  parameters: TriggerDraft["parameters"],
  key: string,
): TriggerDraft["parameters"][string] | undefined {
  if (!Object.hasOwn(parameters, key)) return undefined;
  return parameters[key];
}

function sameParameter(
  left: TriggerDraft["parameters"][string] | undefined,
  right: TriggerDraft["parameters"][string] | undefined,
): boolean {
  if (left === undefined || right === undefined) {
    return left === undefined && right === undefined;
  }
  return JSON.stringify(left) === JSON.stringify(right);
}

function copyParameter(
  value: TriggerDraft["parameters"][string],
): TriggerDraft["parameters"][string] {
  return Array.isArray(value) ? [...value] : value;
}
