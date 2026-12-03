import React from 'react';
import type { ComponentHealthStatus } from '../api/statusClient';
import { STATUS_TEXT_LABEL } from '../utils/statusSummary';

interface StatusPillProps {
  status: ComponentHealthStatus;
  labelOverride?: string;
  compact?: boolean;
}

export const StatusPill: React.FC<StatusPillProps> = ({
  status,
  labelOverride,
  compact = false,
}) => {
  const label = labelOverride ?? STATUS_TEXT_LABEL[status];
  return (
    <span
      className={`status-pill${compact ? ' status-pill-compact' : ''}`}
      data-status={status}
    >
      <span className="status-pill-mark" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
};
