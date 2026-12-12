import { z } from "zod";
import {
  CONNECTOR_PROVIDER_IDS,
  connectorBindingDefinitionSchema,
  connectorProviderIdSchema,
} from "./connector-bindings";

/**
 * `GET /api/connector-bindings/descriptors`: what a bot's triggers can be
 * made of, for the environment the server resolves from the bot. The query
 * is the bot's full key and nothing else. Each provider the deployment
 * serves is listed with its binding definition and the installs a new
 * binding may use now. A provider whose installs the server cannot prove
 * fails the whole read; the server never answers an unknown set as empty.
 * Server serializers are strict; readers project the known fields of an
 * answer that may gain more.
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

export const connectorTriggerDescriptorsResponseSchema = z.strictObject({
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
});
export const connectorTriggerDescriptorsResponseReaderSchema = z.object({
  providers: z
    .array(
      z.object({
        ...descriptor,
        installs: z
          .array(z.object(install))
          .max(CONNECTOR_TRIGGER_DESCRIPTOR_INSTALLS_MAX)
          .refine(hasDistinctInstalls, "an install is listed twice"),
      }),
    )
    .max(CONNECTOR_PROVIDER_IDS.length)
    .refine(inProviderOrder, "providers are out of order or repeated"),
});
export type ConnectorTriggerDescriptors = z.infer<
  typeof connectorTriggerDescriptorsResponseSchema
>;
export type ConnectorTriggerDescriptor =
  ConnectorTriggerDescriptors["providers"][number];
