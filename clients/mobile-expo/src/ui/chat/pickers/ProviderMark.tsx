import { memo } from "react";
import { SvgXml } from "react-native-svg";
import marks from "../../../assets/provider-marks.json";
import { useAppearance } from "../../appearance";
import { Symbol } from "../../parts";

const logos = new Map(Object.entries(marks));

/** A provider's logo, in the text colour where the logo has one colour. */
export const ProviderMark = memo(function ProviderMark({
  id,
  size,
}: {
  id: string;
  size: number;
}) {
  const { colors } = useAppearance();
  const logo = logos.get(id);
  return logo === undefined ? (
    <Symbol name="cpu" size={size} color={colors.text} />
  ) : (
    <SvgXml xml={logo} width={size} height={size} color={colors.text} />
  );
});
