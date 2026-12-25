import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  Animated,
  Easing,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFirstTaskGuideStore } from "@/stores/onboarding/first-task-guide-store";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import {
  ArrivingMark,
  BrandMark,
  ground,
  PhotoBloom,
  useReducedMotion,
} from "../auth/Brand";
import { paper, TextButton } from "../auth/controls";
import { AppText } from "../shell/controls";

/**
 * Covers the app once per phone, after the first sign-in, while it connects
 * behind. Leaving it starts the first-run guide, skipped or not.
 */
export function FirstRunWelcome() {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const reduced = useReducedMotion();
  const [opacity] = useState(() => new Animated.Value(1));
  const leaving = useRef(false);
  const size = Math.min(Math.max(width * 0.2, 72), 96);

  useLayoutEffect(() => {
    useOnboardingStore.getState().restart();
    useFirstTaskGuideStore.getState().prepare();
  }, []);

  const leave = useCallback(() => {
    if (leaving.current) return;
    leaving.current = true;
    Animated.timing(opacity, {
      toValue: 0,
      duration: reduced ? 150 : 320,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start(() => {
      useFirstTaskGuideStore.getState().activate();
      useOnboardingStore.getState().complete();
    });
  }, [opacity, reduced]);

  useEffect(() => {
    if (reduced === null) return;
    const timer = setTimeout(leave, reduced ? 300 : 1800);
    return () => clearTimeout(timer);
  }, [reduced, leave]);

  return (
    <Animated.View
      accessibilityViewIsModal
      style={[StyleSheet.absoluteFill, styles.page, { opacity }]}
    >
      <PhotoBloom />
      <View style={styles.middle}>
        {reduced === false ? (
          <ArrivingMark size={size} />
        ) : (
          <BrandMark size={size} />
        )}
        <AppText
          kind="largeTitle"
          accessibilityRole="header"
          maxFontSizeMultiplier={1.4}
          style={styles.title}
        >
          Welcome to Traycer.
        </AppText>
      </View>
      <View style={[styles.skip, { bottom: insets.bottom + 8 }]}>
        <TextButton label="Skip welcome" onPress={leave} />
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  page: { backgroundColor: ground },
  middle: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 24,
    paddingHorizontal: 24,
  },
  title: { color: paper, textAlign: "center" },
  skip: { position: "absolute", left: 0, right: 0, alignItems: "center" },
});
