// apps/client/src/modules/issue-center/check-controls/DayPicker.tsx
import React from 'react';
import type { IsoWeekday } from '@argos/types';

import { Button, ButtonGroup } from '@/components/ui';
import { DAY_LABELS } from './format';

/** Mon–Sun as one segmented control; each day toggles on its own. */
export const DayPicker: React.FC<{
  days: IsoWeekday[];
  onChange: (days: IsoWeekday[]) => void;
  disabled?: boolean;
}> = ({ days, onChange, disabled }) => (
  <ButtonGroup>
    {DAY_LABELS.map(({ day, short, long }) => {
      const selected = days.includes(day);
      return (
        <Button
          key={day}
          variant="secondary"
          size="sm"
          selected={selected}
          aria-pressed={selected}
          aria-label={long}
          disabled={disabled}
          onClick={() =>
            onChange(selected ? days.filter((d) => d !== day) : [...days, day].sort((a, b) => a - b))
          }
        >
          {short}
        </Button>
      );
    })}
  </ButtonGroup>
);
