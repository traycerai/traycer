import { create } from "zustand";
import type { TeamsAppResponse } from "@traycer/protocol/environment/connector-teams-app";
import type { TeamsAppWrite } from "@/hooks/bot-connectors/use-bot-teams-app";

export interface FailedTeamsWrite {
  readonly write: TeamsAppWrite;
  /** What the row shows since, which ends the failure once it changes. */
  readonly left: TeamsAppResponse;
}

/**
 * The last write to a bot's Teams app that failed, by the writes' mutation
 * scope. The bot's row in Edit bot and the one in its conversation share it:
 * a row that didn't know of it would send the bot in again by itself.
 */
export const useTeamsFailedWritesStore = create<{
  readonly byScope: ReadonlyMap<string, FailedTeamsWrite>;
}>(() => ({ byScope: new Map() }));

export function setFailedTeamsWrite(
  scope: string,
  failed: FailedTeamsWrite | null,
): void {
  useTeamsFailedWritesStore.setState((state) => {
    if (failed === null && !state.byScope.has(scope)) return state;
    const byScope = new Map(state.byScope);
    if (failed === null) byScope.delete(scope);
    else byScope.set(scope, failed);
    return { byScope };
  });
}
