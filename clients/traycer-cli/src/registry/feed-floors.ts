import { readFile } from "node:fs/promises";
import { config, releaseFeedTarget, type ReleaseFeed } from "../config";
import { parseMldsaPublicKey } from "./mldsa";
import { readSignedFeed } from "./signed-feed";
import { parseMinisignPublicKey, type TrustedKeySet } from "./trusted-keys";

// The floors a release build stamps (`scripts/set-deploy-target.cjs`), read
// from both of this source's release feeds. A feed is accepted only under the
// minisign keys this source commits and an ML-DSA-65 countersignature under
// the target's list in `keysFile` (`{"production": [...]}`, the file the
// stamper bakes from), so the floors come from the same trust root the
// stamped build carries. An empty list is refused rather than read with
// minisign alone.

export interface FeedFloors {
  readonly hostFeedFloor: string;
  readonly cliFeedFloor: string;
}

export async function readFeedFloors(keysFile: string): Promise<FeedFloors> {
  const trusted = await trustedKeySetFrom(keysFile);
  return {
    hostFeedFloor: await policyRevision("host", trusted),
    cliFeedFloor: await policyRevision("cli", trusted),
  };
}

async function trustedKeySetFrom(keysFile: string): Promise<TrustedKeySet> {
  const target = releaseFeedTarget();
  const document: unknown = JSON.parse(await readFile(keysFile, "utf8"));
  const list =
    document !== null &&
    typeof document === "object" &&
    !Array.isArray(document)
      ? (document as Record<string, unknown>)[target]
      : undefined;
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error(
      `${keysFile} lists no ${target} ML-DSA public key, so the feeds cannot be read under it`,
    );
  }
  return {
    keys: config.hostTrustedPubkeys.map((raw) =>
      parseMinisignPublicKey(raw, "embedded"),
    ),
    sources: ["embedded"],
    mldsaKeys: list.map((raw: unknown) => {
      if (typeof raw !== "string") {
        throw new Error(
          `${keysFile} lists a ${target} key that is not a string`,
        );
      }
      return parseMldsaPublicKey(raw, keysFile);
    }),
  };
}

async function policyRevision(
  feed: ReleaseFeed,
  trusted: TrustedKeySet,
): Promise<string> {
  const payload = await readSignedFeed({
    feed,
    trustedKeySet: trusted,
    urls: null,
    fetchDocument: null,
    signal: null,
    onHeartbeat: null,
  });
  return String(payload.policyRevision);
}
