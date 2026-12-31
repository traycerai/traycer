import { useState } from "react";

export interface RowSwitchPress<Left, Mark> {
  readonly enabled: boolean;
  /**
   * Sends the press on the sign-in it was made on, over what the run's last
   * save left (null before the first). Answers what this one left, or null,
   * having said why, when it was refused or can't be confirmed.
   */
  readonly send: (left: Left | null) => Promise<Left | null>;
  /** Reads the list again, and answers how new it must be to take over. */
  readonly reread: () => Promise<Mark>;
}

/** A row's last save, which the list may not show yet. */
export interface RowSaved<Left> {
  readonly enabled: boolean;
  readonly left: Left;
}

export interface RowSwitches<Left, Mark> {
  /** What a row's switch shows in place of its list; null for the list's own. */
  readonly shown: (rowKey: string) => boolean | null;
  /** The last save of a row's run; null once the list has taken over. */
  readonly saved: (rowKey: string) => RowSaved<Left> | null;
  /** Whether a row's saves, or the read after them, are still out. */
  readonly saving: (rowKey: string) => boolean;
  readonly press: (rowKey: string, press: RowSwitchPress<Left, Mark>) => void;
}

interface Run<Left, Mark> {
  readonly signIn: string;
  /** The newest press that has not been sent. */
  waiting: RowSwitchPress<Left, Mark> | null;
  saved: RowSaved<Left> | null;
}

interface HeldRow<Left, Mark> {
  readonly run: Run<Left, Mark>;
  readonly shown: boolean | null;
  readonly saved: RowSaved<Left> | null;
  /** How new the list must be to take over; null while the run is at work. */
  readonly mark: Mark | null;
}

/** The press kept so far, which leaves the run. */
function takeWaiting<Left, Mark>(
  run: Run<Left, Mark>,
): RowSwitchPress<Left, Mark> | null {
  const press = run.waiting;
  run.waiting = null;
  return press;
}

async function follow<Left, Mark>(
  run: Run<Left, Mark>,
  first: RowSwitchPress<Left, Mark>,
  /** Shows the run's last save, with a mark once the run is at rest. */
  settle: (mark: Mark | null) => void,
): Promise<void> {
  let press: RowSwitchPress<Left, Mark> | null = first;
  while (press !== null) {
    const { enabled, send, reread }: RowSwitchPress<Left, Mark> = press;
    const left: Left | null = await send(run.saved?.left ?? null);
    if (left === null) run.waiting = null;
    else run.saved = { enabled, left };
    press = takeWaiting(run);
    if (press !== null && press.enabled !== run.saved?.enabled) continue;
    settle(null);
    const mark = await reread();
    press = takeWaiting(run);
    if (press === null) settle(mark);
  }
}

/**
 * On and off switches of a list the service holds, each row on its own. A press
 * shows at once and starts the row's run, or joins it:
 *
 * - A run belongs to one row and one sign-in. Another person sees none of it.
 * - It sends one save at a time. Of the presses made during it only the newest
 *   is kept, and goes out next unless it asks for what was just saved. A save
 *   that was refused or can't be confirmed drops the press kept so far, and the
 *   row goes back to what was last saved.
 * - After its last save it reads the list again. A press made during that read
 *   waits for it, and is then sent over what the read showed, whatever it asks
 *   for: another person may have changed the row since.
 * - It ends when the list shows a read begun after that save, and what it knew
 *   ends with it. Should the read fail, it rests until a later one comes.
 */
export function useRowSwitches<Left, Mark>(
  /** The sign-in whose list is drawn. */
  signIn: string,
  /** Whether the list now drawn is as new as `mark` for this row. */
  readSince: (mark: Mark, rowKey: string) => boolean,
): RowSwitches<Left, Mark> {
  /** The runs at work, which a press finds before its render does. */
  const [working] = useState(() => new Map<string, Run<Left, Mark>>());
  const [rows, setRows] = useState<ReadonlyMap<string, HeldRow<Left, Mark>>>(
    () => new Map(),
  );
  const held = new Map(
    [...rows].filter(
      ([rowKey, row]) =>
        row.run.signIn === signIn &&
        (row.mark === null || !readSince(row.mark, rowKey)),
    ),
  );
  if (held.size < rows.size) setRows(held);

  const start = async (
    rowKey: string,
    run: Run<Left, Mark>,
    first: RowSwitchPress<Left, Mark>,
  ): Promise<void> => {
    working.set(rowKey, run);
    await follow(run, first, (mark) => {
      const { saved } = run;
      setRows((current) =>
        current.get(rowKey)?.run === run
          ? new Map(current).set(rowKey, {
              run,
              shown: saved?.enabled ?? null,
              saved,
              mark,
            })
          : current,
      );
    });
    if (working.get(rowKey) === run) working.delete(rowKey);
  };

  return {
    shown: (rowKey) => held.get(rowKey)?.shown ?? null,
    saved: (rowKey) => held.get(rowKey)?.saved ?? null,
    saving: (rowKey) => held.get(rowKey)?.mark === null,
    press: (rowKey, press) => {
      const atWork = working.get(rowKey);
      const joined = atWork?.signIn === signIn ? atWork : null;
      const run: Run<Left, Mark> = joined ??
        held.get(rowKey)?.run ?? { signIn, waiting: null, saved: null };
      const { saved } = run;
      setRows((current) =>
        new Map(current).set(rowKey, {
          run,
          shown: press.enabled,
          saved,
          mark: null,
        }),
      );
      if (joined === null) void start(rowKey, run, press);
      else joined.waiting = press;
    },
  };
}
