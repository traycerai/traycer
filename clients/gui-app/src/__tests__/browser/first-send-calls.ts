import { useLayoutStore } from "@/stores/layout/layout-store";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";

import { bubbleReply } from "./courier-bubble-reply";

export function measuredReply(id: string, text: string, at: number) {
  const reply = bubbleReply(id, text, at);
  if (reply.role !== "assistant")
    throw new Error("expected an assistant reply");
  return {
    ...reply,
    usage: {
      inputTokens: 50_000,
      outputTokens: 1000,
      totalTokens: 51_000,
      contextTokens: 50_000,
      contextWindow: 200_000,
    },
  };
}

export function enableTestCalls(): void {
  if (new URLSearchParams(location.search).get("hideCall") === "1")
    useLayoutStore.getState().setRegionValues("call", { shown: "hidden" });
  const voice = useVoiceSessionStore.getState;
  useVoiceSessionStore.setState({
    availability: "live",
    driver: {
      start: (target, title) => {
        voice().sessionConnecting(target, title);
        useVoiceSessionStore.setState({ phase: "live" });
      },
      startLanding: () => undefined,
      end: () => voice().sessionEnded(null),
      setMuted: (muted) => voice().setMuted(muted),
    },
  });
}
