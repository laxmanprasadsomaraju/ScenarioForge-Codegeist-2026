/**
 * Storage keys for server-issued approvals, kept apart from approvals.ts so the
 * approval index can name them without importing the module that uses it.
 */

export const APPROVAL_KEY_PREFIX = 'remediation-approval:';

export function approvalRecordKey(approvalId: string): string {
  return `${APPROVAL_KEY_PREFIX}${approvalId}`;
}
