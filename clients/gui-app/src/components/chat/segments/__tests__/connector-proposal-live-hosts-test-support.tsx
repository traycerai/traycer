import type { ReactNode } from "react";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { ChatTranscriptProvider } from "@/components/chat/chat-transcript-context";

export function RunnerHostScope(props: {
  readonly runner: IRunnerHost | undefined;
  readonly children: ReactNode;
}): ReactNode {
  if (props.runner === undefined) return props.children;
  return (
    <RunnerHostContext.Provider value={props.runner}>
      {props.children}
    </RunnerHostContext.Provider>
  );
}

export function TranscriptHost(props: {
  readonly chatId: string;
  readonly hostId: string | undefined;
  readonly children: ReactNode;
}): ReactNode {
  if (props.hostId === undefined) return props.children;
  return (
    <ChatTranscriptProvider
      value={{ chatId: props.chatId, hostId: props.hostId, payerHostId: null }}
    >
      {props.children}
    </ChatTranscriptProvider>
  );
}
