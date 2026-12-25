import {
  projectCollaborators,
  type EpicCollaboratorsView,
} from "@/hooks/epics/use-epic-collaborators-query";
import type {
  BatchUpdateRolesInput,
  GrantAccessInput,
  ListEpicCollaboratorsResponse,
  RevokeInput,
} from "@traycer/protocol/host/epic/unary-schemas";
import { useEffect, useEffectEvent, useState } from "react";
import { call } from "../../../live/directory/rpc";
import { useScreenActive } from "../../shell/stack";
import { Recent, useLoad } from "../files/load";
import type { Live } from "../read";
import { changeSample, readSample } from "./sample";

/** One change to who has access. The computer answers with the new list. */
export type AccessChange =
  | { readonly method: "epic.grantAccess"; readonly input: GrantAccessInput }
  | {
      readonly method: "epic.batchUpdateRoles";
      readonly input: BatchUpdateRolesInput;
    }
  | { readonly method: "epic.revokeCollaborator"; readonly input: RevokeInput };
export type AccessMethod = AccessChange["method"];

interface Held {
  readonly view: EpicCollaboratorsView;
  /** When the list was asked for, so a slow read never hides a newer change. */
  readonly askedAt: number;
}

export interface Access {
  readonly view: EpicCollaboratorsView | null;
  readonly askedAt: number | null;
  readonly failed: boolean;
  readonly refreshing: boolean;
  readonly refresh: () => void;
  /** Rejects when the computer refuses or does not answer. */
  readonly change: (next: AccessChange) => Promise<EpicCollaboratorsView>;
}

/** No stream carries this list, so an open screen reads it again. */
const REFRESH_MS = 5 * 60_000;
const recent = new Recent<Held>(12);

function sendChange(
  remote: Live,
  epicId: string,
  next: AccessChange,
): Promise<ListEpicCollaboratorsResponse> {
  switch (next.method) {
    case "epic.grantAccess":
      return call(remote, next.method, { epicId, input: next.input }, null);
    case "epic.batchUpdateRoles":
      return call(remote, next.method, { epicId, input: next.input }, null);
    case "epic.revokeCollaborator":
      return call(remote, next.method, { epicId, input: next.input }, null);
  }
}

async function readAccess(source: Live | null, epicId: string): Promise<Held> {
  const askedAt = Date.now();
  if (source === null)
    return { view: projectCollaborators(readSample()), askedAt };
  const { collaborators, collaboratorsAvailable } = await call(
    source,
    "epic.listCollaborators",
    { epicId },
    source.signal,
  );
  if (!collaboratorsAvailable && collaborators.length === 0)
    throw new Error("Collaborators unavailable.");
  return { view: projectCollaborators(collaborators), askedAt };
}

export function useAccess(remote: Live | null, taskId: string): Access {
  const subject = JSON.stringify([remote?.hostId, remote?.userId, taskId]);
  const { result, reload } = useLoad({
    remote,
    subject,
    revision: 0,
    recent,
    load: (source) => readAccess(source, taskId),
  });
  const [changed, setChanged] = useState<Held | null>(null);
  const read = result.status === "ready" ? result.data : null;
  const held =
    changed !== null && (read === null || changed.askedAt > read.askedAt)
      ? changed
      : read;

  const active = useScreenActive();
  const askedAt = held?.askedAt ?? null;
  const again = useEffectEvent(reload);
  useEffect(() => {
    if (!active || askedAt === null) return;
    const due = Math.max(0, askedAt + REFRESH_MS - Date.now());
    const timer = setTimeout(again, due);
    return () => clearTimeout(timer);
  }, [active, askedAt]);

  return {
    view: held?.view ?? null,
    askedAt,
    failed: result.status === "error",
    refreshing: result.status === "ready" && result.stale,
    refresh: reload,
    async change(next) {
      const answer: ListEpicCollaboratorsResponse =
        remote === null
          ? { collaborators: changeSample(next), collaboratorsAvailable: true }
          : await sendChange(remote, taskId, next);
      const view = projectCollaborators(answer.collaborators);
      setChanged({ view, askedAt: Date.now() });
      if (!answer.collaboratorsAvailable) reload();
      return view;
    },
  };
}
