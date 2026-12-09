/**
 * The scope notices each Settings section draws on Traycer cloud, by section
 * and scenario, in the exact words and buttons on screen today. Audit-M3
 * changes the rows that name a missing computer to "Start a sandbox" plus
 * "Connect a computer"; this is the one table it edits. A section and
 * scenario with no row shows none of these surfaces.
 *
 * The surfaces, as `visibleSurfaces` prints them:
 * - `host-scope-empty` (EmptyHostNotice) and `host-scope-unreachable`
 *   (UnreachableNotice) from `host-scope/host-scope-gate.tsx`; the gate's
 *   vanished notice (`host-scope-vanished`) is reached by no cloud scenario;
 * - `needs-host-line` (`needsHostLine`) from
 *   `environment/team-content-needs-host.tsx`;
 * - `cant-reach in host-overview-offline-notice`, the Host page's own line;
 * - `button "Connect a computer" in <row>`, a computer-needed row.
 *
 * Layout's computer-needed row sits in its inactive Usage and resources
 * tab, so it is on screen only once that tab is open: see
 * `settings-cloud-sweep-computer-needed.test.tsx`.
 */

const UNREACHABLE_LAPTOP =
  "host-scope-unreachable: Can't reach Laptop from here / This host is in your account, but this app has no connection to it right now. Its status above is from your account, not a live link. []";
const UNREACHABLE_LAPTOP_BACK =
  "host-scope-unreachable: Can't reach Laptop from here / This host is in your account, but this app has no connection to it right now. Its status above is from your account, not a live link. [Back to your active host]";
const HOST_PAGE_OFFLINE =
  "cant-reach in host-overview-offline-notice: Can't reach Laptop. Everything here needs a connection.";
const NO_HOSTS =
  "host-scope-empty: No hosts yet / Install the Traycer host on a computer and sign in — it appears here on its own. []";

const LAPTOP_DROPDOWN = "the Environment dropdown on Laptop";
const LAPTOP_HOST_GROUP = "the Host group on Laptop";
const NO_COMPUTER = "an account with no computer";

export const M3_SURFACES: Readonly<Record<string, readonly string[]>> = {
  // Environment pages with the dropdown on the unreachable Laptop.
  ...Object.fromEntries(
    [
      "providers",
      "mcp-servers",
      "skills",
      "agent-memories",
      "agents",
      "fallback",
      "shell",
      "secrets",
      "sandboxes",
      "storage",
    ].map((section) => [
      `${section} / ${LAPTOP_DROPDOWN}`,
      [UNREACHABLE_LAPTOP],
    ]),
  ),
  // Host pages on the unreachable Laptop.
  [`worktrees / ${LAPTOP_HOST_GROUP}`]: [UNREACHABLE_LAPTOP_BACK],
  [`worktrees / ${LAPTOP_DROPDOWN}`]: [UNREACHABLE_LAPTOP_BACK],
  [`diagnostics / ${LAPTOP_HOST_GROUP}`]: [UNREACHABLE_LAPTOP_BACK],
  [`diagnostics / ${LAPTOP_DROPDOWN}`]: [UNREACHABLE_LAPTOP_BACK],
  [`host / ${LAPTOP_HOST_GROUP}`]: [HOST_PAGE_OFFLINE],
  [`host / ${LAPTOP_DROPDOWN}`]: [HOST_PAGE_OFFLINE],
  // A team whose configuration runs on no computer, or only on Laptop.
  "providers / the team with no computer": [
    "needs-host-line: Rate limits need a host running Acme. / Start an Acme sandbox to see them. []",
  ],
  "providers / the team on Laptop only": [
    "needs-host-line: No host running Acme can be reached. [Retry]",
  ],
  // An account with no computer at all.
  [`host / ${NO_COMPUTER}`]: [NO_HOSTS],
  [`worktrees / ${NO_COMPUTER}`]: [NO_HOSTS],
  [`diagnostics / ${NO_COMPUTER}`]: [NO_HOSTS],
};
