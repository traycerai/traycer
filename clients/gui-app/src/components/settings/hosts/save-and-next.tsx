import { useEffect, useRef, type ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { altLabel, altSpokenLabel } from "@/lib/keybindings/platform";
import { useHostsListNavigation } from "@/components/settings/hosts/hosts-list-navigation";

export interface SaveAndNextButtonProps {
  /** Whether the host with this id has the field being edited; the button shows only when the next host in the list does. */
  readonly hasField: (hostId: string) => boolean;
  readonly disabled: boolean;
  /** Saves the current host's draft; resolves true when the write settled and the cache is updated, false to stay. */
  readonly save: () => Promise<boolean>;
}

interface AdvancePress {
  readonly fromHostId: string;
  readonly toHostId: string;
}

interface AdvanceResult {
  readonly saved: boolean;
  readonly press: AdvancePress;
}

/**
 * "Save and next → <host> ⌥↓": saves, then moves to the next host in the list as shown. Also owns the Alt+ArrowDown handling.
 *
 * The next host is read when the press happens, before the save: a save that
 * undoes the host's last difference leaves it in the Differs list only by
 * being kept there, and reading the list afterwards could skip a host. One
 * save at a time, claimed at the press; the page moves only once that save
 * has settled, and stays on the host when it did not or when another host
 * was chosen while it ran.
 */
export function SaveAndNextButton(props: SaveAndNextButtonProps): ReactNode {
  const navigation = useHostsListNavigation();
  const write = useWriteSlot<"save-and-next">();
  const currentHostId = navigation?.currentHostId ?? null;
  const candidate =
    navigation === null || currentHostId === null
      ? null
      : navigation.readNextHostId(currentHostId);
  const nextHostId =
    candidate !== null && props.hasField(candidate) ? candidate : null;
  const mutation = usePressCapturedMutation<
    AdvanceResult,
    unknown,
    AdvancePress,
    null
  >(() => null, {
    mutationFn: async (press) => {
      let saved = false;
      try {
        saved = await props.save();
      } catch {
        saved = false;
      }
      return { saved, press };
    },
  });
  const pending = write.holder !== null;
  const press = (): void => {
    if (props.disabled || currentHostId === null || nextHostId === null) {
      return;
    }
    const release = write.take("save-and-next");
    if (release === null) return;
    void mutation
      .mutateAsync({ fromHostId: currentHostId, toHostId: nextHostId })
      .then((result) => {
        if (!result.saved || navigation === null) return;
        // A click during the save has already noted the later host.
        if (navigation.readCurrentHostId() !== result.press.fromHostId) return;
        navigation.selectHost(result.press.toHostId);
      })
      .catch(() => undefined)
      .finally(release);
  };
  const pressRef = useRef(press);
  useEffect(() => {
    pressRef.current = press;
  });
  const shown = navigation !== null && nextHostId !== null;
  useEffect(() => {
    if (!shown) return undefined;
    return navigation.registerAdvance(() => pressRef.current());
  }, [shown, navigation]);
  if (!shown) return null;
  const chord = `${altLabel()}↓`;
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-disabled={props.disabled || pending ? true : undefined}
      aria-keyshortcuts="Alt+ArrowDown"
      aria-label={`Save and next, ${navigation.hostLabel(nextHostId)}, ${altSpokenLabel()} Down`}
      onClick={press}
      data-testid="hosts-save-and-next"
    >
      {pending ? (
        <AgentSpinningDots
          className={undefined}
          testId="hosts-save-and-next-pending"
          variant={undefined}
        />
      ) : null}
      Save and next
      <ArrowRight aria-hidden />
      <span className="min-w-0 truncate font-semibold">
        {navigation.hostLabel(nextHostId)}
      </span>
      <Kbd>{chord}</Kbd>
    </Button>
  );
}
