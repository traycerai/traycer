import { environmentDirectoryRows } from "@traycer-clients/shared/environment/environment-list";
import { mapWithConcurrency } from "@/lib/map-with-concurrency";
import { PERSONAL_CONFIGURATION_ID } from "@/lib/settings-environment-pages";
import { SINCE_SEEN } from "@/lib/skill-store/skill-activity";
import {
  skillActivitySchema,
  skillListSchema,
  type SkillActivity,
  type SkillList,
} from "@/lib/skill-store/skill-store-answers";
import {
  readSkillStore,
  SkillStoreNotAdmittedError,
  writeSkillsSeen,
  type SkillStoreCaller,
} from "@/lib/skill-store/skill-store-call";
import { whileForeground } from "../../../live/directory/foreground";
import { createPlane, type Readable } from "../../../live/directory/plane";
import { authService, type SignedIn } from "../../auth/session";
import {
  seenMoves,
  skillNotices,
  skillsWaiting,
  type SkillNotice,
  type SkillPlace,
} from "./derive";

const ROUND_MS = 3 * 60_000;
const PLACES_AT_ONCE = 4;

interface Shown {
  readonly notices: readonly SkillNotice[];
  readonly waiting: ReadonlyMap<string, number>;
}
const NOTHING: Shown = { notices: [], waiting: new Map() };

export interface SkillNews extends Readable<readonly SkillNotice[]> {
  /** How many skills wait for this person, by environment id. Zeros are left out. */
  readonly waiting: Readable<ReadonlyMap<string, number>>;
  refresh(): Promise<void>;
  /** Reads this notice, and every older one of its place. */
  read(notice: SkillNotice): Promise<void>;
  readAll(): Promise<void>;
}

const never = () => () => undefined;

export const noSkillNews: SkillNews = {
  get: () => NOTHING.notices,
  subscribe: never,
  waiting: { get: () => NOTHING.waiting, subscribe: never },
  refresh: async () => undefined,
  read: async () => undefined,
  readAll: async () => undefined,
};

const held = new WeakMap<SignedIn, SkillNews>();

/** One sign-in's skill news, read while something shows it. */
export function skillNewsOf(signedIn: SignedIn): SkillNews {
  const existing = held.get(signedIn);
  if (existing) return existing;
  const built = build(signedIn);
  held.set(signedIn, built);
  return built;
}

function build({ userId, signal }: SignedIn): SkillNews {
  let places: readonly SkillPlace[] = [];
  let askedAt = 0;
  let round: Promise<void> | null = null;

  const shown = createPlane(NOTHING, () => {
    const readWhenDue = () => {
      if (Date.now() - askedAt >= ROUND_MS)
        void refresh().catch(() => undefined);
    };
    readWhenDue();
    return whileForeground(readWhenDue, ROUND_MS);
  });

  const callerIn = (environmentId: string): SkillStoreCaller => ({
    auth: authService,
    environmentId,
    userId,
  });

  /** Null once the person may no longer read the place, `last` when it could not be asked. */
  const orLast = <T>(answer: Promise<T>, last: T | null): Promise<T | null> =>
    answer.catch((error) =>
      error instanceof SkillStoreNotAdmittedError ? null : last,
    );

  const activityIn = (environmentId: string): SkillActivity | null =>
    places.find((place) => place.environmentId === environmentId)?.activity ??
    null;

  /** An answer sent before the seen moment moved must not bring back what that read. */
  function show(next: readonly SkillPlace[]) {
    if (signal.aborted) return;
    places = next.map((place) => {
      const held = activityIn(place.environmentId);
      return place.activity !== null &&
        (held?.seenUpTo ?? 0) > (place.activity.seenUpTo ?? 0)
        ? { ...place, activity: held }
        : place;
    });
    shown.set({
      notices: skillNotices(places),
      waiting: skillsWaiting(places),
    });
  }

  const readActivity = (environmentId: string): Promise<SkillActivity | null> =>
    orLast(
      readSkillStore(
        callerIn(environmentId),
        "activity",
        { since: SINCE_SEEN },
        skillActivitySchema,
      ),
      activityIn(environmentId),
    );
  const readList = (environmentId: string): Promise<SkillList | null> =>
    orLast(
      readSkillStore(callerIn(environmentId), "list", {}, skillListSchema),
      places.find((place) => place.environmentId === environmentId)?.list ??
        null,
    );

  async function readEveryPlace() {
    askedAt = Date.now();
    const environments = environmentDirectoryRows(
      await authService.listEnvironments(),
    );
    show(
      await mapWithConcurrency(
        environments,
        PLACES_AT_ONCE,
        async ({ environmentId, ownerKind, label }) => {
          const [list, activity] = await Promise.all([
            readList(environmentId),
            readActivity(environmentId),
          ]);
          return {
            configurationId:
              ownerKind === "user" ? PERSONAL_CONFIGURATION_ID : environmentId,
            environmentId,
            environmentName: label,
            list,
            activity,
          };
        },
      ),
    );
  }

  function refresh(): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    round ??= readEveryPlace().finally(() => {
      round = null;
    });
    return round;
  }

  async function move(environmentId: string, upTo: number) {
    await writeSkillsSeen(callerIn(environmentId), upTo);
    const activity = await readActivity(environmentId);
    show(
      places.map((item) =>
        item.environmentId === environmentId ? { ...item, activity } : item,
      ),
    );
  }

  return {
    get: () => shown.get().notices,
    subscribe: shown.subscribe,
    waiting: { get: () => shown.get().waiting, subscribe: shown.subscribe },
    refresh,
    read: ({ environmentId, createdAt }) => move(environmentId, createdAt),
    readAll: async () => {
      await Promise.all(
        [...seenMoves(shown.get().notices)].map(([environmentId, upTo]) =>
          move(environmentId, upTo),
        ),
      );
    },
  };
}
