import { useEffect, useRef, type ReactNode } from "react";
import { ActionSheetIOS, Platform, View } from "react-native";
import { Run, linesOf } from "../content";
import { usePalette } from "../context";
import { Button } from "./button";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "./overlays";

interface Props {
  readonly children?: ReactNode;
  readonly onFocusReturnComplete?: () => void;
  readonly onPresent?: () => void;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly description: ReactNode;
  readonly cascadeSummary: string | null;
  readonly cascadeNestedUnder?: "it" | "them";
  readonly actionLabel: string;
  readonly isPending: boolean;
  readonly dismissableWhilePending?: boolean;
  readonly blockedReason: string | null;
  readonly onConfirm: () => void;
}

const cascade = (props: Props): string | null =>
  props.cascadeSummary === null
    ? null
    : `This will also delete ${props.cascadeSummary} nested under ${props.cascadeNestedUnder ?? "it"}.`;

/**
 * The system's action sheet, with the action in red. A question that holds a
 * control, or that cannot be answered yet, needs a sheet of its own.
 */
export function ConfirmDestructiveDialog(props: Props) {
  const words = linesOf(props.description).join("\n\n");
  const plain =
    Platform.OS === "ios" &&
    (props.children === undefined || props.children === null) &&
    (props.blockedReason === null || props.blockedReason.length === 0) &&
    (words.length > 0 || props.description === null);
  if (!props.open) return null;
  return plain ? (
    <Asked {...props} words={words} />
  ) : (
    <Sheet {...props} words={words} />
  );
}

function Asked(props: Props & { words: string }) {
  const latest = useRef(props);
  latest.current = props;
  const { isPending } = props;
  const answered = useRef(false);
  useEffect(() => {
    let live = true;
    const { title, words, actionLabel } = latest.current;
    latest.current.onPresent?.();
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title,
        message: [words, cascade(latest.current)].filter(Boolean).join("\n\n"),
        options: [actionLabel, "Cancel"],
        destructiveButtonIndex: 0,
        cancelButtonIndex: 1,
      },
      (index) => {
        if (!live) return;
        if (index === 0) {
          answered.current = true;
          latest.current.onConfirm();
        } else {
          latest.current.onOpenChange(false);
          latest.current.onFocusReturnComplete?.();
        }
      },
    );
    return () => {
      live = false;
      if (!answered.current) ActionSheetIOS.dismissActionSheet();
    };
  }, []);
  // The action sheet is gone once it is answered, so an action that ends
  // without the page closing the question closes it here.
  const ran = useRef(false);
  useEffect(() => {
    if (isPending) ran.current = true;
    else if (ran.current && answered.current)
      latest.current.onOpenChange(false);
  }, [isPending]);
  return null;
}

function Sheet(props: Props & { words: string }) {
  const { colors } = usePalette();
  const { blockedReason, isPending } = props;
  const locked = isPending && props.dismissableWhilePending !== true;
  const extra = cascade(props);
  const quiet = { color: colors.muted, fontSize: 15, lineHeight: 20 };
  return (
    <Dialog open onOpenChange={locked ? undefined : props.onOpenChange}>
      <DialogContent
        closeDisabled={locked}
        onOpenAutoFocus={() => props.onPresent?.()}
        onFocusReturnComplete={props.onFocusReturnComplete}
      >
        <DialogTitle>{props.title}</DialogTitle>
        <View style={{ gap: 10 }}>
          {props.description !== null && (
            <Run style={quiet} lines={undefined}>
              {props.words.length > 0 ? props.words : props.description}
            </Run>
          )}
          {extra !== null && (
            <Run style={quiet} lines={undefined}>
              {extra}
            </Run>
          )}
          {blockedReason !== null && blockedReason.length > 0 && (
            <Run style={{ color: colors.danger }} lines={undefined}>
              {blockedReason}
            </Run>
          )}
        </View>
        {props.children}
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            disabled={locked}
            onClick={() => props.onOpenChange(false)}
          >
            {isPending && !locked ? "Close" : "Cancel"}
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={blockedReason !== null || isPending}
            onClick={props.onConfirm}
          >
            {props.actionLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
