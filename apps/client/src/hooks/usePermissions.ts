// apps/client/src/hooks/usePermissions.ts
import { useState, useEffect } from 'react';
import { api } from '@/lib/api';
import { useModuleRegistry } from '@/contexts/ModuleRegistryContext';
import type { FeatureConfig, ModulePermissions, PermissionKey } from '@argos/types';
import { holdsAnyInModule, holdsPermission } from '@argos/types';

/**
 * The signed-in user's permissions, for deciding what to show. Not a security
 * boundary: every route checks the same permissions on the server.
 *
 * Two layers: module-wide access/admin (`permissions`), and permission keys
 * (`keys`), which include catalogue keys finer than a module, e.g. one report
 * screen. Client users only ever hold catalogue keys.
 */
export function usePermissions() {
  const [permissions, setPermissions] = useState<ModulePermissions>({});
  const [keys, setKeys] = useState<ReadonlySet<PermissionKey>>(new Set());
  const [loading, setLoading] = useState(true);
  const { getModuleBySlug } = useModuleRegistry();

  useEffect(() => {
    Promise.all([
      api.get<ModulePermissions>('/permissions/my-permissions').then(setPermissions),
      api.get<PermissionKey[]>('/permissions/my-keys').then((list) => setKeys(new Set(list))),
    ])
      // Nothing to show is the safe outcome; the session-expired prompt handles 401s.
      .catch(() => undefined)
      .finally(() => setLoading(false));
  }, []);

  const resolveModuleId = (moduleIdOrSlug: number | string): number | undefined =>
    typeof moduleIdOrSlug === 'string' ? getModuleBySlug(moduleIdOrSlug)?.id : moduleIdOrSlug;

  /** Module-wide access. */
  const hasAccess = (moduleIdOrSlug: number | string): boolean => {
    const moduleId = resolveModuleId(moduleIdOrSlug);
    return moduleId !== undefined && (permissions[moduleId]?.access ?? false);
  };

  /** Module-wide admin. */
  const hasAdmin = (moduleIdOrSlug: number | string): boolean => {
    const moduleId = resolveModuleId(moduleIdOrSlug);
    return moduleId !== undefined && (permissions[moduleId]?.admin ?? false);
  };

  /** A catalogue key, held directly or through the module-wide key that implies it. */
  const hasPermission = (key: PermissionKey): boolean => holdsPermission(keys, key);

  /** Whether the module has anything this user may open (its navigation entry shows). */
  const canOpenModule = (moduleSlug: string): boolean => hasAccess(moduleSlug) || holdsAnyInModule(keys, moduleSlug);

  /**
   * Whether this user may open one feature of a module. Admin-only features need
   * module admin; a feature with its own `permission` key opens with that key;
   * anything else needs module access.
   */
  const canOpenFeature = (moduleSlug: string, feature: Pick<FeatureConfig, 'permission' | 'requiresAdmin'>): boolean => {
    if (feature.requiresAdmin) return hasAdmin(moduleSlug);
    if (feature.permission && hasPermission(feature.permission)) return true;
    return hasAccess(moduleSlug);
  };

  return {
    permissions,
    keys,
    loading,
    hasAccess,
    hasAdmin,
    hasPermission,
    canOpenModule,
    canOpenFeature,
  };
}
