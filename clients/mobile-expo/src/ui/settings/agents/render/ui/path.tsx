import * as Clipboard from "expo-clipboard";
import type { ReactElement, ReactNode } from "react";
import { ActionSheetIOS, Pressable } from "react-native";

interface FilePathTooltipProps {
  readonly children: ReactElement;
  readonly content: string;
}

export function FilePathTooltip({ children }: FilePathTooltipProps): ReactNode {
  return children;
}

export function FilePathRevealProvider({
  children,
}: {
  readonly children: ReactNode;
}): ReactNode {
  return children;
}

/** A long press on a shortened path shows all of it. */
export function FilePathReveal({ children, content }: FilePathTooltipProps) {
  return (
    <Pressable
      accessibilityLabel={content}
      style={{ flexShrink: 1 }}
      onLongPress={() =>
        ActionSheetIOS.showActionSheetWithOptions(
          {
            title: content,
            options: ["Copy path", "Done"],
            cancelButtonIndex: 1,
          },
          (index) => {
            if (index === 0) void Clipboard.setStringAsync(content);
          },
        )
      }
    >
      {children}
    </Pressable>
  );
}
