import {
  rereadServices,
  settled,
} from "./environment-connectors-plain-row-support";
import {
  ACCEPTED,
  CATALOGUE,
  GITHUB_NAME,
  GITHUB_STATES,
  SERVER_STATES,
  SERVICE_ONLY,
  WITH_BOTS,
  describeState,
  expectNoBrokenRows,
  expectRulesWithReadFailed,
  githubStateAt,
  githubSummary,
  mountSweep,
  readRows,
  renderSweepPage,
  renderWithReadFailed,
  summariesFor,
  type ServerState,
  type SummaryVariant,
} from "./environment-connectors-row-rules-sweep";
import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { menus } from "./environment-connectors-flat-menus";
import { connectorOffered } from "@traycer/protocol/environment/connector-catalogue";

// The full row-rules sweep: every accepted state of the services read over every
// server-list state, each page holding one state for all services. Runs nightly
// (`measurements.yml`). From `clients/gui-app`:
//   bun run vitest run --config vitest.measurements.config.ts src/components/settings/environment/__tests__/environment-connectors-row-rules.measure.ts

vi.mock("@/components/ui/dropdown-menu", async (importOriginal) => {
  const { withFlatMenus } = await import("./environment-connectors-flat-menus");
  return withFlatMenus(await importOriginal());
});
beforeEach(() => {
  menus.flat = true;
});

/** How many services the page has a row for, GitHub aside. */
function servicesDrawn(server: ServerState, variant: SummaryVariant): number {
  const serviceOnly = variant.events === null ? 0 : SERVICE_ONLY.length;
  if (server.signIn !== null) return CATALOGUE.length + serviceOnly;
  if (variant.tools !== null) {
    // One that takes only the apps on its own list has no tile to connect it.
    const shown =
      variant.tools.status === "disconnected"
        ? CATALOGUE.filter(({ id }) => connectorOffered(id))
        : CATALOGUE;
    return shown.length + serviceOnly;
  }
  return variant.events === null ? 0 : WITH_BOTS.length + serviceOnly;
}

// A page of every catalogue service can take longer to draw on a busy machine
// than the second a query waits by default.
const PAGE_WAIT = { timeout: 10_000 };
const SWEEP_CASE_LIMIT = 90_000;

const CASES = SERVER_STATES.flatMap((server) =>
  [false, true].map((teamsLink) => ({
    server,
    teamsLink,
    title: `${server.name}, ${teamsLink ? "with" : "no"} teamsAddUrl`,
    variants: ACCEPTED.filter((accepted) => accepted.teamsLink === teamsLink),
  })),
).map((sweepCase, at, cases) => ({
  ...sweepCase,
  // GitHub's states run on from one case to the next.
  before: cases
    .slice(0, at)
    .reduce((steps, earlier) => steps + earlier.variants.length, 0),
}));

describe("connector rows over every service and state", () => {
  it("draws every GitHub state", () => {
    const drawn = CASES.flatMap(({ variants, before }) =>
      variants.map((_variant, at) => githubStateAt(before + at).name),
    );
    expect(new Set(drawn)).toEqual(
      new Set(GITHUB_STATES.map((state) => state.name)),
    );
  });

  // In halves and with its own limit, so that a busy machine doesn't end a case
  // that is still working.
  it.each(CASES)(
    "holds the four rules: $title",
    async ({ server, variants, before }) => {
      let variant = variants[0];
      let github = githubStateAt(before);
      const harness = mountSweep(
        () => server,
        () => ({
          connectors: [...summariesFor(variant), githubSummary(github)],
        }),
        () => true,
      );
      renderSweepPage(harness);
      await screen.findByRole("region", { name: "Connectors" }, PAGE_WAIT);

      const broken: string[] = [];
      for (const [at, nextVariant] of variants.entries()) {
        variant = nextVariant;
        github = githubStateAt(before + at);
        await rereadServices(harness);
        await settled(harness);
        const state = describeState(variant, server);
        const reading = readRows((service) =>
          service === GITHUB_NAME
            ? `GitHub ${github.name}; ${server.name}`
            : state,
        );
        expect(reading.services.size, state).toBe(
          servicesDrawn(server, variant) + 1,
        );
        expect(reading.accountLines, `GitHub ${github.name}; ${state}`).toBe(
          github.accounts.length,
        );
        broken.push(...reading.broken);
      }
      expectNoBrokenRows(broken);
    },
    SWEEP_CASE_LIMIT,
  );

  it.each(SERVER_STATES)(
    "holds the four rules while the services read fails: $name",
    async (server) => {
      const harness = renderWithReadFailed(server);
      await screen.findByRole("region", { name: "Connectors" }, PAGE_WAIT);
      await expectRulesWithReadFailed(harness, server);
    },
  );
});
