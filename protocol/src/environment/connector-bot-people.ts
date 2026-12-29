import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { connectorServiceAudienceQuerySchema } from "./connector-bot-audience";

/** Names one entry of the list. Opaque to the app. */
const person = lazySchema(() => z.string().min(1).max(64));

/**
 * What the team had said about an entry when it was read, and never empty: also
 * someone who only linked their account has one. Opaque to the app, which sends
 * back the one it showed. The server answers 409 once the entry has another.
 */
const version = lazySchema(() => z.string().min(1).max(64));

const knownPersonShape = {
  person,
  /**
   * The name on the service when they were answered about, and the Traycer name
   * of someone who only linked their account. Null when none is known.
   */
  displayName: z.string().max(512).nullable(),
  username: z.string().max(255).nullable(),
  /** `yes_here` covers one conversation; the others cover the account. */
  answer: z.enum(["yes", "yes_here", "no"]),
  /** Null for someone who linked their account and was never asked about. */
  answeredAt: z.string().datetime({ offset: true }).nullable(),
  version,
};

/** Everyone a bot's team answered about in one service. */
export const connectorBotPeopleQuerySchema =
  connectorServiceAudienceQuerySchema;
export type ConnectorBotPeopleQuery = z.infer<
  typeof connectorBotPeopleQuerySchema
>;

export const connectorBotPeopleResponseSchema = lazySchema(() =>
  z.strictObject({ people: z.array(z.strictObject(knownPersonShape)) }),
);
export const connectorBotPeopleResponseReaderSchema = lazySchema(() =>
  z.object({ people: z.array(z.object(knownPersonShape)) }),
);
export type ConnectorBotPeopleResponse = z.infer<
  typeof connectorBotPeopleResponseSchema
>;

/** Changes the answer about someone in the list. */
export const connectorBotPersonWriteSchema = lazySchema(() =>
  connectorBotPeopleQuerySchema.extend({
    person,
    version,
    answer: z.enum(["yes", "no"]),
  }),
);
export type ConnectorBotPersonWrite = z.infer<
  typeof connectorBotPersonWriteSchema
>;

/** Back to nobody having said, for this bot only. */
export const connectorBotPersonRemoveQuerySchema = lazySchema(() =>
  connectorBotPeopleQuerySchema.extend({ person, version }),
);
export type ConnectorBotPersonRemoveQuery = z.infer<
  typeof connectorBotPersonRemoveQuerySchema
>;
