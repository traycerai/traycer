import type { NamedHostSession } from "@/lib/host/named-host-sessions";
import { useNavigator } from "../../shell/navigator";
import { openTarget } from "../../shell/targets";
import { openTerminal } from "../../tools/terminal";
import { useSettings } from "../frame";

/** Where a session running on `hostId` opens, or null for one with no link. */
export function useSessionOpener(
  hostId: string,
): (session: NamedHostSession) => (() => void) | null {
  const navigator = useNavigator();
  const { computer } = useSettings();
  return ({ kind, taskId, sessionId, name }) => {
    if (taskId === null || kind === "terminal-agent") return null;
    const openIn = (chatId: string | null) =>
      openTarget({ kind: "chat", taskId, title: null, chatId, focus: null });
    if (kind === "chat") return () => openIn(sessionId);
    return () => {
      openIn(null);
      openTerminal(
        navigator,
        computer,
        { id: taskId, title: "" },
        // A computer reports only the terminals it keeps across restarts.
        { hostId, terminalId: sessionId, durable: true, title: name },
      );
    };
  };
}
