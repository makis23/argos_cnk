// apps/server/src/modules/jobs/alerts/permission-change-digest/services/format.ts
import type { AccessChangeRow } from '@argos/types';

const SOURCE_LABELS: Record<string, string> = {
  permission_manager: 'Permission Manager',
  signup_default: 'signup default',
  module_deleted: 'module deleted',
  module_renamed: 'module renamed',
  internal_domain_signup: 'internal-domain sign-up',
  first_sign_in: 'first sign-in',
};

function subject(row: AccessChangeRow): string {
  if (row.userId === null) return `role *${row.roleName || `#${row.roleId}`}*`;
  return `*${row.userName || row.userEmail || `user #${row.userId}`}*`;
}

function actor(row: AccessChangeRow): string {
  return row.changedByName || (row.changedById === null ? 'system' : `user #${row.changedById}`);
}

const str = (value: unknown): string => (typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value));

/**
 * A permission key in words. Module-wide keys read as "SEM admin". Admin on the
 * `admin` module is the right to change everyone else's access, so it is
 * flagged rather than buried in the same phrasing as a plain grant.
 */
function keyLabel(row: AccessChangeRow, key: string): string {
  const level = key.endsWith('.admin') ? 'admin' : key.endsWith('.access') ? 'access' : null;
  const label = row.moduleName && level ? `${row.moduleName} ${level}` : key;
  return key === 'admin.admin' ? `:warning: *${label}* (can change everyone's access)` : `*${label}*`;
}

/** What happened, as a phrase. */
function what(row: AccessChangeRow): string {
  const d = row.detail ?? {};
  switch (row.changeType) {
    case 'permission_granted':
      return `granted ${keyLabel(row, str(d.key))}`;
    case 'permission_revoked':
      return `lost ${keyLabel(row, str(d.key))}`;
    case 'invited':
      return `invited as ${str(d.userType) || 'a'} user${d.accessExpiresAt ? ` until ${str(d.accessExpiresAt)} UTC` : ''}`;
    case 'activated':
      return 'signed in for the first time';
    case 'disabled':
      return 'disabled';
    case 'enabled':
      return 're-enabled';
    case 'expiry_set':
      return d.to ? `access set to expire ${str(d.to)} UTC` : 'expiry removed';
    case 'sessions_revoked':
      return `signed out everywhere (${str(d.revoked) || '0'} session(s))`;
    case 'role_assigned':
      return `given role *${str(d.roleName) || row.roleName || `#${row.roleId}`}*`;
    case 'role_removed':
      return `removed from role *${str(d.roleName) || row.roleName || `#${row.roleId}`}*`;
    case 'role_created':
      return 'created';
    case 'role_updated':
      return d.removedKey ? `lost ${keyLabel(row, str(d.removedKey))}` : 'edited';
    case 'role_deleted':
      return 'deleted';
    case 'keys_renamed':
      return `module *${str(d.from)}* renamed to *${str(d.to)}*; its permissions moved with it`;
    default:
      return row.changeType;
  }
}

/** One change as a sentence. */
export function describeChange(row: AccessChangeRow): string {
  const when = row.occurredAtUtc.toISOString().replace('T', ' ').slice(0, 16);
  const source = str(row.detail?.source ?? row.detail?.via);
  const src = source ? `${SOURCE_LABELS[source] || source}, ` : '';
  const who = row.changeType === 'keys_renamed' ? '' : `${subject(row)} — `;
  return `${who}${what(row)} by ${actor(row)} _(${src}${when} UTC)_`;
}

/** The whole digest message. */
export function buildDigestBlocks(
  rows: AccessChangeRow[],
  hours: number,
): { text: string; blocks: unknown[] } {
  if (rows.length === 0) {
    const text = `No permission changes in the last ${hours} hours.`;
    return {
      text,
      blocks: [
        {
          type: 'header',
          text: { type: 'plain_text', text: '🔐 Permission Change Digest', emoji: true },
        },
        { type: 'section', text: { type: 'mrkdwn', text: `✅ ${text}` } },
      ],
    };
  }

  const text = `${rows.length} permission change(s) in the last ${hours} hours`;
  const blocks: unknown[] = [
    {
      type: 'header',
      text: { type: 'plain_text', text: '🔐 Permission Change Digest', emoji: true },
    },
    { type: 'section', text: { type: 'mrkdwn', text: `*${text}*` } },
    { type: 'divider' },
  ];

  // Slack caps a message at 50 blocks total. We've already spent 3 on the
  // header/summary/divider above, leaving MAX_SECTION_BLOCKS for the rows
  // themselves. Chunk the rows LINES_PER_BLOCK at a time; if that still
  // wouldn't fit in the remaining budget, render as many full blocks as fit
  // minus one, and use that last block to say honestly how many further
  // changes were not shown, rather than silently dropping them or exceeding
  // the cap and having Slack reject the whole message. The summary text
  // above always reports the true total row count regardless of how many
  // rows actually get rendered here.
  const LINES_PER_BLOCK = 10;
  const MAX_SECTION_BLOCKS = 50 - blocks.length;

  let rendered = rows;
  let overflow = 0;
  const maxRowsWithoutOverflowNote = MAX_SECTION_BLOCKS * LINES_PER_BLOCK;
  if (rows.length > maxRowsWithoutOverflowNote) {
    const maxRowsWithOverflowNote = (MAX_SECTION_BLOCKS - 1) * LINES_PER_BLOCK;
    rendered = rows.slice(0, maxRowsWithOverflowNote);
    overflow = rows.length - rendered.length;
  }

  for (let i = 0; i < rendered.length; i += LINES_PER_BLOCK) {
    const chunk = rendered.slice(i, i + LINES_PER_BLOCK).map(describeChange).join('\n');
    blocks.push({ type: 'section', text: { type: 'mrkdwn', text: chunk } });
  }

  if (overflow > 0) {
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: `_…and ${overflow} more change(s) not shown._` },
    });
  }

  return { text, blocks };
}
