import { readFile } from "node:fs/promises";
import { config, releaseFeedTarget, type ReleaseFeed } from "../config";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import { parseCliFeed } from "./cli-versions";
import { fetchText } from "./fetch-resource";
import { parseHostVersionsManifestWithWarnings } from "./manifest-schema";
import { parseMldsaPublicKey } from "./mldsa";
import { readSignedFeed } from "./signed-feed";
import { parseMinisignPublicKey, type TrustedKeySet } from "./trusted-keys";

// The floors a release build stamps (`scripts/set-deploy-target.cjs`), read
// from both of this source's release feeds at their authority: the GCS object
// the release publishes and every delivery origin replicates. A delivery
// replica, or a public read of the object itself, can serve an older copy
// that still verifies, which would stamp a lower floor. So the object's live
// generation comes from a metadata read, which Cloud Storage keeps strongly
// consistent, and the bytes are read pinned to exactly that generation (whose
// content never changes) through the same bounded transport as every feed
// read.
//
// A feed is accepted only under the minisign keys this source commits and an
// ML-DSA-65 countersignature under the target's list in `keysFile`
// (`{"production": [...]}`, the file the stamper bakes from), so the floors
// come from the same trust root the stamped build carries. An empty list is
// refused rather than read with minisign alone.

const AUTHORITY_ORIGIN = "https://storage.googleapis.com";
const BUCKET_NAME = /^[a-z0-9][a-z0-9._-]+$/;
const GENERATION = /^[1-9][0-9]*$/;

// A floor comes only from a payload the runtime itself accepts: a signed but
// malformed feed's revision would stamp a floor above the last feed the build
// can read.
const PAYLOAD_VALIDATORS: Record<
  ReleaseFeed,
  (payload: Record<string, unknown>, source: string) => void
> = {
  host: (payload, source) => {
    parseHostVersionsManifestWithWarnings(payload, source);
  },
  cli: (payload, source) => {
    parseCliFeed(payload, source);
  },
};

export interface FeedFloors {
  readonly hostFeedFloor: string;
  readonly cliFeedFloor: string;
}

export async function readFeedFloors(
  keysFile: string,
  authorityBucket: string,
): Promise<FeedFloors> {
  if (!BUCKET_NAME.test(authorityBucket)) {
    throw new Error(
      `the feed authority bucket '${authorityBucket}' is not a bucket name`,
    );
  }
  const trusted = await trustedKeySetFrom(keysFile);
  return {
    hostFeedFloor: await policyRevision("host", authorityBucket, trusted),
    cliFeedFloor: await policyRevision("cli", authorityBucket, trusted),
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
  bucket: string,
  trusted: TrustedKeySet,
): Promise<string> {
  const payload = await readSignedFeed({
    feed,
    trustedKeySet: trusted,
    validatePayload: PAYLOAD_VALIDATORS[feed],
    urls: [await liveAuthorityUrl(bucket, `${feed}/versions.signed.json`)],
    fetchDocument: null,
    signal: null,
    onHeartbeat: null,
  });
  return String(payload.policyRevision);
}

async function liveAuthorityUrl(bucket: string, key: string): Promise<string> {
  const metadataUrl = `${AUTHORITY_ORIGIN}/storage/v1/b/${bucket}/o/${encodeURIComponent(key)}?fields=generation`;
  const generation = generationOf(
    await fetchText(metadataUrl, { signal: null, onHeartbeat: null }),
  );
  if (generation === null) {
    throw cliError({
      code: CLI_ERROR_CODES.REGISTRY_UNAVAILABLE,
      message: `feed authority read failed at ${metadataUrl}: the response names no object generation`,
      details: { url: metadataUrl },
      exitCode: 1,
    });
  }
  return `${AUTHORITY_ORIGIN}/${bucket}/${key}?generation=${generation}`;
}

function generationOf(metadata: string): string | null {
  let document: unknown;
  try {
    document = JSON.parse(metadata);
  } catch {
    return null;
  }
  if (
    document === null ||
    typeof document !== "object" ||
    !("generation" in document)
  ) {
    return null;
  }
  const { generation } = document;
  return typeof generation === "string" && GENERATION.test(generation)
    ? generation
    : null;
}
