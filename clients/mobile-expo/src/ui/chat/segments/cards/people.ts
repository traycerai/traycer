import { useEffect, useState } from "react";
import { collaboratorDisplayName } from "@/hooks/epics/use-collaborator-display-name";
import { projectCollaborators } from "@/hooks/epics/use-epic-collaborators-query";
import type { ComputerClient } from "../../../../client";
import { sampleUserId } from "../../../../live/sample/records";
import { read } from "../../../resources/read";
import { useTranscript } from "../context";
import { useChatState, useSession } from "./session";

/** A collaborator of the task. */
export interface Person {
  /** Null where the list has only their id. */
  readonly name: string | null;
  readonly avatarUrl: string | null;
}

const people = new WeakMap<
  ComputerClient,
  Map<string, Promise<Person | null>>
>();

function readPerson(
  computer: ComputerClient,
  taskId: string,
  userId: string,
): Promise<Person | null> {
  const { remote } = computer;
  if (remote === null) return Promise.resolve(null);
  const known =
    people.get(computer) ?? new Map<string, Promise<Person | null>>();
  people.set(computer, known);
  const key = taskId + ":" + userId;
  const held = known.get(key);
  if (held !== undefined) return held;
  const asked = read(remote, "epic.listCollaborators", { epicId: taskId }).then(
    (list) => {
      const { flatRows } = projectCollaborators(list.collaborators);
      const row = flatRows.find((one) => one.userId === userId);
      return row === undefined
        ? null
        : {
            name: collaboratorDisplayName(flatRows, userId),
            avatarUrl: row.avatarUrl,
          };
    },
    () => {
      known.delete(key);
      return null;
    },
  );
  known.set(key, asked);
  return asked;
}

/** The person reading. The sample workspace has no connection to name them. */
export function useViewerId(): string {
  return useTranscript().computer.remote?.userId ?? sampleUserId;
}

/** Someone in the task; `null` while they are not known. */
export function usePerson(userId: string | null): Person | null {
  const { computer, taskId } = useTranscript();
  const [found, setFound] = useState<{
    readonly userId: string;
    readonly person: Person | null;
  } | null>(null);
  useEffect(() => {
    if (userId === null) return;
    let current = true;
    void readPerson(computer, taskId, userId).then((person) => {
      if (current) setFound({ userId, person });
    });
    return () => {
      current = false;
    };
  }, [computer, taskId, userId]);
  return found !== null && found.userId === userId ? found.person : null;
}

/** What someone in the task is called; `null` while it is not known. */
export function usePersonName(userId: string | null): string | null {
  return usePerson(userId)?.name ?? null;
}

/** The chat owner's name for someone else reading it; `null` for the owner. */
export function useOwnerName(): string | null {
  return usePersonName(
    useChatState(
      useSession(),
      (state) =>
        state.access === null || state.access.role === "owner"
          ? null
          : state.access.ownerUserId,
      null,
    ),
  );
}
