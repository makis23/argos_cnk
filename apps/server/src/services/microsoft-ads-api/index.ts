// apps/server/src/services/microsoft-ads-api/index.ts
export { msAdsRequest, MicrosoftAdsApiError, getMicrosoftAdsAccessToken, MICROSOFT_ADS_API_VERSION } from './client';
export { runReport, runReportCsv } from './reports';
export {
  getAccount,
  getCampaignsByAccountId,
  getCampaignsByIds,
  getLabelsByIds,
  getLabelAssociationsByLabelIds,
  getLabelAssociationsByEntityIds,
  getSharedEntities,
  getSharedEntityAssociationsByEntityIds,
} from './resources';
