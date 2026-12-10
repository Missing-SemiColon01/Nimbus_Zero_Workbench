export function NimbusMark({ size = 32 }: { size?: number }) {
  return (
    <svg
      className="nimbus-mark"
      width={size}
      height={size}
      viewBox="0 0 40 40"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M20 3v8m0 18v8M3 20h8m18 0h8M8 8l5.7 5.7m12.6 12.6L32 32M8 32l5.7-5.7m12.6-12.6L32 8"
        stroke="currentColor"
        strokeWidth="4.5"
        strokeLinecap="round"
      />
      <circle cx="20" cy="20" r="4.5" fill="currentColor" />
    </svg>
  )
}
