/**
 * Who a gift is recorded to, decided when the money has arrived and never before, so that the page cannot be
 * used to find out whether a number or a phone belongs to a member.
 */
export interface MemberRef {
  id: number;
  serial: number;
  phoneHash: string | null;
  active: boolean;
}

export type AttributionReason =
  | 'member_number'
  | 'phone_match'
  | 'no_claim'
  | 'unknown_member'
  | 'phone_mismatch'
  | 'inactive_member'
  | 'ambiguous_phone';

export interface Attribution {
  memberId: number | null;
  reason: AttributionReason;
}

export interface Claim {
  /** The serial from a member number that passed its check digit, or null when none was given. */
  serial: number | null;
  /** The keyed hash of the phone that paid. */
  phoneHash: string;
  /** The giver asked for the gift to be recorded to the member that owns this phone. */
  recordToMe: boolean;
}

export function resolveAttribution(claim: Claim, members: readonly MemberRef[]): Attribution {
  if (claim.serial !== null) {
    const m = members.find((x) => x.serial === claim.serial);
    if (!m) return { memberId: null, reason: 'unknown_member' };
    if (!m.active) return { memberId: null, reason: 'inactive_member' };
    if (m.phoneHash !== null && m.phoneHash !== claim.phoneHash)
      return { memberId: null, reason: 'phone_mismatch' };
    return { memberId: m.id, reason: 'member_number' };
  }
  if (!claim.recordToMe) return { memberId: null, reason: 'no_claim' };
  const byPhone = members.filter((x) => x.active && x.phoneHash === claim.phoneHash);
  if (byPhone.length === 1)
    return { memberId: (byPhone[0] as MemberRef).id, reason: 'phone_match' };
  return { memberId: null, reason: byPhone.length > 1 ? 'ambiguous_phone' : 'no_claim' };
}

/** What to tell the giver, plainly. The member number is never repeated back unless it was used. */
export const ATTRIBUTION_COPY: Record<AttributionReason, string> = {
  member_number: 'Recorded to your giving record.',
  phone_match: 'Recorded to your giving record.',
  no_claim: 'Recorded as an anonymous gift.',
  unknown_member:
    'Recorded as an anonymous gift: the member number you entered could not be matched. Ask the treasurer if you want it linked to you.',
  phone_mismatch:
    'Recorded as an anonymous gift: the member number you entered does not go with the phone you paid from. Ask the treasurer if you want it linked to you.',
  inactive_member:
    'Recorded as an anonymous gift: the member number you entered is no longer in use.',
  ambiguous_phone:
    'Recorded as an anonymous gift: this phone could not be matched to a single record. Use your member number next time.',
};
