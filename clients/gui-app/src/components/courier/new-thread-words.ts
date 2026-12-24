/** What a thread with nothing in it yet says it is. */
export function newThreadTitle(botName: string): string {
  return `New thread with ${botName}`;
}

export const NEW_THREAD_NOTE =
  "The same bot, in a side conversation. It starts without the messages from your other threads.";
