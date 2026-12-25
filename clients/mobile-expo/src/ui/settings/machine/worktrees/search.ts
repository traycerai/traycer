import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useEffect, useLayoutEffect, useRef } from "react";
import type { SearchBarCommands } from "react-native-screens";
import { useWorktreesSettingsViewStore } from "@/stores/settings/worktrees-settings-view-store";
import type { Routes } from "../../frame";

/** The page's search field, which opens with the text of the last visit. */
export function useKeptSearch(): string {
  const navigation = useNavigation<NativeStackNavigationProp<Routes>>();
  const bar = useRef<SearchBarCommands>(null);
  const search = useWorktreesSettingsViewStore((state) => state.searchText);
  const setSearch = useWorktreesSettingsViewStore(
    (state) => state.setSearchText,
  );
  useLayoutEffect(() => {
    navigation.setOptions({
      headerSearchBarOptions: {
        ref: bar,
        placeholder: "Search worktrees",
        placement: "stacked",
        hideWhenScrolling: false,
        autoCapitalize: "none",
        onChangeText: (event) => setSearch(event.nativeEvent.text),
        onCancelButtonPress: () => setSearch(""),
      },
    });
  }, [navigation, setSearch]);
  useEffect(() => {
    const { searchText } = useWorktreesSettingsViewStore.getState();
    if (searchText === "") return;
    // The field only takes text once the navigation bar has drawn it.
    const frame = requestAnimationFrame(() => {
      // Never filter by a text the person cannot see.
      if (bar.current === null) setSearch("");
      else bar.current.setText(searchText);
    });
    return () => cancelAnimationFrame(frame);
  }, [setSearch]);
  return search;
}
