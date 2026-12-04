// Thin client for the Postgres RPC API (Supabase PostgREST  /rest/v1/rpc/<fn>).
// No SDK needed: plain fetch with timeout. All business rules are enforced server-side.
import { CONFIG } from './config.js';

export class NetworkError extends Error {
  constructor(msg) { super(msg); this.name = 'NetworkError'; }
}
export class ApiError extends Error {
  constructor(msg, status) { super(msg); this.name = 'ApiError'; this.status = status; }
}

const endpoint = (fn) =>
  (CONFIG.supabaseUrl ? CONFIG.supabaseUrl.replace(/\/+$/, '') : '') + '/rest/v1/rpc/' + fn;

export async function rpc(fn, args = {}, { timeoutMs = 8000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const headers = { 'Content-Type': 'application/json' };
  if (CONFIG.supabaseKey) {
    headers.apikey = CONFIG.supabaseKey;
    if (CONFIG.supabaseKey.startsWith('eyJ')) headers.Authorization = 'Bearer ' + CONFIG.supabaseKey; // legacy JWT anon key
  }
  let res;
  try {
    res = await fetch(endpoint(fn), { method: 'POST', headers, body: JSON.stringify(args), signal: ctrl.signal, cache: 'no-store' });
  } catch (e) {
    throw new NetworkError(e && e.name === 'AbortError' ? 'timeout' : String(e && e.message || e));
  } finally {
    clearTimeout(timer);
  }
  let body = null;
  try { body = await res.json(); } catch { /* non-JSON (gateway error page etc.) */ }
  if (!res.ok) {
    if (res.status >= 500 && !body) throw new NetworkError('HTTP ' + res.status);
    throw new ApiError((body && (body.message || body.error)) || 'HTTP ' + res.status, res.status);
  }
  if (body === null) throw new NetworkError('empty response');
  return body;
}

export const api = {
  state: (event = CONFIG.defaultEvent, opt) => rpc('game_state', { p_event: event }, opt),
  heartbeat: (event, screenId, version, lit, net) =>
    rpc('game_screen_heartbeat', { p_event: event, p_screen_id: screenId, p_version: version, p_lit: lit, p_net: net, p_ua: navigator.userAgent.slice(0, 150) }, { timeoutMs: 4000 }),
  playerState: (token, opt) => rpc('game_player_state', { p_join_token: token }, opt),
  setName: (token, name) => rpc('game_set_name', { p_join_token: token, p_name: name }),
  claim: (token, code, requestId, generation) =>
    rpc('game_claim', { p_join_token: token, p_code: code, p_request_id: requestId, p_generation: generation }, { timeoutMs: 10000 }),
  admin: {
    login: (passcode) => rpc('game_admin_login', { p_passcode: passcode }),
    logout: (t) => rpc('game_admin_logout', { p_token: t }),
    events: (t) => rpc('game_admin_events', { p_token: t }),
    overview: (t, event, limit = 300) => rpc('game_admin_overview', { p_token: t, p_event: event, p_claim_limit: limit }),
    validate: (t, event) => rpc('game_admin_validate', { p_token: t, p_event: event }),
    setStatus: (t, event, status) => rpc('game_admin_set_status', { p_token: t, p_event: event, p_status: status }),
    reset: (t, event, confirm, start = false) => rpc('game_admin_reset', { p_token: t, p_event: event, p_confirm: confirm, p_start: !!start }),
    pieceAction: (t, event, no, action, note) =>
      rpc('game_admin_piece_action', { p_token: t, p_event: event, p_piece_no: no, p_action: action, p_note: note || null }),
    updateParticipant: (t, event, seq, name, clue, ageBand) =>
      rpc('game_admin_update_participant', { p_token: t, p_event: event, p_seq: seq, p_name: name, p_clue: clue || null, p_age_band: ageBand || null }),
    setConfig: (t, event, showNames, showTargets) =>
      rpc('game_admin_set_config', { p_token: t, p_event: event, p_show_names: showNames, p_show_targets: showTargets }),
    // staged hints for ALL players: code = the card number of the person to look for, name = that person's name
    setHints: (t, event, code, name) => rpc('game_admin_set_hints', { p_token: t, p_event: event, p_code: !!code, p_name: !!name }),
    claimFor: (t, event, pieceNo, seq, note) =>
      rpc('game_admin_claim_for', { p_token: t, p_event: event, p_piece_no: pieceNo, p_player_seq: seq, p_note: note || null }),
    // formal events print permanent cards: replacing one needs the typed word REGEN (the server refuses otherwise)
    regenJoin: (t, event, seq, confirm) => rpc('game_admin_regen_join', { p_token: t, p_event: event, p_seq: seq, p_confirm: confirm || null }),
    regenQr: (t, event, pieceNo, confirm) => rpc('game_admin_regen_qr', { p_token: t, p_event: event, p_piece_no: pieceNo, p_confirm: confirm || null }),
    screen: (t, event, action, payload) => rpc('game_admin_screen', { p_token: t, p_event: event, p_action: action, p_payload: payload || {} }),
    groupUpdate: (t, event, id, name, color) => rpc('game_admin_group_update', { p_token: t, p_event: event, p_group_id: id, p_name: name, p_color: color }),
    snapshot: (t, event, reason) => rpc('game_admin_snapshot', { p_token: t, p_event: event, p_reason: reason || 'manual' }),
    restore: (t, event, id, confirm) => rpc('game_admin_restore', { p_token: t, p_event: event, p_snapshot_id: id, p_confirm: confirm }),
    setPositions: (t, event, positions) => rpc('game_admin_set_positions', { p_token: t, p_event: event, p_positions: positions }),
    changePasscode: (t, oldPass, newPass) => rpc('game_admin_change_passcode', { p_token: t, p_old: oldPass, p_new: newPass }),
    initDemo: (t, seed, confirm) => rpc('game_admin_init_demo', { p_token: t, p_seed: seed || '', p_confirm: confirm }),
    initFormal: (t, groups, roster, positions, seed, confirm, name) =>
      rpc('game_admin_init_formal', { p_token: t, p_groups: groups, p_roster: roster, p_positions: positions, p_seed: seed || '', p_confirm: confirm, p_name: name || 'Formal Event' }, { timeoutMs: 30000 }),
  },
};
