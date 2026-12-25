import {
  type ComponentRef,
  type Ref,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { WebView } from "react-native-webview";
import type { Command, Look, PageEvent } from "./page/protocol";
import { pageHtml } from "./page/document";

export interface PageHandle {
  send(command: Command): void;
}

/** The web view that holds the grid. Commands sent before it loads wait. */
export function TerminalPage({
  look,
  label,
  onEvent,
  onLost,
  ref,
}: {
  look: Look;
  label: string;
  onEvent: (event: PageEvent) => void;
  /** Its process was killed. It is loading again with an empty screen. */
  onLost: () => void;
  ref: Ref<PageHandle>;
}) {
  const view = useRef<ComponentRef<typeof WebView>>(null);
  // Later looks are sent as commands. A new source would reload the page.
  const [source] = useState(() => ({ html: pageHtml(look) }));
  const [first] = useState(look);
  const waiting = useRef<Command[] | null>([]);
  const [process, restart] = useState(0);

  function run(command: Command) {
    view.current?.injectJavaScript(`receive(${JSON.stringify(command)});true`);
  }
  function send(command: Command) {
    if (waiting.current) waiting.current.push(command);
    else run(command);
  }
  useImperativeHandle(ref, () => ({ send }));
  useEffect(() => {
    if (look !== first) send({ type: "look", look });
  }, [look, first]);

  return (
    <WebView
      key={process}
      ref={view}
      source={source}
      incognito
      accessibilityLabel={label}
      style={{ backgroundColor: look.theme.background }}
      containerStyle={{ flex: 1 }}
      // An address outside this list would open in the system browser unasked.
      originWhitelist={["*"]}
      onShouldStartLoadWithRequest={({ url }) => url.startsWith("about:")}
      onMessage={({ nativeEvent }) => {
        const event = JSON.parse(nativeEvent.data) as PageEvent;
        if (event.type === "ready") {
          const commands = waiting.current ?? [];
          waiting.current = null;
          commands.forEach(run);
        }
        onEvent(event);
      }}
      onContentProcessDidTerminate={() => {
        waiting.current = [{ type: "look", look }];
        onLost();
        // Its own reload would load the empty base URL, not this source.
        restart((count) => count + 1);
      }}
      scrollEnabled={false}
      bounces={false}
      overScrollMode="never"
      automaticallyAdjustContentInsets={false}
      contentInsetAdjustmentBehavior="never"
      hideKeyboardAccessoryView
      keyboardDisplayRequiresUserAction={false}
      allowsLinkPreview={false}
      setSupportMultipleWindows={false}
      dataDetectorTypes="none"
      textZoom={100}
    />
  );
}
