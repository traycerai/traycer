import type { CSSProperties, ReactNode } from "react";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { mascotLook } from "@/components/whats-new/building/pixels";
import { MascotFace } from "@/components/whats-new/mascot-face";
import {
  MASCOT_ACCESSORIES,
  MASCOT_DEFAULT_COLORS,
  MASCOT_EYEWEAR,
  MASCOT_SHAPES,
} from "@/lib/task-bots/mascot-mark";
import type { WhatsNewBot } from "@/stores/onboarding/whats-new-progress-store";

const BOT_NAME_LENGTH = 14;

/** The part worn after `worn`, back to nothing worn after the last. */
function nextPart(parts: readonly string[], worn: string): string {
  return parts[(parts.indexOf(worn) + 1) % parts.length];
}

/** Names and dresses the person's first bot. */
export function WhatsNewMaker(props: {
  readonly bot: WhatsNewBot;
  readonly onBot: (bot: WhatsNewBot) => void;
}): ReactNode {
  const { bot, onBot } = props;
  const shape = bot.look.mark?.shape ?? MASCOT_SHAPES[0];
  const color = bot.look.color ?? MASCOT_DEFAULT_COLORS[0].hex;
  const accessory = bot.look.accessory ?? "none";
  const eyewear = bot.look.eyewear ?? "none";
  const wear = (look: ChatAppearance): void => onBot({ ...bot, look });
  return (
    <div className="whats-new-maker">
      <label className="whats-new-name">
        Name
        <input
          // The field keeps what is typed, blanks included; the bot's name is
          // what remains after trimming.
          defaultValue={bot.name}
          maxLength={BOT_NAME_LENGTH}
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="done"
          onChange={(event) => onBot({ ...bot, name: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
        />
      </label>
      <div className="whats-new-row" role="group" aria-label="Shape">
        {MASCOT_SHAPES.map((each) => (
          <button
            key={each}
            type="button"
            className="whats-new-pick whats-new-face"
            aria-pressed={each === shape}
            aria-label={each[0].toUpperCase() + each.slice(1)}
            onClick={() => wear(mascotLook(each, color, accessory, eyewear))}
          >
            <MascotFace look={mascotLook(each, color, accessory, eyewear)} />
          </button>
        ))}
      </div>
      <div className="whats-new-row" role="group" aria-label="Colour">
        {MASCOT_DEFAULT_COLORS.map(({ name, hex }) => (
          <button
            key={hex}
            type="button"
            className="whats-new-dot"
            style={{ "--swatch": hex } as CSSProperties}
            aria-pressed={hex === color}
            aria-label={name}
            onClick={() => wear(mascotLook(shape, hex, accessory, eyewear))}
          />
        ))}
      </div>
      <div className="whats-new-row">
        <button
          type="button"
          className="whats-new-pick"
          onClick={() => {
            const next = nextPart(MASCOT_ACCESSORIES, accessory);
            wear(mascotLook(shape, color, next, eyewear));
          }}
        >
          Change hat
        </button>
        <button
          type="button"
          className="whats-new-pick"
          onClick={() => {
            const next = nextPart(MASCOT_EYEWEAR, eyewear);
            wear(mascotLook(shape, color, accessory, next));
          }}
        >
          Change glasses
        </button>
      </div>
    </div>
  );
}
