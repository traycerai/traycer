import { z } from "zod";
import {
  DEFAULT_ACCOUNT_CONTEXT,
  type AccountContext,
} from "@traycer/protocol/common/schemas";

/**
 * The pages whose address can name the account they open on, each with what
 * the `#` part of its address can name: GitHub's row, or the Network tab.
 */
const ADDRESSED_PAGES = [
  { section: "credits", part: null },
  { section: "usage", part: null },
  { section: "mcp-servers", part: "github" },
  { section: "sandboxes", part: "network" },
] as const;

type AddressedPage = (typeof ADDRESSED_PAGES)[number];
export type AddressedSection = AddressedPage["section"];
export type AddressedPart = NonNullable<AddressedPage["part"]>;

/** The search parameter that names the account: `personal`, or a team's id. */
export const ACCOUNT_PARAM = "account";

const teamIdSchema = z.guid();

export function addressedPage(pathname: string): AddressedPage | null {
  return (
    ADDRESSED_PAGES.find(
      ({ section }) => addressedPath(section) === pathname,
    ) ?? null
  );
}

export function addressedPath(
  section: AddressedSection,
): `/settings/${AddressedSection}` {
  return `/settings/${section}`;
}

/** The account an address asks its page to show, or `null` if it names none. */
export function addressAccount(value: unknown): AccountContext | null {
  if (value === "personal") return DEFAULT_ACCOUNT_CONTEXT;
  const teamId = teamIdSchema.safeParse(value);
  return teamId.success
    ? { type: "TEAM", teamId: teamId.data.toLowerCase() }
    : null;
}
