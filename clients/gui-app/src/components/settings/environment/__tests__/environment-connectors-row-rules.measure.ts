import {
  rereadServices,
  settled,
} from "./environment-connectors-plain-row-support";
import {
  ACCEPTED,
  CATALOGUE,
  SERVER_STATES,
  SERVICE_ONLY,
  WITH_BOTS,
  describeState,
  expectNoBrokenRows,
  judge,
  judgeWithReadFailed,
  mountSweep,
  readRows,
  renderSweepPage,
  renderWithReadFailed,
  serviceRead,
  summariesFor,
  summaryFor,
  type ServerState,
  type SummaryVariant,
} from "./environment-connectors-row-rules-sweep";
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

// The full row-rules sweep: every accepted state of the services read over every
// server-list state, each page holding one state for all services. Runs nightly
// (`measurements.yml`). From `clients/gui-app`:
//   bun run vitest run --config vitest.measurements.config.ts src/components/settings/environment/__tests__/environment-connectors-row-rules.measure.ts

/**
 * The excepted rows of each server state that has any: in each half of the
 * answered read, with and without `teamsAddUrl`, and in the failed read.
 */
const EXCEPTED: Partial<
  Record<
    string,
    {
      readonly unnamed: { readonly read: number; readonly failed: number };
      readonly handNamed: number;
    }
  >
> = {
  "OAuth connected, hand-named, with an item": {
    unnamed: { read: 0, failed: 0 },
    handNamed: 48,
  },
  "OAuth connected, hand-named, no item": {
    unnamed: { read: 0, failed: 0 },
    handNamed: 30,
  },
  "OAuth started, hand-named, with an item": {
    unnamed: { read: 0, failed: 0 },
    handNamed: 24,
  },
  "OAuth started, hand-named, no item": {
    unnamed: { read: 0, failed: 0 },
    handNamed: 18,
  },
  "stored sign-in no longer valid, catalogue name, with an item": {
    unnamed: { read: 187, failed: 46 },
    handNamed: 0,
  },
  "stored sign-in no longer valid, catalogue name, no item": {
    unnamed: { read: 175, failed: 46 },
    handNamed: 0,
  },
  "stored sign-in no longer valid, hand-named, with an item": {
    unnamed: { read: 187, failed: 46 },
    handNamed: 24,
  },
  "stored sign-in no longer valid, hand-named, no item": {
    unnamed: { read: 175, failed: 46 },
    handNamed: 18,
  },
  "stored sign-in without its relay token, catalogue name, with an item": {
    unnamed: { read: 187, failed: 46 },
    handNamed: 0,
  },
  "stored sign-in without its relay token, catalogue name, no item": {
    unnamed: { read: 175, failed: 46 },
    handNamed: 0,
  },
  "stored sign-in without its relay token, hand-named, with an item": {
    unnamed: { read: 187, failed: 46 },
    handNamed: 24,
  },
  "stored sign-in without its relay token, hand-named, no item": {
    unnamed: { read: 175, failed: 46 },
    handNamed: 18,
  },
  "pasted token, hand-named, with an item": {
    unnamed: { read: 0, failed: 0 },
    handNamed: 42,
  },
  "pasted token, hand-named, no item": {
    unnamed: { read: 0, failed: 0 },
    handNamed: 30,
  },
};

const NO_ROWS = {
  unnamed: { read: 0, failed: 0 },
  handNamed: 0,
};

/** How many services the page has a row for. */
function servicesDrawn(server: ServerState, variant: SummaryVariant): number {
  const serviceOnly = variant.events === null ? 0 : SERVICE_ONLY.length;
  if (server.signIn !== null || variant.tools !== null)
    return CATALOGUE.length + serviceOnly;
  return variant.events === null ? 0 : WITH_BOTS.length + serviceOnly;
}

// A page of every catalogue service can take longer to draw on a busy machine
// than the second a query waits by default.
const PAGE_WAIT = { timeout: 10_000 };
const SWEEP_CASE_LIMIT = 90_000;

describe("connector rows over every service and state", () => {
  // In halves and with its own limit, so that a busy machine doesn't end a case
  // that is still working.
  it.each(
    SERVER_STATES.flatMap((server) =>
      [false, true].map((teamsLink) => ({
        server,
        teamsLink,
        title: `${server.name}, ${teamsLink ? "with" : "no"} teamsAddUrl`,
      })),
    ),
  )(
    "holds the four rules: $title",
    async ({ server, teamsLink }) => {
      const variants = ACCEPTED.filter(
        (accepted) => accepted.teamsLink === teamsLink,
      );
      let variant = variants[0];
      const harness = mountSweep(
        () => server,
        () => ({ connectors: summariesFor(variant) }),
        () => true,
      );
      renderSweepPage(harness);
      await screen.findByRole("region", { name: "Connectors" }, PAGE_WAIT);

      const broken: string[] = [];
      const excepted = { unnamed: 0, handNamed: 0 };
      for (const nextVariant of variants) {
        variant = nextVariant;
        await rereadServices(harness);
        await settled(harness);
        const state = describeState(variant, server);
        const reading = readRows(() => state);
        expect(reading.services.size, state).toBe(
          servicesDrawn(server, variant),
        );
        const read = serviceRead(summaryFor("slack", 0, variant), server);
        broken.push(...judge(reading, server, () => read, excepted));
      }
      expectNoBrokenRows(broken);
      const expected = EXCEPTED[server.name] ?? NO_ROWS;
      expect(excepted).toEqual({
        unnamed: expected.unnamed.read,
        handNamed: expected.handNamed,
      });
    },
    SWEEP_CASE_LIMIT,
  );

  it.each(SERVER_STATES)(
    "holds the four rules while the services read fails: $name",
    async (server) => {
      const harness = renderWithReadFailed(server);
      await screen.findByRole("region", { name: "Connectors" }, PAGE_WAIT);
      const excepted = await judgeWithReadFailed(harness, server);
      const expected = EXCEPTED[server.name] ?? NO_ROWS;
      expect(excepted).toEqual({
        unnamed: expected.unnamed.failed,
        handNamed: 0,
      });
    },
  );
});
