import * as Clipboard from "expo-clipboard";
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  StyleSheet,
  TurboModuleRegistry,
  View,
  type HostInstance,
} from "react-native";
import Svg, { Path } from "react-native-svg";
import { captureRef } from "react-native-view-shot";
import {
  TRAYCER_MARK_PATH_D,
  TRAYCER_MARK_VIEWBOX,
} from "@/lib/brand/traycer-mark";
import { formatDateRangeLabel } from "@/lib/usage-analytics/format-metric-value";
import { shareFile } from "../../../native/files";
import { useAppearance } from "../../appearance";
import { AppText, toast } from "../../parts";

type Wanted = "copy" | "share";

const canDraw = TurboModuleRegistry.get("RNViewShot") !== null;

/** While the open tab is drawn as a picture, in which nothing can be pressed. */
const PictureContext = createContext(false);

export function useInPicture(): boolean {
  return use(PictureContext);
}

export interface DashboardPicture {
  readonly wanted: Wanted | null;
  readonly frame: RefObject<HostInstance | null>;
  /** Null in a build of the app that cannot draw one. */
  readonly take: ((wanted: Wanted) => void) | null;
  readonly done: () => void;
}

export function useDashboardPicture(): DashboardPicture {
  const [wanted, setWanted] = useState<Wanted | null>(null);
  const frame = useRef<HostInstance>(null);
  const done = useCallback(() => setWanted(null), []);
  return { wanted, frame, take: canDraw ? setWanted : null, done };
}

/** Around the open tab. A picture of it says what it is and where it is from. */
export function PictureFrame({
  picture,
  tabId,
  tabTitle,
  taskTitle,
  days,
  children,
}: {
  picture: DashboardPicture;
  tabId: string;
  tabTitle: string;
  taskTitle: string;
  days: readonly [string, string];
  children: ReactNode;
}) {
  const { colors } = useAppearance();
  const { wanted, frame, done } = picture;
  useEffect(() => {
    if (wanted === null) return;
    let shown = true;
    // The heading and the marks have to be on screen before it is taken.
    const timer = setTimeout(() => {
      void hand(wanted, frame, `traycer-dashboard-${tabId}.png`).finally(() => {
        if (shown) done();
      });
    }, DRAWN_MS);
    return () => {
      shown = false;
      clearTimeout(timer);
    };
  }, [done, frame, tabId, wanted]);
  const drawing = wanted !== null;
  return (
    <PictureContext value={drawing}>
      <View
        ref={frame}
        collapsable={false}
        style={[styles.frame, { backgroundColor: colors.sheet }]}
      >
        {drawing && (
          <View style={styles.heading}>
            <AppText kind="headline">{taskTitle}</AppText>
            <AppText kind="footnote" tone="muted">
              {tabTitle}, {formatDateRangeLabel(days)}
            </AppText>
          </View>
        )}
        {children}
        {drawing && (
          <View style={[styles.brand, { borderTopColor: colors.border }]}>
            <Svg width={14} height={14} viewBox={TRAYCER_MARK_VIEWBOX}>
              <Path
                d={TRAYCER_MARK_PATH_D}
                fill={colors.text}
                fillRule="evenodd"
                clipRule="evenodd"
              />
            </Svg>
            <AppText kind="footnote" weight="500" style={styles.name}>
              traycer
            </AppText>
            <AppText kind="caption" tone="muted">
              traycer.ai
            </AppText>
          </View>
        )}
      </View>
    </PictureContext>
  );
}

const DRAWN_MS = 80;

async function hand(
  wanted: Wanted,
  frame: RefObject<HostInstance | null>,
  name: string,
): Promise<void> {
  try {
    const base64 = await captureRef(frame, { format: "png", result: "base64" });
    if (wanted === "share") {
      // Its sheet also saves to Photos and to Files.
      await shareFile({ name, mediaType: "image/png", base64 });
      return;
    }
    await Clipboard.setImageAsync(base64);
    toast({ tone: "success", message: "Dashboard image copied" });
  } catch {
    toast({ tone: "error", message: `Failed to ${wanted} dashboard image` });
  }
}

const styles = StyleSheet.create({
  frame: { paddingHorizontal: 16 },
  heading: { gap: 2, paddingVertical: 14 },
  brand: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 16,
    paddingVertical: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  name: { flex: 1 },
});
