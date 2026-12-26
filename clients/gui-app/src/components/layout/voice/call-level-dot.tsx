import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";

/** Whether the running call hears the person: green while it does, pulsing as they speak. */
export function CallLevelDot(props: {
  readonly className: string | undefined;
}): ReactNode {
  const listening = useVoiceSessionStore((s) => s.phase === "live" && !s.muted);
  const speaking = useVoiceSessionStore(
    (s) => s.activity.inputActiveUntil !== null,
  );
  return (
    <span
      aria-hidden="true"
      className={cn(
        "size-2.5 shrink-0 rounded-full",
        listening ? "bg-success" : "bg-muted-foreground/40",
        listening && speaking && "animate-pulse motion-reduce:animate-none",
        props.className,
      )}
    />
  );
}
