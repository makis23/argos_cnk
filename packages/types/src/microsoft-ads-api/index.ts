// packages/types/src/microsoft-ads-api/index.ts
//
// Microsoft Advertising API v13 (REST) shapes, limited to the fields Argos reads.
// Longs (IDs) arrive as JSON strings and are typed that way.

export interface MicrosoftAdsAccount {
  Id: string;
  Name: string;
  Number: string;
  AccountLifeCycleStatus: string;
  AccountFinancialStatus: string;
  PauseReason: number | null;
}

export interface MicrosoftAdsCampaign {
  Id: string;
  Name: string;
  Status: string;
  CampaignType: string;
}

export interface MicrosoftAdsLabel {
  Id: string;
  Name: string;
  Description: string | null;
}

export interface MicrosoftAdsLabelAssociation {
  EntityId: string;
  LabelId: string;
}

export interface MicrosoftAdsSharedEntity {
  Id: string;
  Name: string;
  Type: string;
  AssociationCount: number | null;
}

export interface MicrosoftAdsSharedEntityAssociation {
  EntityId: string;
  EntityType: string;
  SharedEntityId: string;
  SharedEntityType: string;
}

/** Which Microsoft Ads API host a request goes to. */
export type MicrosoftAdsService = 'campaign' | 'customer' | 'reporting';

/** One error Microsoft returned, from Errors, OperationErrors, BatchErrors or PartialErrors. */
export interface MicrosoftAdsErrorDetail {
  code: number;
  errorCode?: string;
  message: string;
}

/** A ReportRequest in Microsoft's own JSON keys, e.g. { Type: 'CampaignPerformanceReportRequest', Columns, Scope, Time }. */
export interface MicrosoftAdsReportRequest {
  Type: string;
  Columns: string[];
  Scope: object;
  Time: object;
  Aggregation?: string;
  Filter?: object;
}
