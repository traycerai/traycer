import { memo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { landingPrompt } from "@/components/home/landing-prompt";
import { readFirstName } from "@/components/home/read-first-name";
import { useAuthStore } from "@/stores/auth/auth-store";
import { AppText } from "../../parts";

function greeting(hour: number): string {
  if (hour < 5 || hour >= 22) return "Burning the midnight oil";
  if (hour < 12) return "Good morning";
  return hour < 17 ? "Good afternoon" : "Good evening";
}

export const Hero = memo(function Hero({ folder }: { folder: string | null }) {
  const [hello] = useState(() => greeting(new Date().getHours()));
  const name = useAuthStore((state) =>
    state.profile === null ? null : readFirstName(state.profile.userName),
  );
  return (
    <View style={styles.hero}>
      <AppText
        kind="largeTitle"
        accessibilityRole="header"
        maxFontSizeMultiplier={1.4}
        style={styles.line}
      >
        {name === null ? hello : `${hello}, ${name}`}
      </AppText>
      <AppText kind="callout" tone="muted" style={styles.line}>
        {landingPrompt()}
        {folder !== null && (
          <>
            {" in "}
            <AppText kind="callout">{folder}</AppText>
          </>
        )}
      </AppText>
    </View>
  );
});

const styles = StyleSheet.create({
  hero: { alignItems: "center", gap: 8 },
  line: { textAlign: "center" },
});
