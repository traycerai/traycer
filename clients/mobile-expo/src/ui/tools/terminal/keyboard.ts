import { useEffect, useState } from "react";
import { Dimensions, Keyboard, Platform } from "react-native";

/** The keyboard's height over a screen that reaches the bottom edge. */
export function useKeyboardHeight() {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (Platform.OS !== "ios") return;
    const listener = Keyboard.addListener(
      "keyboardWillChangeFrame",
      (event) => {
        Keyboard.scheduleLayoutAnimation(event);
        // A hidden keyboard keeps its height and moves below the screen.
        setHeight(
          Math.max(
            0,
            Dimensions.get("screen").height - event.endCoordinates.screenY,
          ),
        );
      },
    );
    return () => listener.remove();
  }, []);
  return height;
}
