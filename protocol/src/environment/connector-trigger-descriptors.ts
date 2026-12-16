import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  CONNECTOR_PROVIDER_IDS,
  CONNECTOR_TRIGGER_PARAMETER_TYPES,
  CONNECTOR_TRIGGER_SENDERS,
  connectorBindingDefinitionSchema,
  connectorMentionScopeSchema,
  connectorProviderIdSchema,
  type ConnectorBindingSchema,
} from "./connector-bindings";

/**
 * `GET /api/connector-bindings/descriptors`: what a bot's triggers can be
 * made of, for the environment the server resolves from the bot. The query
 * is the bot's full key and nothing else. Each provider the deployment
 * serves is listed with its binding definition and the installs a new
 * binding may use now. A provider whose installs the server cannot prove
 * fails the whole read; the server never answers an unknown set as empty.
 * Server serializers are strict. The reader takes an answer from a newer
 * server: it drops a provider, a trigger sender or a parameter type this
 * client does not know, and any key it does not read, so an addition on the
 * server never empties the Triggers section of an older app.
 */

/** The most installs one provider lists; the server fails a larger set. */
export const CONNECTOR_TRIGGER_DESCRIPTOR_INSTALLS_MAX = 100;

const install = {
  installKey: z.string().min(1).max(255),
  /**
   * The account the install belongs to, where the provider names one: a
   * GitHub install names its account's login; a stored-row install, none.
   */
  accountDisplayName: z.string().min(1).max(100).nullable(),
};

function inProviderOrder(
  providers: ReadonlyArray<{ readonly provider: string }>,
): boolean {
  const order = providers.map((entry) =>
    CONNECTOR_PROVIDER_IDS.findIndex((id) => id === entry.provider),
  );
  return order.every((index, at) => at === 0 || order[at - 1] < index);
}

function hasDistinctInstalls(
  installs: ReadonlyArray<{ readonly installKey: string }>,
): boolean {
  return (
    new Set(installs.map((entry) => entry.installKey)).size === installs.length
  );
}

const descriptor = {
  provider: connectorProviderIdSchema,
  bindingSchema: connectorBindingDefinitionSchema,
};

export const connectorTriggerDescriptorsResponseSchema = lazySchema(() =>
  z.strictObject({
    providers: z
      .array(
        z.strictObject({
          ...descriptor,
          installs: z
            .array(z.strictObject(install))
            .max(CONNECTOR_TRIGGER_DESCRIPTOR_INSTALLS_MAX)
            .refine(hasDistinctInstalls, "an install is listed twice"),
        }),
      )
      .max(CONNECTOR_PROVIDER_IDS.length)
      .refine(inProviderOrder, "providers are out of order or repeated"),
  }),
);
export type ConnectorTriggerDescriptors = z.infer<
  typeof connectorTriggerDescriptorsResponseSchema
>;
export type ConnectorTriggerDescriptor =
  ConnectorTriggerDescriptors["providers"][number];

/** The most providers the reader takes, known or not. */
const READER_PROVIDERS_MAX = 64;
const readerIdentifier = lazySchema(() => z.string().min(1).max(255));

const triggerReader = lazySchema(() =>
  z.object({
    kind: readerIdentifier,
    label: z.string().max(255),
    sender: z.string(),
    requiresExistingConversation: z.boolean(),
    addressesBot: z.boolean(),
    parameters: z
      .array(
        z.object({
          key: readerIdentifier,
          type: z.string(),
          required: z.boolean(),
        }),
      )
      .max(64),
  }),
);
type TriggerRead = z.infer<typeof triggerReader>;
type KnownTrigger = ConnectorBindingSchema["triggers"][number];

/** A trigger this client can draw, or null for one naming an unknown sender or parameter type. */
function knownTrigger(trigger: TriggerRead): KnownTrigger | null {
  const sender = CONNECTOR_TRIGGER_SENDERS.find(
    (known) => known === trigger.sender,
  );
  if (sender === undefined) return null;
  const parameters: KnownTrigger["parameters"][number][] = [];
  for (const parameter of trigger.parameters) {
    const type = CONNECTOR_TRIGGER_PARAMETER_TYPES.find(
      (known) => known === parameter.type,
    );
    if (type === undefined) return null;
    parameters.push({ key: parameter.key, type, required: parameter.required });
  }
  return {
    kind: trigger.kind,
    label: trigger.label,
    sender,
    requiresExistingConversation: trigger.requiresExistingConversation,
    addressesBot: trigger.addressesBot,
    parameters,
  };
}

const providerReader = lazySchema(() =>
  z.object({
    provider: z.string(),
    bindingSchema: z.object({
      triggers: z.array(triggerReader).max(64),
      scopeKinds: z.array(readerIdentifier).max(64),
      mentionScope: z
        .object(connectorMentionScopeSchema.shape)
        .optional()
        .catch(undefined),
    }),
    installs: z
      .array(z.object(install))
      .max(CONNECTOR_TRIGGER_DESCRIPTOR_INSTALLS_MAX)
      .refine(hasDistinctInstalls, "an install is listed twice"),
  }),
);
type ProviderRead = z.infer<typeof providerReader>;

/** The known providers of an answer, each once, in provider order. */
function knownProviders(
  providers: readonly ProviderRead[],
): ConnectorTriggerDescriptor[] {
  return CONNECTOR_PROVIDER_IDS.flatMap((provider) => {
    const entry = providers.find((read) => read.provider === provider);
    if (entry === undefined) return [];
    return [
      {
        provider,
        bindingSchema: {
          triggers: entry.bindingSchema.triggers.flatMap((trigger) => {
            const known = knownTrigger(trigger);
            return known === null ? [] : [known];
          }),
          scopeKinds: entry.bindingSchema.scopeKinds,
          ...(entry.bindingSchema.mentionScope === undefined
            ? {}
            : { mentionScope: entry.bindingSchema.mentionScope }),
        },
        installs: entry.installs,
      },
    ];
  });
}

export const connectorTriggerDescriptorsResponseReaderSchema = lazySchema(() =>
  z
    .object({ providers: z.array(providerReader).max(READER_PROVIDERS_MAX) })
    .transform((answer): ConnectorTriggerDescriptors => ({
      providers: knownProviders(answer.providers),
    })),
);
