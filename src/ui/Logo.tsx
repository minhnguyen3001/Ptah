/** The Ptah mark: three towers on a street line, in the app's teal-to-blue gradient (same art as public/favicon.svg). */
export function Logo({ size = 24 }: { size?: number }) {
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 64 64" aria-hidden focusable="false">
      <defs>
        <linearGradient id="ptah-logo-g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#3fd3c3" />
          <stop offset="1" stopColor="#2a7fd4" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="15" fill="url(#ptah-logo-g)" />
      <rect x="13" y="30" width="10" height="21" rx="2" fill="#f4fbfa" />
      <rect x="27" y="14" width="10" height="37" rx="2" fill="#f4fbfa" />
      <rect x="41" y="23" width="10" height="28" rx="2" fill="#f4fbfa" opacity="0.85" />
      <rect x="9" y="51" width="46" height="3.5" rx="1.75" fill="#0b2e2b" opacity="0.55" />
      <rect x="30" y="19" width="4" height="4" rx="1" fill="#2a8fb0" />
      <rect x="30" y="27" width="4" height="4" rx="1" fill="#2a8fb0" />
      <rect x="16" y="35" width="4" height="4" rx="1" fill="#2a8fb0" />
      <rect x="44" y="28" width="4" height="4" rx="1" fill="#2a8fb0" />
    </svg>
  );
}
