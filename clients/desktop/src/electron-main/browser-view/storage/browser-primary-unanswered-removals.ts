import { app } from "electron";
import { join } from "node:path";
import { z } from "zod";
import {
  browserPrimaryProfileRemovedCookieKeySchema,
  type BrowserPrimaryProfileDelta,
} from "@traycer/protocol/host/browser/contracts";
import {
  createJsonFileStore,
  type StrictJsonFileStore,
} from "../../app/json-file-store";

/**
 * The removals from this desktop's own jar it named to a home on
 * `browser.sessions@2.7`, each kept until that home answers
 * `primaryProfileRemovalApplied` for it, across restarts: until then every
 * connection to that home holds the site and sends the removal again. Keys
 * and value digests only; no cookie value is kept.
 *
 * Losing or corrupting this file fails open: a removal it held is not sent
 * again, and no longer holds back a sign-in its home sends for that site.
 */
const UNANSWERED_REMOVALS_FILE_NAME =
  "browser-primary-unanswered-removals.json";
/** Unanswered removals kept per home. Past it the oldest goes first. */
const MAX_UNANSWERED_PRIMARY_REMOVALS = 1_024;
const unansweredRemovalSchema = z.strictObject({
  userId: z.string().min(1),
  hostId: z.string().min(1),
  removalId: z.string().min(1),
  domain: z.string().min(1),
  removedKeys: z.array(browserPrimaryProfileRemovedCookieKeySchema),
  issuedAt: z.number(),
});
type UnansweredRemoval = z.infer<typeof unansweredRemovalSchema>;
const unansweredRemovalsSchema = z.strictObject({
  removals: z.array(unansweredRemovalSchema),
});
type UnansweredRemovals = z.infer<typeof unansweredRemovalsSchema>;
const EMPTY_UNANSWERED_REMOVALS: UnansweredRemovals = { removals: [] };

/** A removal from this desktop's own jar, named to a home. */
export interface BrowserPrimaryNamedRemoval {
  readonly removalId: string;
  /** With no cookies, as it is sent again. */
  readonly delta: BrowserPrimaryProfileDelta;
}

/** A removal named to `(userId, hostId)` that the home has not answered. */
export interface BrowserPrimaryUnansweredRemoval {
  readonly userId: string;
  readonly hostId: string;
  readonly removal: BrowserPrimaryNamedRemoval;
}

let store: StrictJsonFileStore<UnansweredRemovals> | null = null;
/** Oldest first, as {@link UNANSWERED_REMOVALS_FILE_NAME} holds them. */
let unanswered: readonly UnansweredRemoval[] = [];

export function browserPrimaryUnansweredRemovalsFilePath(): string {
  return join(app.getPath("userData"), UNANSWERED_REMOVALS_FILE_NAME);
}

/** `on-ready`, before any host stream can attach. */
export async function initBrowserPrimaryUnansweredRemovals(
  filePath: string,
): Promise<void> {
  store = createJsonFileStore<UnansweredRemovals>(
    filePath,
    EMPTY_UNANSWERED_REMOVALS,
    (value) =>
      unansweredRemovalsSchema.safeParse(value).data ??
      EMPTY_UNANSWERED_REMOVALS,
  );
  unanswered = (await store.load()).removals;
}

async function saveUnansweredRemovals(): Promise<void> {
  if (store === null) {
    throw new Error("primary unanswered removals are not initialised");
  }
  await store.saveStrict({ removals: [...unanswered] });
}

function isOfHome(
  removal: UnansweredRemoval,
  userId: string,
  hostId: string,
): boolean {
  return removal.userId === userId && removal.hostId === hostId;
}

/**
 * A removal just named to its home. It is held at once, so the next read of
 * {@link unansweredPrimaryRemovals} names it, and is on disk once this
 * resolves. One already held is left as it is.
 */
export function recordUnansweredPrimaryRemoval(
  sent: BrowserPrimaryUnansweredRemoval,
): Promise<void> {
  const { userId, hostId, removal } = sent;
  const ofHome = unanswered.filter((held) => isOfHome(held, userId, hostId));
  if (ofHome.some((held) => held.removalId === removal.removalId)) {
    return Promise.resolve();
  }
  const overflow = ofHome.length + 1 - MAX_UNANSWERED_PRIMARY_REMOVALS;
  const dropped = new Set(overflow > 0 ? ofHome.slice(0, overflow) : []);
  unanswered = [
    ...unanswered.filter((held) => !dropped.has(held)),
    {
      userId,
      hostId,
      removalId: removal.removalId,
      domain: removal.delta.domain,
      removedKeys: [...removal.delta.removedKeys],
      issuedAt: removal.delta.issuedAt,
    },
  ];
  return saveUnansweredRemovals();
}

/** The removals `(userId, hostId)` has not answered, oldest first. */
export function unansweredPrimaryRemovals(
  userId: string,
  hostId: string,
): readonly BrowserPrimaryNamedRemoval[] {
  return unanswered
    .filter((removal) => isOfHome(removal, userId, hostId))
    .map((removal) => ({
      removalId: removal.removalId,
      delta: {
        domain: removal.domain,
        cookies: [],
        removedKeys: removal.removedKeys,
        issuedAt: removal.issuedAt,
      },
    }));
}

/** The home answered `removalId`: no connection holds or sends it again. */
export function retireUnansweredPrimaryRemoval(
  userId: string,
  hostId: string,
  removalId: string,
): Promise<void> {
  const next = unanswered.filter(
    (removal) =>
      !isOfHome(removal, userId, hostId) || removal.removalId !== removalId,
  );
  if (next.length === unanswered.length) return Promise.resolve();
  unanswered = next;
  return saveUnansweredRemovals();
}

/** Clear local app state: every home's go. */
export function clearUnansweredPrimaryRemovals(): Promise<void> {
  unanswered = [];
  return saveUnansweredRemovals();
}
