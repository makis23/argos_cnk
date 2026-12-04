// apps/client/src/modules/admin/module.tsx
import { ModulesConfig, moduleRegistry } from '@argos/types';
import { ShieldCheck } from 'lucide-react';

// Import feature components
// The module permissions screen (per-module access/admin switches). The newer
// permission-manager/ screen (roles, client scope, history) works against the same
// backend but isn't in use yet; point this import there to switch to it.
import { PermissionManager } from './module-permissions/PermissionManager';
import { UsageTracker } from './usage/UsageTracker';
import { ModuleManager } from './module-manager/ModuleManager';



// Admin module configuration
const adminModule: ModulesConfig = {
  title: 'Admin',
  slug: 'admin',
  icon: ShieldCheck,
  basePath: '/admin',
  features: [
    {
      name: 'Permission Manager',
      path: '/permissions',
      component: PermissionManager,
      // Its API is admin-only, so the screen is too.
      requiresAdmin: true
    },
 
    {
      // The route keeps its path so existing links and the feature row that
      // usage is recorded against both still resolve.
      name: 'Usage',
      path: '/sessions',
      component: UsageTracker
    },
    {
      name: 'Module Manager',
      path: '/modules',
      component: ModuleManager
    }
  ]
};

// Register the admin module
moduleRegistry.register(adminModule);

export default adminModule;