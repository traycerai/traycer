import { createContext, useContext, useMemo } from "react";
import type { TextStyle, ViewStyle } from "react-native";
import { useAppearance } from "../../../appearance";
import type { ElementState, Palette } from "./style";

/** Text styles an element passes to the text below it, as CSS does. */
export const TextStyleContext = createContext<TextStyle>({});

/** Set inside a run of text, where a child draws as part of that run. */
export const InTextContext = createContext(false);

/** What an element sits on: the grouped page, or a card or sheet on it. */
export const SurfaceContext = createContext<"page" | "card">("page");

/** Set where the element above lays its children out in a row. */
export const RowContext = createContext(false);

/**
 * `flex-1` shares out a row's width. In a column of a page, which is as tall
 * as its content, it would leave the element no height.
 */
export function useInPlace(box: ViewStyle): ViewStyle {
  const inRow = useContext(RowContext);
  return useMemo(
    () => (inRow || box.flexBasis !== 0 ? box : { ...box, flexBasis: "auto" }),
    [inRow, box],
  );
}

/** What a list's item starts with. */
export const MarkerContext = createContext<string | null>(null);

/** Set in a page's list of parts, where a button is a row that opens one. */
export const RailContext = createContext(false);

/** A disabled `fieldset` disables every control in it. */
export const DisabledContext = createContext(false);

/** The form around a control; `submit` is what its submit button does. */
export const FormContext = createContext<{ submit: () => void } | null>(null);

/** Why the control below is as it is, in the words of its tooltip. */
export const ReasonContext = createContext<string | null>(null);

const palettes = new WeakMap<object, Palette>();

export function usePalette(): Palette {
  const theme = useAppearance();
  const held = palettes.get(theme);
  if (held !== undefined) return held;
  const palette = { dark: theme.dark, colors: { ...theme.colors } };
  palettes.set(theme, palette);
  return palette;
}

export function useElementState(disabled: boolean): ElementState {
  return {
    disabled: useContext(DisabledContext) || disabled,
    onPage: useContext(SurfaceContext) === "page",
  };
}
