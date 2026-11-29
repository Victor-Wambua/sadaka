import { formatMemberNo } from './memberNo.ts';
import { addDays } from './time.ts';

/**
 * An invented paybill statement for the demo, dated this week, with the kinds of line a treasurer meets: exact
 * matches, a fund code with a typo, a wrong member number, and a member number with no fund. Importing it twice shows that
 * a repeat records nothing.
 */
export function sampleStatement(today: string): string {
  const day = (back: number) => addDays(today, -back);
  const stamp = (d: string, hhmm: string) => `${d} ${hhmm}:00`;
  const id = (d: string, n: number) =>
    `SMP${d.slice(2).replaceAll('-', '')}${String(n).padStart(2, '0')}`;
  const rows: [string, string, string, string, string][] = [
    [id(day(3), 1), stamp(day(3), '09:12'), '1,000.00', 'TITHE', '2547****214'],
    [
      id(day(3), 2),
      stamp(day(3), '10:40'),
      '2,500.00',
      `${formatMemberNo(3)} BUILD`,
      '2547****398',
    ],
    [id(day(2), 1), stamp(day(2), '08:05'), '700.00', 'BULDING', '2547****771'],
    [id(day(2), 2), stamp(day(2), '12:30'), '400.00', `${formatMemberNo(77)} TITHE`, '2547****552'],
    [id(day(1), 1), stamp(day(1), '07:55'), '1,200.00', formatMemberNo(8), '2547****103'],
    [id(day(1), 2), stamp(day(1), '18:20'), '500.00', 'MISSION', '2547****689'],
  ];
  const head =
    'Receipt No.,Completion Time,Details,Transaction Status,Paid In,Withdrawn,A/C No.,Other Party Info';
  return [
    head,
    ...rows.map(
      ([r, t, amt, acct, who]) =>
        `${r},${t},Pay Bill from ${who},Completed,"${amt}",,${acct},${who}`,
    ),
  ].join('\n');
}
