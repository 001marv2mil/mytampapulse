// The Tampa Pulse logo as it appears on the homepage: pulse mark + spaced wordmark.
// Use `light` on dark backgrounds.
export default function PulseLogo({ light = false, small = false }: { light?: boolean; small?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2 sm:gap-3">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={light ? "/home/img/icon.png" : "/home/img/icon-dark.png"}
        alt=""
        className={small ? "h-7 w-auto" : "h-7 w-auto sm:h-8"}
      />
      <span
        className={`font-label uppercase whitespace-nowrap max-[339px]:hidden ${
          small ? "text-[12px] tracking-[0.28em]" : "text-[11px] tracking-[0.2em] sm:text-[13px] sm:tracking-[0.28em]"
        } ${light ? "text-white" : "text-[#0B0A09]"}`}
      >
        Tampa Pulse
      </span>
    </span>
  );
}
