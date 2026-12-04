// apps/client/src/modules/dev-tools/module.tsx
import { ModulesConfig, moduleRegistry } from '@argos/types';
import { Wrench } from 'lucide-react';
import { TestApiCallsPage } from './test-api-calls/TestApiCallsPage';
import CategoryPerformancePage from './category-performance/CategoryPerformancePage';
import PerformanceOverview from './performance-overview/PerformanceOverview';
import OrganicRevenueDrivers from './organic-revenue-drivers/OrganicRevenueDrivers';
import UIPage from './ui/UIPage';
import RevenueSynthesisPage from './revenue-synthesis/RevenueSynthesisPage';

const devToolsModule: ModulesConfig = {
  title: 'Dev Tools',
  slug: 'dev-tools',
  icon: Wrench,
  basePath: '/dev-tools',
  features: [
    {
      name: 'UI',
      path: '/ui',
      component: UIPage,
    },
    {
      name: 'API Playground',
      path: '/test-api-calls',
      component: TestApiCallsPage,
    },
    /* {
      name: 'Performance Overview',
      path: '/performance-overview',
      component: PerformanceOverview
    },*/

    // Feed Data Tool now lives in the Product Data module
    // (apps/client/src/modules/product-data/module.tsx).

    // A/B Testing now lives in the Testing module
    // (apps/client/src/modules/testing/module.tsx).

    {
      name: 'Revenue Synthesis',
      path: '/revenue-synthesis',
      component: RevenueSynthesisPage,
    },
  ],
};

moduleRegistry.register(devToolsModule);

export default devToolsModule;
