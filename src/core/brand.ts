/** Renders the bespoke LATTICE geometric astrolabe/lattice SVG emblem. */
export function renderLatticeEmblemSvg(size = 20, idSuffix = 'nav', animated = true): string {
  const gradId = `latticeGrad_${idSuffix}`;
  const animCls = animated ? 'emblem-animated' : '';
  return `
    <svg class="lattice-emblem ${animCls}" width="${size}" height="${size}" viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="${gradId}" x1="6" y1="8" x2="58" y2="56" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="#38bdf8" />
          <stop offset="50%" stop-color="#818cf8" />
          <stop offset="100%" stop-color="#34d399" />
        </linearGradient>
      </defs>
      <circle class="emblem-outer-ring" cx="32" cy="32" r="27" stroke="url(#${gradId})" stroke-width="1.6" stroke-dasharray="10 5 2 5" opacity="0.85" />
      <ellipse class="emblem-orbit-a" cx="32" cy="32" rx="25" ry="11.5" transform="rotate(-28 32 32)" stroke="url(#${gradId})" stroke-width="1.5" opacity="0.92" />
      <ellipse class="emblem-orbit-b" cx="32" cy="32" rx="25" ry="11.5" transform="rotate(28 32 32)" stroke="#a78bfa" stroke-width="1.1" opacity="0.55" />
      <polygon class="emblem-core" points="32,19 43,32 32,45 21,32" stroke="#f3f6fb" stroke-width="1.5" fill="rgba(56,189,248,0.12)" />
      <circle cx="32" cy="32" r="3.4" fill="#38bdf8" />
      <circle class="emblem-sat-node" cx="53.5" cy="20.5" r="2.3" fill="#34d399" />
    </svg>
  `;
}
