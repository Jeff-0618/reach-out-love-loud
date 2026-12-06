// The code printed on a seat's cards: group letter + running number inside the group, in seat order
// (seats 1-8 -> A1..A8, 9-16 -> B1..B8, ... for a 45-person event). The host reads "A2 finds C7" straight off this.
// Pure functions (no DOM) so the host console, the tests and any print helper share one definition.

/** Which group every SEAT sits in on the PRINTED cards (the card colour and code are on paper, so this can never move).
 *  Seats 1-45 are fixed:  A1-A8, B1-B8, C1-C8, D1-D7, E1-E7, F1-F7  (printed first).
 *  Seats 46-50 were printed as a top-up:  D8, E8, F8, A9, B9.
 *  Seats 51+ are the 7th group G (added when the head-count grew to 55): G1-G5.  Nothing already printed changes.
 *  A smaller head-count just uses the first seats.  Used whenever the formal event is (re)built, so it never disagrees with a printed card. */
export const PRINTED_GROUPS = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
const PRINTED_BASE = [8, 8, 8, 7, 7, 7];          // seats 1-45
const TOPUP = ['D', 'E', 'F', 'A', 'B'];           // seats 46-50
export const PRINTED_LAST_SEAT = 55;               // the last seat that has a printed card layout (G5)
export function printedSeatGroups(total) {
  const out = [];
  PRINTED_BASE.forEach((n, gi) => { for (let i = 0; i < n; i++) out.push(PRINTED_GROUPS[gi]); });
  out.push(...TOPUP);
  while (out.length < total) out.push('G');
  return out.slice(0, total);
}

/** Card colour per group on the printed cards: [colour name, ink colour]. G (gold) is the colour added for the 7th group. */
export const CARD_COLORS = {
  A: ['红', '#B3262E'], B: ['绿', '#1F6B3A'], C: ['蓝', '#1E4D8C'], D: ['紫', '#5E3A8C'],
  E: ['橙', '#C4560F'], F: ['青', '#0E7480'], G: ['金', '#7D6200'],
};

export function cardCodes(participants) {
  const next = {}, out = new Map();
  for (const p of [...(participants || [])].sort((a, b) => a.seq - b.seq)) {
    next[p.group] = (next[p.group] || 0) + 1;
    out.set(p.seq, `${p.group}${next[p.group]}`);
  }
  return out;
}

/** The "who finds whom" list for the host's Excel: one row per seat, sorted by group then card number.
 *  Columns: card, name, group, card to find, name of that person, their group, "A2 找 F7". */
export const PAIR_HEADER = ['卡号', '姓名', '组别', '要找的卡号', '要找的人姓名', '要找的人组别', '谁找谁'];
export function pairRows(participants, groupName = {}) {
  const ps = participants || [], codes = cardCodes(ps), bySeq = new Map(ps.map((p) => [p.seq, p]));
  const gn = (g) => groupName[g] || g;
  return [...ps].sort((a, b) => String(a.group).localeCompare(String(b.group)) || a.seq - b.seq).map((p) => {
    const t = p.target_seq ? bySeq.get(p.target_seq) : null;
    return [codes.get(p.seq), p.name || '', gn(p.group), t ? codes.get(t.seq) : '', t ? t.name || '' : '', t ? gn(t.group) : '', t ? `${codes.get(p.seq)} 找 ${codes.get(t.seq)}` : ''];
  });
}
