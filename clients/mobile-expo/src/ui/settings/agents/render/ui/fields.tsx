import type { ReactNode } from "react";
import { createContext, useContext } from "react";
import { View } from "react-native";
import { Content } from "../content";
import { usePalette } from "../context";
import { TextField, type ElementProps } from "../elements";
import { layoutOf, resolveClasses } from "../style";
import { Button, type ButtonProps } from "./button";

export { Label } from "./label";

/** Set inside a group, whose box is the field. */
const GroupContext = createContext(false);

export function Input(props: ElementProps) {
  const plain = useContext(GroupContext);
  if (props.type === "file") return null;
  return <TextField {...props} multiline={false} plain={plain} />;
}

export function Textarea({
  font,
  ...props
}: ElementProps & { readonly font?: string }) {
  const plain = useContext(GroupContext);
  return (
    <TextField
      {...props}
      className={
        font === "mono" || font === "code"
          ? `font-mono ${props.className ?? ""}`
          : props.className
      }
      multiline
      plain={plain}
    />
  );
}

export function InputGroup({
  className,
  children,
}: {
  readonly className?: string;
  readonly children?: ReactNode;
}) {
  const palette = usePalette();
  const { box } = resolveClasses(className, palette, {
    disabled: false,
    onPage: false,
  });
  return (
    <GroupContext.Provider value>
      <View
        style={[
          {
            flexDirection: "row",
            alignItems: "center",
            alignSelf: "stretch",
            gap: 8,
            minHeight: 44,
            paddingHorizontal: 12,
            borderRadius: 12,
            borderCurve: "continuous",
            backgroundColor: palette.colors.fill,
          },
          layoutOf(box),
        ]}
      >
        <Content row textual={false} lines={1} divided={false}>
          {children}
        </Content>
      </View>
    </GroupContext.Provider>
  );
}

export function InputGroupAddon({
  children,
}: {
  readonly children?: ReactNode;
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        flexShrink: 0,
      }}
    >
      <Content row textual={false} lines={1} divided={false}>
        {children}
      </Content>
    </View>
  );
}

export function InputGroupButton(props: ButtonProps) {
  return (
    <Button {...props} variant={props.variant ?? "ghost"} size="icon-xs" />
  );
}

export const InputGroupInput = Input;
export const InputGroupTextarea = Textarea;
export const InputGroupText = InputGroupAddon;
