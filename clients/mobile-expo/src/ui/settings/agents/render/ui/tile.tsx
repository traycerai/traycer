import {
  isValidElement,
  useContext,
  useMemo,
  type ReactElement,
  type ReactNode,
} from "react";
import { Pressable, View } from "react-native";
import { Content, flatten } from "../content";
import {
  SurfaceContext,
  TextStyleContext,
  useElementState,
  usePalette,
} from "../context";
import { resolveClasses } from "../style";
import { LabelContext, type Held, type LabelProps } from "./label";
import { RadioGroupItem } from "./toggles";

const isRadio = (node: ReactNode): node is ReactElement =>
  isValidElement(node) && node.type === RadioGroupItem;

/** One choice of a few: a card that presses the radio in its corner. */
export function ChoiceTile({ className, children }: LabelProps) {
  const palette = usePalette();
  const held = useMemo<Held>(() => ({ press: null }), []);
  const surface = useContext(SurfaceContext);
  const resolved = resolveClasses(className, palette, useElementState(false));
  const items = flatten(children);
  return (
    <LabelContext.Provider value={held}>
      <Pressable
        accessible={false}
        onPress={() => held.press?.()}
        style={[
          {
            gap: 6,
            padding: 16,
            borderRadius: 22,
            borderCurve: "continuous",
            backgroundColor:
              surface === "page" ? palette.colors.card : palette.colors.fill,
          },
          resolved.box,
        ]}
      >
        <SurfaceContext.Provider value="card">
          <Content
            row={false}
            textual={false}
            lines={undefined}
            divided={false}
          >
            {items.filter((item) => !isRadio(item))}
          </Content>
          <View style={{ position: "absolute", top: 16, right: 16 }}>
            {items.filter(isRadio)}
          </View>
        </SurfaceContext.Provider>
      </Pressable>
    </LabelContext.Provider>
  );
}

export function ChoiceTileTitle({ children }: LabelProps) {
  const above = useContext(TextStyleContext);
  const text = useMemo(
    () => ({ ...above, fontSize: 17, lineHeight: 22 }),
    [above],
  );
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingRight: 30,
      }}
    >
      <TextStyleContext.Provider value={text}>
        <Content row textual={false} lines={undefined} divided={false}>
          {children}
        </Content>
      </TextStyleContext.Provider>
    </View>
  );
}

function Secondary({ children }: { children: ReactNode }) {
  const { colors } = usePalette();
  const above = useContext(TextStyleContext);
  const text = useMemo(
    () => ({ ...above, color: colors.muted, fontSize: 13, lineHeight: 18 }),
    [above, colors],
  );
  return (
    <TextStyleContext.Provider value={text}>
      <View style={{ gap: 4 }}>
        <Content row={false} textual={false} lines={undefined} divided={false}>
          {children}
        </Content>
      </View>
    </TextStyleContext.Provider>
  );
}

export function ChoiceTileDescription({ children }: LabelProps) {
  return <Secondary>{children}</Secondary>;
}

export function ChoiceTileFooter({ children }: LabelProps) {
  return flatten(children).length === 0 ? null : (
    <Secondary>{children}</Secondary>
  );
}
