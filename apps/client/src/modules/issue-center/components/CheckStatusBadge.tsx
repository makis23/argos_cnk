// apps/client/src/modules/issue-center/components/CheckStatusBadge.tsx
import React from 'react';

import { Badge, WithTooltip } from '@/components/ui';

/**
 * Whether the check runs at all, from `check_definitions.enabled`.
 *
 * Read-only: Issue Center admins change it with the controls on the check's
 * page (and the toggle on the Checks tab); everyone else sees this badge.
 */
export const CheckStatusBadge: React.FC<{ enabled: boolean }> = ({ enabled }) => {
  const note = "Reflects the check's global setting. Issue Center admins can start or stop it on the check's page.";

  return (
    <WithTooltip content={note}>
      {/* tabIndex so the note is reachable by keyboard: Radix opens a tooltip
          on focus only when the child can take it. */}
      <span
        tabIndex={0}
        className="inline-flex rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary"
      >
        <Badge
          size="sm"
          appearance="soft"
          icon={null}
          variant={enabled ? 'success' : 'neutral'}
          className={enabled ? undefined : 'text-text-caption'}
        >
          {enabled ? 'Active' : 'Inactive'}
        </Badge>
      </span>
    </WithTooltip>
  );
};

/** Shown under the header when a check is switched off. */
export const INACTIVE_NOTE =
  "This check is inactive and won't run on the next audit. Its existing issues stay open.";

export default CheckStatusBadge;
