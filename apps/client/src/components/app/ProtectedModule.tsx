// apps/client/src/components/app/ProtectedModule.tsx
import React, { useEffect } from 'react';
import { Navigate } from 'react-router-dom';
import { usePermissions } from '@/hooks/usePermissions';
import { useModuleRegistry } from '@/contexts/ModuleRegistryContext';
import Loading from '@/components/ui/Loading';
import useActivityTracking from '@/hooks/useActivityTracking';

interface ProtectedModuleProps {
  moduleSlug: string;
  children: React.ReactNode;
  /**
   * The slug this page's usage is recorded against. Supplied by the router
   * from the feature's registered path.
   *
   * When it is missing, nothing is tracked. The previous behaviour was to fall
   * back to the last segment of the live URL, which quietly filed activity
   * against whatever that happened to be — a route parameter, or a slug
   * matching no feature at all.
   */
  featureSlug?: string;
  /**
   * Does reaching this route require the module's admin permission?
   *
   * Hiding a feature from the navigation is not the same as protecting it: the
   * route stays in the router either way, so a bookmark, a shared link or a
   * typed URL would still land on the page. Without this, the only thing such
   * a visitor sees is the access notice the navigation change exists to spare
   * them.
   *
   * Not a security boundary — every route behind it enforces its own
   * capability server-side, and this runs in the browser. It decides what a
   * person is shown, not what they are allowed to do.
   */
  requiresAdmin?: boolean;
  /**
   * The feature's own catalogue permission key, if it has one. Someone holding
   * only that key (a client user with one report) may open this route without
   * access to the whole module.
   */
  permission?: string;
}

export const ProtectedModule: React.FC<ProtectedModuleProps> = ({
  moduleSlug,
  children,
  featureSlug,
  requiresAdmin,
  permission,
}) => {
  const { canOpenFeature, loading: permissionsLoading } = usePermissions();
  const { getModuleBySlug, isLoading: moduleLoading } = useModuleRegistry();
  // Record usage against the registered slug only. Guessing from the URL is
  // what made the old activity data untrustworthy.
  useActivityTracking(featureSlug ?? '');

  // Get module ID
  const module = getModuleBySlug(moduleSlug);

  if (permissionsLoading || moduleLoading) {
    return <Loading />;
  }

  if (!module) {
    return <Navigate to="/" replace />;
  }

  // One rule with the navigation (usePermissions.canOpenFeature). A member who
  // follows a stale link to a screen that was never theirs is not in an error
  // state, so they go home rather than to a page explaining what they cannot do.
  if (!canOpenFeature(module.slug, { requiresAdmin, permission })) {
    return <Navigate to="/" replace />;
  }

  return <>{children}</>;
};

export default ProtectedModule;