import { useId } from "react";

/** The Mewno illustration uses independent fur, marking, ink, note and accessory layers. */
function CatFace() {
  return (
    <>
      <path
        d="M47 130c-14-17-14-42 0-60l24-43c4-8 10-10 16-2l19 24 27 5 31-17c8-4 13 0 13 9l1 35c13 17 17 39 7 61Z"
        fill="var(--cat-fur)"
        stroke="var(--cat-line)"
        strokeWidth="4.5"
        strokeLinejoin="round"
      />
      <path d="m69 49 9-20 13 21Zm82 8 17-12 1 23Z" fill="var(--cat-ear)" />
      <path
        d="m91 45 15 4 16 3c-1 17-14 27-32 20l-11-5Zm44 10 16 1 27 25 6 13c-22 3-44-7-49-26Z"
        fill="var(--cat-patch)"
      />
      <path
        d="M105 76c8-8 18-5 22 4 1 12 10 16 21 28H79c12-8 18-21 26-32Z"
        fill="var(--cat-muzzle)"
      />
      <path
        d="M72 95q9-11 19 0m43 3q9-11 18 0M47 102l12 3m-15 6 14 1m112-7 14-4m-13 11 17-2"
        fill="none"
        stroke="var(--cat-line)"
        strokeWidth="4"
        strokeLinecap="round"
      />
      <path
        d="m109 104 7 3 7-3m-7 3c-1 7-5 7-9 5m9-5c2 7 6 7 10 5"
        fill="none"
        stroke="var(--cat-nose)"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </>
  );
}

export function Mascot({ className }: { className?: string }) {
  return (
    <svg className={className} aria-hidden="true" viewBox="24 10 177 174" fill="none">
      <CatFace />
      <rect
        x="48"
        y="116"
        width="134"
        height="62"
        rx="14"
        fill="var(--cat-note)"
        stroke="var(--cat-line)"
        strokeWidth="4.5"
      />
      <path
        d="M63 137h34m-34 12h26m-26 12h32"
        stroke="var(--cat-rule)"
        strokeWidth="4"
        strokeLinecap="round"
      />
      <path
        d="M114 147v9m10-17v25m10-31v36m10-28v21m10-15v9"
        stroke="var(--cat-accent)"
        strokeWidth="4"
        strokeLinecap="round"
      />
      <path
        d="M44 120c1-8 9-11 16-10 8 1 14 8 11 13-2 5-8 3-12 1-6 4-16 3-15-4Zm117 0c1-8 9-11 16-10 8 1 14 8 11 13-2 5-8 3-12 1-6 4-16 3-15-4Z"
        fill="var(--cat-fur)"
        stroke="var(--cat-line)"
        strokeWidth="3.5"
      />
    </svg>
  );
}

export function Wordmark() {
  const layer = useId();
  return (
    <svg className="brand-wordmark" viewBox="0 0 268 90" role="img" aria-label="Mewno">
      <defs>
        <clipPath id={layer}>
          <path d="M0 0h230v8h38v64H0Z" />
        </clipPath>
      </defs>
      <image
        href="/images/mewno-wordmark.png"
        width="268"
        height="90"
        clipPath={`url(#${layer})`}
      />
      <path
        d="M52 79q90-15 183 0"
        stroke="var(--cat-accent)"
        strokeWidth="4"
        fill="none"
        strokeLinecap="round"
      />
      <circle cx="223" cy="44" r="13" fill="var(--cat-fur)" />
      <path
        d="m211 43 3-9 6 5m7-1 5-4 4 11"
        fill="var(--cat-patch)"
        stroke="var(--cat-fur)"
        strokeWidth="2"
      />
      <path
        d="M215 46q2-3 4 0m7 0q2-3 4 0m-8 4q1 2 3 0"
        fill="none"
        stroke="var(--cat-line)"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}
