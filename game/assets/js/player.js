// Player (phone) page - deliberately simple: who I am (name + group), scan a puzzle QR, my recent scans.
// Identity = the personal LOGIN QR (join link). Scanning the same QR again always brings the same person back.
// The phone never decides whether a claim succeeded - only the server's reply counts.
import { api, NetworkError } from './api.js';
import { qrSvg, pieceQrUrl, extractCode, prettyShort } from './qr.js';
import { startScanner, cameraSupported } from './scanner.js';
import { GameAudio } from './audio.js';
import { createPoller } from './poller.mjs';
import { createLoginIdentity, printedCardCode } from './login-identity.mjs';

const LS_TOKEN = 'hl.join.v1';
const SS_PENDING_CODE = 'hl.pendingCode.v1';
const SS_TOKEN = 'hl.join.tab.v2';
const audio = new GameAudio();
const $ = (s) => document.querySelector(s);
const app = $('#app');

const store = {
  get: (k, s = false) => { try { return (s ? sessionStorage : localStorage).getItem(k); } catch { return null; } },
  set: (k, v, s = false) => { try { (s ? sessionStorage : localStorage).setItem(k, v); } catch { /* private mode */ } },
  del: (k, s = false) => { try { (s ? sessionStorage : localStorage).removeItem(k); } catch { /* noop */ } },
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uuid = () => (crypto.randomUUID ? crypto.randomUUID()
  : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const identity = createLoginIdentity(store.get(SS_TOKEN, true) || store.get(LS_TOKEN));
let token = identity.token;
if (token) store.set(SS_TOKEN, token, true);
let ps = null;            // last good player state from the server
let net = 'connecting';   // connecting | ok | down
let pending = null;       // {code, reqId, gen} claim sent but not confirmed (network failure)
let result = null;        // last claim result card
let busy = false;
let scanner = null;
let nameBusy = false;
const soundedRequests = new Set();
let sig = '';

const STATUS_LABEL = { lobby: '等待开始', running: '进行中', paused: '已暂停', completed: '已完成', ended: '已结束' };
const NOT_RUNNING = {
  lobby: '活动还没有开始，请等待工作人员宣布开始。',
  paused: '活动暂时暂停，请稍候。',
  completed: '所有拼图都已完成，真好！',
  ended: '活动已经结束。',
};
const OUTCOME_LABEL = {
  success: '领取成功', already_claimed: '已被领取', wrong_group: '不是本组的拼图', invalid_code: '二维码无效',
  own_piece: '自己的二维码', not_running: '活动未开放', stale_generation: '新一轮已开始', admin_claim: '主持人点亮',
  reserve_player: '备用卡尚未启用', reserve_card: '对方卡片尚未启用',
};

// ------------------------------------------------------------ boot / identity
function useIdentity(next) {
  const changed = identity.adopt(next);
  token = identity.token;
  store.set(SS_TOKEN, token, true); store.set(LS_TOKEN, token);
  if (changed) {
    ps = null; pending = null; result = null; busy = false; nameBusy = false; sig = '';
    store.del(SS_PENDING_CODE, true);
    closeScanner(); const manual = $('#manual'); if (manual) manual.hidden = true;
    app.innerHTML = '<section class="card center"><p>正在读取这张卡的身份…</p></section>';
  }
}
function clearIdentity() {
  const old = token; identity.clear(); token = null;
  store.del(SS_TOKEN, true);
  if (store.get(LS_TOKEN) === old) store.del(LS_TOKEN);
}

function readHash() {
  const h = location.hash.replace(/^#/, '');
  if (!h) return;
  const params = new URLSearchParams(h);
  const j = params.get('j'), p = params.get('p');
  if (j && /^[0-9a-f]{20,200}$/i.test(j)) {
    useIdentity(j); // the card just scanned always wins over any remembered account
  }
  if (p) store.set(SS_PENDING_CODE, p.slice(0, 400), true);
  history.replaceState(null, '', location.pathname + location.search);
}

function renderJoin(msg) {
  app.innerHTML = `
    <section class="card center">
      <h1 class="h1">欢迎！</h1>
      <p class="muted">请用手机相机扫描你的<strong>登录二维码</strong>进入。<br>已经扫过的话，再扫一次，就会回到你自己的页面。</p>
      ${msg ? `<p class="notice error" role="alert">${esc(msg)}</p>` : ''}
      <details class="tiny"><summary>扫不了？粘贴登录链接</summary>
        <form id="join-form" class="stack" autocomplete="off" style="margin-top:10px">
          <input id="join-input" class="text-input" placeholder="粘贴登录链接" aria-label="登录链接" spellcheck="false">
          <button class="btn primary" type="submit">进入</button>
        </form></details>
    </section>`;
  $('#join-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const raw = $('#join-input').value.trim();
    const m = raw.match(/[#?&]j=([0-9a-fA-F]{20,200})/) || raw.match(/^([0-9a-fA-F]{20,200})$/);
    if (!m) return renderJoin('这不像有效的登录链接，请向工作人员确认。');
    useIdentity(m[1]);
    await refresh(true);
  });
}

// ------------------------------------------------------------ polling
// ONE state request at a time: a poll that is still waiting for the server is never joined by a second one, and a forced refresh
// (after a scan, a link change...) that arrives meanwhile simply runs right after it. Resolves true when the server answered.
let refreshing = null, refreshAgain = false;
function refresh(force = false) {
  if (refreshing) { refreshAgain = refreshAgain || force; return refreshing; }
  refreshing = (async () => {
    let f = force, ok = true;
    do { refreshAgain = false; ok = await loadState(f); f = true; } while (refreshAgain);
    return ok;
  })().finally(() => { refreshing = null; });
  return refreshing;
}

async function loadState(force) {
  if (!token) { if (force || !$('#join-form')) renderJoin(); return true; }      // (a poll must not wipe a link the player is pasting)
  const request = identity.capture();
  try {
    const s = await api.playerState(request.token, { timeoutMs: 7000 });
    if (!identity.isCurrent(request)) return true;
    setNet('ok');
    if (!s.ok) {
      if (s.error === 'UNAUTHORIZED') {
        clearIdentity(); ps = null;
        renderJoin('这个登录二维码无效，或已被工作人员更换。请向工作人员确认。');
        return true;
      }
      return false;
    }
    const genChanged = ps && ps.generation !== s.generation;
    ps = s;
    if (genChanged) { pending = null; result = { kind: 'info', title: '新一轮游戏开始了', text: '可以重新开始寻找。' }; }
    const next = JSON.stringify([s.version, s.generation, s.status, s.claimed, s.me, s.my_piece, s.group_progress, s.target, s.targets, s.hint, s.history.length && s.history[0], !!pending, result, nameBusy]);
    if (force || next !== sig) { sig = next; render(); }
    return true;
  } catch (e) {
    if (!identity.isCurrent(request)) return true;
    setNet('down');
    if (!ps) app.innerHTML = '<section class="card center"><p class="notice warn" role="alert">网络暂时不稳定，正在重试连接…</p></section>';
    return false;
  }
}

function setNet(v) {
  net = v;
  const d = $('#netdot');
  d.dataset.state = v;
  $('#nettext').textContent = v === 'ok' ? '已连接' : v === 'down' ? '网络不稳定，重连中…' : '连接中';
}

// ------------------------------------------------------------ rendering
function render() {
  if (!ps) return;
  // never rebuild the page while the player is typing a name
  const a = document.activeElement;
  if (ps.me.name_set === false && a && a.id === 'name-input' && a.value !== a.defaultValue) return;
  const me = ps.me, mp = ps.my_piece;
  const gp = ps.group_progress;
  const canScan = ps.status === 'running' && me.active !== false && me.name_set !== false;
  const statusNote = me.active === false ? '<p class="notice info">这是备用卡，请联系工作人员启用后再参与寻找。</p>'
    : me.name_set === false ? '<p class="notice info">请先填写名字，保存后才能扫码。</p>'
    : ps.status !== 'running' ? `<p class="notice info">${esc(NOT_RUNNING[ps.status] || '')}</p>` : '';
  const pct = gp.needed ? Math.round((100 * gp.claimed) / gp.needed) : 0;

  app.innerHTML = `
    ${resultHtml()}
    <section class="card id-card" style="--g:${esc(me.group.color)}">
      <div class="id-row">
        <div class="avatar" aria-label="我的卡号">${esc(ps.mode === 'formal' ? printedCardCode(me.seq, me.group.id) : String(me.seq).padStart(2, '0'))}</div>
        <div class="id-main">
          <div class="name">${esc(me.name)}</div>
          <div class="meta"><span class="gdot"></span><strong class="gname">${esc(me.group.name)}</strong></div>
        </div>
        <span class="pill s-${esc(ps.status)}">${esc(STATUS_LABEL[ps.status] || ps.status)}</span>
      </div>
      ${nameHtml()}
    </section>

    ${me.active === false ? '' : hintHtml()}
    ${me.active === false ? '' : targetsHtml()}

    <section class="card scan-card">
      ${statusNote}
      <button id="btn-scan" class="btn primary big" type="button" ${canScan ? '' : 'disabled'}>📷 扫描拼图二维码</button>
      <button id="btn-manual" class="btn ghost" type="button" ${canScan ? '' : 'disabled'}>相机不能用？输入代码</button>
      <div class="gprog" aria-label="本组进度"><div class="bar"><i style="width:${pct}%"></i></div>
        ${gp.reserve_total ? `<p class="tiny muted">本组有 ${gp.reserve_total} 块备用拼图，由工作人员处理。</p>` : ''}
        <p class="tiny muted">${esc(me.group.name)}已领取 <strong>${gp.claimed} / ${gp.needed}</strong> · 全场 ${ps.claimed} / ${ps.total}${ps.status === 'completed' ? ' ✨ 画作完成！' : ''}</p></div>
    </section>

    ${historyHtml()}

    <details class="card mycode">
      <summary>我的拼图二维码（给别人扫）</summary>
      <div class="qr-card">
        <div class="qr-wrap ${mp.claimed ? 'claimed' : ''}">${qrSvg(pieceQrUrl(location.origin, mp.qr_token), { label: '我的拼图二维码' })}</div>
        <div class="short" aria-label="短代码">${esc(prettyShort(mp.short_code))}</div>
        <p class="tiny muted center">${mp.claimed ? `这块拼图已被${mp.claimed_by ? ' ' + esc(mp.claimed_by) + ' ' : ''}领取 ✓` : '这是你卡片上的拼图二维码；卡片不在身边时，可以给对方看这个。'}</p>
      </div>
    </details>`;

  $('#btn-scan').addEventListener('click', openScanner);
  $('#btn-manual').addEventListener('click', openManual);
  document.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', onAct));
  const nf = $('#name-form'); if (nf) nf.addEventListener('submit', onName);
}

/** One registration per card. The database also enforces this for older phone pages. */
function nameHtml() {
  if (ps.me.name_set !== false) return '<p class="tiny muted">姓名已登记，不能更改。</p>';
  return `<form id="name-form" class="nameform" autocomplete="off">
    <label class="tiny muted" for="name-input">请输入你的名字，保存后不能更改，请确认后提交。</label>
    <div class="row"><input id="name-input" class="text-input" maxlength="20" placeholder="你的名字" style="flex:1;min-width:0">
      <button id="name-save" class="btn primary" type="submit" ${nameBusy ? 'disabled' : ''}>${nameBusy ? '保存中…' : '确认名字'}</button></div>
    <p id="name-feedback" class="tiny muted" role="status"></p>
  </form>`;
}

function resultHtml() {
  const pc = store.get(SS_PENDING_CODE, true);
  let confirm = '';
  if (pc && ps && ps.status) {
    confirm = `<section class="card notice-card info" role="alert"><strong>你扫描到了一个拼图二维码</strong>
      <p class="muted">请确认你已经和对方完成了线下互动，再点击领取。</p>
      <div class="row"><button class="btn primary" data-act="confirm-deeplink" type="button">确认领取</button>
      <button class="btn ghost" data-act="cancel-deeplink" type="button">取消</button></div></section>`;
  }
  if (!result) return confirm;
  const r = result;
  return confirm + `<section class="card notice-card ${esc(r.kind)}" role="${r.kind === 'error' ? 'alert' : 'status'}">
    <strong>${esc(r.title || '')}</strong>
    ${r.text ? `<p>${esc(r.text)}</p>` : ''}
    <div class="row">
      ${r.retry ? '<button class="btn primary" data-act="retry" type="button">重试</button>' : ''}
      ${r.kind !== 'pending' ? '<button class="btn ghost small" data-act="dismiss" type="button">知道了</button>' : ''}
    </div></section>`;
}

function historyHtml() {
  const h = (ps.history || []).slice(0, 5);
  if (!h.length) return '';
  const rows = h.map((x) => {
    const t = new Date(x.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    return `<li class="${x.outcome === 'success' && !x.superseded ? 'ok' : ''}"><span>${esc(t)}</span><span>${esc(OUTCOME_LABEL[x.outcome] || x.outcome)}${x.superseded ? '（已撤回）' : ''}</span></li>`;
  }).join('');
  return `<section class="card"><div class="eyebrow">我的扫描记录</div><ul class="hist">${rows}</ul></section>`;
}

async function onName(e) {
  e.preventDefault();
  if (nameBusy || !ps || ps.me.name_set !== false) return;
  const v = $('#name-input').value.trim(); if (!v) return;
  const request = identity.capture(); nameBusy = true;
  const button = $('#name-save'); if (button) { button.disabled = true; button.textContent = '保存中…'; }
  try {
    const r = await api.setName(request.token, v);
    if (!identity.isCurrent(request)) return;
    if (r.ok || r.error === 'NAME_LOCKED') {
      if (r.error === 'NAME_LOCKED') result = { kind: 'info', title: '这张卡已有登记姓名', text: `已登记为「${r.name}」，不能更改。请确认你拿的是自己的登录卡。` };
      nameBusy = false; sig = ''; await refresh(true);
    } else { const feedback = $('#name-feedback'); if (feedback) feedback.textContent = '请输入 1–20 个字。'; }
  } catch {
    if (!identity.isCurrent(request)) return;
    const feedback = $('#name-feedback'); if (feedback) feedback.textContent = '网络暂时不稳定，尚未确认保存，请再提交一次。';
  } finally {
    if (identity.isCurrent(request)) {
      nameBusy = false;
      const save = $('#name-save'); if (save) { save.disabled = false; save.textContent = '确认名字'; }
    }
  }
}

function onAct(e) {
  const a = e.currentTarget.dataset.act;
  if (a === 'dismiss') { result = null; sig = ''; render(); }
  else if (a === 'retry' && pending) doClaim(pending.code, true);
  else if (a === 'confirm-deeplink') { const c = store.get(SS_PENDING_CODE, true); store.del(SS_PENDING_CODE, true); if (c) doClaim(c); }
  else if (a === 'cancel-deeplink') { store.del(SS_PENDING_CODE, true); sig = ''; render(); }
}

// ------------------------------------------------------------ claiming
const LOGIN_QR = /[#?&]j=[0-9a-f]{20,}/i;

async function doClaim(raw, retry = false) {
  if (busy || !ps || ps.me.name_set === false) return;
  const request = identity.capture();
  if (LOGIN_QR.test(String(raw))) {        // somebody scanned a LOGIN card in the puzzle scanner: explain, do not bother the server
    result = { kind: 'warn', title: '这是登录二维码', text: '登录二维码只用来进入页面。请扫描对方的「拼图二维码」。' };
    sig = ''; render(); return;
  }
  const code = extractCode(raw);
  if (!code) return;
  busy = true;
  const reqId = retry && pending ? pending.reqId : uuid();
  let gen = retry && pending ? pending.gen : ps.generation;     // a retry keeps the ORIGINAL request identity
  pending = { code, reqId, gen };
  result = { kind: 'pending', title: '正在向服务器确认…', text: '' };
  sig = ''; render();
  try {
    let r = await api.claim(request.token, code, reqId, gen);
    if (!identity.isCurrent(request)) return;
    if (r.outcome === 'stale_generation' && !retry) {
      // The host reset the game after this phone last refreshed. A FRESH scan is simply valid in the new round:
      // learn the current round from the reply and scan again, so the player never has to rescan by hand.
      gen = r.generation;
      pending = { code, reqId: uuid(), gen };
      ps.generation = gen;                      // we now know the new round: do not announce it over the claim result
      r = await api.claim(request.token, code, pending.reqId, gen);
      if (!identity.isCurrent(request)) return;
    }
    pending = null;
    setNet('ok');
    result = describe(r);
    if (r.outcome === 'success') {
      if (!soundedRequests.has(reqId)) {          // sound + haptics exactly once per confirmed success
        soundedRequests.add(reqId);
        try { navigator.vibrate && navigator.vibrate([60, 40, 90]); } catch { /* noop */ }
        audio.phoneSuccess();
      }
    }
  } catch (e) {
    if (!identity.isCurrent(request)) return;
    if (e instanceof NetworkError) {
      setNet('down');
      result = { kind: 'error', title: '没有确认', text: '网络暂时不稳定，这次领取尚未确认，请重试。', retry: true };
    } else {
      pending = null;
      result = { kind: 'error', title: '服务器暂时无法处理', text: '请稍后再试，或联系工作人员。' };
    }
  } finally {
    if (identity.isCurrent(request)) busy = false;
  }
  if (!identity.isCurrent(request)) return;
  sig = ''; await refresh(true);
}

/** Staged hints the host opens during the game (step 1 = the card number, step 2 = the name): who should I look for?
 *  Nothing is drawn until the host opens a step. A name that has not been entered yet is said so instead of showing a placeholder. */
function hintHtml() {
  const h = ps.hint;
  if (!h || (!h.code && !h.name && !h.name_pending)) return '';
  const parts = [];
  if (h.code) parts.push(`<div class="hint-code"><span class="hint-badge">${esc(h.code)}</span>${h.group ? `<span class="hint-group">${esc(h.group.name)}</span>` : ''}</div>`);
  if (h.name) parts.push(`<div class="hint-name">${esc(h.name)}</div>`);
  else if (h.name_pending) parts.push('<p class="tiny muted">对方还没有输入名字 —— 先用卡号找找看。</p>');
  if (h.code && ps.mode === 'formal') parts.push('<p class="tiny muted">卡号就印在对方二维码卡背面的大字上。</p>');
  return `<section class="card clue hint-card" aria-label="提示"><div class="eyebrow">提示 · 你要找的人</div>${parts.join('')}</section>`;
}

/** Only when the host switched hints on ("show_targets"): who do we still need to find? */
function targetsHtml() {
  if (Array.isArray(ps.targets)) {
    if (!ps.targets.length) {
      if (ps.group_progress && ps.group_progress.reserve_left) return '<section class="card clue"><div class="eyebrow">你们组的拼图</div><div class="clue-text">可寻找的拼图已全部领取，备用拼图由工作人员处理。</div></section>';
      return ps.group_progress && ps.group_progress.needed
        ? '<section class="card clue"><div class="eyebrow">你们组的拼图</div><div class="clue-text">✓ 已经全部领取！等其他组完成吧。</div></section>' : '';
    }
    const items = ps.targets.map((t) => `<li>${esc(t.clue || t.name)}</li>`).join('');
    return `<section class="card clue"><div class="eyebrow">你们组还需要找 ${ps.targets.length} 个人</div><ul class="clue-list">${items}</ul></section>`;
  }
  return ps.target ? `<section class="card clue"><div class="eyebrow">你要寻找的人</div><div class="clue-text">${esc(ps.target.clue || ps.target.name)}</div></section>` : '';
}
const leftText = (n) => (n === undefined || n === null ? '' : n > 0 ? ` 你们组还需要 ${n} 块。` : ' 你们组需要的拼图已经全部领取！');

function describe(r) {
  switch (r.outcome) {
    case 'reserve_player':
      return { kind: 'info', title: '这是备用卡', text: '请联系工作人员启用这张卡，再参与寻找。' };
    case 'reserve_card':
      return { kind: 'info', title: '这张卡暂未启用', text: '这块备用拼图由工作人员处理，请继续寻找自己的目标。' };
    case 'success':
      return { kind: 'success', title: `获得了拼图 ${r.piece_no}！`, text: (r.completed ? '最后一块！大荧幕上的画作完整显现了。' : `大荧幕正在点亮…（${r.claimed} / ${r.total}）`) + leftText(r.group_left) };
    case 'already_claimed':
      return { kind: 'warn', title: '已领取', text: '这块拼图已经领取过了' + (r.claimed_by_name ? `（${r.claimed_by_name} 已领取）` : '') + (r.group_left === 0 ? '。你们组需要的拼图已经全部领取，不用再扫了，等其他组完成吧。' : '，请寻找下一块。' + leftText(r.group_left)) };
    case 'wrong_group':
      return { kind: 'warn', title: '不是你们组的拼图', text: '这不是你们组需要的拼图，请继续寻找正确人物。' + (r.owner_group ? `（这块属于 ${r.owner_group} 组）` : '') };
    case 'invalid_code':
      return { kind: 'error', title: '二维码无效', text: '二维码无效，请向工作人员确认。' };
    case 'own_piece':
      return { kind: 'warn', title: '这是你自己的二维码', text: '请去寻找其他人，扫描他们的二维码。' };
    case 'not_running':
      return { kind: 'info', title: '现在还不能领取', text: NOT_RUNNING[r.status] || '活动当前不开放领取。' };
    case 'stale_generation':
      return { kind: 'info', title: '新一轮游戏已开始', text: '请再扫一次。' };
    case 'rate_limited':
      return { kind: 'warn', title: '操作太频繁', text: '请稍候几秒再试。' };
    case 'unauthorized':
      clearIdentity();
      return { kind: 'error', title: '身份无效', text: '请向工作人员确认你的登录二维码。' };
    default:
      return { kind: 'error', title: '出了点问题', text: '请稍后重试，或联系工作人员。' };
  }
}

// ------------------------------------------------------------ scanner / manual entry
async function openScanner() {
  audio.unlock();                    // user gesture: lets the success chime play later
  const sheet = $('#sheet'); const hint = $('#sheet-hint');
  sheet.hidden = false; hint.textContent = '正在打开相机…';
  if (!cameraSupported() && !navigator.mediaDevices) { return cameraFailed('insecure'); }
  try {
    scanner = await startScanner($('#video'), async (text) => {
      closeScanner();
      await doClaim(text);
    });
    hint.textContent = '把对方的拼图二维码放进框内。';
  } catch (e) { cameraFailed(e.kind || 'unknown'); }
}
function cameraFailed(kind) {
  const msg = {
    denied: '相机权限被拒绝。请在浏览器设置里允许使用相机，或改用输入代码。',
    nocamera: '找不到可用的相机。请改用输入代码。',
    busy: '相机正被其他应用占用。请关闭后重试，或改用输入代码。',
    insecure: '当前连接不是 HTTPS，浏览器不允许使用相机。请改用输入代码。',
    unsupported: '这个浏览器不支持网页相机。请改用输入代码。',
  }[kind] || '无法打开相机。请改用输入代码。';
  $('#sheet-hint').textContent = msg;
  $('#sheet-hint').classList.add('warn-text');
}
function closeScanner() {
  if (scanner) { scanner.stop(); scanner = null; }
  $('#sheet').hidden = true;
  $('#sheet-hint').classList.remove('warn-text');
}
function openManual() {
  closeScanner(); audio.unlock();
  $('#manual').hidden = false;
  const i = $('#manual-input'); i.value = ''; setTimeout(() => i.focus(), 50);
}
$('#sheet-close').addEventListener('click', closeScanner);
$('#sheet-manual').addEventListener('click', openManual);
$('#manual-close').addEventListener('click', () => { $('#manual').hidden = true; });
$('#manual-input').addEventListener('input', (e) => {
  const v = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  e.target.value = v.length > 4 ? v.slice(0, 4) + '-' + v.slice(4) : v;
});
$('#manual-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const v = $('#manual-input').value.replace(/[^A-Za-z0-9]/g, '');
  $('#manual').hidden = true;
  if (v.length < 4) return;
  await doClaim(v);
});

// ------------------------------------------------------------ start
readHash();
window.addEventListener('hashchange', () => { readHash(); refresh(true); });
// The regular poll (see poller.mjs): one request at a time, +-15 % jitter so 50 phones never ask in the same instant, it eases off by
// itself when the server is slow or the network is bad, sleeps while the phone is locked and wakes within 0.4 s when it is used again.
const poller = createPoller(() => (busy ? true : refresh()), { interval: 3000, maxDelay: 8000 });
document.addEventListener('visibilitychange', () => { if (!document.hidden) poller.kick(); });
window.addEventListener('online', () => poller.kick());
setNet('connecting');
refresh(true).finally(() => poller.start(false));
void sleep;
