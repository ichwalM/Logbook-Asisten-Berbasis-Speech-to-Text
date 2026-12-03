import React from 'react';

export interface BrandMarkProps {
  size?: number;
  className?: string;
  decorative?: boolean;
  title?: string;
}

/**
 * Editorial "Lab Journal" geometric IC emblem for ICLABS.
 * Combines warm paper (#F6F1E4 / #FFFDF7), iron-gall ink (#232920),
 * stamp-red live node (#A33B28), and olive operational node (#3B513C).
 */
export const BrandMark: React.FC<BrandMarkProps> = ({
  size = 36,
  className,
  decorative = true,
  title = 'ICLABS',
}) => (
  <svg
    className={className}
    width={size}
    height={size}
    viewBox="0 0 64 64"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden={decorative ? 'true' : undefined}
    role={decorative ? undefined : 'img'}
    aria-label={decorative ? undefined : title}
    focusable="false"
  >
    <rect x="2" y="2" width="60" height="60" rx="10" fill="#F6F1E4" stroke="#232920" strokeWidth="3" />
    <rect x="8.5" y="8.5" width="47" height="47" rx="5.5" fill="#FFFDF7" stroke="#C8C0AE" strokeWidth="1.25" />
    <line x1="25.5" y1="12.5" x2="25.5" y2="51.5" stroke="#DED8C9" strokeWidth="1.25" />
    <path d="M14.5 18.5H22.5M14.5 45.5H22.5" stroke="#232920" strokeWidth="3.2" strokeLinecap="square" />
    <rect x="16" y="18.5" width="5" height="27" fill="#232920" />
    <path d="M44.5 20.5H32V43.5H44.5" stroke="#232920" strokeWidth="5" strokeLinecap="square" strokeLinejoin="miter" />
    <circle cx="46.5" cy="20.5" r="4.8" fill="#A33B28" />
    <circle cx="46.5" cy="43.5" r="4.2" fill="#3B513C" />
  </svg>
);
