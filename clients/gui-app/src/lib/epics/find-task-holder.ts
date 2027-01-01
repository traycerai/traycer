/** What one server said of a task when asked for its context. */
export type TaskHolderAnswer =
  /** It has the task, and keeps it only on itself. */
  | "lives-here"
  | "found"
  | "denied"
  | "absent"
  /** It refused to open the task, so it was not asked again. */
  | "refused"
  /** Off, unreachable, failed, or an answer that settles nothing. */
  | "unanswered";

export interface AskedComputer {
  readonly hostId: string;
  /** `null` when the person gave it no name. */
  readonly name: string | null;
  /** A team's computer answers for its team, never for the person. */
  readonly team: boolean;
  readonly reachable: boolean;
  /** `null` while it is still being asked. */
  readonly answer: TaskHolderAnswer | null;
}

/** A computer Traycer cloud names as holding part of the task. */
export interface ListedTaskHost {
  readonly hostId: string;
  readonly name: string | null;
}

export interface TaskHolderAnswers {
  /** `null` in a build with no Traycer cloud. */
  readonly cloud: {
    readonly hostId: string;
    readonly answer: TaskHolderAnswer | null;
    readonly refused: boolean;
  } | null;
  readonly computers: ReadonlyArray<AskedComputer>;
  /** Whether `computers` is every computer the person has, as listed now. */
  readonly computersComplete: boolean;
  /** Asked for only when the cloud knows the task and cannot serve it. */
  readonly listed: ReadonlyArray<ListedTaskHost>;
  /** Nobody else is going to answer: a "no" may be acted on. */
  readonly over: boolean;
}

export type TaskHolderOutcome =
  | { readonly kind: "open"; readonly hostId: string }
  | { readonly kind: "no-access"; readonly denied: boolean }
  | { readonly kind: "not-found"; readonly computers: ReadonlyArray<string> };

/**
 * Where to open a task the server in use refused, or why it cannot be opened;
 * `null` while the answers so far decide nothing.
 *
 * A useful yes acts at once. A "no" waits for everyone: the cloud has no row
 * for a task kept only on a computer, so its refusal says nothing about one
 * that is still being asked.
 */
export function findTaskHolder(
  answers: TaskHolderAnswers,
): TaskHolderOutcome | null {
  const { cloud, computers, listed } = answers;
  const holderId = openableHostId(answers);
  if (holderId !== null) return { kind: "open", hostId: holderId };
  if (!answers.over) return null;
  // A computer can remember the cloud row after the viewer loses access.
  // Only a host that can open the task takes precedence over a denial.
  const denied =
    cloud?.answer === "denied" ||
    computers.some(({ team, answer }) => !team && answer === "denied");
  if (denied || everyoneSaidAbsent(answers))
    return { kind: "no-access", denied };
  const missing =
    listed.length > 0
      ? listed
      : computers.filter(
          ({ answer }) => answer === null || answer === "unanswered",
        );
  return {
    kind: "not-found",
    computers: missing.flatMap(({ name }) => (name === null ? [] : [name])),
  };
}

function openableHostId(answers: TaskHolderAnswers): string | null {
  const { cloud, computers, listed } = answers;
  const holder = computers.find(({ answer }) => answer === "lives-here");
  if (holder !== undefined) return holder.hostId;
  if (cloud?.answer === "found" && !cloud.refused) return cloud.hostId;
  const own = computers.filter(({ team }) => !team);
  const server =
    cloud === null
      ? own.find(({ answer }) => answer === "found")
      : own.find(
          ({ hostId, reachable, answer }) =>
            reachable &&
            answer !== "refused" &&
            listed.some((host) => host.hostId === hostId),
        );
  return server?.hostId ?? null;
}

function everyoneSaidAbsent(answers: TaskHolderAnswers): boolean {
  const { cloud, computers } = answers;
  return (
    answers.computersComplete &&
    computers.every(
      ({ answer }) => answer === "absent" || answer === "refused",
    ) &&
    (cloud === null
      ? computers.some(({ team }) => !team)
      : cloud.answer === "absent")
  );
}
