import { useDiffPreferences } from "../files/preferences";
import { useSizeItem } from "../files/FileScreen";
import type { MenuItem } from "../../shell/bar";

const marks = [
  { value: "bars", title: "Bars" },
  { value: "classic", title: "Classic" },
  { value: "none", title: "None" },
] as const;

/** How diffs are drawn, kept with the app's other settings. */
export function useDiffMenu(): MenuItem[] {
  const [value, patch] = useDiffPreferences();
  const size = useSizeItem();
  return [
    {
      title: "Backgrounds",
      selected: value.backgrounds,
      onPress: () => patch({ backgrounds: !value.backgrounds }),
    },
    {
      title: "Line Numbers",
      selected: value.lineNumbers,
      onPress: () => patch({ lineNumbers: !value.lineNumbers }),
    },
    {
      title: "Word Wrap",
      selected: value.wordWrap,
      onPress: () => patch({ wordWrap: !value.wordWrap }),
    },
    {
      title: "Ignore Whitespace",
      selected: value.ignoreWhitespace,
      onPress: () => patch({ ignoreWhitespace: !value.ignoreWhitespace }),
    },
    {
      title: "Gutter Marks",
      children: marks.map((mark) => ({
        title: mark.title,
        selected: value.indicatorStyle === mark.value,
        onPress: () => patch({ indicatorStyle: mark.value }),
      })),
    },
    size,
  ];
}
