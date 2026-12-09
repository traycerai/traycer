import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { toCanonicalJsonSchema } from "@traycer/protocol/framework/json-schema-fingerprint";
import { buildProtocolSurface } from "@traycer/protocol/framework/surface-build";
import type { UncheckedMethodVersionRegistry } from "@traycer/protocol/framework/versioned-rpc-types";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import { FROZEN_CATALOG_LINE_SNAPSHOTS } from "./__fixtures__/frozen-catalog-lines";

/**
 * The 1.5.x release line (`host-v1.5.6`) ships eleven methods at the lines this
 * tree registered at `0cb9cc965b`, every version of each, head lines
 * included. All of them are RELEASED from that tag on: a 1.5.x peer that
 * negotiates one parses exactly the request and response pinned here.
 *
 * `__fixtures__/released-1-5-provider-lines-surface.json` is this tree's
 * surface for those methods at `0cb9cc965b`: `buildProtocolSurface` (what
 * `dump-protocol-surface.ts` and the protocol-compat gate run) over the
 * registry and `RELEASED_FLOOR_METHOD_NAMES`, kept to these methods. The
 * release branch commits the same bytes and holds its own registry to them.
 * `providers.list` keeps only its version graph there: its request and
 * response rows are already pinned in `frozen-catalog-lines.ts`, so this
 * file checks that every shipped `providers.list` version still binds them.
 *
 * The heads still name their canonical schemas, so the first change to one
 * of them, or to anything a pinned line reaches, fails here. Do not
 * regenerate the fixture to green: freeze the line that changed under its
 * own versioned names, open the next minor against the live shape, and land
 * the change there. Lines opened above the pinned ones are not checked here.
 */

const SHIPPED =
  "is shipped by the 1.5.x release (host-v1.5.6). Freeze it under its versioned names and open a new line for the change; never regenerate this pin";

const PINNED_SURFACE_PATH = join(
  import.meta.dirname,
  "__fixtures__/released-1-5-provider-lines-surface.json",
);

const pinnedMethodSchema = z.object({
  schemas: z.record(z.string(), z.unknown()),
  degrade: z.unknown().optional(),
});

const pinnedGraphSchema = z.object({
  majors: z.record(
    z.string(),
    z.object({ installedMinors: z.array(z.number()) }),
  ),
});

const pinned = z
  .object({
    unary: z.record(z.string(), z.unknown()),
    optionalUnary: z.record(z.string(), z.unknown()),
  })
  .parse(JSON.parse(readFileSync(PINNED_SURFACE_PATH, "utf8")));

const PINNED_METHODS = [
  ...Object.keys(pinned.unary),
  ...Object.keys(pinned.optionalUnary),
].filter((method) => method !== "providers.list");

const current = buildProtocolSurface({
  unary: Object.fromEntries(
    Object.entries(hostRpcRegistry).filter(([method]) =>
      PINNED_METHODS.includes(method),
    ),
  ),
  unaryFloorMethodNames: RELEASED_FLOOR_METHOD_NAMES,
  stream: {},
});

const FROZEN_ROWS: ReadonlyMap<string, unknown> = new Map(
  Object.entries(FROZEN_CATALOG_LINE_SNAPSHOTS.fixtures),
);

function frozenRow(key: string): unknown {
  const row = FROZEN_ROWS.get(key);
  if (row === undefined) {
    throw new Error(`frozen-catalog-lines has no row ${key}`);
  }
  return row;
}

/**
 * The frozen REQUEST row a `providers.list` version binds:
 * `snapshot-frozen-catalog-lines.ts` names the ranges.
 */
function listRequestRowKey(major: number, minor: number): string {
  if (major <= 6) return "providers.list@1.0..6.0 request";
  if (major < 10 || minor < 16) return "providers.list@7.0 request";
  return "providers.list@10.16..10.18 request";
}

describe("lines the 1.5.x release ships stay as released", () => {
  it.each(PINNED_METHODS)(
    "%s serves every shipped version unchanged, on its shipped channel",
    (method) => {
      const onFloor = method in pinned.unary;
      const want = pinnedMethodSchema.parse(
        onFloor ? pinned.unary[method] : pinned.optionalUnary[method],
      );
      const have = onFloor
        ? current.unary[method]
        : current.optionalUnary[method];
      expect(have, `${method} ${SHIPPED}`).toBeDefined();
      if (!onFloor) {
        expect(
          current.optionalUnary[method].degrade,
          `${method}'s degrade policy ${SHIPPED}`,
        ).toEqual(want.degrade);
      }
      for (const [version, slots] of Object.entries(want.schemas)) {
        expect(
          have.schemas[version],
          `${method}@${version} ${SHIPPED}`,
        ).toEqual(slots);
      }
    },
  );

  it("every shipped providers.list version binds its frozen request and response rows", () => {
    const registry: UncheckedMethodVersionRegistry =
      hostRpcRegistry["providers.list"];
    const graph = pinnedGraphSchema.parse(pinned.unary["providers.list"]);
    for (const [majorKey, line] of Object.entries(graph.majors)) {
      const major = Number(majorKey);
      for (const minor of line.installedMinors) {
        const where = `providers.list@${major}.${minor}`;
        expect(
          Object.hasOwn(registry, major) &&
            Object.hasOwn(registry[major].versions, minor),
          `${where} ${SHIPPED}`,
        ).toBe(true);
        const { contract } = registry[major].versions[minor];
        expect(
          toCanonicalJsonSchema(contract.responseSchema, {
            unrepresentable: "any",
          }),
          `${where} response ${SHIPPED}`,
        ).toEqual(frozenRow(where));
        expect(
          toCanonicalJsonSchema(contract.requestSchema, {
            unrepresentable: "any",
          }),
          `${where} request ${SHIPPED}`,
        ).toEqual(frozenRow(listRequestRowKey(major, minor)));
      }
    }
  });
});
