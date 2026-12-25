import { getBasename } from "@/lib/path/cross-platform-path";
import { getIcon } from "material-file-icons";
import { memo } from "react";
import { SvgXml } from "react-native-svg";

/** The same icon a file has in the desktop app. */
export const FileIcon = memo(function FileIcon({
  path,
  size,
}: {
  path: string;
  size: number;
}) {
  return (
    <SvgXml
      xml={getIcon(getBasename(path) || path).svg}
      width={size}
      height={size}
      accessibilityElementsHidden
    />
  );
});
