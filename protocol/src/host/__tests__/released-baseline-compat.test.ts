import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildProtocolSurface } from "@traycer/protocol/framework/surface-build";
import {
  checkBaselineSurfaceCompatibility,
  parseCompatExceptionsFile,
  protocolSurfaceSchema,
} from "@traycer/protocol/framework/surface-compat";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/index";
import {
  RELEASED_FLOOR_METHOD_NAMES,
  RELEASED_FLOOR_MINIMUM_EPOCH,
} from "@traycer/protocol/host/released-floor";

/**
 * Released baseline surface guard for host→client enum/union growth.
 *
 * Compares the live host registries (built in-process via `buildProtocolSurface`,
 * same floor-name resolution as `dump-protocol-surface.ts`) against the newest
 * released baseline surface committed at
 * `__fixtures__/released-baseline-surface.json`. That fixture is the same
 * artifact releases publish as `protocol-surface.json` (regenerate with
 * `protocol/scripts/compat/snapshot-released-baseline.ts`).
 *
 * With direction-aware severity + the static catalog-gated policy in
 * `compat-exceptions.json`, this fails in plain `bun run test` when ids are
 * added on a released line (the Devin/Pi ids-on-v3.0 incident class). A
 * correctly opened new major line stays green with zero policy edits.
 *
 * ROLE: this test is a FAST LOCAL TRIPWIRE only. The authoritative gate is the
 * `protocol-compat` CI workflow, which dumps every released baseline's surface
 * from its immutable git tag (`protocol/scripts/compat/`) - a baseline no PR
 * can edit. Editing the fixture here does NOT change what CI verifies.
 *
 * When this fails, freeze the shipped line and open a new major with downgrade
 * bridges that drop the new values (amp 003d7586 / devin 407d110 template).
 * For genuinely catalog-gated growth on non-catalog methods, encode the path
 * in `protocol/scripts/compat/compat-exceptions.json`.
 */

const fixturePath = join(
  import.meta.dirname,
  "__fixtures__/released-baseline-surface.json",
);
const exceptionsPath = join(
  import.meta.dirname,
  "../../../scripts/compat/compat-exceptions.json",
);

describe("released baseline surface (newest release) is wire-compatible", () => {
  // A `keeps unreleased browser.screencast out of the released fixture` case
  // stood here and asserted `baseline.stream["browser.screencast"]` was
  // undefined. It was a guard against regenerating the fixture off an
  // UNRELEASED tree - true only while screencast was unreleased. `cli-v1.3.0` /
  // `host-v1.3.0` ship it, so the assertion now fails on a fixture that is
  // exactly right, and re-pointing it at the next unreleased method would just
  // reschedule the same failure for that method's release.
  //
  // The property it was reaching for is already enforced where it cannot go
  // stale: `snapshot-released-baseline.ts` renders the fixture from a released
  // TAG, and the `protocol-compat` workflow re-derives every baseline from the
  // immutable tag rather than from anything a PR can edit.

  it("live registries have no blocking findings against the committed baseline", () => {
    const theirs = protocolSurfaceSchema.parse(
      JSON.parse(readFileSync(fixturePath, "utf8")),
    );
    const { exceptions } = parseCompatExceptionsFile(
      JSON.parse(readFileSync(exceptionsPath, "utf8")),
    );
    const mine = buildProtocolSurface({
      unary: hostRpcRegistry,
      unaryFloorMethodNames: RELEASED_FLOOR_METHOD_NAMES,
      stream: hostStreamRpcRegistry,
    });

    // The cli-v1.5.1 fixture predates the epoch field and its tag declares
    // epoch 2. Releases at or above epoch 4 record their epoch in the dump.
    const result = checkBaselineSurfaceCompatibility({
      mine,
      theirs,
      theirsLabel: "released-baseline-surface.json",
      exceptions,
      admission: {
        theirsClientEpoch: theirs.clientCompatibilityEpoch ?? 2,
        releasedFloorMinimumEpoch: RELEASED_FLOOR_MINIMUM_EPOCH,
      },
    });

    if (result.blocking.length > 0) {
      const report = result.blocking
        .map((finding) => {
          const location = [
            finding.family,
            finding.method,
            finding.version === null ? null : `@${finding.version}`,
            finding.payload === null ? null : ` ${finding.payload}`,
            finding.path === null ? null : ` at ${finding.path}`,
          ]
            .filter((part): part is string => part !== null)
            .join("");
          return `  [${finding.severity.toUpperCase()}] ${location}\n      ${finding.detail}`;
        })
        .join("\n");
      expect.fail(
        `${result.blocking.length} blocking finding(s) against the newest released baseline.\n` +
          "Freeze the shipped line and open a new major with downgrade bridges " +
          "(amp 003d7586 / devin 407d110 template).\n" +
          `${report}`,
      );
    }

    expect(result.blocking).toEqual([]);
  });
});
