import type { ComputerClient } from "../../../client";
import { IconButton } from "../../parts";
import { useNavigator } from "../../shell/navigator";
import { openStartTerminals } from "../../tools/terminal";
import { useStartDraftId } from "../drafts/open";
import { useFoldersOf } from "../workspace/folders";

/** Opens the terminals of the computer and folders the start page is set to. */
export function TerminalsButton({ computer }: { computer: ComputerClient }) {
  const navigator = useNavigator();
  const folders = useFoldersOf(useStartDraftId());
  const hostId = folders?.hostId ?? null;
  return folders === null || hostId === null ? null : (
    <IconButton
      symbol="terminal"
      label="Terminals"
      onPress={() =>
        openStartTerminals(navigator, computer, {
          hostId,
          folders: [
            ...folders.rows.filter((row) => row.primary),
            ...folders.rows.filter((row) => !row.primary),
          ].map((row) => row.path),
        })
      }
    />
  );
}
