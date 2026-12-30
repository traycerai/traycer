import { useId, useState } from "react";
import {
  BRAND_MARK_PATHS,
  BRAND_MARK_VIEW_BOX,
  BRAND_WORD_PATH,
  BRAND_WORD_VIEW_BOX,
} from "@/components/auth/brand-mark-paths";
import gradientBg from "@/assets/brand/gradient-bg.jpg";
import { HoldLaunchCover } from "@/lib/launch/launch-cover";

/**
 * Shared cinematic photo backdrop for the signed-out surfaces (auth landing
 * and first-launch onboarding). Two stacked copies of the brand gradient
 * photo - a dimmed full-bleed base plus a brighter masked bloom rising from
 * the bottom - under a black contrast wash.
 */
export function PhotoBloom() {
  const [settled, setSettled] = useState(false);
  return (
    <div aria-hidden="true" className="absolute inset-0 overflow-hidden">
      {settled ? null : <HoldLaunchCover />}
      <img
        src={gradientBg}
        onLoad={() => setSettled(true)}
        onError={() => setSettled(true)}
        alt=""
        className="absolute inset-0 h-full w-full object-cover object-top opacity-90 brightness-28 contrast-126 saturate-95"
      />
      <div className="absolute inset-x-0 bottom-0 h-[74svh] overflow-hidden [mask-image:linear-gradient(to_bottom,transparent_0%,rgba(0,0,0,0.4)_22%,black_42%,black_100%)]">
        <img
          src={gradientBg}
          alt=""
          className="absolute left-1/2 top-0 h-[145%] w-[138%] max-w-none -translate-x-[41%] object-cover object-top opacity-100 brightness-68 contrast-116 saturate-104"
        />
      </div>
      <div className="absolute inset-0 bg-[linear-gradient(to_bottom,rgba(0,0,0,0.8)_0%,rgba(0,0,0,0.86)_36%,rgba(0,0,0,0.66)_55%,rgba(0,0,0,0.18)_82%,rgba(0,0,0,0.38)_100%)]" />
    </div>
  );
}

interface BrandMarkProps {
  readonly className: string;
}

export function BrandMark(props: BrandMarkProps) {
  // Unique per instance so multiple BrandMarks in one document can't collide
  // on the SVG mask id.
  const maskId = `auth-traycer-mark-mask-${useId().replace(/:/g, "")}`;
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={BRAND_MARK_VIEW_BOX}
      fill="none"
      className={props.className}
      aria-hidden="true"
      focusable="false"
    >
      <mask
        id={maskId}
        width="211"
        height="218"
        x="0"
        y="0"
        maskUnits="userSpaceOnUse"
      >
        <path fill="#fff" d="M0 .788h210.93v216.789H0V.787Z" />
      </mask>
      <g mask={`url(#${maskId})`}>
        {BRAND_MARK_PATHS.map((path) => (
          <path
            key={path}
            fill="#fff"
            fillRule="evenodd"
            d={path}
            clipRule="evenodd"
          />
        ))}
      </g>
    </svg>
  );
}

/** "traycer" beside the mark, an outline so no font has to load first. */
export function BrandWordmark(props: BrandMarkProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={BRAND_WORD_VIEW_BOX}
      fill="currentColor"
      className={props.className}
      aria-hidden="true"
      focusable="false"
    >
      <path d={BRAND_WORD_PATH} />
    </svg>
  );
}
