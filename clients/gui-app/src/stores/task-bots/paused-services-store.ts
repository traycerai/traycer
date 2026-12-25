import { create } from "zustand";

/** A service that holds back a bot's messages, by the bot's chat id: its name. */
export type PausedServices = ReadonlyMap<string, string>;

/**
 * The bots of the task on screen whose chat service holds their messages back,
 * by task id; a task with none is absent. Kept apart from what a bot needs from
 * a person: a pause asks nothing of them and ends by itself.
 */
export const usePausedServicesStore = create<{
  readonly byTask: ReadonlyMap<string, PausedServices>;
}>(() => ({ byTask: new Map() }));

export function setPausedServices(
  taskId: string,
  paused: PausedServices,
): void {
  usePausedServicesStore.setState((state) => {
    if (paused.size === 0 && !state.byTask.has(taskId)) return state;
    const byTask = new Map(state.byTask);
    if (paused.size === 0) byTask.delete(taskId);
    else byTask.set(taskId, paused);
    return { byTask };
  });
}

/** The service that holds this bot's messages back now, else null. */
export function usePausedService(
  taskId: string,
  chatId: string | null,
): string | null {
  return usePausedServicesStore(({ byTask }) =>
    chatId === null ? null : (byTask.get(taskId)?.get(chatId) ?? null),
  );
}
