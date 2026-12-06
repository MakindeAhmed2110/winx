import type { ReactNode } from "react";

const TRIM = "[text-box:trim-both_cap_alphabetic]";

/*
 * The Long / Short button, shared by the desktop order form's side switch and
 * the phone dock, so both have Figma's interactions: hover dissolves in over
 * 100ms ease-out, pressing swaps to the Pressed variant at once.
 */

/**
 * Figma "Trade side button" variants (296:56428), colors as RGB triplets.
 * Gradient alphas are the Figma stop alpha (0.71) times the paint opacity.
 */
export const SIDE = {
  long: { rgb: "16,237,191", glow: "#416161" },
  short: { rgb: "246,61,109", glow: "#614149" },
} as const;
export type Side = keyof typeof SIDE;

const edgeGlow = (rgb: string, a: number) =>
  `radial-gradient(58.68% 100% at 50% 100%, rgba(${rgb},${a}) 0%, rgba(${rgb},0) 100%)`;

/** State=Default: fill 24%, radial 19%, stroke white 25%, inner shadow 4px. */
const activeLayer = (rgb: string) => ({
  backgroundColor: `rgba(${rgb},0.24)`,
  backgroundImage: edgeGlow(rgb, 0.135),
  boxShadow: `inset 0 0 4px 0 rgb(${rgb})`,
  border: "1px solid rgba(255,255,255,0.25)",
});
/** State=Inactive hover: fill 24%, radial 40.5%, stroke 12.5%, shadow at 50%. */
const hoverLayer = (rgb: string) => ({
  backgroundColor: `rgba(${rgb},0.24)`,
  backgroundImage: edgeGlow(rgb, 0.2876),
  boxShadow: `inset 0 0 4px 0 rgba(${rgb},0.5)`,
  border: "1px solid rgba(255,255,255,0.125)",
});
/**
 * State=Hover (selected side hovered) is fill 48% + radial 81%, with the same
 * stroke and shadow as Default. This layer is drawn over Default, so it holds
 * only the difference: alphas solved so Default + this = Hover at every point
 * of the gradient (all layers share one color, so this is exact). The 1px
 * transparent border keeps it off Default's white stroke. Because it adds to
 * Default instead of replacing it, hover can fade over 100ms while selecting
 * a side stays instant.
 */
const overLayer = (rgb: string) => ({
  border: "1px solid transparent",
  backgroundClip: "padding-box",
  backgroundOrigin: "border-box",
  backgroundImage: `radial-gradient(58.68% 100% at 50% 100%, ${[
    [0.6639, 0],
    [0.6146, 12.5],
    [0.5671, 25],
    [0.5214, 37.5],
    [0.4773, 50],
    [0.4348, 62.5],
    [0.3937, 75],
    [0.3541, 87.5],
    [0.3158, 100],
  ]
    .map(([a, at]) => `rgba(${rgb},${a}) ${at}%`)
    .join(", ")})`,
});
/** State=Pressed: fill 30%, radial 81% with the stops reversed (bright edges). */
const pressedLayer = (rgb: string) => ({
  backgroundColor: `rgba(${rgb},0.3)`,
  backgroundImage: `radial-gradient(63.86% 308.8% at 50% 50%, rgba(${rgb},0) 0%, rgba(${rgb},0.575) 100%)`,
  boxShadow: `inset 0 0 4px 0 rgb(${rgb})`,
  border: "1px solid rgba(255,255,255,0.25)",
});

export function SideButton({
  side,
  active,
  onClick,
  className = "",
  children,
}: {
  side: Side;
  active: boolean;
  onClick: () => void;
  /** A hook for the caller (the phone dock's .mobile-dock-long); no styles. */
  className?: string;
  children: ReactNode;
}) {
  const { rgb, glow } = SIDE[side];
  // Figma "Ease out" is the CSS standard curve, not Tailwind's ease-out.
  const layer =
    "pointer-events-none absolute inset-0 ease-[cubic-bezier(0,0,0.58,1)] motion-reduce:transition-none";
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`group relative isolate flex h-6 items-center justify-center overflow-hidden px-5 outline-none focus-visible:outline focus-visible:outline-1 focus-visible:outline-white/35 ${className}`}
    >
      {/* Resting states. Pressed is a separate variant in Figma, so this whole
          stack hides instantly while pressing instead of sitting under it. */}
      <span aria-hidden className="pointer-events-none absolute inset-0 group-active:opacity-0">
        <span
          className={`${layer} transition-opacity ${
            active ? "opacity-0 duration-0" : "opacity-0 duration-100 group-hover:opacity-100"
          }`}
          style={hoverLayer(rgb)}
        />
        <span
          className={`${layer} transition-opacity ${
            active ? "opacity-100 duration-0" : "opacity-0 duration-300"
          }`}
          style={activeLayer(rgb)}
        />
        {/* Hover on the selected side (Default + this = Figma Hover); same 100ms
            dissolve as the inactive hover. */}
        <span
          className={`${layer} transition-opacity ${
            active ? "opacity-0 duration-100 group-hover:opacity-100" : "opacity-0 duration-0"
          }`}
          style={overLayer(rgb)}
        />
      </span>
      <span aria-hidden className={`${layer} opacity-0 group-active:opacity-100`} style={pressedLayer(rgb)} />
      {/* Glow blob (36x38, 27px down, layer blur 77.5). Default and Inactive keep
          the text on top ("first on top"); Hover, Inactive hover and Pressed
          draw the blob over the text, which dims it slightly. */}
      {/* Inactive, the side has no fill at all: the blob is off (fading out with
          the 300ms settle) and only comes back on hover or while pressed. */}
      <span
        aria-hidden
        className={`pointer-events-none absolute top-[27px] left-1/2 z-[1] h-[38px] w-9 -translate-x-1/2 rounded-[300px] blur-[38.75px] transition-opacity ease-[cubic-bezier(0,0,0.58,1)] group-hover:z-[3] group-active:z-[3] motion-reduce:transition-none ${
          active
            ? "opacity-100 duration-0"
            : "opacity-0 duration-300 group-hover:opacity-100 group-hover:duration-100 group-active:opacity-100 group-active:duration-0"
        }`}
        style={{ backgroundColor: glow }}
      />
      <span
        className={`relative z-[2] font-display text-[11px] font-semibold uppercase tracking-[0.88px] text-white ${TRIM}`}
      >
        {children}
      </span>
    </button>
  );
}
