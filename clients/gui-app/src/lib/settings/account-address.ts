import { z } from "zod";
import {
  DEFAULT_ACCOUNT_CONTEXT,
  type AccountContext,
} from "@traycer/protocol/common/schemas";

/** The pages whose address can name the account they open on. */
export const BILLING_PATH = "/settings/credits";
export const CONNECTORS_PATH = "/settings/mcp-servers";

/** The search parameter that names the account: `personal`, or a team's id. */
export const ACCOUNT_PARAM = "account";

/** The `#` part of a Connectors address that names GitHub's row. */
export const GITHUB_ROW_HASH = "github";

const teamIdSchema = z.guid();

/** The account an address asks its page to show, or `null` if it names none. */
export function addressAccount(value: unknown): AccountContext | null {
  if (value === "personal") return DEFAULT_ACCOUNT_CONTEXT;
  const teamId = teamIdSchema.safeParse(value);
  return teamId.success
    ? { type: "TEAM", teamId: teamId.data.toLowerCase() }
    : null;
}
