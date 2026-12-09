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
 * The 1.5 release line ships these eleven methods at main's protocol lines,
 * exactly: every (method, version) both trees register carries the same
 * request and response, on the same channel, in the same version graph. A
 * release peer and a main peer that negotiate a shared version therefore
 * parse each other's payloads, and a later release change that reshapes one
 * of these lines fails here instead of on a mixed-version install.
 *
 * `__fixtures__/released-1-5-provider-lines-surface.json` is main's surface
 * for these methods at traycerai/traycer@0cb9cc965b: `buildProtocolSurface`
 * (the function `dump-protocol-surface.ts` and the protocol-compat gate run)
 * over main's registry and `RELEASED_FLOOR_METHOD_NAMES`, kept to these
 * methods. Main commits the same bytes and pins its own lines to them.
 * `providers.list` keeps only its version graph there, because its schemas
 * would add about 4 MB; its rows are pinned in `frozen-catalog-lines.ts`,
 * whose `providers.list` rows equal main's at the same commit.
 *
 * Never regenerate the fixture from this tree: it records what main
 * publishes. A new line for one of these methods lands on main first and is
 * copied here with main's fixture rows.
 */

const MAIN_SURFACE_PATH = join(
  import.meta.dirname,
  "__fixtures__/released-1-5-provider-lines-surface.json",
);

const MAIN_LINE_METHODS = [
  "agent.gui.listModels",
  "host.getRateLimitUsage",
  "providers.addCustomPath",
  "providers.awaitLogin",
  "providers.detectVersion",
  "providers.ensurePack",
  "providers.list",
  "providers.nativeMutate",
  "providers.removeCustomPath",
  "providers.setSelection",
  "providers.startLogin",
] as const;

const surfaceMajorLineSchema = z.object({
  latestMinor: z.number(),
  installedMinors: z.array(z.number()),
  downgradeTargets: z.array(z.number()),
});

const versionGraphSchema = z.object({
  canonical: z.object({ major: z.number(), minor: z.number() }),
  majors: z.record(z.string(), surfaceMajorLineSchema),
});

const mainSurfaceSchema = z.object({
  formatVersion: z.number(),
  unary: z.record(z.string(), z.unknown()),
  optionalUnary: z.record(z.string(), z.unknown()),
});

const mainSurface = mainSurfaceSchema.parse(
  JSON.parse(readFileSync(MAIN_SURFACE_PATH, "utf8")),
);

const releaseSurface = buildProtocolSurface({
  unary: Object.fromEntries(
    MAIN_LINE_METHODS.map((method) => [method, hostRpcRegistry[method]]),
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

function dumpFrozen(schema: z.ZodType): unknown {
  return toCanonicalJsonSchema(schema, { unrepresentable: "any" });
}

/**
 * The frozen REQUEST row a `providers.list` version binds. The generator's
 * paragraph on these rows names the ranges: 1.0..6.0 share one schema,
 * 7.0..10.15 another, and 10.16..10.18 a third whose `native` arms carry
 * `account`.
 */
function listRequestRowKey(major: number, minor: number): string {
  if (major <= 6) return "providers.list@1.0..6.0 request";
  if (major < 10 || minor < 16) return "providers.list@7.0 request";
  return "providers.list@10.16..10.18 request";
}

const mainListGraph = versionGraphSchema.parse(
  mainSurface.unary["providers.list"],
);

/** Every `providers.list` version main registers, from main's graph. */
function mainListVersions(): { major: number; minor: number }[] {
  return Object.entries(mainListGraph.majors).flatMap(([major, line]) =>
    line.installedMinors.map((minor) => ({ major: Number(major), minor })),
  );
}

describe("the release's provider lines are main's lines", () => {
  it("places each method on main's channel", () => {
    expect(Object.keys(releaseSurface.unary).sort()).toEqual(
      Object.keys(mainSurface.unary).sort(),
    );
    expect(Object.keys(releaseSurface.optionalUnary).sort()).toEqual(
      Object.keys(mainSurface.optionalUnary).sort(),
    );
  });

  it.each(MAIN_LINE_METHODS.filter((method) => method !== "providers.list"))(
    "%s registers main's versions, graph and schemas",
    (method) => {
      const release =
        method in releaseSurface.unary
          ? releaseSurface.unary[method]
          : releaseSurface.optionalUnary[method];
      const main =
        method in mainSurface.unary
          ? mainSurface.unary[method]
          : mainSurface.optionalUnary[method];
      expect(main).toBeDefined();
      expect(release).toEqual(main);
    },
  );

  it("providers.list registers main's version graph", () => {
    const release = releaseSurface.unary["providers.list"];
    expect({
      canonical: release.canonical,
      majors: release.majors,
    }).toEqual(mainListGraph);
  });

  it("every providers.list version binds main's frozen request and response rows", () => {
    const registry: UncheckedMethodVersionRegistry =
      hostRpcRegistry["providers.list"];
    for (const { major, minor } of mainListVersions()) {
      const { contract } = registry[major].versions[minor];
      expect(
        dumpFrozen(contract.responseSchema),
        `providers.list@${major}.${minor} response`,
      ).toEqual(frozenRow(`providers.list@${major}.${minor}`));
      expect(
        dumpFrozen(contract.requestSchema),
        `providers.list@${major}.${minor} request`,
      ).toEqual(frozenRow(listRequestRowKey(major, minor)));
    }
  });
});
