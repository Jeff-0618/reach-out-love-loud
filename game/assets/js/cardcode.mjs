// The code printed on a seat's cards: group letter + running number inside the group, in seat order
// (seats 1-8 -> A1..A8, 9-16 -> B1..B8, ... for a 45-person event). The host reads "A2 finds C7" straight off this.
// Pure function (no DOM) so the host console, the tests and any print helper share one definition.
export function cardCodes(participants) {
  const next = {}, out = new Map();
  for (const p of [...(participants || [])].sort((a, b) => a.seq - b.seq)) {
    next[p.group] = (next[p.group] || 0) + 1;
    out.set(p.seq, `${p.group}${next[p.group]}`);
  }
  return out;
}
