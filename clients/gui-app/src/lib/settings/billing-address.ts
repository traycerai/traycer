import { z } from "zod";
import {
  DEFAULT_ACCOUNT_CONTEXT,
  type AccountContext,
} from "@traycer/protocol/common/schemas";

export const BILLING_PATH = "/settings/credits";

/** The search parameter that names the account: `personal`, or a team's id. */
export const BILLING_ACCOUNT_PARAM = "account";

const teamIdSchema = z.guid();

/** The account an address asks Billing to show, or `null` when it names none. */
export function billingAddressAccount(value: unknown): AccountContext | null {
  if (value === "personal") return DEFAULT_ACCOUNT_CONTEXT;
  const teamId = teamIdSchema.safeParse(value);
  return teamId.success
    ? { type: "TEAM", teamId: teamId.data.toLowerCase() }
    : null;
}
