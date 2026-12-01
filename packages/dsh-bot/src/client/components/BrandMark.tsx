import { BOT_BRAND_PARTS, BOT_BRAND_VIEW_BOX } from '../../shared/bot-brand.js';

// Approved brand artwork colors from assets/logo.svg; UI chrome still uses --dsw-alias-* tokens.
const palette = { glasses: '#53D4AF', sleeping: '#777AF5', classic: '#3167FA' } as const;
const ink = '#0B1739';

/** Renders the colorful three-whale brand mark using the shared silhouette contours. */
export function BrandMark({ size }: { size: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox={BOT_BRAND_VIEW_BOX}
      fillRule="evenodd"
      aria-hidden="true"
      data-bot-brand="companions"
      data-bot-brand-color=""
    >
      {BOT_BRAND_PARTS.map(({ id, outline, negative, details }) => (
        <g key={id} data-bot-brand-part={id}>
          <path fill={palette[id]} d={[outline, negative].filter(Boolean).join(' ')} />
          <path fill={ink} d={details} />
        </g>
      ))}
    </svg>
  );
}
