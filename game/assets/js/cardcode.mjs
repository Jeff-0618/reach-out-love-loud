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
export const PRINTED_LAST_SEAT = 55;               // (legacy contiguous layout, see seatPlan() below for the real one) last seat of the old 55-seat G5 layout
export function printedSeatGroups(total) {
  const out = [];
  PRINTED_BASE.forEach((n, gi) => { for (let i = 0; i < n; i++) out.push(PRINTED_GROUPS[gi]); });
  out.push(...TOPUP);
  while (out.length < total) out.push('G');
  return out.slice(0, total);
}

/** The seat number of every card that exists on paper, per group letter, in card-code order (index 0 = A1, B1, ...).
 *  A: A1-A8 = seats 1-8, A9 = seat 49 | B: B1-B8 = 9-16, B9 = 50 | C: C1-C8 = 17-24 | D: D1-D7 = 25-31, D8 = 46
 *  E: E1-E7 = 32-38, E8 = 47 | F: F1-F7 = 39-45, F8 = 48.   G is not printed in the first batch: G1, G2... = seats 51, 52, ... */
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
export const PRINTED_CARDS = {
  A: [...range(1, 8), 49], B: [...range(9, 16), 50], C: range(17, 24),
  D: [...range(25, 31), 46], E: [...range(32, 38), 47], F: [...range(39, 45), 48],
};
export const NEW_GROUP_FIRST_SEAT = 51;
export const NEW_GROUP_MAX = 70;                   // seat keys 51..120 are pre-generated

/** Which printed cards an event of these group sizes uses, for ANY head-count and ANY group sizes.
 *  sizes = {A:7, B:8, C:7, D:7, E:7, F:7, G:8}.  A group uses the FIRST n cards of its letter (A1..An), so every card keeps the exact code
 *  printed on it; cards that are not needed simply stay in the drawer.  Returns the roster for game.init_event: [{group, seat}], seats strictly ascending
 *  (seat numbers may skip: that is what lets 51 people play on cards that were printed for 50 without an empty seat in the game). */
export function seatPlan(sizes) {
  const out = [];
  for (const g of PRINTED_GROUPS) {
    const n = Number(sizes?.[g] || 0);
    if (!Number.isInteger(n) || n < 0) throw new Error(`group ${g}: bad size ${sizes?.[g]}`);
    if (g === 'G') {
      if (n > NEW_GROUP_MAX) throw new Error(`group G can have at most ${NEW_GROUP_MAX} players`);
      for (let i = 0; i < n; i++) out.push({ group: g, seat: NEW_GROUP_FIRST_SEAT + i });
    } else {
      if (n > PRINTED_CARDS[g].length) throw new Error(`group ${g} has only ${PRINTED_CARDS[g].length} printed cards, ${n} needed`);
      PRINTED_CARDS[g].slice(0, n).forEach((seat) => out.push({ group: g, seat }));
    }
  }
  return out.sort((a, b) => a.seat - b.seat);
}
/** The printed cards a given plan leaves in the drawer, as card codes ("A8", "A9", ...). */
export function unusedPrintedCards(plan) {
  const used = new Set(plan.map((p) => p.seat));
  return Object.entries(PRINTED_CARDS).flatMap(([g, seats]) => seats.map((seat, i) => ({ code: `${g}${i + 1}`, seat })).filter((c) => !used.has(c.seat)));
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
 *  Columns: card, name, group, card to find, name of that person, their group, "A 组 → F 组" (one cell to filter by which group finds which), "A2 找 F7". */
export const PAIR_HEADER = ['卡号', '姓名', '组别', '要找的卡号', '要找的人姓名', '要找的人组别', '哪组找哪组', '谁找谁'];
export function pairRows(participants, groupName = {}) {
  const ps = participants || [], codes = cardCodes(ps), bySeq = new Map(ps.map((p) => [p.seq, p]));
  const gn = (g) => groupName[g] || g;
  return [...ps].sort((a, b) => String(a.group).localeCompare(String(b.group)) || a.seq - b.seq).map((p) => {
    const t = p.target_seq ? bySeq.get(p.target_seq) : null;
    return [codes.get(p.seq), p.name || '', gn(p.group), t ? codes.get(t.seq) : '', t ? t.name || '' : '', t ? gn(t.group) : '', t ? `${gn(p.group)} → ${gn(t.group)}` : '', t ? `${codes.get(p.seq)} 找 ${codes.get(t.seq)}` : ''];
  });
}
