// apps/server/src/modules/time/hoursReportRoutes.ts
import { Router, Request, Response } from 'express';
import { log } from '../../utils/log';
import { ForecastRequestError } from './services/profitability/forecastSnapshot';
import { buildHoursReport } from './services/profitability/profitabilityReport';

/**
 * Hours by client: the hours-only tab of Profitability by Client. Mounted under
 * /api/time/profitability-hours for every Time user (module access is checked at the mount), unlike
 * /admin/profitability: the response carries hours only, never invoice, cost, rate or margin.
 */
const router: Router = Router();

router.get('/', async (req: Request, res: Response) => {
  try {
    res.json({ success: true, data: await buildHoursReport(String(req.query.month ?? '')) });
  } catch (error) {
    if (error instanceof ForecastRequestError) {
      res.status(error.statusCode).json({ success: false, error: error.message });
      return;
    }
    log.error('profitability-hours', 'Failed to build the hours report', undefined, error);
    res.status(500).json({ success: false, error: 'Failed to build the hours report' });
  }
});

export const hoursReportRoutes: Router = router;
