/**
 * Custom LATTICE interlocking hexagonal-diamond geometric crest
 * matching the user-provided brand identity (adaptable to dark/light headers).
 */
export function renderLatticeEmblemSvg(size = 24, _idSuffix = 'nav', animated = true): string {
  const animCls = animated ? 'emblem-animated' : '';
  return `
    <svg class="lattice-emblem ${animCls}" width="${size}" height="${size}" viewBox="0 0 100 100" fill="none" aria-hidden="true">
      <!-- Outer chamfered hexagonal clasps (left & right split brackets) -->
      <path
        class="emblem-hex"
        fill="currentColor"
        d="M32 18.5 L14 29 L14 46.5 L23.5 41 L23.5 34.5 L32 29.5 Z
           M14 53.5 L14 71 L32 81.5 L32 70.5 L23.5 65.5 L23.5 48 Z
           M68 18.5 L86 29 L86 46.5 L76.5 41 L76.5 34.5 L68 29.5 Z
           M86 53.5 L86 71 L68 81.5 L68 70.5 L76.5 65.5 L76.5 48 Z"
      />

      <!-- Interlocking diamond infinity-8 perimeter + lower dark struts -->
      <path
        class="emblem-struts"
        fill="currentColor"
        fill-rule="evenodd"
        d="M50 7 L68 17.5 L68 30 L56 37 L50 40.5 L44 37 L32 30 L32 17.5 Z
           M50 16.5 L40 22.5 L50 28.5 L60 22.5 Z
           M50 59.5 L56 63 L68 70 L68 82.5 L50 93 L32 82.5 L32 70 L44 63 Z
           M50 71.5 L40 77.5 L50 83.5 L60 77.5 Z"
      />

      <!-- Central hollow frame & diagonal side structural bars -->
      <path
        fill="currentColor"
        d="M50 38.5 L65 47.5 L65 52.5 L50 61.5 L35 52.5 L35 47.5 Z
           M50 43.2 L39.5 50 L50 56.8 L60.5 50 Z"
        fill-rule="evenodd"
      />
      <path
        fill="currentColor"
        d="M25.5 56 L38.5 48.5 L38.5 53 L25.5 60.5 Z
           M74.5 56 L61.5 48.5 L61.5 53 L74.5 60.5 Z"
      />

      <!-- Electric cobalt focal diamond & angled side wings -->
      <polygon
        class="emblem-focus-node"
        points="50,45.2 58.2,50 50,54.8 41.8,50"
        fill="#1a6bff"
      />
      <path
        d="M25.5 36 L35.5 41.8 L35.5 47.2 L25.5 41.4 Z
           M74.5 36 L64.5 41.8 L64.5 47.2 L74.5 41.4 Z"
        fill="#1a6bff"
      />
    </svg>
  `.trim();
}
