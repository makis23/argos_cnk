// apps/server/src/modules/shared/routes.ts
import { Router } from 'express';

import { dataRoutes } from './data/routes';

const router = Router();

// The client/website filters are mounted on their own in routes/index.ts:
// they are open to external users (scoped to their clients), these are not.
router.use(dataRoutes);

export const sharedRoutes = router;