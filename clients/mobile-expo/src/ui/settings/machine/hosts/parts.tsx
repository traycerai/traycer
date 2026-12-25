import { View } from "react-native";
import type { HostListRowItem } from "@/components/settings/hosts/hosts-page-model";
import type { SFSymbol } from "expo-symbols";
import { useAppearance } from "../../../appearance";
import { Row, Symbol } from "../../controls";

export type DotTone = HostListRowItem["dotTone"];

export function Dot({ tone }: { tone: DotTone }) {
  const { colors, dark } = useAppearance();
  const color =
    tone === "online"
      ? colors.success
      : tone === "idle"
        ? dark
          ? "#d8a02e"
          : "#b7791f"
        : colors.border;
  return (
    <View
      style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }}
    />
  );
}

export function hostSymbol(host: {
  readonly kind: "computer" | "sandbox";
  readonly platformLabel: string | null;
}): SFSymbol {
  if (host.kind === "sandbox") return "shippingbox";
  return host.platformLabel === "macOS" ? "laptopcomputer" : "desktopcomputer";
}

/** A computer or sandbox in a list: its status, name and pending update. */
export function HostRow({
  host,
  status,
  onPress,
}: {
  host: HostListRowItem;
  /** Said instead of the host's own status word. */
  status: string | null;
  onPress: () => void;
}) {
  const { colors } = useAppearance();
  const word = status ?? host.statusWord;
  const update =
    status === null && host.canUpdate
      ? host.latestAvailableVersion === null
        ? "Update available"
        : `Can update to ${host.latestAvailableVersion}`
      : null;
  return (
    <Row
      label={host.displayLabel}
      detail={[word, update].filter(Boolean).join(" · ")}
      symbol={hostSymbol(host)}
      onPress={onPress}
    >
      {update !== null && (
        <Symbol name="arrow.up.circle" size={18} color={colors.muted} />
      )}
      <Dot tone={host.dotTone} />
    </Row>
  );
}
