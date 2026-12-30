import { createContext, useContext, useLayoutEffect } from "react";
export const ChatPictureFailureContext = createContext<(() => void) | null>(
  null,
);

export function useChatPictureFailure(): void {
  const failed = useContext(ChatPictureFailureContext);
  useLayoutEffect(() => failed?.(), [failed]);
}
