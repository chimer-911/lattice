/**
 * Bespoke architectural LATTICE monogram crest:
 * Faceted hexagonal geodesic lattice frame, meridian aperture, and precision core.
 */
export function renderLatticeEmblemSvg(size = 24, idSuffix = 'nav', animated = true): string {
  const gA = `latticeBladeA_${idSuffix}`;
  const gB = `latticeBladeB_${idSuffix}`;
  const animCls = animated ? 'emblem-animated' : '';
  return `
    <svg class="lattice-emblem ${animCls}" width="${size}" height="${size}" viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="${gA}" x1="10" y1="6" x2="54" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="#f8fafc" />
          <stop offset="50%" stop-color="#38bdf8" />
          <stop offset="100%" stop-color="#818cf8" />
        </linearGradient>
        <linearGradient id="${gB}" x1="54" y1="8" x2="10" y2="56" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.95" />
          <stop offset="100%" stop-color="#a78bfa" stop-opacity="0.35" />
        </linearGradient>
      </defs>

      <!-- Outer precision chamfered hexagon -->
      <polygon
        class="emblem-hex"
        points="32,4 56,18 56,46 32,60 8,46 8,18"
        stroke="url(#${gA})"
        stroke-width="2"
        stroke-linejoin="round"
        fill="rgba(15, 23, 42, 0.55)"
      />

      <!-- Inner isometric structural lattice struts forming a clean 3D cube-meridian L-crest -->
      <path
        class="emblem-struts"
        d="M32 4 V32 M32 32 L56 18 M32 32 L8 18 M32 32 V60"
        stroke="url(#${gB})"
        stroke-width="1.5"
        stroke-linecap="round"
      />
      <polygon
        points="32,14 48,23 48,41 32,50 16,41 16,23"
        stroke="rgba(226, 232, 240, 0.35)"
        stroke-width="1.15"
        fill="rgba(56, 189, 248, 0.06)"
      />

      <!-- Sculpted 'L' meridian notch & focal node -->
      <path
        d="M25 22 V39 H41"
        stroke="#f8fafc"
        stroke-width="2.6"
        stroke-linecap="square"
        stroke-linejoin="miter"
      />
      <circle class="emblem-focus-node" cx="41" cy="39" r="2.6" fill="#38bdf8" />
    </svg>
  `;
}
