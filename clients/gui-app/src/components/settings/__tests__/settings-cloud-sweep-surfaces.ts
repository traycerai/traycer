/**
 * The scope notices each Settings section draws on Traycer cloud, by section
 * and scenario, in the exact words and buttons on screen. A notice that names
 * a missing computer carries "Start a sandbox" and "Connect a computer",
 * and no "Back to" while no computer serves the app. A
 * section and scenario with no row shows none of these surfaces.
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

/** The two buttons, as the sweep lists them inside the notice `testId`. */
function computerNeededButtons(testId: string): readonly string[] {
  return [
    `button "Start a sandbox" in ${testId}`,
    `button "Connect a computer" in ${testId}`,
  ];
}

const UNREACHABLE_LAPTOP = [
  "host-scope-unreachable: Can't reach Laptop from here / This host is in your account, but this app has no connection to it right now. Its status above is from your account, not a live link. / Sizes and regions couldn't be loaded. [Start a sandbox | Connect a computer]",
  ...computerNeededButtons("host-scope-unreachable"),
];
const HOST_PAGE_OFFLINE = [
  "cant-reach in host-overview-offline-notice: Can't reach Laptop. Everything here needs a connection.",
  ...computerNeededButtons("host-overview-notices"),
];
const NO_HOSTS = [
  "host-scope-empty: Sizes and regions couldn't be loaded. [Start a sandbox | Connect a computer]",
  ...computerNeededButtons("host-scope-empty"),
];

const LAPTOP_DROPDOWN = "the Environment dropdown on Laptop";
const LAPTOP_HOST_GROUP = "the Host group on Laptop";
const NO_COMPUTER = "an account with no computer";

export const M3_SURFACES: Readonly<Record<string, readonly string[]>> = {
  // Environment pages with the dropdown on the unreachable Laptop.
  ...Object.fromEntries(
    [
      "providers",
      "mcp-servers",
      "agents",
      "fallback",
      "shell",
      "secrets",
      "sandboxes",
      "storage",
    ].map((section) => [`${section} / ${LAPTOP_DROPDOWN}`, UNREACHABLE_LAPTOP]),
  ),
  // Host pages on the unreachable Laptop.
  [`worktrees / ${LAPTOP_HOST_GROUP}`]: UNREACHABLE_LAPTOP,
  [`worktrees / ${LAPTOP_DROPDOWN}`]: UNREACHABLE_LAPTOP,
  [`diagnostics / ${LAPTOP_HOST_GROUP}`]: UNREACHABLE_LAPTOP,
  [`diagnostics / ${LAPTOP_DROPDOWN}`]: UNREACHABLE_LAPTOP,
  // A Personal pick with more than one computer shows the Hosts list, not
  // that computer's offline overview. The Local pick still opens the host.
  [`host / ${LAPTOP_HOST_GROUP}`]: [],
  [`host / ${LAPTOP_DROPDOWN}`]: HOST_PAGE_OFFLINE,
  // A team whose configuration runs on no computer, or only on Laptop.
  "providers / the team with no computer": [
    "needs-host-line: Rate limits need a host running Acme. / Start an Acme sandbox to see them. []",
  ],
  "providers / the team on Laptop only": [
    "needs-host-line: No host running Acme can be reached. [Retry]",
  ],
  // With no rows, all three paths show the empty gate below Add a host.
  [`host / ${NO_COMPUTER}`]: NO_HOSTS,
  [`worktrees / ${NO_COMPUTER}`]: NO_HOSTS,
  [`diagnostics / ${NO_COMPUTER}`]: NO_HOSTS,
};
