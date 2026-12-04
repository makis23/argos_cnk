// apps/client/src/modules/admin/permission-manager/badges.tsx
import React from 'react';
import type { UserStatus, UserType } from '@argos/types';
import { Badge } from '@/components/ui';

export const TypeBadge: React.FC<{ type: UserType }> = ({ type }) =>
  type === 'external' ? (
    <Badge variant="info" appearance="soft" size="sm">
      Client
    </Badge>
  ) : (
    <Badge variant="neutral" appearance="soft" size="sm">
      Staff
    </Badge>
  );

const STATUS: Record<UserStatus, { label: string; variant: 'success' | 'warning' | 'error' }> = {
  active: { label: 'Active', variant: 'success' },
  invited: { label: 'Invited', variant: 'warning' },
  disabled: { label: 'Disabled', variant: 'error' },
};

export const StatusBadge: React.FC<{ status: UserStatus }> = ({ status }) => (
  <Badge variant={STATUS[status].variant} appearance="soft" size="sm" dot>
    {STATUS[status].label}
  </Badge>
);
