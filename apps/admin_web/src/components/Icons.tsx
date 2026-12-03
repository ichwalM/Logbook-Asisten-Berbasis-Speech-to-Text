import React from 'react';

export type IconName =
  | 'book'
  | 'grid'
  | 'clock'
  | 'users'
  | 'qr'
  | 'check'
  | 'calendar'
  | 'arrow'
  | 'chevron'
  | 'close'
  | 'plus'
  | 'refresh'
  | 'logout'
  | 'audio'
  | 'download'
  | 'server'
  | 'cloud'
  | 'database'
  | 'box'
  | 'phone'
  | 'globe'
  | 'pulse'
  | 'play'
  | 'pause'
  | 'network';

export const Icon: React.FC<{ name: IconName; className?: string }> = ({
  name,
  className = 'icon',
}) => {
  switch (name) {
    case 'book':
      return (
        <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6 3h13v18H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm-2 14a2 2 0 0 1 2-2h13M9 7h6m-6 4h6" />
        </svg>
      );
    case 'grid':
      return (
        <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3" y="3" width="7" height="7" rx="1" />
          <rect x="14" y="3" width="7" height="7" rx="1" />
          <rect x="3" y="14" width="7" height="7" rx="1" />
          <rect x="14" y="14" width="7" height="7" rx="1" />
        </svg>
      );
    case 'clock':
      return (
        <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 7v5l3 2" />
        </svg>
      );
    case 'users':
      return (
        <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="9" cy="7.5" r="3.3" />
          <path d="M2.5 20v-2.2A3.8 3.8 0 0 1 6.3 14h5.4a3.8 3.8 0 0 1 3.8 3.8V20m.9-15.6a3.1 3.1 0 0 1 0 6.2m2 3.5a3.6 3.6 0 0 1 3.1 3.6V20" />
        </svg>
      );
    case 'qr':
      return (
        <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3.5 3.5h6v6h-6zm11 0h6v6h-6zm-11 11h6v6h-6zm11 0h3v3h3v3h-6v-3m6-3v.2" />
        </svg>
      );
    case 'check':
      return (
        <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="8.5" />
          <path d="m8 12 2.8 2.8L16 9.6" />
        </svg>
      );
    case 'calendar':
      return (
        <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3.7" y="5.5" width="16.6" height="15" rx="2" />
          <path d="M3.7 10h16.6M8 3.5v4m8-4v4" />
        </svg>
      );
    case 'arrow':
      return (
        <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4.5 12h14m-5-5 5 5-5 5" />
        </svg>
      );
    case 'chevron':
      return (
        <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
          <path d="m9 6 6 6-6 6" />
        </svg>
      );
    case 'close':
      return (
        <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
          <path d="m6 6 12 12M6 18 18 6" />
        </svg>
      );
    case 'plus':
      return (
        <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 5v14M5 12h14" />
        </svg>
      );
    case 'refresh':
      return (
        <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
          <path d="M20 12a8 8 0 1 1-2.3-5.6L20 8.5M20 4v4.5h-4.5" />
        </svg>
      );
    case 'logout':
      return (
        <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
          <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4m7 14 5-5-5-5m5 5H9" />
        </svg>
      );
    case 'audio':
      return (
        <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 4a3 3 0 0 1 3 3v5a3 3 0 1 1-6 0V7a3 3 0 0 1 3-3zm6 8a6 6 0 0 1-12 0m6 6v3m-3 0h6" />
        </svg>
      );
    case 'download':
      return (
        <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 4v11m0 0-4-4m4 4 4-4M4 19h16" />
        </svg>
      );
    case 'server':
      return (
        <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3" y="4" width="18" height="6" rx="1.5" />
          <rect x="3" y="14" width="18" height="6" rx="1.5" />
          <path d="M7 7h.01M7 17h.01" />
        </svg>
      );
    case 'cloud':
      return (
        <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
          <path d="M7 18h11a4 4 0 0 0 0-8h-1a6 6 0 0 0-11.6 1.1A3.5 3.5 0 0 0 7 18Z" />
        </svg>
      );
    case 'database':
      return (
        <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
          <ellipse cx="12" cy="5.5" rx="8" ry="2.5" />
          <path d="M4 5.5v13c0 1.4 3.6 2.5 8 2.5s8-1.1 8-2.5v-13M4 12c0 1.4 3.6 2.5 8 2.5s8-1.1 8-2.5" />
        </svg>
      );
    case 'box':
      return (
        <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
          <path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Zm-8 4.5 8 4.5 8-4.5M12 12v9m-4-15.75 8 4.5" />
        </svg>
      );
    case 'phone':
      return (
        <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
          <rect x="6.5" y="3" width="11" height="18" rx="2" />
          <path d="M11 17.5h2" />
        </svg>
      );
    case 'globe':
      return (
        <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <ellipse cx="12" cy="12" rx="4" ry="9" />
          <path d="M3 12h18" />
        </svg>
      );
    case 'pulse':
      return (
        <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 12h4l3-7 4 14 3-7h4" />
        </svg>
      );
    case 'play':
    case 'pause':
      return (
        <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
          <path d={name === 'play' ? 'M8 5v14l11-7L8 5Z' : 'M9 5v14m6-14v14'} />
        </svg>
      );
    case 'network':
      return (
        <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
          <rect x="9" y="3" width="6" height="5" rx="1" />
          <rect x="3" y="16" width="6" height="5" rx="1" />
          <rect x="15" y="16" width="6" height="5" rx="1" />
          <path d="M12 8v4m-6 4v-4h12v4" />
        </svg>
      );
  }
};
