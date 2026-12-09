import { lazySchema } from "../framework/lazy-schema";
import { z } from "zod";

/** HEAD discovers support, GET with a bearer reads the verified account. */
export const MANAGED_CLI_AUTH_PATH = "/cli-auth/v1";
export const MANAGED_CLI_RPC_PATH = "/cli-auth/v1/rpc";
export const MANAGED_CLI_HOST_HEADER = "x-traycer-host-id";
export const MANAGED_CLI_OPEN_PREFIX = "traycer-managed-cli-v1:";
export const MANAGED_CLI_WAITING_HEADER = "x-traycer-account-waiting";
export const MANAGED_CLI_WAITING =
  "Waiting for this machine's Traycer account.";
export const MANAGED_CLI_UNCONFIRMED =
  "Could not confirm this machine's Traycer account.";
export const MANAGED_CLI_RETRY = MANAGED_CLI_UNCONFIRMED + " Try again.";
export const MANAGED_CLI_REFUSAL = "Sign-in is managed for this machine.";
/** `MANAGED_NEEDS_PERSON`: a method that reads or acts on a person's data, from a command line that acts for no one. */
export const MANAGED_CLI_NEEDS_PERSON =
  "This machine's command line acts for no one, so it can't reach a person's tasks, chats or agents here. Use the Traycer app, signed in.";
/** `MANAGED_NARROW`: a team's machine whose command line acts for no member reaches only status and stopping. */
export const MANAGED_CLI_NARROW =
  "This machine's command line acts for no team member, so it can only check status and stop Traycer here. Use the Traycer app, signed in.";

const userIdentitySchema = lazySchema(() =>
  z.object({
    kind: z.literal("user"),
    id: z.string().min(1),
    label: z.string().min(1),
  }),
);
const teamIdentitySchema = lazySchema(() =>
  z.object({
    kind: z.literal("team"),
    id: z.string().min(1),
    label: z.string().min(1),
  }),
);
export type ManagedCliIdentity =
  | z.infer<typeof userIdentitySchema>
  | z.infer<typeof teamIdentitySchema>;

export const managedCliAccountSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    userIdentitySchema.extend({
      user: z.object({ id: z.string(), email: z.string(), name: z.string() }),
      authnBaseUrl: z.string().min(1),
    }),
    teamIdentitySchema,
  ]),
);
export type ManagedCliAccount = z.infer<typeof managedCliAccountSchema>;

const managedCliOpenSchema = lazySchema(() =>
  z.object({
    token: z.string(),
    taskCapability: z.string().nullable(),
  }),
);
export type ManagedCliOpen = z.infer<typeof managedCliOpenSchema>;

export function encodeManagedCliOpen(open: ManagedCliOpen): string {
  return MANAGED_CLI_OPEN_PREFIX + JSON.stringify(open);
}

export function readManagedCliOpen(value: string): ManagedCliOpen | null {
  if (!value.startsWith(MANAGED_CLI_OPEN_PREFIX)) return null;
  try {
    return managedCliOpenSchema.parse(
      JSON.parse(value.slice(MANAGED_CLI_OPEN_PREFIX.length)),
    );
  } catch {
    return null;
  }
}
