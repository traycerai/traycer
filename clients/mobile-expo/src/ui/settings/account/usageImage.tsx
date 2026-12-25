import { setImageAsync } from "expo-clipboard";
import type { SFSymbol } from "expo-symbols";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Text,
  TurboModuleRegistry,
  useWindowDimensions,
  View,
  type HostInstance,
} from "react-native";
import Svg, { Path } from "react-native-svg";
import {
  TRAYCER_MARK_PATH_D,
  TRAYCER_MARK_VIEWBOX,
} from "@/lib/brand/traycer-mark";
import { base64ToBytes } from "@/lib/composer/image-base64";
import { runnerHost } from "../../auth/session";
import { toast } from "../../shell/toast";
import { useGrouped } from "../controls";
import type { BarButton } from "../frame";

export type UsageImageAction = "copy" | "share" | "download";

/** False in a build without the part that turns a view into an image. */
const canDraw = TurboModuleRegistry.get("RNViewShot") !== null;
const padding = 32;

/** The width the image gives its sections. */
export function useUsageImageWidth(): number {
  return Math.min(useWindowDimensions().width - padding, 480);
}

/** The export menu, or null where this phone cannot make the image. */
export function usageImageButton(
  ready: boolean,
  start: (action: UsageImageAction) => void,
): BarButton | null {
  const { fileSave } = runnerHost;
  if (!canDraw || fileSave === null) return null;
  const item = (label: string, symbol: SFSymbol, action: UsageImageAction) =>
    ({
      label,
      symbol,
      checked: false,
      destructive: false,
      disabled: false,
      onPress: () => start(action),
    }) as const;
  return {
    label: "Export usage image",
    symbol: "square.and.arrow.up",
    disabled: !ready,
    onPress: () => undefined,
    menu: [
      item("Copy image", "doc.on.doc", "copy"),
      item("Share image", "square.and.arrow.up", "share"),
      ...(fileSave.downloadFile === null
        ? []
        : [item("Download image", "arrow.down.to.line", "download")]),
    ],
  };
}

const nextFrame = () =>
  new Promise<void>((resolve) => {
    requestAnimationFrame(() => resolve());
  });

/** Null when the person dismissed the share sheet. */
async function exportImage(
  view: HostInstance,
  action: UsageImageAction,
  name: string,
): Promise<string | null> {
  // The charts draw on the frame after the one that lays them out.
  await nextFrame();
  await nextFrame();
  const { captureRef } = await import("react-native-view-shot");
  const base64 = await captureRef(view, { format: "png", result: "base64" });
  if (action === "copy") {
    await setImageAsync(base64);
    return "Usage image copied";
  }
  const bytes = base64ToBytes(base64);
  const { fileSave } = runnerHost;
  if (bytes === null || fileSave === null)
    throw new Error("No image was made.");
  const request = { name, type: "image/png", bytes: bytes.buffer };
  if (action === "share") {
    const shared = await fileSave.saveFile(request);
    return shared === null ? null : `Shared ${shared.name}`;
  }
  if (fileSave.downloadFile === null) throw new Error("Nowhere to save it.");
  return `Saved ${(await fileSave.downloadFile(request)).name}`;
}

/**
 * Lays `children` out beside the screen with a heading and Traycer's mark,
 * and hands the picture over. Mount it to start one export. It belongs outside
 * the page's scroll view, which drops views that are out of sight.
 */
export function UsageImage({
  action,
  fileName,
  subheading,
  onDone,
  children,
}: {
  action: UsageImageAction;
  fileName: string;
  subheading: string;
  onDone: () => void;
  children: ReactNode;
}) {
  const { colors, page } = useGrouped();
  const width = useUsageImageWidth();
  const view = useRef<HostInstance>(null);
  const [laidOut, setLaidOut] = useState(false);
  const job = useRef({ action, fileName, onDone });
  useEffect(() => {
    if (!laidOut || view.current === null) return;
    const { action: kind, fileName: name, onDone: done } = job.current;
    void exportImage(view.current, kind, name)
      .then(
        (message) => {
          if (message !== null) toast({ message, tone: "success" });
        },
        () =>
          toast({ message: `Failed to ${kind} usage image`, tone: "error" }),
      )
      .finally(done);
  }, [laidOut]);
  return (
    <View
      ref={view}
      collapsable={false}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      onLayout={() => setLaidOut(true)}
      style={{
        position: "absolute",
        top: 0,
        left: -10_000,
        width: width + padding * 2,
        padding,
        gap: 20,
        backgroundColor: page,
      }}
    >
      <View style={{ gap: 4 }}>
        <Text style={{ color: colors.text, fontSize: 20, fontWeight: "600" }}>
          Usage
        </Text>
        <Text style={{ color: colors.muted, fontSize: 13 }}>{subheading}</Text>
      </View>
      {children}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingTop: 16,
          borderTopWidth: 1,
          borderTopColor: colors.border,
        }}
      >
        <Svg width={14} height={14} viewBox={TRAYCER_MARK_VIEWBOX}>
          <Path
            d={TRAYCER_MARK_PATH_D}
            fill={colors.text}
            fillRule="evenodd"
            clipRule="evenodd"
          />
        </Svg>
        <Text
          style={{
            flex: 1,
            color: colors.text,
            fontSize: 14,
            fontWeight: "500",
          }}
        >
          traycer
        </Text>
        <Text style={{ color: colors.muted, fontSize: 12 }}>traycer.ai</Text>
      </View>
    </View>
  );
}
