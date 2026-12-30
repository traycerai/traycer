import { access, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { app } from "electron";
import { z } from "zod";
import { readCredentialsFile } from "@traycer/protocol/config/credentials";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import { cliCredentialsPath } from "@traycer/protocol/config/paths";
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
 * What that ledger still owed is not dropped with it, but it is owed only to
 * the accounts that browsed on that jar - the ones this desktop can show were
 * signed in before the update - and only while one of them is signed in. A
 * home that ledger named is owed the forgets it never acked; any other home
 * is owed all of it, as its next attach would have been sent before. Each
 * rides that home's own digest until the home acks, and the ack is kept
 * against that home so nothing is sent to it again. An account first seen
 * after the update is owed nothing.
 */

const LEGACY_JAR_RETIRED_MARKER_FILE_NAME = "browser-legacy-jar-retired";
const LEGACY_FORGET_LEDGER_FILE_NAME = "browser-forget-ledger.json";
const LEGACY_FORGETS_FILE_NAME = "browser-legacy-forgets.json";
const ACCOUNT_CACHE_IDENTITY_FILE = /^([0-9a-f]{16})\.json$/;
const ACCOUNT_CACHE_IDENTITY_COPY = /^[0-9a-f]{16}\.json(?:\.tmp)?$/;

const legacyForgetsSchema = z.strictObject({
  /** `credentialAccountHash` of each account that browsed on the shared jar. */
  accounts: z.array(z.string()),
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

const NO_LEGACY_FORGETS: LegacyForgets = {
  accounts: [],
  homes: [],
  unnamed: null,
};

let store: StrictJsonFileStore<LegacyForgets> | null = null;
let pending: LegacyForgets = NO_LEGACY_FORGETS;
/** The signed-in account's `credentialAccountHash`, or null for none. */
let account: string | null = null;

interface LegacyBrowserJarPaths {
  readonly markerPath: string;
  readonly legacyLedgerPath: string;
  readonly legacyForgetsPath: string;
  /** Where to find who was signed in, or had been, before the update. */
  readonly credentialsPath: string;
  readonly accountCacheIdentityDirectory: string;
}

function legacyBrowserJarPaths(environment: string): LegacyBrowserJarPaths {
  const userData = app.getPath("userData");
  return {
    markerPath: join(userData, LEGACY_JAR_RETIRED_MARKER_FILE_NAME),
    legacyLedgerPath: join(userData, LEGACY_FORGET_LEDGER_FILE_NAME),
    legacyForgetsPath: join(userData, LEGACY_FORGETS_FILE_NAME),
    credentialsPath: cliCredentialsPath(environment),
    accountCacheIdentityDirectory: join(userData, "account-caches", "identity"),
  };
}

/** {@link keepLegacyBrowserForgetsIn} for this computer's own files. */
export function keepLegacyBrowserForgets(environment: string): Promise<void> {
  return keepLegacyBrowserForgetsIn(legacyBrowserJarPaths(environment));
}

/** {@link retireLegacyBrowserJarOnce} for this computer's own files. */
export function retireLegacyBrowserJar(environment: string): Promise<boolean> {
  return retireLegacyBrowserJarOnce({
    ...legacyBrowserJarPaths(environment),
    clearLegacyJar: clearLegacyBrowserViewJar,
  });
}

/**
 * Every start, before any home can attach: what the shared ledger owes, and
 * to which accounts, taken the first time and read back after that. Taken
 * only while that ledger is still there, and never again once kept, so a
 * home that acked its share is not handed it back.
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
    try {
      pending = await store.loadStrict();
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      pending = NO_LEGACY_FORGETS;
    }
  } else {
    pending = {
      accounts: await accountsBeforeTheUpdate(paths),
      ...(await legacyForgetsOwedIn(paths.legacyLedgerPath)),
    };
    await store.saveStrict(pending);
  }
  try {
    const names = await readdir(paths.accountCacheIdentityDirectory);
    await Promise.allSettled(
      names
        .filter((name) => ACCOUNT_CACHE_IDENTITY_COPY.test(name))
        .map((name) =>
          rm(join(paths.accountCacheIdentityDirectory, name), { force: true }),
        ),
    );
  } catch {
    // A later launch can remove any files the filesystem could not delete.
  }
}

/**
 * Empties the shared jar and deletes the shared ledger, once. True when this
 * call did. Refused until what is owed is kept, so the marker, written next,
 * never stands for a retirement that dropped it; a clear that fails leaves no
 * marker, and the next start tries again. With the marker down, a kept file
 * that owes nothing goes too.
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
  // Every row owed something is owed a part of `unnamed`, so a null
  // `unnamed` means no home is owed anything.
  if (pending.accounts.length === 0 || pending.unnamed === null) {
    pending = NO_LEGACY_FORGETS;
    await rm(retirement.legacyForgetsPath, { force: true });
  }
  return true;
}

/** The account whose homes are asked about, as it becomes current. */
export function selectLegacyForgetsAccount(userId: string | null): void {
  account = userId === null ? null : credentialAccountHash(userId);
}

/**
 * What the shared ledger still owes `hostId`, or null for nothing: always
 * null while the signed-in account is not one that browsed on that jar.
 */
export function legacyForgetsForHost(
  hostId: string,
): BrowserForgetLedger | null {
  if (account === null || !pending.accounts.includes(account)) return null;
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
    ...pending,
    homes: [
      ...pending.homes.filter((home) => home.hostId !== hostId),
      { hostId, digest: null },
    ],
  };
  await store?.saveStrict(pending);
}

/**
 * Settles once every save started so far has reached the file, and never
 * rejects. The quit waits on it: an ack whose save is still running when the
 * process exits is lost, and the next launch sends that home the forgets
 * again, clearing any site the user has signed back into since.
 */
export function flushLegacyBrowserForgets(): Promise<void> {
  return store?.flush() ?? Promise.resolve();
}

/**
 * The accounts this desktop can show were signed in before the update: the
 * one in the credentials file, and each with a saved account-cache identity.
 * As `credentialAccountHash`es; no account id is kept.
 */
async function accountsBeforeTheUpdate(
  paths: LegacyBrowserJarPaths,
): Promise<string[]> {
  const accounts = new Set<string>();
  const signedIn = await readCredentialsFile(paths.credentialsPath);
  if (signedIn !== null) accounts.add(credentialAccountHash(signedIn.user.id));
  const saved = await readdir(paths.accountCacheIdentityDirectory).catch(
    (error: unknown) => {
      if (isMissingFile(error)) return [];
      throw error;
    },
  );
  for (const name of saved) {
    const match = ACCOUNT_CACHE_IDENTITY_FILE.exec(name);
    if (match?.[1] !== undefined) accounts.add(match[1]);
  }
  return [...accounts];
}

/**
 * A missing ledger owes nothing, and so does one that does not parse: the
 * ledger's own reading of a corrupt file. Any other read failure throws, so
 * it is never taken for "nothing owed", and the next start takes it again.
 */
async function legacyForgetsOwedIn(
  legacyLedgerPath: string,
): Promise<Omit<LegacyForgets, "accounts">> {
  const nothing = { homes: [], unnamed: null };
  let text: string;
  try {
    text = await readFile(legacyLedgerPath, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return nothing;
    throw error;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return nothing;
  }
  const owed = legacyForgetsOwed(raw);
  if (owed === null) return nothing;
  return { homes: [...owed.homes], unnamed: owed.unnamed };
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
