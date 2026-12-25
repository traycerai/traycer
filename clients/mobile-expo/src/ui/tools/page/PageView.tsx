import {
  type ComponentRef,
  type Ref,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { WebView } from "react-native-webview";
import { StreamRelay, type RelaySource } from "./relay";
import type { Look, SharedCommand, SharedEvent } from "./types";

const ORIGIN = "https://localhost/";

export interface PageLink<Command> {
  /** Dropped until the page is ready, which `onReady` tells. */
  send(command: Command | SharedCommand): void;
  hideKeyboard(): void;
}

/**
 * A live surface drawn by the web app's own code. It holds the page's one
 * stream; the app draws everything around it.
 */
export function PageView<
  Request,
  Command extends { readonly type: string },
  Event extends { readonly type: string },
>({
  html,
  source,
  look,
  visible,
  label,
  onReady,
  onFailed,
  onEvent,
  ref,
}: {
  /** Read once. Something else to show needs a new view. */
  html: () => string;
  source: RelaySource<Request>;
  look: Look;
  /** False closes the page's stream. */
  visible: boolean;
  label: string;
  /** The page has started, or started again, and knows nothing yet. */
  onReady: () => void;
  /** The page stopped for good. */
  onFailed: () => void;
  onEvent: (event: Event) => void;
  ref: Ref<PageLink<Command>>;
}) {
  const view = useRef<ComponentRef<typeof WebView>>(null);
  const ready = useRef(false);
  const [life, setLife] = useState(0);
  const [content] = useState(() => ({ html: html(), baseUrl: ORIGIN }));
  const [deliver] = useState(
    () => (command: Command | SharedCommand, bytes: string | null) => {
      // A picture's base64 needs no escaping, so it stays out of the JSON.
      if (ready.current)
        view.current?.injectJavaScript(
          `appPage.receive(${JSON.stringify(command)},${bytes === null ? "null" : `"${bytes}"`});true`,
        );
    },
  );
  const [send] = useState(
    () => (command: Command | SharedCommand) => deliver(command, null),
  );
  const relay = useMemo(
    () => new StreamRelay(source, deliver),
    [source, deliver],
  );
  useEffect(() => () => relay.closeAll(), [relay]);

  useImperativeHandle(
    ref,
    () => ({
      send,
      hideKeyboard: () =>
        view.current?.injectJavaScript("document.activeElement?.blur();true"),
    }),
    [send],
  );
  useEffect(() => send({ type: "look", look }), [send, look]);
  useEffect(() => {
    send({ type: "visible", value: visible });
    // The app can be suspended before the page gets to close its own.
    if (!visible) relay.closeAll();
  }, [send, visible, relay]);

  function handle(data: string) {
    const message: unknown = JSON.parse(data);
    const event = message as SharedEvent<Request>;
    switch (event.type) {
      case "ready":
        ready.current = true;
        send({ type: "look", look });
        onReady();
        return send({ type: "visible", value: visible });
      case "openStream":
        return relay.open(event.stream, event.request);
      case "sendFrame":
        return relay.frame(event.stream, event.frame);
      case "frameTaken":
        return relay.taken(event.stream);
      case "closeStream":
        return relay.close(event.stream);
      case "failed":
        return onFailed();
      default:
        return onEvent(message as Event);
    }
  }

  return (
    <WebView
      key={life}
      ref={view}
      source={content}
      accessibilityLabel={label}
      style={{ backgroundColor: look.background }}
      containerStyle={{ flex: 1 }}
      originWhitelist={["*"]}
      onShouldStartLoadWithRequest={({ url }) =>
        url === ORIGIN || url.startsWith("about:")
      }
      onMessage={({ nativeEvent }) => handle(nativeEvent.data)}
      onContentProcessDidTerminate={() => {
        ready.current = false;
        relay.closeAll();
        // A reload would ask the network for `ORIGIN`, not read the source.
        setLife((count) => count + 1);
      }}
      allowsInlineMediaPlayback
      mediaPlaybackRequiresUserAction={false}
      scrollEnabled={false}
      bounces={false}
      overScrollMode="never"
      automaticallyAdjustContentInsets={false}
      contentInsetAdjustmentBehavior="never"
      hideKeyboardAccessoryView
      keyboardDisplayRequiresUserAction={false}
      allowsLinkPreview={false}
      incognito
      setSupportMultipleWindows={false}
      dataDetectorTypes="none"
      textZoom={100}
    />
  );
}
