import type { DocumentAssetKind } from "@/lib/assets/image-extension-allowlist";
import { Image } from "expo-image";
import { useState } from "react";
import {
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { WebView } from "react-native-webview";
import { common, useAppearance } from "../../appearance";
import { openInBrowser } from "../../chat/markdown/host";
import { AppText, EmptyState } from "../../parts";
import type { Asset } from "./assets";

/** Above this a decoded image is held at screen size, whatever the zoom. */
const FULL_DECODE_PIXELS = 12_000_000;
const MAX_ZOOM = 8;

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function ImageView({ asset, name }: { asset: Asset; name: string }) {
  const { colors } = useAppearance();
  const { width } = useWindowDimensions();
  const [space, setSpace] = useState({ width, height: width });
  const [failed, setFailed] = useState(false);
  if (failed)
    return (
      <EmptyState symbol="photo" title="This image could not be decoded." />
    );
  const pixels = (asset.width ?? 0) * (asset.height ?? 0);
  return (
    <View style={common.fill}>
      <ScrollView
        style={common.fill}
        onLayout={(event) => setSpace(event.nativeEvent.layout)}
        maximumZoomScale={MAX_ZOOM}
        minimumZoomScale={1}
        centerContent
        showsHorizontalScrollIndicator={false}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.center}
      >
        <Image
          accessibilityLabel={name}
          source={{ uri: asset.uri }}
          contentFit="contain"
          allowDownscaling={pixels > FULL_DECODE_PIXELS}
          onError={() => setFailed(true)}
          style={{ width: space.width, height: space.height }}
        />
      </ScrollView>
      <AppText
        kind="caption"
        tone="muted"
        style={[styles.caption, { backgroundColor: colors.background }]}
      >
        {[
          asset.width && asset.height
            ? `${asset.width} × ${asset.height}`
            : null,
          formatBytes(asset.sizeBytes),
        ]
          .filter(Boolean)
          .join(" · ")}
      </AppText>
    </View>
  );
}

/** The web view spells the same file with other escapes and a /private root. */
function samePath(left: string, right: string): boolean {
  const plain = (url: string) => {
    try {
      return decodeURI(url).replace(/^file:\/\/\/private\//, "file:///");
    } catch {
      return url;
    }
  };
  return plain(left) === plain(right);
}

/**
 * The system draws PDF and Word pages. Nothing in the document can run or take
 * the view elsewhere; a web link opens in the browser when it is tapped.
 */
export function DocumentView({
  asset,
  kind,
}: {
  asset: Asset;
  kind: DocumentAssetKind;
}) {
  const { colors } = useAppearance();
  const [failed, setFailed] = useState(false);
  if (failed)
    return (
      <EmptyState
        symbol="doc"
        title={
          kind === "pdf"
            ? "This PDF could not be rendered."
            : "This Word document could not be rendered."
        }
      />
    );
  return (
    <WebView
      source={{ uri: asset.uri }}
      // Anything outside this list goes to the system unasked, calls and mail
      // included, so everything is let through to the check below.
      originWhitelist={["*"]}
      allowingReadAccessToURL={asset.uri}
      allowFileAccess
      javaScriptEnabled={false}
      onShouldStartLoadWithRequest={({ url, navigationType }) => {
        if (navigationType === "click" && /^https?:/i.test(url))
          openInBrowser(url);
        return samePath(url, asset.uri);
      }}
      onError={() => setFailed(true)}
      style={{ backgroundColor: colors.background }}
    />
  );
}

const styles = StyleSheet.create({
  center: { flexGrow: 1, alignItems: "center", justifyContent: "center" },
  caption: { textAlign: "center", paddingVertical: 10 },
});
