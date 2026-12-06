import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  parseMinisignPublicKey as parseSharedMinisignPublicKey,
  type ParsedMinisignPublicKey,
  type ParsedMldsaPublicKey,
  type ReleaseTrustRoots,
} from "@traycer-clients/shared/release-verify/keys";
import { config } from "../config";
import { cliSharedHomeDir } from "../store/paths";
import { parseMldsaPublicKey } from "./mldsa";
import { toCliError } from "./release-verify-error";

export type { ParsedMinisignPublicKey };

// Trusted minisign public keys the CLI accepts when verifying host
// archive signatures. Keys come from two sources:
//
//   1. The source-controlled `config.hostTrustedPubkeys` - the root of
//      trust baked into this CLI build. Empty for dev/source builds; the
//      deploy script (the CLI's scripts/set-deploy-target.cjs) bakes the
//      staging / production key(s) here before packaging. Because it lives
//      in source
//      (not env), a hostile runtime environment cannot replace the trust
//      root, and the SEA cannot be downgraded to "no embedded keys".
//   2. Disk overlay at ~/.traycer/cli/host-trusted-pubkeys - an operator
//      escape hatch to pin extra keys without rebuilding. ADDS to the trust
//      set; cannot remove the baked keys.
//
// If neither yields a key, `createRegistryClient` (see ./client.ts) raises
// `HOST_VERIFY_FAILED` at construction time, so an accidentally-shipped
// build without a trust root fails loud and early instead of trusting
// whatever signature arrives over the wire.
//
// Each entry is a minisign public key as `parseMinisignPublicKey` reads it.

export interface TrustedKeySet extends ReleaseTrustRoots {
  readonly sources: readonly string[];
}

/** The operator overlay file of extra trusted keys, under the data root. */
export function trustedKeysOverlayPath(): string {
  return join(cliSharedHomeDir(), "host-trusted-pubkeys");
}

/**
 * Whether this build requires an ML-DSA countersignature: it does as soon as
 * it bakes any ML-DSA key entry, and every baked entry must then parse.
 */
export function mldsaCountersignatureRequired(): boolean {
  return config.hostTrustedMldsaPubkeys.length > 0;
}

export async function loadTrustedKeys(): Promise<TrustedKeySet> {
  const raws: { value: string; source: string }[] = [];
  // Baked keys (config.hostTrustedPubkeys) are the trust root and the
  // first source to register so they appear before the disk overlay in the
  // resulting key list.
  for (const baked of config.hostTrustedPubkeys) {
    const trimmed = baked.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    raws.push({ value: trimmed, source: "embedded" });
  }
  // Disk overlay: operator escape hatch for pinning extra keys without
  // rebuilding. ADDS to the trust set; cannot replace baked.
  const overlayPath = trustedKeysOverlayPath();
  try {
    const contents = await readFile(overlayPath, "utf8");
    for (const line of contents.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
      raws.push({ value: trimmed, source: `file:${overlayPath}` });
    }
  } catch {
    // Overlay is optional.
  }
  const keys: ParsedMinisignPublicKey[] = [];
  const sources: string[] = [];
  // Baked keys must parse - failure is a build-pipeline bug worth
  // aborting (the build was published with a corrupt trust root and would
  // refuse every verify anyway). The disk overlay is operator-supplied; a
  // single malformed line must not brick the load and therefore drop the
  // baked production trust root. Skip-and-warn on overlay parse failures
  // keeps the install path resilient to operator typos without
  // compromising the baked trust root that ships with every CLI binary.
  for (const { value, source } of raws) {
    if (source === "embedded") {
      const parsed = parseMinisignPublicKey(value, source);
      keys.push(parsed);
      if (!sources.includes(source)) sources.push(source);
      continue;
    }
    try {
      const parsed = parseMinisignPublicKey(value, source);
      keys.push(parsed);
      if (!sources.includes(source)) sources.push(source);
    } catch (err) {
      // Best-effort warn: stderr is the right stream because the
      // runner already routes its NDJSON to stdout. Don't surface a
      // CliError - overlay parse failures are operator-actionable but
      // should not abort the install path that the baked keys can
      // service on their own.
      const message = err instanceof Error ? err.message : String(err);
      console.warn(
        `host trusted pubkey overlay (${source}) skipped: ${message}`,
      );
    }
  }
  return { keys, sources, mldsaKeys: await loadMldsaKeys() };
}

// Same rule as the minisign keys: baked keys are the root and must parse,
// the overlay may only add, and a bad overlay line is skipped. The overlay is
// not read at all by a build that bakes no key, so it cannot switch the
// countersignature requirement on.
async function loadMldsaKeys(): Promise<
  readonly ParsedMldsaPublicKey[] | null
> {
  if (!mldsaCountersignatureRequired()) return null;
  const keys = config.hostTrustedMldsaPubkeys.map((value) =>
    parseMldsaPublicKey(value, "embedded"),
  );
  const overlayPath = join(cliSharedHomeDir(), "host-trusted-mldsa-pubkeys");
  let contents: string;
  try {
    contents = await readFile(overlayPath, "utf8");
  } catch {
    return keys;
  }
  const source = `file:${overlayPath}`;
  for (const line of contents.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    try {
      keys.push(parseMldsaPublicKey(trimmed, source));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(
        `host trusted ML-DSA key overlay (${source}) skipped: ${message}`,
      );
    }
  }
  return keys;
}

export function parseMinisignPublicKey(
  raw: string,
  sourceLabel: string,
): ParsedMinisignPublicKey {
  try {
    return parseSharedMinisignPublicKey(raw, sourceLabel);
  } catch (error) {
    throw toCliError(error);
  }
}
