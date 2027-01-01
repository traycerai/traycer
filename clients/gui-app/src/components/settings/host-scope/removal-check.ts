import { queryOptions } from "@tanstack/react-query";
import type {
  IHostManagement,
  TraycerRemovalCheck,
} from "@traycer-clients/shared/platform/runner-host";
import { namedHostSessions } from "@/lib/host/named-host-sessions";
import {
  runnerHostQueryScopeId,
  runnerQueryKeys,
} from "@/lib/query-keys/runner-mutation-keys";

type RunningCheck = Extract<TraycerRemovalCheck, { readonly kind: "running" }>;

/** What a running host still holds, as the dialog says it. */
export interface RemovalWork {
  readonly check: RunningCheck;
  readonly summary: string;
  /** At least one session has a name this person may see. */
  readonly named: boolean;
  /** One session reads as one line. More are a list under their counts. */
  readonly oneLine: boolean;
}

/** One check on this computer. `dialog` keeps each opening's answers apart. */
export function removalCheckQuery(
  hostManagement: IHostManagement | null,
  dialog: string,
) {
  return queryOptions({
    queryKey: runnerQueryKeys.traycerRemovalCheck(
      hostManagement === null ? null : runnerHostQueryScopeId(hostManagement),
      dialog,
    ),
    queryFn: async (): Promise<TraycerRemovalCheck> =>
      hostManagement?.checkTraycerRemoval?.() ?? { kind: "unknown" },
    retry: false,
    gcTime: 0,
    networkMode: "always",
    refetchInterval: 5000,
  });
}

/** The open work an answer names, or null when it names none. */
export function removalWork(answer: TraycerRemovalCheck): RemovalWork | null {
  if (answer.kind !== "running") return null;
  const { sessions, shells, busy } = answer;
  const counts = [
    ...counted(sessions.agents.length, "chat"),
    ...counted(sessions.terminals.length, "terminal"),
    ...counted(shells, "shell"),
  ];
  if (counts.length === 0 && !busy) return null;
  const named = namedHostSessions(sessions).length > 0;
  return {
    check: answer,
    summary: counts.length === 0 ? "Work in progress" : counts.join(" · "),
    named,
    oneLine:
      named &&
      sessions.agents.length + sessions.terminals.length + shells === 1,
  };
}

/** Why an answer says nothing about the work, or null when it does. */
export function failedRemovalCheck(answer: TraycerRemovalCheck): string | null {
  if (answer.kind === "recovery") return answer.message;
  if (answer.kind === "older") return "Stop the host before removing Traycer";
  return answer.kind === "unknown" ? "Couldn't check running sessions" : null;
}

function counted(count: number, one: string): readonly string[] {
  if (count === 0) return [];
  return [count === 1 ? `1 ${one}` : `${count} ${one}s`];
}
