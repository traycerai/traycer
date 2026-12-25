import { ActionSheetIOS, Alert, Platform } from "react-native";

/** The system's question before a step, with its own word for leaving it. */
export function ask({
  title,
  message,
  action,
  leave,
  destructive,
  onConfirm,
}: {
  title: string;
  message: string;
  action: string;
  leave: string;
  destructive: boolean;
  onConfirm: () => void;
}) {
  if (Platform.OS !== "ios") {
    Alert.alert(title, message, [
      { text: leave, style: "cancel" },
      {
        text: action,
        style: destructive ? "destructive" : "default",
        onPress: onConfirm,
      },
    ]);
    return;
  }
  ActionSheetIOS.showActionSheetWithOptions(
    {
      title,
      message,
      options: [action, leave],
      destructiveButtonIndex: destructive ? 0 : undefined,
      cancelButtonIndex: 1,
    },
    (index) => {
      if (index === 0) onConfirm();
    },
  );
}
