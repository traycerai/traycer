import { FlatList, StyleSheet, View } from "react-native";
import { Row } from "../../parts";
import { useNavigator, type Navigator } from "../../shell/navigator";
import type { PdfHeading } from "./viewer/native";

const DEEPEST_INDENT = 5;

interface OutlineProps {
  readonly headings: readonly PdfHeading[];
  readonly onSelect: (index: number) => void;
}

export function openOutline(
  go: Pick<Navigator, "present">,
  props: OutlineProps,
): void {
  go.present({
    title: "Contents",
    detents: "half",
    render: () => <Outline {...props} />,
  });
}

function Outline({ headings, onSelect }: OutlineProps) {
  const go = useNavigator();
  return (
    <FlatList
      data={headings}
      keyExtractor={(_, index) => String(index)}
      contentContainerStyle={styles.list}
      renderItem={({ item, index }) => (
        <View
          style={{ paddingLeft: 16 * Math.min(item.depth, DEEPEST_INDENT) }}
        >
          <Row
            title={item.title}
            onPress={() => {
              onSelect(index);
              go.back();
            }}
          />
        </View>
      )}
    />
  );
}

const styles = StyleSheet.create({ list: { paddingBottom: 32 } });
