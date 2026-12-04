// apps/client/src/modules/admin/permission-manager/KeyPicker.tsx
import React, { useMemo } from 'react';
import type { GrantableKey } from '@argos/types';
import { Badge, Checkbox, EmptyState } from '@/components/ui';

interface KeyPickerProps {
  keys: GrantableKey[];
  value: string[];
  onChange: (keys: string[]) => void;
  /** Only keys client users may hold (for client users, and roles open to them). */
  clientSafeOnly?: boolean;
  /** Keys already held another way (through a role), shown ticked and locked, with where they come from. */
  inherited?: Map<string, string[]>;
  disabled?: boolean;
}

/** Permission keys grouped by module, as checkboxes. */
export const KeyPicker: React.FC<KeyPickerProps> = ({ keys, value, onChange, clientSafeOnly, inherited, disabled }) => {
  const selected = new Set(value);

  const groups = useMemo(() => {
    const byModule = new Map<string, GrantableKey[]>();
    for (const key of keys) {
      if (clientSafeOnly && !key.externalSafe) continue;
      const list = byModule.get(key.moduleName) ?? [];
      list.push(key);
      byModule.set(key.moduleName, list);
    }
    return [...byModule.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [keys, clientSafeOnly]);

  const toggle = (key: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(key);
    else next.delete(key);
    onChange([...next]);
  };

  if (groups.length === 0) {
    return <EmptyState title="Nothing to grant" description="No permissions are available for client users yet." />;
  }

  return (
    <div className="space-y-md-2">
      {groups.map(([moduleName, moduleKeys]) => (
        <div key={moduleName} className="rounded-lg border border-border p-md">
          <div className="mb-sm text-body-sm font-medium text-text-primary">{moduleName}</div>
          <div className="space-y-sm">
            {moduleKeys.map((key) => {
              const via = inherited?.get(key.key);
              return (
                <Checkbox
                  key={key.key}
                  checked={selected.has(key.key) || Boolean(via)}
                  disabled={disabled || Boolean(via)}
                  onChange={(on) => toggle(key.key, on)}
                  label={
                    <span className="inline-flex flex-wrap items-center gap-xs">
                      {key.kind === 'module' ? key.label.replace(`${moduleName}: `, 'Whole module: ') : key.label}
                      {key.externalSafe && !clientSafeOnly && (
                        <Badge variant="info" appearance="soft" size="sm">
                          client-safe
                        </Badge>
                      )}
                    </span>
                  }
                  description={via ? `${key.description} Held through ${via.join(', ')}.` : key.description}
                />
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
};

export default KeyPicker;
