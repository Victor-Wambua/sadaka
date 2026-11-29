/** Why an officer opens a named member's giving. Every view is logged with one of these. */
export type ViewReason = 'statement_request' | 'reconcile_receipt' | 'member_query';
export const VIEW_REASONS: readonly ViewReason[] = [
  'statement_request',
  'reconcile_receipt',
  'member_query',
];
export const VIEW_REASON_LABEL: Record<ViewReason, string> = {
  statement_request: 'The member asked for a statement',
  reconcile_receipt: 'Checking a receipt or a payment',
  member_query: 'The member asked about their giving',
};
