/** The part of `@capacitor/share` that saving a file uses. */
import { shareAsync } from "expo-sharing";
import { Platform, Share as SystemShare } from "react-native";

export const Share = {
  /** Rejects with "Share canceled" when the person closes the sheet. */
  async share({
    title,
    files,
  }: {
    readonly title: string;
    readonly files: readonly string[];
  }): Promise<void> {
    for (const url of files) {
      // Only this call reports a closed sheet, and on iOS only.
      if (Platform.OS !== "ios") {
        await shareAsync(url, { dialogTitle: title });
        continue;
      }
      const { action } = await SystemShare.share({ url, title });
      if (action === SystemShare.dismissedAction)
        throw new Error("Share canceled");
    }
  },
};
