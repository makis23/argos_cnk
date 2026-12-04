// packages/types/src/checks/microsoft-account-health.ts
//
// A Microsoft Ads account's state, read from Customer Management GetAccount
// (services/microsoft-ads.ts getAccountStatus).

/** The three GetAccount status fields, raw, plus what the payloads need. */
export interface MicrosoftAccountStatus {
  accountId: string;
  /** Draft, Active, Inactive, Pause, Pending or Suspended; null when absent or nil. */
  lifeCycleStatus: string | null;
  /** e.g. ClearFinancialStatus, Hold, TaxOnHold, UserHold, WriteOff; null when absent or nil. */
  financialStatus: string | null;
  /** 1 user, 2 billing service, 4 both. Null when absent, nil or not a whole number. */
  pauseReason: number | null;
  /** PauseReason exactly as returned, so a value that did not parse is visible. */
  pauseReasonRaw: string | null;
  accountName: string | null;
  parentCustomerId: string | null;
  /** The start of the response body, kept for a skip reason when the status cannot be read. */
  rawExcerpt: string;
}
