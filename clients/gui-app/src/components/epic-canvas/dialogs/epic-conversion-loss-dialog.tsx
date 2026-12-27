import { useState, type ReactNode } from "react";
import type {
  EpicConversionLoss,
  EpicConversionLossItem,
} from "@traycer/protocol/host/epic/status-subscribe";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useLessonComesFirst } from "@/components/migration-lesson/lesson-visits";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useAuthStore } from "@/stores/auth/auth-store";

export interface EpicConversionLossDialogProps {
  readonly epicId: string;
}

export interface EpicConversionLossDialogViewProps {
  readonly conversionLoss: EpicConversionLoss;
  readonly onClose: () => void;
}

const SEEN_KEY_PREFIX = "traycer:conversion-loss-seen:v1:";

const KIND_LABELS: Record<EpicConversionLossItem["kind"], string> = {
  document: "Document",
  canvas: "Canvas",
  file: "File",
};

function conversionLossSeenStorageKey(
  userId: string | null,
  epicId: string,
): string {
  return `${SEEN_KEY_PREFIX}${userId ?? "anonymous"}:${epicId}`;
}

/** One entry for each item closed, so two items of one name count as two. */
function seenKey(item: EpicConversionLossItem): string {
  return JSON.stringify([item.kind, item.name]);
}

/** Null for a task closed as a whole, before items were recorded one by one:
 * it stays closed. */
function readSeenItems(storageKey: string): readonly string[] | null {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (raw === "1") return null;
    const stored: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(stored)
      ? stored.filter((entry) => typeof entry === "string")
      : [];
  } catch {
    return [];
  }
}

function writeSeenItems(storageKey: string, items: readonly string[]): void {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(items));
  } catch {
    // Ignore restricted storage environments; session state still dismisses it.
  }
}

function unseenItems(
  items: readonly EpicConversionLossItem[],
  seen: readonly string[],
): EpicConversionLossItem[] {
  const left = [...seen];
  return items.filter((item) => {
    const at = left.indexOf(seenKey(item));
    if (at === -1) return true;
    left.splice(at, 1);
    return false;
  });
}

function LossGroup(props: {
  readonly heading: string;
  readonly items: readonly EpicConversionLossItem[];
  readonly testId: string;
}): ReactNode {
  if (props.items.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5" data-testid={props.testId}>
      <h3 className="text-ui-xs font-medium text-muted-foreground">
        {props.heading}
      </h3>
      <ul className="flex flex-col gap-1">
        {props.items.map((item, index) => (
          <li
            key={`${item.kind}:${item.name}:${String(index)}`}
            className="flex min-w-0 items-baseline justify-between gap-4 pl-2.5"
            data-testid="epic-conversion-loss-item"
          >
            <span className="min-w-0 truncate text-ui-sm text-foreground">
              {item.name}
            </span>
            <span className="shrink-0 text-ui-xs text-muted-foreground">
              {KIND_LABELS[item.kind]}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function EpicConversionLossDialogView(
  props: EpicConversionLossDialogViewProps,
): ReactNode {
  const olderItems = props.conversionLoss.items.filter(
    (item) => item.why === "older",
  );
  const partialItems = props.conversionLoss.items.filter(
    (item) => item.why === "partial",
  );
  const lostItems = props.conversionLoss.items.filter(
    (item) => item.why === "lost",
  );
  if (props.conversionLoss.items.length === 0) return null;

  const handleOpenChange = (nextOpen: boolean): void => {
    if (!nextOpen) props.onClose();
  };

  return (
    <Dialog open onOpenChange={handleOpenChange}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="flex flex-col sm:max-w-md"
        data-testid="epic-conversion-loss-dialog"
      >
        <DialogHeader>
          <DialogTitle>Some items weren&apos;t fully recovered</DialogTitle>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
          <LossGroup
            heading="Earlier version used"
            items={olderItems}
            testId="epic-conversion-loss-group-older"
          />
          <LossGroup
            heading="Some parts missing"
            items={partialItems}
            testId="epic-conversion-loss-group-partial"
          />
          <LossGroup
            heading="Couldn't be recovered"
            items={lostItems}
            testId="epic-conversion-loss-group-lost"
          />
          {props.conversionLoss.more > 0 ? (
            <p
              className="pl-2.5 text-ui-xs text-muted-foreground"
              data-testid="epic-conversion-loss-more"
            >
              and {props.conversionLoss.more} more
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button
            type="button"
            onClick={props.onClose}
            data-testid="epic-conversion-loss-close"
          >
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Lists, after a converted task opens, the items for which the conversion had
 * to use an earlier version, lost parts or could not recover anything. Each is
 * listed once per person on this device: the computer can add items of its own
 * after the server's, also after the list was closed.
 */
export function EpicConversionLossDialog(
  props: EpicConversionLossDialogProps,
): ReactNode {
  const migrationStatus = useEpicStore((state) => state.migration.status);
  const conversionLoss = useEpicStore((state) => state.conversionLoss);
  const lessonComesFirst = useLessonComesFirst(
    migrationStatus === "idle" && conversionLoss !== null,
  );
  const viewerUserId = useAuthStore(
    (state) => state.contextMetadata?.userId ?? state.profile?.userId ?? null,
  );
  const storageKey = conversionLossSeenStorageKey(viewerUserId, props.epicId);
  const [closed, setClosed] = useState<{
    readonly storageKey: string;
    readonly seen: readonly string[];
  } | null>(null);

  if (migrationStatus !== "idle" || lessonComesFirst || conversionLoss === null)
    return null;
  const seen =
    closed?.storageKey === storageKey ? closed.seen : readSeenItems(storageKey);
  if (seen === null) return null;
  const items = unseenItems(conversionLoss.items, seen);
  if (items.length === 0) return null;

  const handleClose = (): void => {
    const next = [...seen, ...items.map(seenKey)];
    writeSeenItems(storageKey, next);
    setClosed({ storageKey, seen: next });
  };

  return (
    <EpicConversionLossDialogView
      conversionLoss={{ items, more: conversionLoss.more }}
      onClose={handleClose}
    />
  );
}
