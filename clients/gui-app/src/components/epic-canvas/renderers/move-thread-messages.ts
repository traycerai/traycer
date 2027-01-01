export const THREAD_MOVE_NOTICE =
  "Commands in the chats you move will stop. If a computer doesn’t respond, commands may keep running and only saved messages will move.";

export function chatTypeUnconfirmed(computer: string | undefined) {
  return `Still on ${computer ?? "the original computer"}. Open this task there so Traycer can confirm the chat type.`;
}
