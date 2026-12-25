import * as Clipboard from "expo-clipboard";
import { addNetworkStateListener } from "expo-network";
import {
  type Ref,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  BrowserActionRefusal,
  type BrowserSessionsState,
} from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import {
  handoffTokenFor,
  onHandoffTokenRecorded,
} from "@/lib/browser-view/sessions/screencast-handoff-tokens";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import { BROWSER_SCREENCAST_NATIVE_INPUT_MINOR } from "@traycer/protocol/host/browser/contracts";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { haptic, toast } from "../../parts";
import { pageHtml } from "../page/html";
import { PageView, type PageLink } from "../page/PageView";
import type { RelaySource } from "../page/relay";
import type { Look } from "../page/types";
import * as bundle from "./page/generated";
import type {
  Command,
  KeyboardFacts,
  PageEvent,
  PageOptions,
  ScreencastRequest,
  SessionsCall,
  SessionsFacts,
} from "./page/protocol";

export type PageHandle = PageLink<Command>;

function factsOf(
  state: BrowserSessionsState,
  { sessionId, tabId }: Pick<PageOptions, "sessionId" | "tabId">,
): SessionsFacts {
  return {
    hostId: state.hostId,
    lifecycle: state.lifecycle,
    inventoryReady: state.inventoryReady,
    supportsNativeBrowserShape: state.supportsNativeBrowserShape,
    supportsSharedAgentInput: state.supportsSharedAgentInput,
    connectionGeneration: state.connectionGeneration,
    errorMessage: state.errorMessage,
    session: state.items.find((item) => item.sessionId === sessionId) ?? null,
    viewport: state.viewports[tabId] ?? null,
    canReopenHere: state.reopenTabHere !== null,
  };
}

function run(state: BrowserSessionsState, call: SessionsCall): Promise<void> {
  switch (call.method) {
    case "setViewport":
      return state.setViewport(...call.args);
    case "reportViewport":
      state.reportViewport(...call.args);
      return Promise.resolve();
    case "retryCrashedTab":
      return (
        state.retryCrashedTab?.(...call.args) ??
        Promise.reject(new Error("Update this computer to reopen the page."))
      );
  }
}

function screencast(
  client: IHostStreamClient<HostStreamRpcRegistry>,
): RelaySource<ScreencastRequest> {
  return {
    open: ({ current, legacy }) =>
      client.subscribeWithParamsProvider("browser.screencast", (version) =>
        version !== null &&
        (version.major > 2 ||
          (version.major === 2 &&
            version.minor >= BROWSER_SCREENCAST_NATIVE_INPUT_MINOR))
          ? current
          : legacy,
      ),
    // The computer waits for the page's own acknowledgements.
    paces: () => false,
  };
}

/**
 * The page's picture and touches. The web view runs the same viewer as the web
 * app; this holds its stream and answers what it asks of the phone.
 */
export function BrowserPage({
  client,
  options,
  look,
  sessions,
  visible,
  keyboard,
  label,
  onFailed,
  onEvent,
  ref,
}: {
  client: IHostStreamClient<HostStreamRpcRegistry>;
  /** Read once. A new tab needs a new page. */
  options: PageOptions;
  look: Look;
  sessions: BrowserSessionsState | null;
  visible: boolean;
  keyboard: KeyboardFacts;
  label: string;
  onFailed: () => void;
  onEvent: (event: PageEvent) => void;
  ref: Ref<PageHandle>;
}) {
  const link = useRef<PageHandle>(null);
  const [tab] = useState(() => ({
    hostId: options.hostId,
    sessionId: options.sessionId,
    tabId: options.tabId,
  }));
  const [send] = useState(
    () => (command: Command) => link.current?.send(command),
  );
  const source = useMemo(() => screencast(client), [client]);

  const facts = sessions && JSON.stringify(factsOf(sessions, tab));
  function sendFacts() {
    if (facts !== null)
      send({ type: "sessions", sessions: JSON.parse(facts) as SessionsFacts });
  }

  useImperativeHandle(
    ref,
    () => ({ send, hideKeyboard: () => link.current?.hideKeyboard() }),
    [send],
  );
  useEffect(sendFacts, [send, facts]);
  const { open, transitioning, height, inset } = keyboard;
  useEffect(
    () =>
      send({
        type: "keyboard",
        keyboard: { open, transitioning, height, inset },
      }),
    [send, open, transitioning, height, inset],
  );
  useEffect(
    () =>
      onHandoffTokenRecorded(tab, () => {
        const token = handoffTokenFor(tab);
        if (token !== null) send({ type: "handoff", token });
      }),
    [send, tab],
  );
  useEffect(() => {
    if (!visible) return;
    let path: string | null = null;
    const listener = addNetworkStateListener(({ isConnected, type }) => {
      const next = isConnected ? String(type) : "none";
      const moved = path !== null && next !== path && next !== "none";
      path = next;
      if (moved) send({ type: "networkChanged" });
    });
    return () => listener.remove();
  }, [send, visible]);

  function answer(id: number, result: Promise<string | null>) {
    void result.then(
      (value) => send({ type: "result", id, value, error: null }),
      (error: unknown) =>
        send({
          type: "result",
          id,
          value: null,
          error: {
            refused: error instanceof BrowserActionRefusal,
            message: error instanceof Error ? error.message : "",
          },
        }),
    );
  }

  function handle(event: PageEvent) {
    switch (event.type) {
      case "call":
        return answer(
          event.id,
          sessions === null
            ? Promise.reject(new Error("Reconnect to this computer."))
            : run(sessions, event.call).then(() => null),
        );
      case "readClipboard":
        return answer(event.id, Clipboard.getStringAsync());
      case "writeClipboard":
        return void Clipboard.setStringAsync(event.text).catch(() =>
          toast({ tone: "error", message: "Couldn’t copy." }),
        );
      case "longPress":
        return haptic("tap");
      case "toast":
        return toast({
          message: event.message,
          tone: event.tone === "plain" ? undefined : event.tone,
        });
      default:
        return onEvent(event);
    }
  }

  return (
    <PageView<ScreencastRequest, Command, PageEvent>
      ref={link}
      html={() => pageHtml(bundle, options, look)}
      source={source}
      look={look}
      visible={visible}
      label={label}
      onReady={() => {
        send({ type: "keyboard", keyboard });
        const token = handoffTokenFor(tab);
        if (token !== null) send({ type: "handoff", token });
        sendFacts();
      }}
      onFailed={onFailed}
      onEvent={handle}
    />
  );
}
