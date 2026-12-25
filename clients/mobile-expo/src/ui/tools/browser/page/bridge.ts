import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { BrowserScreencastOpenRequest } from "@traycer/protocol/host/browser/contracts";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { linkTo, PageStream, value } from "../../page/host";
import type {
  Command,
  PageEvent,
  PageOptions,
  ScreencastRequest,
  SessionsCall,
  SessionsFacts,
} from "./protocol";

export const options = window.appPage.options as PageOptions;
export const { post, onCommand } = linkTo<Command, PageEvent>();
export const sessions = value<SessionsFacts | null>(null);

/** Only a refusal from the host carries words meant for the person. */
export class BrowserActionRefusal extends Error {}

interface Waiting {
  readonly resolve: (text: string | null) => void;
  readonly reject: (error: Error) => void;
}
const waiting = new Map<number, Waiting>();
let lastId = 0;

function ask(event: (id: number) => PageEvent): Promise<string | null> {
  const id = ++lastId;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    post(event(id));
  });
}

export async function callSessions(call: SessionsCall): Promise<void> {
  await ask((id) => ({ type: "call", id, call }));
}

export async function readClipboard(): Promise<string> {
  return (await ask((id) => ({ type: "readClipboard", id }))) ?? "";
}

/** The one member the tile's screencast uses of its computer's connection. */
export const streamClient: Pick<
  IHostStreamClient<HostStreamRpcRegistry>,
  "subscribeWithParamsProvider"
> = {
  subscribeWithParamsProvider: (method, paramsProvider) => {
    if (method !== "browser.screencast")
      throw new Error(`This page does not stream ${method}.`);
    // The wrapper drops what an older computer does not know, so both forms
    // are read here and the app picks by the version it negotiated.
    const request: ScreencastRequest = {
      current: paramsProvider({
        major: 2,
        minor: 1000,
      }) as BrowserScreencastOpenRequest,
      legacy: paramsProvider(null) as BrowserScreencastOpenRequest,
    };
    return new PageStream(request);
  },
};

onCommand((command) => {
  if (command.type === "sessions") sessions.set(command.sessions);
  if (command.type !== "result") return;
  const pending = waiting.get(command.id);
  waiting.delete(command.id);
  if (command.error === null) pending?.resolve(command.value);
  else
    pending?.reject(
      command.error.refused
        ? new BrowserActionRefusal(command.error.message)
        : new Error(command.error.message),
    );
});
