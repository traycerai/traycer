import {
  memo,
  use,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { WebView } from "react-native-webview";
import { common } from "../../../appearance";
import { copyText } from "../../../resources/files/share";
import { useBar } from "../../../shell/bar";
import { NavigatorContext } from "../../../shell/navigator";
import { Card } from "../Card";
import { openInBrowser } from "../host";
import type { Look } from "../look";
import { previewMessage, previewPage } from "./document";

const SHORTEST = 160;
const TALLEST = 460;
/** Each live page is a process of its own, so only the newest few run. */
const LIVE = 2;

let live: readonly symbol[] = [];
const listeners = new Set<() => void>();
function setLive(next: readonly symbol[]) {
  live = next;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function useLive(): boolean {
  const [own] = useState(() => Symbol("preview"));
  useEffect(() => {
    setLive([...live, own]);
    return () => setLive(live.filter((item) => item !== own));
  }, [own]);
  return useSyncExternalStore(subscribe, () => live.slice(-LIVE).includes(own));
}

/** The page cannot prove a person tapped, so the whole address is shown. */
function askToOpen(url: string) {
  Alert.alert("Open this link?", url, [
    { text: "Cancel", style: "cancel" },
    { text: "Open", onPress: () => openInBrowser(url) },
  ]);
}

function Page({
  html,
  onHeight,
  onLink,
}: {
  html: string;
  onHeight: ((height: number) => void) | null;
  onLink: ((url: string) => void) | null;
}) {
  const source = useMemo(() => ({ html: previewPage(html) }), [html]);
  return (
    <WebView
      accessibilityLabel="Wireframe"
      source={source}
      incognito
      originWhitelist={["*"]}
      onShouldStartLoadWithRequest={({ url }) => url.startsWith("about:")}
      onMessage={({ nativeEvent }) => {
        const message = previewMessage(nativeEvent.data);
        if (message?.type === "height") onHeight?.(message.height);
        else if (message?.type === "link") onLink?.(message.url);
      }}
      setSupportMultipleWindows={false}
      mediaCapturePermissionGrantType="deny"
      allowsInlineMediaPlayback
      allowsLinkPreview={false}
      dataDetectorTypes="none"
      style={styles.page}
    />
  );
}

export const Wireframe = memo(function Wireframe({
  source,
  open,
  look,
}: {
  source: string;
  open: boolean;
  look: Look;
}) {
  const navigator = use(NavigatorContext);
  const running = useLive();
  const [height, setHeight] = useState<number | null>(null);
  const show = () =>
    navigator?.push({
      title: "Wireframe",
      render: () => <WireframeScreen html={source} />,
    });
  const shown = Math.min(TALLEST, Math.max(SHORTEST, height ?? SHORTEST));
  return (
    <Card
      title="Wireframe"
      look={look}
      items={[
        {
          title: "Open",
          symbol: "arrow.up.left.and.arrow.down.right",
          disabled: open,
          onPress: show,
        },
        {
          title: "Copy HTML",
          symbol: "square.on.square",
          onPress: () => void copyText(source, "Copied"),
        },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Open wireframe"
        disabled={open}
        onPress={show}
        style={{ height: shown }}
      >
        {open ? (
          <View style={[styles.waiting, { backgroundColor: look.raised }]}>
            <ActivityIndicator color={look.muted} />
          </View>
        ) : running ? (
          <View pointerEvents="none" style={common.fill}>
            <Page html={source} onHeight={setHeight} onLink={null} />
          </View>
        ) : (
          <View style={[styles.waiting, { backgroundColor: look.raised }]}>
            <Text style={[styles.hint, { color: look.link }]}>Tap to open</Text>
          </View>
        )}
      </Pressable>
    </Card>
  );
});

function WireframeScreen({ html }: { html: string }) {
  useBar({
    right: [
      {
        label: "Copy HTML",
        symbol: "square.on.square",
        onPress: () => void copyText(html, "Copied"),
      },
    ],
  });
  return (
    <View style={common.fill}>
      <Page html={html} onHeight={null} onLink={askToOpen} />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: "#ffffff" },
  waiting: { flex: 1, alignItems: "center", justifyContent: "center" },
  hint: { fontSize: 15, fontWeight: "500" },
});
