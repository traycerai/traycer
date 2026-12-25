import { useState } from "react";
import { View } from "react-native";
import { WebView } from "react-native-webview";
import { common, useAppearance } from "../../../appearance";
import { copyText, shareFile } from "../../../resources/files/share";
import { useBar } from "../../../shell/bar";
import { openInBrowser } from "../host";
import type { Drawing } from "./engine";

/** Below this a drawing scrolls instead of shrinking to fit the screen. */
const SMALLEST = 0.35;

function pageFor(
  drawing: Drawing,
  background: string,
  room: { width: number; height: number },
): string {
  const fit = Math.min(
    1.5,
    (room.width - 32) / drawing.width,
    (room.height - 32) / drawing.height,
  );
  const scale = Math.max(fit, SMALLEST);
  const least = Math.max(0.1, Math.min(1, fit / scale));
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<meta name="viewport" content="width=device-width,initial-scale=1,minimum-scale=${least},maximum-scale=10">
<style>html{height:100%;-webkit-text-size-adjust:100%}
body{margin:0;min-height:100%;box-sizing:border-box;padding:16px;display:grid;place-items:center;width:max-content;min-width:100%;background:${background}}
body>svg{display:block;width:${drawing.width * scale}px;height:${drawing.height * scale}px}</style>
</head><body>${drawing.svg()}</body></html>`;
}

/**
 * A diagram on its own screen, drawn from its lines so it stays sharp at any
 * zoom. Nothing in the page can run, so a link opens only when it is tapped.
 */
export function DiagramScreen({
  drawing,
  source,
}: {
  drawing: Drawing;
  source: string;
}) {
  const { colors } = useAppearance();
  const [html, setHtml] = useState<string | null>(null);
  useBar({
    right: [
      {
        label: "Share image",
        symbol: "square.and.arrow.up",
        onPress: () => void shareFile(drawing.uri),
      },
      {
        label: "Copy source",
        symbol: "square.on.square",
        onPress: () => void copyText(source, "Copied"),
      },
    ],
  });
  return (
    <View
      style={[common.fill, { backgroundColor: colors.card }]}
      onLayout={({ nativeEvent: { layout } }) =>
        setHtml((shown) => shown ?? pageFor(drawing, colors.card, layout))
      }
    >
      {html !== null && (
        <WebView
          accessibilityLabel="Diagram"
          source={{ html }}
          javaScriptEnabled={false}
          incognito
          originWhitelist={["*"]}
          onShouldStartLoadWithRequest={({ url, navigationType }) => {
            if (navigationType === "click" && /^https?:/i.test(url))
              openInBrowser(url);
            return url.startsWith("about:");
          }}
          setSupportMultipleWindows={false}
          allowsLinkPreview={false}
          dataDetectorTypes="none"
          style={{ backgroundColor: colors.card }}
        />
      )}
    </View>
  );
}
