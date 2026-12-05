import { readFile } from "node:fs/promises";
import { config, releaseFeedTarget, type ReleaseFeed } from "../config";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import { FEED_ENVELOPE_MAX_BYTES, type FetchOptions } from "./fetch-resource";
import { parseMldsaPublicKey } from "./mldsa";
import { readSignedFeed } from "./signed-feed";
import { parseMinisignPublicKey, type TrustedKeySet } from "./trusted-keys";

// The floors a release build stamps (`scripts/set-deploy-target.cjs`), read
// from both of this source's release feeds at their authority: the public GCS
// object the release publishes and every delivery origin replicates, fetched
// uncached and required to name its generation, as the internal release build
// reads it. A delivery replica can lag the authority with an older revision
// that still verifies, which would stamp a lower floor.
//
// A feed is accepted only under the minisign keys this source commits and an
// ML-DSA-65 countersignature under the target's list in `keysFile`
// (`{"production": [...]}`, the file the stamper bakes from), so the floors
// come from the same trust root the stamped build carries. An empty list is
// refused rather than read with minisign alone.

const AUTHORITY_ORIGIN = "https://storage.googleapis.com";
const BUCKET_NAME = /^[a-z0-9][a-z0-9._-]+$/;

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
    urls: [`${AUTHORITY_ORIGIN}/${bucket}/${feed}/versions.signed.json`],
    fetchDocument: readAuthorityObject,
    signal: null,
    onHeartbeat: null,
  });
  return String(payload.policyRevision);
}

async function readAuthorityObject(
  url: string,
  opts: FetchOptions,
): Promise<string> {
  const response = await fetch(url, {
    cache: "no-store",
    signal: opts.signal ?? undefined,
  });
  if (!response.ok) {
    throw authorityReadError(url, `HTTP ${response.status}`);
  }
  if (response.headers.get("x-goog-generation") === null) {
    throw authorityReadError(url, "the response names no object generation");
  }
  const body = Buffer.from(await response.arrayBuffer());
  if (body.byteLength > FEED_ENVELOPE_MAX_BYTES) {
    throw authorityReadError(
      url,
      `${body.byteLength} bytes exceeds the ${FEED_ENVELOPE_MAX_BYTES}-byte feed bound`,
    );
  }
  return body.toString("utf8");
}

function authorityReadError(url: string, detail: string): Error {
  return cliError({
    code: CLI_ERROR_CODES.REGISTRY_UNAVAILABLE,
    message: `feed authority read failed at ${url}: ${detail}`,
    details: { url, detail },
    exitCode: 1,
  });
}
