import type { MemberRef } from '../../shared/attribution.ts';
import { formatMemberNo, MAX_SERIAL, maskMemberNo } from '../../shared/memberNo.ts';
import { maskPhone, normalisePhone } from '../../shared/phone.ts';
import { nairobiDate } from '../../shared/time.ts';
import { all, get, insert, run, tx } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { hmacHex } from '../lib/crypto.ts';
import { conflict, notFound, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import type { Ctx } from './context.ts';
import { need } from './guard.ts';

export const phoneHashOf = (key: string, normalised: string): Promise<string> =>
  hmacHex(key, `phone:${normalised}`);

export interface MemberRow {
  id: number;
  first_name: string;
  phone_masked: string | null;
  phone_hash: string | null;
  active: number;
  joined_on: string;
  anonymised_at: number | null;
}

export interface MemberListItem {
  id: number;
  memberNo: string;
  firstName: string;
  phoneMasked: string | null;
  active: boolean;
  joinedOn: string;
  anonymised: boolean;
}

const view = (m: MemberRow): MemberListItem => ({
  id: m.id,
  memberNo: formatMemberNo(m.id),
  firstName: m.first_name,
  phoneMasked: m.phone_masked,
  active: m.active === 1,
  joinedOn: m.joined_on,
  anonymised: m.anonymised_at !== null,
});

export interface NewMember {
  firstName: string;
  phone?: string;
  /** The treasurer showed the member the consent note and they agreed. */
  consentNoted: boolean;
}

export async function createMember(
  ctx: Ctx,
  phoneKey: string,
  input: NewMember,
): Promise<MemberListItem> {
  need(ctx, 'member.manage');
  const firstName = input.firstName.trim();
  if (!/^[\p{L}][\p{L}' -]{0,39}$/u.test(firstName))
    throw unprocessable('Use a first name only: letters, with no numbers.', 'firstName');
  if (!input.consentNoted)
    throw unprocessable(
      'Show the member the consent note and tick the box before adding them.',
      'consentNoted',
    );
  let masked: string | null = null;
  let hash: string | null = null;
  if (input.phone && input.phone.trim() !== '') {
    const normal = normalisePhone(input.phone);
    if (!normal)
      throw unprocessable(
        'Enter a Safaricom number like 0712 345 678, or leave it empty.',
        'phone',
      );
    masked = maskPhone(normal);
    hash = await phoneHashOf(phoneKey, normal);
  }
  return tx(ctx.db, () => {
    if (hash && get(ctx.db, 'SELECT id FROM members WHERE phone_hash = ?', hash))
      throw conflict('That phone number is already on file for a member.', 'duplicate_phone');
    const next =
      (get<{ n: number | null }>(ctx.db, 'SELECT MAX(id) AS n FROM members')?.n ?? 0) + 1;
    if (next > MAX_SERIAL)
      throw conflict('This church has used every member number.', 'serials_exhausted');
    const now = ctx.now();
    insert(
      ctx.db,
      `INSERT INTO members (id, first_name, phone_masked, phone_hash, consent_noted_at, joined_on, created_at) VALUES (?,?,?,?,?,?,?)`,
      next,
      firstName,
      masked,
      hash,
      now,
      nairobiDate(now),
      now,
    );
    audit(ctx, 'member.create', 'member', maskMemberNo(next), { hasPhone: hash !== null });
    return view(get<MemberRow>(ctx.db, 'SELECT * FROM members WHERE id = ?', next) as MemberRow);
  });
}

/** Names and numbers, with nothing about giving. */
export function listMembers(ctx: Ctx): MemberListItem[] {
  need(ctx, 'member.list');
  return all<MemberRow>(ctx.db, 'SELECT * FROM members ORDER BY id').map(view);
}

export function getMember(ctx: Ctx, id: number): MemberListItem {
  need(ctx, 'member.list');
  const m = get<MemberRow>(ctx.db, 'SELECT * FROM members WHERE id = ?', id);
  if (!m) throw notFound('We could not find that member.');
  return view(m);
}

/**
 * Erase a member: the name and phone are removed and the number is retired. Their gifts stay in the books as
 * accounting records with no person attached, and no statement can be issued for them afterwards.
 */
export function anonymiseMember(ctx: Ctx, id: number, reason: string): void {
  need(ctx, 'member.manage');
  if (reason.trim().length < 3) throw unprocessable('Say why, in a few words.', 'reason');
  tx(ctx.db, () => {
    const m = get<MemberRow>(ctx.db, 'SELECT * FROM members WHERE id = ?', id);
    if (!m) throw notFound('We could not find that member.');
    if (m.anonymised_at !== null)
      throw conflict('That member is already anonymised.', 'already_anonymised');
    run(
      ctx.db,
      `UPDATE members SET first_name = 'Former member', phone_masked = NULL, phone_hash = NULL, active = 0, anonymised_at = ? WHERE id = ?`,
      ctx.now(),
      id,
    );
    audit(ctx, 'member.anonymise', 'member', maskMemberNo(id), {
      reason: reason.trim().slice(0, 100),
    });
  });
}

export const memberRefs = (db: Db): MemberRef[] =>
  all<{ id: number; phone_hash: string | null; active: number }>(
    db,
    'SELECT id, phone_hash, active FROM members',
  ).map((m) => ({
    id: m.id,
    serial: m.id,
    phoneHash: m.phone_hash,
    active: m.active === 1,
  }));

export const knownSerials = (db: Db): Set<number> =>
  new Set(all<{ id: number }>(db, 'SELECT id FROM members WHERE active = 1').map((r) => r.id));
