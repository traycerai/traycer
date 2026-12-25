import { getBasename } from "@/lib/path/cross-platform-path";
import { useMemo, useState } from "react";
import { View } from "react-native";
import { common } from "../../appearance";
import { EmptyState, SkeletonRows } from "../../parts";
import { useBar } from "../../shell/bar";
import { FindBar, useFind } from "../files/FindBar";
import { useLoad } from "../files/load";
import { DiffList, rowText } from "./DiffRows";
import { parsePatch } from "./lines";
import { Truncated } from "./Truncated";
import { useDiffMenu } from "./useDiffMenu";

/** A diff that comes as patch text, such as one from a chat. */
export function PatchScreen({
  path,
  load,
}: {
  path: string;
  load: () => Promise<{ patch: string; truncated: boolean }>;
}) {
  const [read] = useState(() => load);
  const { result, reload } = useLoad({
    remote: null,
    subject: path,
    revision: 0,
    recent: null,
    load: read,
  });
  const patch = result.status === "ready" ? result.data.patch : "";
  const rows = useMemo(() => parsePatch(patch), [patch]);
  const texts = useMemo(() => rows.map(rowText), [rows]);
  const find = useFind(texts);
  const menu = useDiffMenu();
  useBar({
    title: getBasename(path),
    right: [
      {
        label: "Diff options",
        symbol: "ellipsis",
        menu: [
          {
            title: "Find in Diff",
            symbol: "magnifyingglass",
            disabled: rows.length === 0,
            onPress: find.start,
          },
          { title: "", inline: true, children: menu },
        ],
      },
    ],
  });
  if (result.status === "loading") return <SkeletonRows count={10} />;
  if (result.status === "error")
    return (
      <EmptyState
        symbol="exclamationmark.triangle"
        title="Couldn’t load this diff"
        detail={result.message}
        action={{ label: "Retry", onPress: reload }}
      />
    );
  if (rows.length === 0)
    return <EmptyState symbol="plus.forwardslash.minus" title="No changes" />;
  return (
    <View style={common.fill}>
      {result.data.truncated && <Truncated bytes={null} onLoadFull={null} />}
      <DiffList
        rows={rows}
        path={path}
        find={find}
        header={null}
        onOpenGap={null}
        onLine={null}
        onRefresh={null}
      />
      <FindBar find={find} label="Find in diff" note={null} />
    </View>
  );
}
