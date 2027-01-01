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

// config.hostTrustedPubkeys embeds the minisign trust root so runtime
// environment variables cannot replace it. The optional operator overlay
// under the shared CLI home can only add keys. With
// requireTrustedKeys, createRegistryClient refuses an empty trust set
// at construction with HOST_VERIFY_FAILED.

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
  // Keep embedded keys first in the returned list.
  for (const baked of config.hostTrustedPubkeys) {
    const trimmed = baked.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    raws.push({ value: trimmed, source: "embedded" });
  }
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
  // Invalid embedded keys indicate a broken build and must abort the load.
  // Skip malformed overlay entries so operator typos leave embedded keys
  // usable. Warn on stderr to keep stdout reserved for NDJSON.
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
