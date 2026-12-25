import { Linking } from "react-native";

export const AppLauncher = {
  async canOpenUrl({ url }: { readonly url: string }) {
    return { value: await Linking.canOpenURL(url) };
  },
  async openUrl({ url }: { readonly url: string }) {
    await Linking.openURL(url);
    return { completed: true };
  },
};
