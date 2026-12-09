import { access, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { app } from "electron";
import { z } from "zod";
import {
  browserForgetLedgerSchema,
  type BrowserForgetLedger,
} from "@traycer/protocol/host/browser/contracts";
import {
  createJsonFileStore,
  type StrictJsonFileStore,
} from "../../app/json-file-store";
import { clearLegacyBrowserViewJar } from "../browser-session";
import { legacyForgetsOwed } from "./browser-forget-ledger";

/**
 * Before each account had its own durable jar, every account on this computer
 * browsed on one jar, with one forget ledger. The first start with
 * per-account jars empties that jar and deletes that ledger, once, so no
 * account inherits another's sign-ins.
 *
 * What that ledger still owed a home is not dropped with it. A home it named
 * is owed the forgets it never acked; any other home is owed all of it, as
 * that home's next attach would have been sent before. Each is sent at
 * attach, whichever account is signed in, until that home acks, and the ack
 * is kept against that home so nothing is sent to it again. No site goes
 * anywhere the shared ledger would not have sent it.
 */

const LEGACY_JAR_RETIRED_MARKER_FILE_NAME = "browser-legacy-jar-retired";
const LEGACY_FORGET_LEDGER_FILE_NAME = "browser-forget-ledger.json";
const LEGACY_FORGETS_FILE_NAME = "browser-legacy-forgets.json";

const legacyForgetsSchema = z.strictObject({
  /** Every home named or acked, with what it is still owed: null for nothing. */
  homes: z.array(
    z.strictObject({
      hostId: z.string(),
      digest: browserForgetLedgerSchema.nullable(),
    }),
  ),
  /** What a home not in `homes` is owed: the whole shared ledger. */
  unnamed: browserForgetLedgerSchema.nullable(),
});
type LegacyForgets = z.infer<typeof legacyForgetsSchema>;

const NO_LEGACY_FORGETS: LegacyForgets = { homes: [], unnamed: null };

let store: StrictJsonFileStore<LegacyForgets> | null = null;
let pending: LegacyForgets = NO_LEGACY_FORGETS;

interface LegacyBrowserJarPaths {
  readonly markerPath: string;
  readonly legacyLedgerPath: string;
  readonly legacyForgetsPath: string;
}

function legacyBrowserJarPaths(): LegacyBrowserJarPaths {
  const userData = app.getPath("userData");
  return {
    markerPath: join(userData, LEGACY_JAR_RETIRED_MARKER_FILE_NAME),
    legacyLedgerPath: join(userData, LEGACY_FORGET_LEDGER_FILE_NAME),
    legacyForgetsPath: join(userData, LEGACY_FORGETS_FILE_NAME),
  };
}

/** {@link keepLegacyBrowserForgetsIn} for this computer's own files. */
export function keepLegacyBrowserForgets(): Promise<void> {
  return keepLegacyBrowserForgetsIn(legacyBrowserJarPaths());
}

/** {@link retireLegacyBrowserJarOnce} for this computer's own files. */
export function retireLegacyBrowserJar(): Promise<boolean> {
  return retireLegacyBrowserJarOnce({
    ...legacyBrowserJarPaths(),
    clearLegacyJar: clearLegacyBrowserViewJar,
  });
}

/**
 * Every start, before any home can attach: what the shared ledger owes each
 * home, taken from it the first time and read back after that. Taken only
 * while that ledger is still there, and never again once kept, so a home that
 * acked its share is not handed it back.
 */
export async function keepLegacyBrowserForgetsIn(
  paths: LegacyBrowserJarPaths,
): Promise<void> {
  store = createJsonFileStore<LegacyForgets>(
    paths.legacyForgetsPath,
    NO_LEGACY_FORGETS,
    (value) => legacyForgetsSchema.safeParse(value).data ?? NO_LEGACY_FORGETS,
  );
  const alreadyKept =
    (await fileExists(paths.markerPath)) ||
    (await fileExists(paths.legacyForgetsPath));
  if (alreadyKept) {
    pending = await store.load();
    return;
  }
  pending = await legacyForgetsOwedIn(paths.legacyLedgerPath);
  await store.saveStrict(pending);
}

/**
 * Empties the shared jar and deletes the shared ledger, once. True when this
 * call did. Refused until what each home is owed is kept, so the marker,
 * written last, never stands for a retirement that dropped one; a clear that
 * fails leaves no marker, and the next start tries again.
 */
export async function retireLegacyBrowserJarOnce(
  retirement: LegacyBrowserJarPaths & {
    readonly clearLegacyJar: () => Promise<void>;
  },
): Promise<boolean> {
  if (await fileExists(retirement.markerPath)) return false;
  if (!(await fileExists(retirement.legacyForgetsPath))) {
    throw new Error("The shared ledger's unacked forgets are not kept yet.");
  }
  await retirement.clearLegacyJar();
  await rm(retirement.legacyLedgerPath, { force: true });
  await writeFile(retirement.markerPath, "");
  return true;
}

/** What the shared ledger still owes `hostId`, or null for nothing. */
export function legacyForgetsForHost(
  hostId: string,
): BrowserForgetLedger | null {
  const home = pending.homes.find((entry) => entry.hostId === hostId);
  return home === undefined ? pending.unnamed : home.digest;
}

/**
 * `hostId` acked what the shared ledger owed it. Kept as a row owed nothing
 * rather than dropped, because a home with no row is owed all of it.
 */
export async function recordLegacyForgetAck(hostId: string): Promise<void> {
  if (legacyForgetsForHost(hostId) === null) return;
  pending = {
    homes: [
      ...pending.homes.filter((home) => home.hostId !== hostId),
      { hostId, digest: null },
    ],
    unnamed: pending.unnamed,
  };
  await store?.saveStrict(pending);
}

/**
 * A missing ledger owes nothing, and so does one that does not parse: the
 * ledger's own reading of a corrupt file. Any other read failure throws, so
 * it is never taken for "nothing owed", and the next start takes it again.
 */
async function legacyForgetsOwedIn(
  legacyLedgerPath: string,
): Promise<LegacyForgets> {
  let text: string;
  try {
    text = await readFile(legacyLedgerPath, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return NO_LEGACY_FORGETS;
    }
    throw error;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return NO_LEGACY_FORGETS;
  }
  const owed = legacyForgetsOwed(raw);
  if (owed === null) return NO_LEGACY_FORGETS;
  return { homes: [...owed.homes], unnamed: owed.unnamed };
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
