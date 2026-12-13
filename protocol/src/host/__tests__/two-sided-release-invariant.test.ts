import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import {
  checkCompatibility,
  splitConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
  mergeConnectionManifests,
} from "@traycer/protocol/framework/index";
import type { ConnectionManifest } from "@traycer/protocol/framework/index";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import { supportMatrix } from "./__fixtures__/support-matrix";

/**
 * Two-sided release invariant for the `/rpc` handshake (architecture
 * decision #15 / R4-D2): every supported app version can open a session to
 * every host >= the version floor, and a new capability must ride a
 * versioned `{ major, minor }` bump of an EXISTING method rather than a new
 * method name.
 *
 * `released-surface-compat.test.ts` guards the method-NAME half of that
 * invariant (nobody added/removed a name a supported peer still relies on).
 * This test guards the complementary, cross-VERSION half: given the support
 * matrix of still-supported historical manifests
 * (`__fixtures__/support-matrix.ts`), does `compatibility-checker.check()`
 * still return `{ ok: true }` for the CURRENT live `hostRpcRegistry` against
 * every one of them? A method-name mismatch would already fail here too
 * (`check()` is fail-closed on the name-set union), but the real value-add
 * is catching a version bump that silently drops a bridge a still-supported
 * peer needs - e.g. someone deletes an `upgradeFromPreviousVersion` entry or
 * a `downgradePathsFromLatest` entry - which a name-set-only diff would
 * never see.
 *
 * Two checks run per matrix entry, both using the CURRENT registry as
 * `myRegistry` (the support matrix only stores flat manifests, not full
 * historical registries with bridge functions - see the fixture header for
 * why that's the right scope):
 *
 * - "forward-compat": `myManifest = CURRENT`, `theirManifest = historical`.
 *   The real-world direction - does code running at HEAD actually still
 *   bridge down to a peer still advertising the historical manifest? This
 *   exercises CURRENT's own `downgradePathsFromLatest` / within-major
 *   upgrade chain for every method that has moved on since that release.
 * - "no-regression": `myManifest = historical`, `theirManifest = CURRENT`.
 *   Not a literal simulation of a real old peer (a real old peer would run
 *   its OWN historical registry, which this repo does not keep around) -
 *   it's a monotonicity guard. Because every method's version is assumed to
 *   only move forward across releases, `canBridgeFromMySide` trivially
 *   returns `true` here in the healthy case (the "older side never
 *   transforms" rule). It only fails if some method's CURRENT canonical
 *   version has actually regressed below the historical floor, which is
 *   exactly the bug class this direction exists to catch.
 *
 * This test only READS `hostRpcRegistry` and the committed fixture - it
 * never regenerates or writes anything. Regenerate the fixture via
 * `protocol/scripts/snapshot-support-matrix.ts` (see that script's header
 * and `RELEASE-INVARIANT.md` for the append procedure).
 */
describe("two-sided release invariant: current registry vs support matrix", () => {
  // The unary floor is only `host.status`; every other method rides the
  // optional channel, where a missing peer method is non-fatal by
  // construction. So the bridge check runs over the MERGED manifest (floor +
  // optional), restricted on both sides to the methods the current registry
  // and the historical peer both have - a method only one side knows is
  // handled by the optional channel's degrade strategy, not by a bridge.
  const { manifest: floorManifest, optionalManifest } = splitConnectionManifest(
    hostRpcRegistry,
    RELEASED_FLOOR_METHOD_NAMES,
    SERVES_EVERY_INSTALLED_MAJOR,
  );
  const currentManifest = mergeConnectionManifests(
    floorManifest,
    optionalManifest,
  );
  // Why only methods both sides have: the historical 1.0.0 snapshot carries
  // the nine retired terminal-agent methods, which this tree no longer has, so
  // a name-set check against it would fail on methods nobody serves anymore.
  // Once 2.0.0 is in `support-matrix.ts`, the merged check covers the bridges
  // of every 2.0.0 method.
  const shared = (
    manifest: ConnectionManifest,
    other: ConnectionManifest,
  ): ConnectionManifest =>
    Object.fromEntries(
      Object.entries(manifest).filter(([method]) => method in other),
    );

  it("the floor check still covers host.status", () => {
    expect(Object.keys(floorManifest)).toEqual(["host.status"]);
    for (const { manifest } of supportMatrix) {
      expect(manifest["host.status"]).toBeDefined();
    }
  });

  it.each(supportMatrix)(
    "forward-compat: current registry bridges down to $version",
    ({ version, manifest }) => {
      const result = checkCompatibility(
        hostRpcRegistry,
        shared(currentManifest, manifest),
        shared(manifest, currentManifest),
        "host",
      );

      expect(
        result.ok,
        result.ok
          ? undefined
          : `current registry cannot bridge to ${version}: ${JSON.stringify(result.details, null, 2)}`,
      ).toBe(true);
    },
  );

  it.each(supportMatrix)(
    "no-regression: no method's canonical version has regressed below $version",
    ({ version, manifest }) => {
      const result = checkCompatibility(
        hostRpcRegistry,
        shared(manifest, currentManifest),
        shared(currentManifest, manifest),
        "client",
      );

      expect(
        result.ok,
        result.ok
          ? undefined
          : `a method regressed below its ${version} baseline: ${JSON.stringify(result.details, null, 2)}`,
      ).toBe(true);
    },
  );
});
