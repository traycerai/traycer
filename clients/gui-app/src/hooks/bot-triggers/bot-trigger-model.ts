import {
  connectorBindingWriteSchema,
  type ConnectorBindingRead,
  type ConnectorBindingWrite,
  type ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import {
  connectorProviderIdSchema,
  type ConnectorBindingSchema,
  type ConnectorProviderId,
} from "@traycer/protocol/environment/connector-bindings";
import { connectorHeaderLabel } from "@traycer/protocol/environment/connector-provider-labels";

const CHANNEL_PROVIDERS: ReadonlySet<string> = new Set([
  "slack",
  "telegram",
  "teams",
  "discord",
]);

/**
 * GitHub and Sentry settings stay closed until the provider-generic
 * current-install carrier can filter them. An advertised row does not prove
 * that stored settings belong to the current account. An empty set does not
 * guess or compare an install key. Slack follows the server-filtered read.
 */
const CURRENT_INSTALL_CARRIER: Readonly<
  Record<"personal" | "team", ReadonlySet<string>>
> = {
  personal: new Set(),
  team: new Set(),
};

export type BotTriggerServiceAdvertisement = {
  readonly provider: ConnectorProviderId;
  readonly installKey: string | null;
  readonly connected: boolean;
  readonly descriptor: ConnectorBindingSchema;
};

export type TriggerDraft = ConnectorBindingRead["triggers"][number];

export type ExistingBindingDraft = {
  readonly bindingId: string;
  readonly baseUpdatedAt: string;
  readonly scopeKey: string;
  readonly triggers: readonly TriggerDraft[];
  readonly removed: boolean;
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

function installKeyCarrierCovers(
  provider: string,
  environmentKind: "personal" | "team" | null,
): boolean {
  if (environmentKind === null) return false;
  return CURRENT_INSTALL_CARRIER[environmentKind].has(provider);
}

/** Channel providers belong on Channels. GitHub and Sentry settings stay closed. */
export function visibleTriggerServices(
  services: readonly BotTriggerServiceAdvertisement[],
  environmentKind: "personal" | "team" | null,
): readonly BotTriggerServiceAdvertisement[] {
  return services.filter((service) => {
    if (!connectorProviderIdSchema.safeParse(service.provider).success) {
      return false;
    }
    if (CHANNEL_PROVIDERS.has(service.provider)) return false;
    if (service.provider === "github" || service.provider === "sentry") {
      return installKeyCarrierCovers(service.provider, environmentKind);
    }
    return true;
  });
}

/** Webhook has no Connectors row. Every other unconnected trigger service does. */
export function linksToConnectors(provider: ConnectorProviderId): boolean {
  return provider !== "webhook";
}

export function installReady(service: BotTriggerServiceAdvertisement): boolean {
  return (
    service.connected &&
    service.installKey !== null &&
    isIdentifier(service.installKey)
  );
}

/**
 * A disconnected service still shows the settings the server returned.
 * The server already limited that list to the current install.
 */
export function showsStoredTriggers(
  service: BotTriggerServiceAdvertisement,
): boolean {
  if (!service.connected) return true;
  return installReady(service);
}

export function draftFromBinding(
  binding: ConnectorBindingRead,
): ExistingBindingDraft {
  return {
    bindingId: binding.id,
    baseUpdatedAt: binding.updatedAt,
    scopeKey: binding.scopeKey,
    triggers: binding.triggers.map((trigger) => ({
      kind: trigger.kind,
      parameters: { ...trigger.parameters },
    })),
    removed: false,
  };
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

export function bindingDirty(
  draft: ExistingBindingDraft,
  binding: ConnectorBindingRead,
): boolean {
  return (
    draft.removed ||
    draft.scopeKey !== binding.scopeKey ||
    !sameTriggers(draft.triggers, binding.triggers)
  );
}

export function selectionComplete(
  triggers: readonly TriggerDraft[],
  descriptor: ConnectorBindingSchema,
): boolean {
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
    ...binding,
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
 * does not name, and a row the server no longer has is not written back.
 */
export type BindingTouch =
  | { readonly removed: true }
  | {
      readonly removed: false;
      readonly scopeKey: string | null;
      readonly kindsOff: readonly string[];
      readonly kindsOn: readonly string[];
      readonly parameters: Readonly<
        Record<string, Readonly<Record<string, ParameterTouch>>>
      >;
    };

export function emptyFieldTouch(): Extract<
  BindingTouch,
  { readonly removed: false }
> {
  return {
    removed: false,
    scopeKey: null,
    kindsOff: [],
    kindsOn: [],
    parameters: {},
  };
}

export function touchAt(
  touches: Readonly<Record<string, BindingTouch>>,
  bindingId: string,
): BindingTouch | null {
  if (!Object.hasOwn(touches, bindingId)) return null;
  return touches[bindingId];
}

/** The row as shown: the read row, with the person's touches laid on it. */
export function applyBindingTouch(
  binding: ConnectorBindingRead,
  touch: BindingTouch | null,
): ExistingBindingDraft {
  const base = draftFromBinding(binding);
  if (touch === null) return base;
  if (touch.removed) return { ...base, removed: true };
  return {
    ...base,
    scopeKey: touch.scopeKey === null ? base.scopeKey : touch.scopeKey,
    triggers: applyFieldTouch(base.triggers, touch),
    removed: false,
  };
}

/**
 * Fold a new edit of the shown row into the touches already held. Keys the
 * person did not change stay as they were, so a later read can replace them.
 */
export function retouch(
  shown: ExistingBindingDraft,
  next: ExistingBindingDraft,
  previous: BindingTouch | null,
): BindingTouch {
  if (next.removed) return { removed: true };
  const fields =
    previous === null || previous.removed ? emptyFieldTouch() : previous;
  const kinds = mergeKinds(shown.triggers, next.triggers, fields);
  return {
    removed: false,
    scopeKey:
      next.scopeKey === shown.scopeKey ? fields.scopeKey : next.scopeKey,
    kindsOff: kinds.kindsOff,
    kindsOn: kinds.kindsOn,
    parameters: kinds.parameters,
  };
}

function applyFieldTouch(
  triggers: readonly TriggerDraft[],
  touch: Extract<BindingTouch, { readonly removed: false }>,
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

function mergeKinds(
  shown: readonly TriggerDraft[],
  next: readonly TriggerDraft[],
  fields: Extract<BindingTouch, { readonly removed: false }>,
): {
  readonly kindsOff: readonly string[];
  readonly kindsOn: readonly string[];
  readonly parameters: Extract<
    BindingTouch,
    { readonly removed: false }
  >["parameters"];
} {
  const shownKinds = kindsOf(shown);
  const nextKinds = kindsOf(next);
  let kindsOff = fields.kindsOff;
  let kindsOn = fields.kindsOn;
  let parameters = fields.parameters;
  for (const kind of shownKinds) {
    if (nextKinds.has(kind)) continue;
    kindsOff = withKind(kindsOff, kind);
    kindsOn = withoutKind(kindsOn, kind);
    parameters = omitKind(parameters, kind);
  }
  for (const kind of nextKinds) {
    if (shownKinds.has(kind)) {
      parameters = {
        ...parameters,
        [kind]: mergeParameters(
          firstTrigger(shown, kind).parameters,
          firstTrigger(next, kind).parameters,
          kindTouches(parameters, kind),
        ),
      };
      continue;
    }
    kindsOn = withKind(kindsOn, kind);
    kindsOff = withoutKind(kindsOff, kind);
    parameters = {
      ...parameters,
      [kind]: mergeParameters({}, firstTrigger(next, kind).parameters, {}),
    };
  }
  return { kindsOff, kindsOn, parameters };
}

function mergeParameters(
  shown: TriggerDraft["parameters"],
  next: TriggerDraft["parameters"],
  previous: Readonly<Record<string, ParameterTouch>>,
): Readonly<Record<string, ParameterTouch>> {
  const merged: Record<string, ParameterTouch> = { ...previous };
  const keys = new Set([
    ...Object.keys(shown),
    ...Object.keys(next),
    ...Object.keys(previous),
  ]);
  for (const key of keys) {
    const shownValue = readParameter(shown, key);
    const nextValue = readParameter(next, key);
    if (sameParameter(shownValue, nextValue)) continue;
    if (nextValue === undefined) {
      merged[key] = { op: "clear" };
    } else {
      merged[key] = { op: "set", value: copyParameter(nextValue) };
    }
  }
  return merged;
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

function omitKind(
  parameters: Readonly<
    Record<string, Readonly<Record<string, ParameterTouch>>>
  >,
  kind: string,
): Readonly<Record<string, Readonly<Record<string, ParameterTouch>>>> {
  if (!Object.hasOwn(parameters, kind)) return parameters;
  const next: Record<string, Readonly<Record<string, ParameterTouch>>> = {
    ...parameters,
  };
  delete next[kind];
  return next;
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

function withKind(kinds: readonly string[], kind: string): readonly string[] {
  return kinds.includes(kind) ? kinds : [...kinds, kind];
}

function withoutKind(
  kinds: readonly string[],
  kind: string,
): readonly string[] {
  return kinds.filter((item) => item !== kind);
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
