// A scanned LOGIN QR is authoritative. A delayed reply must never replace the current card.
import { PRINTED_CARDS, NEW_GROUP_FIRST_SEAT } from './cardcode.mjs';

const valid = (token) => typeof token === 'string' && /^[0-9a-f]{20,200}$/i.test(token);
export function createLoginIdentity(initialToken) {
  let token = valid(initialToken) ? initialToken.toLowerCase() : null;
  let revision = 0;
  return {
    get token() { return token; },
    adopt(next) {
      if (!valid(next)) return false;
      next = next.toLowerCase();
      if (next === token) return false;
      token = next; revision++; return true;
    },
    capture() { return { token, revision }; },
    isCurrent(request) { return request.token === token && request.revision === revision; },
    clear() { token = null; revision++; },
  };
}

export function printedCardCode(seq, group) {
  seq = Number(seq);
  if (group === 'G' && seq >= NEW_GROUP_FIRST_SEAT) return 'G' + (seq - NEW_GROUP_FIRST_SEAT + 1);
  const ordinal = PRINTED_CARDS[group]?.indexOf(seq) ?? -1;
  return ordinal >= 0 ? group + (ordinal + 1) : String(seq).padStart(2, '0');
}
