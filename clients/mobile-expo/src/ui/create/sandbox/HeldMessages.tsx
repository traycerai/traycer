import { useEffect } from "react";
import { toast } from "../../parts";
import { useNavigator, useStage } from "../../shell/navigator";
import { isLineShown } from "./resting";
import { resumeHeld, useWaking } from "./waking";

/**
 * Goes on with the messages that wait for a sandbox, whatever page is open. It
 * draws nothing, and is mounted for as long as the app is signed in.
 */
export function HeldMessages() {
  const { computer } = useStage();
  const navigator = useNavigator();
  useEffect(() => resumeHeld(computer), [computer]);
  useEffect(
    () =>
      useWaking.subscribe(({ stopped }, before) => {
        for (const [key, chat] of Object.entries(stopped)) {
          if (
            chat === undefined ||
            chat === before.stopped[key] ||
            isLineShown(key)
          )
            continue;
          toast({
            message: chat.reason,
            tone: "error",
            action: {
              label: "Open chat",
              onPress: () =>
                navigator.openChatId(
                  { id: chat.taskId, title: "" },
                  chat.chatId,
                  null,
                ),
            },
          });
        }
      }),
    [navigator],
  );
  return null;
}
