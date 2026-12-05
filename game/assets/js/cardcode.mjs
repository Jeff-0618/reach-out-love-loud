// The code printed on a seat's cards: group letter + running number inside the group, in seat order
// (seats 1-8 -> A1..A8, 9-16 -> B1..B8, ... for a 45-person event). The host reads "A2 finds C7" straight off this.
// Pure functions (no DOM) so the host console, the tests and any print helper share one definition.

/** Which group every SEAT sits in on the PRINTED cards (the card colour and code are on paper, so this can never move).
 *  Seats 1-45 are fixed: A1-A8, B1-B8, C1-C8, D1-D7, E1-E7, F1-F7.  Seats 46+ continue D, E, F, A, B, C, D ... so the groups stay
 *  balanced at EVERY head-count from 45 up: 46 -> D8, 47 -> E8, 48 -> F8, 49 -> A9, 50 -> B9, 51 -> C9 ...  A smaller head-count just
 *  uses the first seats.  Used whenever the host initialises the formal event, so a re-init never disagrees with a printed card. */
export const PRINTED_GROUPS = ['A', 'B', 'C', 'D', 'E', 'F'];
const PRINTED_BASE = [8, 8, 8, 7, 7, 7];
export function printedSeatGroups(total) {
  const out = [];
  PRINTED_GROUPS.forEach((g, gi) => { for (let i = 0; i < PRINTED_BASE[gi]; i++) out.push(g); });
  if (total <= out.length) return out.slice(0, total);
  for (let s = out.length; s < total; s++) out.push(PRINTED_GROUPS[(3 + (s - 45)) % 6]);
  return out;
}
/** Does the printed-card layout apply to this head-count / number of groups? (6 groups, every group present) */
export const usesPrintedLayout = (total, groups) => groups === 6 && Number.isInteger(total) && total >= 39 && total <= 120;

export function cardCodes(participants) {
  const next = {}, out = new Map();
  for (const p of [...(participants || [])].sort((a, b) => a.seq - b.seq)) {
    next[p.group] = (next[p.group] || 0) + 1;
    out.set(p.seq, `${p.group}${next[p.group]}`);
  }
  return out;
}
