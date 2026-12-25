import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import { Pressable } from "react-native";
import { CollectContext } from "../collect";
import { Content, Gathered, flatten } from "../content";
import { TextStyleContext, useElementState, usePalette } from "../context";
import { resolveClasses } from "../style";

/** What a press on a field's label does: the control's own press. */
const pressById = new Map<string, () => void>();

export interface Held {
  press: (() => void) | null;
}
export const LabelContext = createContext<Held | null>(null);

/** Lets the label around or beside this control press it. */
export function useLabelled(id: string | undefined, press: () => void): void {
  const label = useContext(LabelContext);
  const latest = useRef(press);
  latest.current = press;
  useEffect(() => {
    const run = () => latest.current();
    if (label !== null) label.press = run;
    if (id !== undefined) pressById.set(id, run);
    return () => {
      if (label !== null && label.press === run) label.press = null;
      if (id !== undefined && pressById.get(id) === run) pressById.delete(id);
    };
  }, [label, id]);
}

export interface LabelProps {
  readonly className?: string;
  readonly children?: ReactNode;
  readonly htmlFor?: string;
  readonly variant?: string;
  readonly size?: string;
}

/** A label, or a tile, that presses the control it names. */
export function Label({ className, children, htmlFor, variant }: LabelProps) {
  const palette = usePalette();
  const state = useElementState(false);
  const above = useContext(TextStyleContext);
  const resolved = resolveClasses(className, palette, state);
  const held = useMemo<Held>(() => ({ press: null }), []);
  const text = useMemo(
    () => ({
      ...above,
      color: variant === "muted" ? palette.colors.muted : above.color,
      ...resolved.text,
    }),
    [above, variant, palette, resolved.text],
  );
  const collecting = useContext(CollectContext) !== null;
  if (resolved.hidden) return null;
  if (collecting) return <Gathered items={flatten(children)} />;
  const row = resolved.box.flexDirection !== "column";
  return (
    <LabelContext.Provider value={held}>
      <Pressable
        accessible={false}
        onPress={() => {
          (htmlFor === undefined ? held.press : pressById.get(htmlFor))?.();
        }}
        style={[
          { gap: 8, flexShrink: 1 },
          row && { flexDirection: "row", alignItems: "center" },
          resolved.box,
        ]}
      >
        <TextStyleContext.Provider value={text}>
          <Content
            row={row}
            textual={false}
            lines={resolved.lines}
            divided={false}
          >
            {children}
          </Content>
        </TextStyleContext.Provider>
      </Pressable>
    </LabelContext.Provider>
  );
}
