import { useContext, useState } from "react";
import { ScrollView, TextInput, View } from "react-native";
import type { MarkdownEditPreviewProps } from "@/components/markdown-edit-preview";
import { Markdown } from "../../../../chat/Markdown";
import { SurfaceContext, usePalette } from "../context";
import { Tabs, TabsList, TabsTrigger } from "./tabs";

export function MarkdownPreview({ value }: { readonly value: string }) {
  return <Markdown text={value} size="compact" />;
}

/** The page's editor for a markdown file or a script, as a plain text view. */
export function MarkdownEditPreview(props: MarkdownEditPreviewProps) {
  const { value, language, readOnly, showPreview } = props;
  const { colors } = usePalette();
  const surface = useContext(SurfaceContext);
  const [view, setView] = useState("edit");
  const script = language !== "markdown";
  const box = {
    borderRadius: 14,
    borderCurve: "continuous",
    backgroundColor: surface === "page" ? colors.card : colors.fill,
  } as const;
  const editor = (
    <TextInput
      accessibilityLabel={props.ariaLabel}
      testID={props.testId}
      autoCapitalize={script ? "none" : "sentences"}
      autoCorrect={!script}
      spellCheck={false}
      smartInsertDelete={!script}
      editable={!readOnly}
      multiline
      onChangeText={props.onChange}
      placeholder={props.placeholder}
      placeholderTextColor={colors.muted}
      scrollEnabled
      value={value}
      style={[
        box,
        {
          minHeight: 180,
          maxHeight: 420,
          padding: 14,
          color: colors.text,
          fontFamily: "Menlo",
          fontSize: 13,
          lineHeight: 19,
          textAlignVertical: "top",
        },
      ]}
    />
  );
  if (!showPreview) return editor;
  return (
    <View style={{ gap: 12 }}>
      <Tabs value={view} onValueChange={setView}>
        <TabsList aria-label="Editor view">
          <TabsTrigger value="edit">Edit</TabsTrigger>
          <TabsTrigger value="preview">Preview</TabsTrigger>
        </TabsList>
      </Tabs>
      {view === "edit" ? (
        editor
      ) : (
        <ScrollView
          nestedScrollEnabled
          style={[box, { minHeight: 180, maxHeight: 420 }]}
          contentContainerStyle={{ padding: 14 }}
        >
          <MarkdownPreview value={value} />
        </ScrollView>
      )}
    </View>
  );
}
