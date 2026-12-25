import { useContext, useLayoutEffect, type ReactNode } from "react";
import { View, type ViewStyle } from "react-native";
import {
  DisabledContext,
  FormContext,
  ReasonContext,
  TextStyleContext,
} from "../context";
import { usePageBar } from "../page";

/**
 * What a page keeps in view at its foot. The page draws it under its scroll,
 * outside the elements above it here, so what those pass down goes along.
 */
export function Foot({
  box,
  children,
}: {
  box: ViewStyle;
  children: ReactNode;
}) {
  const bar = usePageBar();
  const disabled = useContext(DisabledContext);
  const form = useContext(FormContext);
  const reason = useContext(ReasonContext);
  const text = useContext(TextStyleContext);
  useLayoutEffect(() =>
    bar?.setFooter(
      <DisabledContext.Provider value={disabled}>
        <FormContext.Provider value={form}>
          <ReasonContext.Provider value={reason}>
            <TextStyleContext.Provider value={text}>
              <View style={arranged(box)}>{children}</View>
            </TextStyleContext.Provider>
          </ReasonContext.Provider>
        </FormContext.Provider>
      </DisabledContext.Provider>,
    ),
  );
  return null;
}

/** How `box` lays out what it holds, without the look of a floating bar. */
const arranged = ({
  flexDirection,
  flexWrap,
  alignItems,
  justifyContent,
  gap,
}: ViewStyle): ViewStyle => ({
  flexDirection,
  flexWrap,
  alignItems,
  justifyContent,
  gap,
});
