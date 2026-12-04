-- apps/server/scripts/sql/2026-10-12-website-comms-slack-channel.sql
--
-- The Slack channel a website's client communications go to, set in Client Management's Account
-- Team step. Separate from slack_channel_id, which stays the alerts channel. Nullable, no backfill:
-- nothing reads it yet.
--
-- Approved by Andrew 2026-10-13; applied the same day through the Cloud SQL proxy.
ALTER TABLE website_account_team
  ADD COLUMN comms_slack_channel_id varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL AFTER slack_channel_id;
