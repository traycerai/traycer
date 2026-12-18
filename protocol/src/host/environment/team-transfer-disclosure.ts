/** The disclosure accepted by a person giving this computer to a team. */
export const TEAM_TRANSFER_DISCLOSURE_VERSION = 3;
export const TEAM_TRANSFER_DISCLOSURE = [
  "The team's members can run work on this computer and access its files.",
  "Accounts signed in on this computer become usable by the team.",
  "Any Admin or Editor of the team can claim this computer as their own.",
] as const;

/**
 * The disclosure accepted by a person giving a sandbox to a team: the
 * computer's lines and what moving a sandbox changes. The computer's and the
 * sandbox's disclosures share one version sequence: 3 is the computer's, 4
 * the sandbox's.
 */
export const TEAM_TRANSFER_SANDBOX_DISCLOSURE_VERSION = 4;
export const TEAM_TRANSFER_SANDBOX_DISCLOSURE = [
  ...TEAM_TRANSFER_DISCLOSURE,
  "Team members can start it, run work and see its files. Sign-ins made through Traycer end. The team pays for it from now on.",
] as const;
/**
 * SHA-256, in lowercase hex, of `{ disclosureVersion, disclosure }` as JSON
 * over the sandbox disclosure above: what a sandbox Give sends as its
 * disclosure hash.
 */
export const TEAM_TRANSFER_SANDBOX_DISCLOSURE_HASH =
  "1cadc01109c4207e5987a03064d0711df37fae83f825678499bcc67caff1a66a";
