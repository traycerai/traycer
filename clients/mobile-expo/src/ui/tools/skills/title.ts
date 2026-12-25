import { useNavigation } from "@react-navigation/native";
import { useLayoutEffect } from "react";

/** Titles the page once what it is about is known, as when it was opened by id. */
export function usePageTitle(title: string | null): void {
  const navigation = useNavigation();
  useLayoutEffect(() => {
    if (title !== null) navigation.setOptions({ title });
  }, [navigation, title]);
}
