import { useRef } from "react";

const num = (text: string) => Number(text.replace(/[^\d.-]/g, ""));

/**
 * A number whose changed digits roll into place: up when the value rises,
 * down when it falls. Digits that stay the same don't move, so a price
 * dragged on the chart reads like an odometer. Characters are keyed from the
 * right, so units, tens and so on keep their places as the length changes.
 */
export function RollingNumber({ text, className = "" }: { text: string; className?: string }) {
  const last = useRef(text);
  const up = useRef(true);
  const mounted = useRef(false);
  if (last.current !== text) {
    const a = num(last.current);
    const b = num(text);
    if (Number.isFinite(a) && Number.isFinite(b) && a !== b) up.current = b > a;
    last.current = text;
  }
  const animate = mounted.current;
  mounted.current = true;
  const chars = [...text];
  return (
    <span className={`inline-flex whitespace-pre ${className}`} aria-label={text}>
      {chars.map((c, i) => {
        const place = chars.length - i;
        const digit = /\d/.test(c);
        return (
          <span
            key={`${place}:${c}`}
            aria-hidden
            className={`inline-block ${animate && digit ? (up.current ? "roll-digit-up" : "roll-digit-down") : ""}`}
          >
            {c}
          </span>
        );
      })}
    </span>
  );
}
