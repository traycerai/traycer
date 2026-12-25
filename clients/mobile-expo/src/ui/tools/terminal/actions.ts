import * as Clipboard from "expo-clipboard";
import { Alert } from "react-native";
import type { MenuItem } from "../../shell/bar";
import type { SwipeAction } from "../../shell/rows";
import { toast } from "../../shell/toast";
import type { Remote, TerminalAuthority, TerminalRow } from "./authority";

interface Target {
  authority: TerminalAuthority;
  row: TerminalRow;
  /** Reaches the row's own computer, which may not be the connected one. */
  owner: () => Promise<Remote>;
}

function askName(target: Target, name: string) {
  async function rename(title: string) {
    try {
      await target.authority.rename(target.row, title, await target.owner());
    } catch {
      toast({
        tone: "error",
        message: "Couldn’t rename the terminal.",
        action: { label: "Try again", onPress: () => void rename(title) },
      });
    }
  }
  Alert.prompt(
    "Rename terminal",
    undefined,
    [
      { text: "Cancel", style: "cancel" },
      {
        text: "Rename",
        onPress: (text: string | undefined) => {
          const title = text?.trim() ?? "";
          if (title && title !== name) void rename(title);
        },
      },
    ],
    "plain-text",
    name,
  );
}

async function end({ authority, row, owner }: Target) {
  try {
    await authority.end(row, await owner());
  } catch {
    toast({ tone: "error", message: "Couldn’t close the terminal." });
  }
}

type TerminalAction = MenuItem & SwipeAction;
export interface TerminalActions {
  copy: MenuItem;
  /** Null for a viewer, like `close`. */
  rename: TerminalAction | null;
  close: TerminalAction | null;
}

/** Rename, Copy ID and Close, for a list row and an open terminal alike. */
export function terminalActions({
  name,
  canMutate,
  viewer,
  ...target
}: Target & {
  name: string;
  canMutate: boolean;
  /** The person can look at this task but not change it. */
  viewer: boolean;
}): TerminalActions {
  const { authority, row } = target;
  const known = authority.capability().status;
  const usable = row.durable
    ? known === "capable" && canMutate
    : known === "legacy" || (known === "capable" && canMutate);
  return {
    copy: {
      title: "Copy ID",
      symbol: "doc.on.doc",
      onPress: () => {
        void Clipboard.setStringAsync(row.session.sessionId).then(
          () => toast({ message: "Copied", tone: "success" }),
          () => toast({ message: "Couldn’t copy the ID.", tone: "error" }),
        );
      },
    },
    rename: viewer
      ? null
      : {
          title: "Rename",
          symbol: "pencil",
          disabled: !usable,
          onPress: () => askName(target, name),
        },
    close: viewer
      ? null
      : {
          title: "Close",
          symbol: "xmark",
          destructive: true,
          disabled: row.durable ? !usable : known === "unknown",
          onPress: () => void end(target),
        },
  };
}
