import { createContext, useContext, type ReactNode } from "react";
import { Pressable } from "react-native";
import { Content } from "../content";
import { usePalette } from "../context";
import { pressedBox, type ElementProps } from "../elements";
import { resolveClasses } from "../style";
import { useOverlay } from "./overlays";
import { Slot } from "./slot";

const OpenContext = createContext<{
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
}>({ open: false, setOpen: () => {} });

export function Collapsible(props: {
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly children?: ReactNode;
}) {
  return (
    <OpenContext.Provider value={useOverlay(props)}>
      <Content row={false} textual={false} lines={undefined} divided={false}>
        {props.children}
      </Content>
    </OpenContext.Provider>
  );
}

export function CollapsibleTrigger({
  asChild,
  ...props
}: ElementProps & { readonly asChild?: boolean }) {
  const { open, setOpen } = useContext(OpenContext);
  const palette = usePalette();
  const { box, lines } = resolveClasses(props.className, palette, {
    disabled: false,
    onPage: false,
  });
  const toggle = () => setOpen(!open);
  if (asChild === true)
    return <Slot {...props} aria-expanded={open} onClick={toggle} />;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      onPress={toggle}
      style={({ pressed }) => [
        { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44 },
        box,
        pressed && pressedBox,
      ]}
    >
      <Content row textual={false} lines={lines} divided={false}>
        {props.children}
      </Content>
    </Pressable>
  );
}

export function CollapsibleContent({ children }: ElementProps) {
  const { open } = useContext(OpenContext);
  return open ? (
    <Content row={false} textual={false} lines={undefined} divided={false}>
      {children}
    </Content>
  ) : null;
}
