import Feather from "@expo/vector-icons/Feather";
import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

export interface DeviceCode {
  code: string;
  url: string;
  verificationUri: string;
  expiresAtMs: number;
}

export function DeviceApproval({
  approval,
  open,
  retry,
  cancel,
}: {
  approval: DeviceCode;
  open: () => void;
  retry: () => void;
  cancel: () => void;
}) {
  const [expanded, setExpanded] = useState(true);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const remaining = Math.max(0, Math.ceil((approval.expiresAtMs - now) / 1000));
  const time =
    Math.floor(remaining / 60) + ":" + String(remaining % 60).padStart(2, "0");
  return (
    <View style={styles.panel}>
      <View style={{ gap: 6 }}>
        <Text style={styles.heading}>Approve in your browser</Text>
        <Text style={styles.description}>
          After you approve, Traycer will continue here.
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        onPress={open}
        style={({ pressed }) => [styles.button, pressed && styles.pressed]}
      >
        <Text style={styles.label}>Open approval page</Text>
        <Feather name="external-link" size={16} color="#09090b" />
      </Pressable>
      <View style={[styles.inset, styles.row]}>
        <View style={styles.line}>
          <ActivityIndicator size="small" color="#bbb" />
          <Text style={styles.small}>Waiting for approval</Text>
        </View>
        <View style={styles.line}>
          <Feather name="clock" size={14} color="#bbb" />
          <Text style={styles.small}>
            {remaining > 0 ? "Expires in " + time : "Code expired"}
          </Text>
        </View>
      </View>
      <View style={styles.inset}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          style={styles.row}
          onPress={() => setExpanded(!expanded)}
        >
          <Text style={styles.small}>Use code instead</Text>
          <Feather
            name={expanded ? "chevron-down" : "chevron-right"}
            size={14}
            color="#bbb"
          />
        </Pressable>
        {expanded && (
          <View style={styles.fields}>
            <View style={{ gap: 4 }}>
              <Text style={styles.small}>Device code</Text>
              <Text selectable style={styles.code}>
                {approval.code}
              </Text>
            </View>
            <View style={{ gap: 4 }}>
              <Text style={styles.small}>Approval address</Text>
              <Text selectable style={styles.address}>
                {approval.verificationUri}
              </Text>
            </View>
          </View>
        )}
      </View>
      <View
        style={[
          styles.line,
          { justifyContent: "space-around", flexWrap: "wrap" },
        ]}
      >
        <Pressable accessibilityRole="button" hitSlop={8} onPress={retry}>
          <Text style={styles.link}>Taking too long? Start over</Text>
        </Pressable>
        <Pressable accessibilityRole="button" hitSlop={8} onPress={cancel}>
          <Text style={styles.link}>Cancel</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    gap: 16,
    padding: 20,
    backgroundColor: "rgba(255,255,255,.075)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,.15)",
    borderRadius: 8,
  },
  heading: {
    fontSize: 17,
    fontFamily: "Figtree_500Medium",
    color: "#fff",
    textAlign: "center",
  },
  description: {
    fontSize: 14,
    lineHeight: 20,
    color: "#ccc",
    textAlign: "center",
    fontFamily: "Figtree_400Regular",
  },
  button: {
    minHeight: 44,
    borderRadius: 6,
    padding: 8,
    flexDirection: "row",
    gap: 6,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "white",
  },
  pressed: { opacity: 0.8 },
  label: { fontSize: 14, fontFamily: "Figtree_500Medium", color: "#09090b" },
  inset: {
    backgroundColor: "rgba(0,0,0,.18)",
    borderColor: "rgba(255,255,255,.1)",
    borderWidth: 1,
    borderRadius: 6,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 6,
  },
  line: { flexDirection: "row", alignItems: "center", gap: 5 },
  small: {
    color: "rgba(255,255,255,.72)",
    fontFamily: "Figtree_500Medium",
    fontSize: 12,
    fontVariant: ["tabular-nums"],
  },
  fields: {
    borderTopColor: "rgba(255,255,255,.1)",
    borderTopWidth: 1,
    gap: 12,
    padding: 12,
  },
  code: {
    fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
    color: "white",
    letterSpacing: 1,
    fontSize: 17,
  },
  address: { color: "white", fontSize: 14, fontFamily: "Figtree_400Regular" },
  link: {
    fontSize: 13,
    color: "rgba(255,255,255,.86)",
    fontFamily: "Figtree_500Medium",
    paddingVertical: 6,
  },
});
