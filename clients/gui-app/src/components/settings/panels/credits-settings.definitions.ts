/** Shared page copy and formatters. credits-page.definitions owns search. */
export const CREDITS_PAGE = {
  label: "Billing",
  description: "Credits pay for model use and sandboxes.",
  loading: "Loading credits…",
  /** The card's figure: the balance as the card formats it, then "left". */
  remaining: (balance: string): string => `${balance} left`,
  /** The named account's balance, from a server that does not say all its credit. */
  accountRemaining: (name: string, balance: string): string =>
    `${name} · ${balance} left`,
  /** Over the personal credit, which a local computer's page shows too. */
  personalCreditLeft: "Your personal credit",
  readFailed: "Couldn't read your credits.",
  teamReadFailed: (team: string): string => `Couldn't read ${team}'s credits.`,
  noAccess: (team: string): string => `You don't have access to ${team}.`,
  /** A team whose name was read is one the person was in. */
  leftTeam: (team: string): string => `You're no longer in ${team}.`,
  /** A computer in no environment: its work is the person's own. */
  localAccount: (host: string): string => `${host} uses your personal account.`,
  addCredits: "Add credits",
  /** Instead, for a team the reader is not known to be an admin of. */
  viewTeamBilling: "View team billing",
  offersTitle: "Credit offers",
  offersAbout: "About credit offers",
  offersTerms: "Unused credit expires.",
  /** In place of an offer's own name, where that names a price. */
  offerUnnamed: "Credit offer",
  /** Under an offer's figure: what it started at. */
  offerGrant: (grant: string): string => `of ${grant}`,
  offerTimeLeft: (distance: string): string => `${distance} left`,
  offerEnds: (at: string): string => `Ends ${at}`,
  offerClaim: "Claim",
  offerClaimed: "Claimed",
  offerSoldOut: "Sold out",
  claimFailed: "Couldn't claim this offer.",
  claimSoldOut: "These credits have all been claimed.",
  claimNotRunning: "This offer is not running right now.",
  claimIneligible: "Your current plan can't claim these credits.",
  claimSignIn: "Sign in again to claim these credits.",
  claimUnreachable: "Couldn't reach Traycer. Try again.",
  keywords: [
    "credits",
    "billing",
    "balance",
    "sandbox",
    "add credits",
    "spend",
    "plan",
    "subscription",
    "invoices",
    "payment",
  ],
} as const;
