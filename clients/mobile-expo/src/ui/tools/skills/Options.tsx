import type { SkillSettingOption } from "@/components/settings/skill-store/skill-dialog-words";
import type { SkillSetting } from "@/lib/skill-store/skill-store-answers";
import { skillModeLabel } from "@/lib/skill-store/skill-store-words";
import { Group, Row } from "../../settings/controls";
import { useSkillPages } from "./scope";

/** What a skill can be set to, each with what it means. */
export function Options<S extends SkillSetting>({
  options,
  value,
  disabled,
  onPick,
}: {
  options: readonly SkillSettingOption<S>[];
  value: S;
  disabled: boolean;
  onPick: (setting: S) => void;
}) {
  return (
    <Group>
      {options.flatMap(({ setting, description, off, onReview }) => [
        <Row
          key={setting}
          label={skillModeLabel(setting)}
          detail={description}
          chevron={false}
          checked={setting === value}
          disabled={off || disabled}
          onPress={() => onPick(setting)}
        />,
        onReview !== null && (
          <Row key={`${setting}:review`} label="Review" onPress={onReview} />
        ),
      ])}
    </Group>
  );
}

/** A row with the setting picked, which opens the ones there are. */
export function OptionRow<S extends SkillSetting>({
  label,
  options,
  value,
  busy,
  disabled,
  onChange,
}: {
  label: string;
  options: readonly SkillSettingOption<S>[];
  value: S;
  busy: boolean;
  disabled: boolean;
  onChange: (setting: S) => void;
}) {
  const pages = useSkillPages();
  return (
    <Row
      label={label}
      value={skillModeLabel(value)}
      busy={busy}
      onPress={
        disabled
          ? undefined
          : () =>
              pages.present(
                label,
                <Options
                  options={options}
                  value={value}
                  disabled={false}
                  onPick={(setting) => {
                    if (setting !== value) onChange(setting);
                    pages.back();
                  }}
                />,
                "fit",
              )
      }
    />
  );
}
