import {
  pressEndedError,
  sendOnPress,
  writePressEnded,
  type WritePress,
} from "@/hooks/use-write-press";
import { SupersededAuthEraError } from "@/lib/auth/auth-service";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
import { mapWithConcurrency } from "@/lib/map-with-concurrency";
import { SkillWriteUnknownError } from "@/lib/skill-store/skill-write";

/**
 * How many skills are written side by side. Each write locks its own skill,
 * and they take turns only at raising the environment's revision, so more at
 * once would mostly wait there.
 */
const WRITTEN_AT_ONCE = 6;

/** What came of several writes sent with one press. `stale`: how many came too late, so that nothing was written. */
export interface SentEach<Item> {
  readonly done: readonly Item[];
  readonly stale: number;
  readonly failed: number;
  /** Of one or more that failed, nobody knows whether they did. */
  readonly unknown: boolean;
  /** Where that is so of one, it says it of all. */
  readonly firstError: Error | null;
}

/** Of the ones that are not done and did not come too late. */
export function notSavedWords({
  unknown,
}: {
  readonly unknown: boolean;
}): string {
  return unknown ? "may not be saved" : "couldn't be saved";
}

/**
 * Sends a write for each item, so one that is refused leaves the others made.
 * All carry `press`, which makes them one entry in History. When the press ends
 * (a sign-out, say), no more are sent, and it throws once those on their way
 * are back.
 */
export async function sendEachSkillWrite<Item>(
  write: WritePress,
  items: readonly Item[],
  send: (item: Item, press: string) => Promise<"done" | "stale" | "failed">,
): Promise<SentEach<Item>> {
  const press = crypto.randomUUID();
  const done: Item[] = [];
  let stale = 0;
  let failed = 0;
  const lost: Item[] = [];
  let firstError: Error | null = null;
  const ended: Error[] = [];
  await mapWithConcurrency(items, WRITTEN_AT_ONCE, async (item) => {
    if (ended.length > 0) return;
    try {
      const sent = await sendOnPress(write, "skills.write", null, () =>
        send(item, press),
      );
      if (sent === "done") done.push(item);
      else if (sent === "stale") stale += 1;
      else failed += 1;
    } catch (error) {
      if (
        error instanceof SupersededAuthEraError ||
        error instanceof SettingsSaveSignInEndedError
      ) {
        ended.push(error);
        return;
      }
      if (writePressEnded(write)) {
        ended.push(pressEndedError(write, "skills.write", null, error));
        return;
      }
      failed += 1;
      if (error instanceof SkillWriteUnknownError) lost.push(item);
      if (firstError === null)
        firstError = error instanceof Error ? error : new Error(String(error));
    }
  });
  if (ended.length > 0) throw ended[0];
  return {
    done,
    stale,
    failed,
    unknown: lost.length > 0,
    firstError:
      lost.length > 0
        ? new SkillWriteUnknownError(items.length > 1)
        : firstError,
  };
}
