import { useEffect, useState } from "react";
import { Dimensions, Keyboard } from "react-native";

export interface KeyboardPlace {
  readonly open: boolean;
  readonly transitioning: boolean;
  /** How far it reaches up from the bottom of the screen. */
  readonly height: number;
}
const CLOSED: KeyboardPlace = { open: false, transitioning: false, height: 0 };

export function useKeyboard(): KeyboardPlace {
  const [place, setPlace] = useState(CLOSED);
  useEffect(() => {
    const listeners = [
      Keyboard.addListener("keyboardWillChangeFrame", ({ endCoordinates }) => {
        // A hidden keyboard keeps its height and moves below the screen.
        const height = Math.max(
          0,
          Dimensions.get("screen").height - endCoordinates.screenY,
        );
        setPlace({ open: height > 0, transitioning: true, height });
      }),
      Keyboard.addListener("keyboardDidChangeFrame", () =>
        setPlace((held) =>
          held.transitioning ? { ...held, transitioning: false } : held,
        ),
      ),
    ];
    return () => {
      for (const listener of listeners) listener.remove();
    };
  }, []);
  return place;
}
