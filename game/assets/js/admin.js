// Host console. The session token lives only in sessionStorage; EVERY call is authorised by the database.
// Tabs: Dashboard · Painting map (click a piece) · Players (troubleshoot) · Big-screen remote · Logs · Setup.
import { api, NetworkError } from './api.js';
import { qrSvg, pieceQrUrl, joinUrl, prettyShort } from './qr.js';
import { layoutSeeds } from './layout.mjs';
import { currentArtwork, artAspect } from './artwork.js';
import { buildLayout } from './puzzle-layout.mjs';

const ART = currentArtwork();        // the painting the big screen shows (config.js -> artwork)

const $ = (s, r = document) => r.querySelector(s);
const root = $('#root');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SS = 'hl.admin.v1';
const get = (k) => { try { return sessionStorage.getItem(k); } catch { return null; } };
const set = (k, v) => { try { sessionStorage.setItem(k, v); } catch { /* noop */ } };
const del = (k) => { try { sessionStorage.removeItem(k); } catch { /* noop */ } };

let token = get(SS);
let event = new URLSearchParams(location.search).get('e') || get(SS + '.event') || 'demo';
let tab = get(SS + '.tab') || 'dash';
let ov = null, events = [], timer = null, toastT;
let selPiece = null, selPlayer = null;
let logFilter = { outcome: '', seq: '' };
let openDialog = false;
const PALETTE = ['#E0A458', '#E9E2D0', '#7FA88B', '#8FA8C8', '#C98F9B', '#B5A0D6', '#D98C7A', '#9FC3B0', '#C9B26B'];
const STATUS = { lobby: '未开始', running: '进行中', paused: '已暂停', completed: '已完成', ended: '已结束' };
const OUT = { success: '成功', already_claimed: '已领取', wrong_group: '错误组别', invalid_code: '无效二维码', own_piece: '扫自己', not_running: '未开放', stale_generation: '旧一轮', admin_claim: '主持人点亮' };
const TABS = [['dash', '总览'], ['map', '拼图地图'], ['players', '玩家 / 排障'], ['screen', '大荧幕遥控'], ['logs', '记录'], ['setup', '设置 / 初始化']];
const fmt = (t) => (t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '—');
const fmtT = (t) => (t ? new Date(t).toLocaleTimeString('zh-CN', { hour12: false }) : '—');
const ago = (t) => { if (!t) return '从未'; const s = Math.max(0, Math.round((Date.now() - Date.parse(t)) / 1000)); return s < 60 ? `${s} 秒前` : s < 3600 ? `${Math.round(s / 60)} 分钟前` : `${Math.round(s / 3600)} 小时前`; };
const fp = (t) => (t ? t.slice(0, 4) + '…' + t.slice(-4) : '');

function toast(msg) {
  document.querySelector('.toastmsg')?.remove();
  const d = document.createElement('div'); d.className = 'toastmsg'; d.textContent = msg; document.body.appendChild(d);
  clearTimeout(toastT); toastT = setTimeout(() => d.remove(), 4200);
}

/** plain-language reason for a scan row - answers "why did nothing show up on the screen?" */
function explain(c) {
  const d = c.detail || {};
  switch (c.outcome) {
    case 'success': return c.superseded ? '成功，但之后被撤回或重置' : '成功 — 大荧幕应该已经点亮';
    case 'admin_claim': return d.restored_from_snapshot ? '从快照恢复' : `主持人手动点亮${d.note ? '：' + d.note : ''}${d.group_mismatch ? '（组别不符，主持人确认）' : ''}`;
    case 'already_claimed': return '这块拼图之前已经被领取，所以屏幕不会再变';
    case 'wrong_group': return `扫到了别组需要的拼图（属于 ${d.owner_group || '?'} 组），没有消耗二维码`;
    case 'invalid_code': return '二维码无效，或短代码输错了';
    case 'own_piece': return '扫到了自己的二维码';
    case 'not_running': return `当时活动状态是「${STATUS[d.status] || '?'}」，被挡住了 → 需要先「开始」才能领取`;
    case 'stale_generation': return '玩家页面停留在重置之前的一轮，需要刷新页面';
    default: return c.outcome;
  }
}
const outClass = (c) => (c.outcome === 'success' || c.outcome === 'admin_claim' ? (c.superseded ? 'warn' : 'ok') : ['already_claimed', 'not_running', 'stale_generation'].includes(c.outcome) ? 'warn' : 'bad');

// ---------------------------------------------------------------- login
function renderLogin(msg) {
  clearInterval(timer);
  $('#who').textContent = '';
  root.innerHTML = `<section class="card" style="max-width:420px;margin:40px auto">
    <h1 class="h1">主持人登录</h1>
    <p class="muted">需要管理员口令。玩家的加入链接无法进入此页面。</p>
    ${msg ? `<p class="notice error" role="alert">${esc(msg)}</p>` : ''}
    <form id="login" class="stack">
      <input id="pass" class="text-input" type="password" autocomplete="current-password" placeholder="管理员口令" aria-label="管理员口令">
      <button class="btn primary" type="submit">登录</button>
    </form></section>`;
  $('#login').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const r = await api.admin.login($('#pass').value);
      if (r.ok) { token = r.token; set(SS, token); await load(true); }
      else renderLogin({ BAD_PASSCODE: '口令不正确。', LOCKED: '尝试次数过多，已暂时锁定 5 分钟。', NOT_CONFIGURED: '尚未设置管理员口令（请先在数据库执行 game.set_admin_passcode）。' }[r.error] || '登录失败。');
    } catch (err) { renderLogin(err instanceof NetworkError ? '网络不稳定，请重试。' : '后端尚未就绪：' + err.message); }
  });
}
async function logout(e) { e && e.preventDefault(); try { await api.admin.logout(token); } catch { /* noop */ } token = null; del(SS); renderLogin(); }
function expired() { token = null; del(SS); renderLogin('登录已过期，请重新登录。'); }

// ---------------------------------------------------------------- data
async function load(first = false, force = false) {
  if (!token) return renderLogin();
  try {
    const evs = await api.admin.events(token);
    if (!evs.ok) return expired();
    events = evs.events;
    if (!events.find((e) => e.slug === event) && events.length) event = events[0].slug;
    if (!events.length) { ov = null; return renderEmpty(); }
    const r = await api.admin.overview(token, event);
    if (!r.ok) { if (r.error === 'UNAUTHORIZED') return expired(); return renderEmpty(); }
    ov = r; render(force);
    if (first) { clearInterval(timer); timer = setInterval(() => { if (!document.hidden) load(); }, 3000); }
  } catch (e) {
    $('#who').textContent = e instanceof NetworkError ? '⚠ 网络不稳定，重试中…' : '⚠ ' + e.message;
  }
}
function renderEmpty() {
  $('#who').innerHTML = '已登录 · <a href="#" id="logout">退出</a>'; $('#logout').onclick = logout;
  root.innerHTML = `<section class="card"><h1 class="h1">还没有初始化游戏</h1>
    <p class="muted">点击下面的按钮创建 5 人 Demo（3 组、5 块拼图、5 个独立 QR 身份）。</p>
    <button id="init-demo" class="btn primary" type="button">初始化 5 人 Demo</button></section>`;
  $('#init-demo').onclick = () => doInitDemo();
}

// ---------------------------------------------------------------- dialogs
function confirmWord(title, body, word) {
  return new Promise((resolve) => {
    const d = $('#confirm'); openDialog = true;
    $('#confirm-title').textContent = title; $('#confirm-body').textContent = body; $('#confirm-word').textContent = word;
    const input = $('#confirm-input'), ok = $('#confirm-ok'); input.value = ''; ok.disabled = true;
    input.oninput = () => { ok.disabled = input.value.trim() !== word; };
    d.onclose = () => { openDialog = false; resolve(d.returnValue === 'ok' && input.value.trim() === word); };
    d.showModal(); input.focus();
  });
}
function modal(html, onMount) {
  const d = $('#modal'); $('#modal-body').innerHTML = html; openDialog = true;
  d.onclose = () => { openDialog = false; };
  d.showModal(); if (onMount) onMount(d);
  d.querySelectorAll('[data-close]').forEach((b) => (b.onclick = () => d.close()));
  return d;
}
const askYes = (title, body) => new Promise((resolve) => {
  const d = modal(`<strong>${esc(title)}</strong><p class="muted">${esc(body)}</p><div class="row"><button class="btn primary" data-yes>确定</button><button class="btn ghost" data-close>取消</button></div>`);
  d.querySelector('[data-yes]').onclick = () => { resolve(true); d.close(); };
  d.addEventListener('close', () => resolve(false), { once: true });
});

// ---------------------------------------------------------------- actions
async function guard(fn, okMsg) {
  try {
    const r = await fn();
    if (r && r.ok === false) {
      const m = { UNAUTHORIZED: '登录已过期', CONFIRM_REQUIRED: '需要确认', ALREADY_COMPLETED: '游戏已完成，请先重置或撤回拼图', NOT_CLAIMED: '该拼图未被领取', ALREADY_CLAIMED: '这块拼图已经被领取', NO_PIECE: '找不到该拼图', NO_PARTICIPANT: '找不到该玩家', BAD_TEXT: '请输入文字', BAD_INPUT: '输入不合法', NO_SNAPSHOT: '找不到该快照', BAD_PASSCODE: '当前口令不正确', WEAK_PASSCODE: '新口令至少 10 位', LOCKED: '尝试过多，稍后再试' }[r.error] || r.error;
      toast('失败：' + m); if (r.error === 'UNAUTHORIZED') expired();
      return r;
    }
    if (okMsg) toast(okMsg);
    await load(false, true);            // explicit host action: refresh the view right away
    return r;
  } catch (e) { toast('出错：' + (e instanceof NetworkError ? '网络不稳定，请重试' : e.message)); }
}
const setStatus = (s) => guard(() => api.admin.setStatus(token, event, s), '已设置为：' + STATUS[s]);
const screenCmd = (action, payload, msg) => guard(() => api.admin.screen(token, event, action, payload), msg);

async function doReset() {
  if (!await confirmWord('重置全部进度', '所有拼图恢复为未领取，大荧幕会温柔地暗下来。玩家身份和二维码不变。重置前会自动保存快照，可在「设置」里撤销。', 'RESET')) return;
  guard(() => api.admin.reset(token, event, 'RESET'), '已重置（已自动保存快照，可撤销）');
}
async function doInitDemo() {
  if (!await confirmWord('重新初始化 5 人 Demo', '将重新生成全部玩家加入链接与二维码（已印出的旧卡片会失效），并清空扫描记录。', 'INIT')) return;
  event = 'demo'; set(SS + '.event', event);
  const r = await guard(() => api.admin.initDemo(token, '', 'INIT'), 'Demo 已重新初始化');
  if (r && r.ok !== false) await guard(() => api.admin.setPositions(token, 'demo', ART.demoSeeds));   // glow spots follow the active painting
}
/** Move every piece's glowing seed to suit the active painting (links, QR codes and progress stay as they are). */
async function syncPositions() {
  const n = ov.pieces.length;
  const positions = event === 'demo' && ART.demoSeeds.length === n ? ART.demoSeeds : layoutSeeds(n, 'formal', artAspect(ART));
  guard(() => api.admin.setPositions(token, event, positions), '拼图位置已同步到当前画作');
}
async function doInitFormal() {
  const groupsN = Number($('#f-groups').value), per = Number($('#f-per').value);
  const text = $('#f-roster').value.trim();
  let groups, roster;
  if (text) {
    const rows = text.split(/\r?\n/).map((l) => l.split(/[,\t，]/).map((x) => x.trim())).filter((r) => r[0]);
    const gids = [...new Set(rows.map((r) => r[1] || 'A'))];
    groups = gids.map((id, i) => ({ id, name: `${id} 组`, color: PALETTE[i % PALETTE.length] }));
    roster = rows.map((r) => ({ name: r[0], group: r[1] || 'A', age_band: r[2] || '', clue: r[3] || '' }));
  } else {
    if (!(groupsN >= 2 && groupsN <= 26 && per >= 1 && per <= 40)) return toast('组数 2–26，每组人数 1–40');
    groups = Array.from({ length: groupsN }, (_, i) => ({ id: String.fromCharCode(65 + i), name: `${String.fromCharCode(65 + i)} 组`, color: PALETTE[i % PALETTE.length] }));
    roster = [];
    groups.forEach((g) => { for (let i = 0; i < per; i++) roster.push({ name: `参与者 ${String(roster.length + 1).padStart(2, '0')}`, group: g.id }); });
  }
  const n = roster.length, sizes = {};
  roster.forEach((r) => { sizes[r.group] = (sizes[r.group] || 0) + 1; });
  if (Math.max(...Object.values(sizes)) * 2 > n) return toast(`不可行：最大组超过总人数 ${n} 的一半，无法保证每组只领取其他组持有的拼图。`);
  if (!await confirmWord(`初始化正式模式（${groups.length} 组 ${n} 人）`, '将创建/覆盖「formal」活动：重新生成全部玩家加入链接、二维码和拼图归属，并清空其扫描记录。', 'INIT')) return;
  event = 'formal'; set(SS + '.event', event);
  const seed = $('#f-seed').value.trim();
  guard(() => api.admin.initFormal(token, groups, roster, layoutSeeds(n, seed || 'formal', artAspect(ART)), seed, 'INIT', $('#f-name').value.trim() || 'Formal Event'), `正式模式已初始化：${n} 人`);
}

function defaultClaimer(no) {
  const p = ov.pieces.find((x) => x.no === no);
  if (!p) return ov.participants[0].seq;
  return (ov.participants.find((x) => x.group === p.owner_group && x.seq !== p.holder_seq) || ov.participants[0]).seq;
}
/** "The player scanned but nothing showed up": light the piece on their behalf. */
function openClaimFor(pre = {}) {
  const avail = ov.pieces.filter((p) => p.status !== 'claimed');
  if (!avail.length) return toast('所有拼图都已经点亮了');
  const no0 = pre.no && avail.find((p) => p.no === pre.no) ? pre.no : avail[0].no;
  const seq0 = pre.seq ?? defaultClaimer(no0);
  const d = modal(`<h3 style="margin:0">手动点亮拼图</h3>
    <p class="muted small">会记录为「主持人点亮」，归到所选玩家名下，并写入审计日志。大荧幕会立刻播放点亮效果。</p>
    <label class="small">拼图 <select id="cf-piece" class="text-input">${avail.map((p) => `<option value="${p.no}" ${p.no === no0 ? 'selected' : ''}>拼图 ${p.no} · 属于 ${esc(p.owner_group)} 组 · 持有人 ${esc(p.holder_name)}</option>`).join('')}</select></label>
    <label class="small">算在哪位玩家名下 <select id="cf-player" class="text-input">${ov.participants.map((p) => `<option value="${p.seq}" ${p.seq === seq0 ? 'selected' : ''}>${esc(p.name)}（${esc(p.group)} 组）</option>`).join('')}</select></label>
    <p id="cf-warn" class="notice warn" hidden></p>
    <label class="small">备注（选填） <input id="cf-note" class="text-input" placeholder="例如：玩家说扫了但屏幕没亮" maxlength="120"></label>
    <div class="row"><button id="cf-ok" class="btn primary">确认点亮</button><button class="btn ghost" data-close>取消</button></div>`);
  const warn = () => {
    const p = ov.pieces.find((x) => x.no === Number($('#cf-piece').value)), pl = ov.participants.find((x) => x.seq === Number($('#cf-player').value));
    const w = $('#cf-warn');
    const bad = p.owner_group !== pl.group ? `注意：这块拼图属于 ${p.owner_group} 组，而 ${pl.name} 在 ${pl.group} 组。` : p.holder_seq === pl.seq ? '注意：这是该玩家自己持有的拼图。' : '';
    w.hidden = !bad; w.textContent = bad;
  };
  $('#cf-piece').onchange = () => { $('#cf-player').value = defaultClaimer(Number($('#cf-piece').value)); warn(); };
  $('#cf-player').onchange = warn; warn();
  $('#cf-ok').onclick = async () => {
    const r = await guard(() => api.admin.claimFor(token, event, Number($('#cf-piece').value), Number($('#cf-player').value), $('#cf-note').value), '已手动点亮，大荧幕应立刻亮起');
    if (r && r.ok !== false) d.close();
  };
}
function showQrModal(seq) {
  const p = ov.participants.find((x) => x.seq === seq), pc = ov.pieces.find((x) => x.holder_seq === seq);
  modal(`<h3 style="margin:0">${esc(p.name)} 的二维码</h3>
    <div class="qr-pair"><figure>${qrSvg(joinUrl(location.origin, p.join_token), { label: '加入' })}<figcaption>① 加入二维码<br><span class="secret">仅本人使用</span></figcaption></figure>
    <figure>${qrSvg(pieceQrUrl(location.origin, pc.qr_token), { label: '拼图' })}<figcaption>② 拼图二维码 · 拼图 ${pc.no}<br><b class="mono">${esc(prettyShort(pc.short_code))}</b></figcaption></figure></div>
    <p class="hint">玩家丢了链接时，让他用手机相机扫描 ①；二维码卡丢了，给对方看 ②。</p>
    <div class="row"><button class="btn ghost" data-close>关闭</button></div>`);
}

// ---------------------------------------------------------------- alerts
function alertsHtml() {
  const st = ov.state, a = [], h = ov.health;
  if (st.status === 'lobby') a.push(['warn', '游戏还没开始 —— 现在玩家扫码会被挡住（提示“活动还没开始”）。', '<button class="btn small primary" data-do="start">▶ 开始</button>']);
  if (st.status === 'paused') a.push(['warn', '游戏暂停中 —— 扫码被挡住。', '<button class="btn small primary" data-do="start">▶ 继续</button>']);
  if (st.status === 'completed') a.push(['ok', '🎉 全部拼图已点亮，画作完整揭晓。']);
  const live = ov.screens.filter((s) => s.age_s <= 20);
  if (!live.length) a.push(['bad', '没有大荧幕在线 —— 请在投影电脑上打开「大荧幕」页面。', `<a class="btn small" href="/game/screen?e=${esc(event)}" target="_blank" rel="noopener">打开大荧幕 ↗</a>`]);
  for (const s of live) {
    const lag = st.version - (s.seen_version ?? -1);
    if (s.net === 'down') a.push(['warn', `大荧幕 ${s.screen_id} 网络中断，正在重连。`]);
    else if (lag > 2) a.push(['warn', `大荧幕 ${s.screen_id} 落后 ${lag} 个版本。`]);
    else if (!(ov.screen && ov.screen.preview) && lag <= 0 && s.lit != null && s.lit !== st.claimed) {
      a.push(['warn', `大荧幕显示 ${s.lit} 块，但实际已领取 ${st.claimed} 块（可能正在播放动画）。`, '<button class="btn small" data-do="replay">让大荧幕重播</button>']);
    }
  }
  if (!ov.validation.ok) a.push(['bad', '数据校验失败：' + ov.validation.problems.join('；')]);
  if (ov.screen && ov.screen.preview) a.push(['info', '大荧幕处于「彩排预览」—— 显示的是完成画面，不影响真实进度。', '<button class="btn small" data-do="preview-off">关闭预览</button>']);
  if (h.total_players && st.status !== 'completed') a.push(['info', `${h.online_players} / ${h.total_players} 位玩家的手机在线。`]);
  const blocked = (h.outcomes_10m.not_running || 0) + (h.outcomes_10m.stale_generation || 0);
  if (blocked >= 2) a.push(['warn', `最近 10 分钟有 ${blocked} 次扫码被「未开放 / 旧一轮」挡住 —— 看看是不是忘了开始或刚重置过。`]);
  return a.length ? `<div class="alerts">${a.map(([k, t, extra]) => `<div class="alert ${k}"><span>${t}</span>${extra || ''}</div>`).join('')}</div>` : '';
}

// ---------------------------------------------------------------- tabs
function feedRows(rows, withActions = true) {
  if (!rows.length) return '<p class="muted">还没有扫码记录。</p>';
  return `<div class="feed">${rows.map((c) => {
    const canHelp = withActions && c.scanner_seq && !['success', 'admin_claim'].includes(c.outcome);
    return `<div class="frow ${outClass(c)}"><span class="t">${fmtT(c.at)}</span>
      <div><b>${esc(c.scanner_name || '—')}</b>${c.scanner_group ? ` <span class="muted">(${esc(c.scanner_group)})</span>` : ''} · <span class="tag ${outClass(c)}">${esc(OUT[c.outcome] || c.outcome)}</span>${c.piece_no ? ` · 拼图 ${c.piece_no}` : ''}
      <div class="why">${esc(explain(c))}</div></div>
      <div>${canHelp ? `<button class="btn small" data-claimfor-seq="${c.scanner_seq}" data-claimfor-no="${c.piece_no || ''}">代为领取…</button>` : ''}</div></div>`;
  }).join('')}</div>`;
}

function tabDash() {
  const st = ov.state, h = ov.health;
  const groups = st.groups.map((g) => `<div style="min-width:160px;flex:1"><span class="gdot" style="--g:${esc(g.color)}"></span><b>${esc(g.name)}</b> <span class="muted">${g.claimed}/${g.needed}</span><div class="prog"><i style="width:${g.needed ? (100 * g.claimed / g.needed) : 0}%"></i></div></div>`).join('');
  const screens = ov.screens.map((s) => {
    const lag = st.version - (s.seen_version ?? -1);
    const state = s.age_s > 20 ? ['bad', '离线'] : s.net === 'down' ? ['warn', '断网重连中'] : lag <= 0 ? ['ok', '已同步'] : ['warn', `落后 ${lag}`];
    return `<tr><td class="mono">${esc(s.screen_id)}</td><td><span class="tag ${state[0]}">${state[1]}</span></td><td>${esc(s.lit ?? '—')} / ${st.total}</td><td>${s.age_s}s 前</td></tr>`;
  }).join('') || '<tr><td colspan="4" class="muted">没有大荧幕在线</td></tr>';
  const o = h.outcomes_10m;
  return `<section class="card"><div class="kpi">
      <div><b>${st.claimed} / ${st.total}</b><span>已点亮拼图</span></div>
      <div><b>${h.online_players} / ${h.total_players}</b><span>玩家在线</span></div>
      <div><b>${h.last_success_at ? ago(h.last_success_at) : '—'}</b><span>最近一次点亮</span></div>
      <div><b>${o.success || 0}</b><span>近 10 分钟成功</span></div>
      <div><b>${Object.entries(o).filter(([k]) => !['success', 'admin_claim'].includes(k)).reduce((n, [, v]) => n + v, 0)}</b><span>近 10 分钟被拦截</span></div></div>
      <div class="bar" style="margin-top:16px;align-items:flex-start;gap:18px">${groups}</div></section>
    <div class="grid2">
      <section class="card"><div class="eyebrow">实时扫码（最近 10 条）</div>${feedRows(ov.claims.slice(0, 10))}</section>
      <section class="card"><div class="eyebrow">大荧幕同步状态</div>
        <div class="scroll-x"><table><thead><tr><th>屏幕</th><th>状态</th><th>已显示</th><th>最近心跳</th></tr></thead><tbody>${screens}</tbody></table></div>
        <div class="row" style="margin-top:12px"><button class="btn small" data-do="replay">🔁 让大荧幕重播</button>
        <a class="btn small ghost" href="/game/screen?e=${esc(event)}" target="_blank" rel="noopener">打开大荧幕 ↗</a></div></section></div>`;
}

function tabMap() {
  const sel = selPiece && ov.pieces.find((p) => p.no === selPiece);
  // jigsaw view: one tile per group, one dot per person's piece (labelled A1, A2 ...) - the same layout the big screen uses
  const lay = buildLayout(ov.state.groups, ov.pieces.map((p) => ({ no: p.no, owner: p.owner_group })), { aspect: artAspect(ART), paint: { left: 0, top: 0, w: 1920, h: 1080 } });
  const tiles = lay.tiles.map((t) => `<div class="tile" style="left:${t.art.x * 100}%;top:${t.art.y * 100}%;width:${t.art.w * 100}%;height:${t.art.h * 100}%;--c:${esc(t.color)}"><span>${esc(t.name)}</span></div>`).join('');
  const dots = ov.pieces.map((p) => {
    const m = lay.cellByNo.get(p.no), c = m ? m.cell : { gx: 0.5, gy: 0.5, label: p.no };
    return `<button class="dot ${p.status === 'claimed' ? 'lit' : ''} ${p.claimed_via === 'admin' ? 'manual' : ''} ${selPiece === p.no ? 'sel' : ''}" style="left:${(c.gx * 100).toFixed(2)}%;top:${(c.gy * 100).toFixed(2)}%" data-piece="${p.no}" aria-label="拼图 ${p.no}（${esc(c.label)}）" title="拼图 ${p.no} · ${esc(c.label)}">${esc(c.label)}</button>`;
  }).join('');
  let detail = '<p class="muted">点击画作上的圆点选择一块拼图。亮着的是已领取，空心的是未领取。</p>';
  if (sel) {
    const lit = sel.status === 'claimed';
    detail = `<div class="pdetail"><h3>拼图 ${sel.no} ${lit ? '<span class="tag ok">已点亮</span>' : '<span class="tag">未领取</span>'}</h3>
      <div class="kv"><span>归属组别</span><span>${esc(sel.owner_group)} 组（需要它的组）</span><span>持有人</span><span>${esc(sel.holder_name)}（${esc(sel.holder_group)} 组）</span>
      <span>短代码</span><span class="mono">${esc(prettyShort(sel.short_code))}</span>
      ${lit ? `<span>领取</span><span>${esc(sel.claimed_by || '主持人')} · ${fmtT(sel.claimed_at)}${sel.claimed_via === 'admin' ? '（手动）' : ''}</span>` : ''}</div>
      <div class="chips">
        ${lit ? `<button class="chip-btn" data-act="withdraw" data-no="${sel.no}">↩ 撤回</button>` : `<button class="chip-btn" data-act="claimfor" data-no="${sel.no}">✋ 手动点亮…</button>`}
        <button class="chip-btn" data-act="spot" data-no="${sel.no}">🔦 大荧幕聚光灯</button>
        <button class="chip-btn" data-act="showqr" data-seq="${sel.holder_seq}">显示持有人二维码</button>
        <button class="chip-btn" data-act="regenqr" data-no="${sel.no}">🔄 重新生成二维码</button></div>
      <p class="hint" style="margin-top:12px">「手动点亮」适合：玩家说扫了但屏幕没出东西、持有人缺席、手机坏了。「重新生成二维码」会让旧卡片和旧短代码立刻失效。</p></div>`;
  }
  return `<div class="mapwrap ${ART.layout === 'full' ? 'wide' : ''}"><section class="card"><div class="eyebrow">画作上的拼图位置</div>
      <div class="map" style="aspect-ratio:${ART.width} / ${ART.height}"><img src="${esc(ART.src)}" alt="画作">${tiles}${dots}</div>
      <div class="legend"><span><i class="lit"></i>已点亮</span><span><i></i>未领取</span><span>「手」= 主持人手动点亮</span></div></section>
    <section class="card">${detail}
      <div class="eyebrow" style="margin-top:20px">全部拼图</div>
      <div class="scroll-x"><table><thead><tr><th>#</th><th>归属组</th><th>持有人</th><th>状态</th><th>领取者</th></tr></thead><tbody>
      ${ov.pieces.map((p) => `<tr class="clickrow ${selPiece === p.no ? 'selrow' : ''}" data-piece="${p.no}"><td>${p.no}</td><td>${esc(p.owner_group)}</td><td>${esc(p.holder_name)}</td><td>${p.status === 'claimed' ? '<span class="tag ok">已领取</span>' : '<span class="tag">未领取</span>'}</td><td>${p.status === 'claimed' ? esc(p.claimed_by || '主持人') : ''}</td></tr>`).join('')}
      </tbody></table></div></section></div>`;
}

function tabPlayers() {
  const sel = selPlayer && ov.participants.find((p) => p.seq === selPlayer);
  const rows = ov.participants.map((p) => {
    const on = p.age_s != null && p.age_s <= 20;
    return `<tr class="clickrow ${selPlayer === p.seq ? 'selrow' : ''}" data-player="${p.seq}"><td><span class="led ${on ? 'on' : p.age_s != null && p.age_s <= 120 ? 'warn' : 'off'}"></span>${on ? '在线' : p.age_s == null ? '未上线' : ago(p.last_seen)}</td>
      <td>${p.seq}</td><td>${esc(p.name)}</td><td>${esc(p.group)}</td><td>${p.holder_piece_no ?? ''}</td><td>${p.scans}</td><td>${p.claimed_by_me}</td><td class="muted">${esc(p.target_name ? '→ ' + p.target_name : '')}</td></tr>`;
  }).join('');
  let drawer = '<p class="muted">点击一位玩家，查看他/她的扫码记录并排障。</p>';
  if (sel) {
    const mine = ov.claims.filter((c) => c.scanner_seq === sel.seq).slice(0, 8);
    drawer = `<div class="drawer card" style="margin-top:14px"><h3 style="margin:0 0 4px">${esc(sel.name)} <span class="muted small">${esc(sel.group)} 组 · ${esc(sel.code)}</span></h3>
      <p class="hint">${sel.age_s == null ? '从未打开过加入链接。' : `最近在线：${ago(sel.last_seen)}。`} 持有拼图 ${sel.holder_piece_no ?? '—'}；要找：${esc(sel.target_name || '—')}</p>
      <div class="chips"><button class="chip-btn" data-act="claimfor" data-seq="${sel.seq}">✋ 代为点亮拼图…</button>
        <button class="chip-btn" data-act="showjoin" data-seq="${sel.seq}">显示加入二维码</button>
        <button class="chip-btn" data-copy="${esc(joinUrl(location.origin, sel.join_token))}">复制加入链接</button>
        <button class="chip-btn" data-act="regenjoin" data-seq="${sel.seq}">🔄 重发加入链接</button></div>
      <div class="eyebrow" style="margin-top:16px">Ta 最近的扫码</div>${feedRows(mine, false)}
      <div class="eyebrow" style="margin-top:16px">编辑</div>
      <div class="row"><input id="e-name" class="inline-input" value="${esc(sel.name)}" maxlength="60" aria-label="姓名">
        <input id="e-age" class="inline-input" value="${esc(sel.age_band || '')}" placeholder="年龄段" style="width:100px" aria-label="年龄段">
        <input id="e-clue" class="inline-input" value="${esc(sel.clue || '')}" placeholder="人物线索" style="flex:1;min-width:180px" aria-label="人物线索">
        <button class="btn small" data-act="saveplayer" data-seq="${sel.seq}">保存</button></div></div>`;
  }
  return `<section class="card"><div class="eyebrow">玩家（点击一行）</div>
      <div class="scroll-x"><table><thead><tr><th>在线</th><th>#</th><th>姓名</th><th>组</th><th>持有拼图</th><th>扫码次数</th><th>已领取</th><th>要找的人</th></tr></thead><tbody>${rows}</tbody></table></div>${drawer}</section>`;
}

function tabScreen() {
  const sc = ov.screen || {}, st = ov.state;
  const chips = ['请回到座位', '准备进入下一关', 'Search & Light 开始！', '请把手机调成静音', '请排队扫码，不要挤 ✦'].map((t) => `<button class="chip-btn" data-fill="${esc(t)}">${esc(t)}</button>`).join('');
  const live = sc.banner && Date.parse(sc.banner.until) > Date.now();
  const timerOn = sc.timer && Date.parse(sc.timer.ends_at) > Date.now() - 15000;
  return `<div class="grid2">
    <section class="card"><div class="eyebrow">📣 大荧幕公告</div>
      <div class="stack"><input id="b-text" class="text-input" maxlength="120" placeholder="想在大荧幕上告诉大家的话…" value="${live ? esc(sc.banner.text) : ''}">
        <div class="chips">${chips}</div>
        <div class="row"><label class="small">显示 <select id="b-secs" class="inline-input"><option value="10">10 秒</option><option value="30" selected>30 秒</option><option value="60">1 分钟</option><option value="300">5 分钟</option></select></label>
          <button class="btn primary" id="b-send">发送到大荧幕</button><button class="btn ghost" id="b-clear" ${live ? '' : 'disabled'}>撤下</button></div>
        <p class="hint">${live ? '当前公告正在显示。' : '公告会柔和地出现在画面中央，到时间自动淡出。'}</p></div></section>
    <section class="card"><div class="eyebrow">⏱ 关卡计时器</div>
      <div class="stack"><div class="chips">${['Darkness', 'Lost', 'Search & Light', '休息'].map((t) => `<button class="chip-btn" data-timerlabel="${esc(t)}">${esc(t)}</button>`).join('')}</div>
        <div class="row"><input id="t-label" class="inline-input" placeholder="名称" value="${timerOn ? esc(sc.timer.label) : 'Search & Light'}" style="width:170px">
          <label class="small">分钟 <input id="t-min" class="inline-input" type="number" min="1" max="180" value="10" style="width:70px"></label>
          <button class="btn primary" id="t-start">开始倒计时</button><button class="btn ghost" id="t-clear" ${timerOn ? '' : 'disabled'}>清除</button></div>
        <p class="hint">倒计时显示在大荧幕左侧标题下方，最后一分钟变暖红，归零后显示「时间到」。</p></div></section>
    <section class="card"><div class="eyebrow">🔦 聚光灯 / 重播</div>
      <div class="stack"><div class="row"><select id="s-piece" class="inline-input">${ov.pieces.map((p) => `<option value="${p.no}">拼图 ${p.no}${p.status === 'claimed' ? '（已亮）' : ''}</option>`).join('')}</select>
          <select id="s-secs" class="inline-input" aria-label="聚光时长"><option value="3">3 秒</option><option value="5" selected>5 秒</option><option value="10">10 秒</option><option value="20">20 秒</option></select>
          <button class="btn" id="s-go">在大荧幕上聚光</button></div>
        <div class="row"><button class="btn" id="r-go">🔁 重播揭晓动画</button></div>
        <p class="hint">聚光灯用来向大家指出「这一块在画的哪里」。重播会让已亮区域柔和变暗，再按领取顺序一块块点亮（带铃声）。</p></div></section>
    <section class="card"><div class="eyebrow">🎬 彩排预览 / 显示</div>
      <div class="stack"><div class="row"><button class="btn ${sc.preview ? 'primary' : ''}" id="p-toggle">${sc.preview ? '预览中 · 点击关闭' : '预览完成画面（不影响真实进度）'}</button></div>
        <label class="row small"><input type="checkbox" id="c-names" ${ov.config.show_names !== false ? 'checked' : ''}> 大荧幕显示点亮者姓名</label>
        <label class="row small"><input type="checkbox" id="c-targets" ${ov.config.show_targets ? 'checked' : ''}> 玩家手机显示「要找的人」线索</label>
        <p class="hint">预览适合开场前向大家展示「全部完成后会是什么样」，再关闭回到真实进度。当前真实进度 ${st.claimed} / ${st.total}。</p></div></section></div>`;
}

function tabLogs() {
  const names = ov.participants.map((p) => `<option value="${p.seq}" ${String(logFilter.seq) === String(p.seq) ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  const rows = ov.claims.filter((c) => (!logFilter.outcome || (logFilter.outcome === 'blocked' ? !['success', 'admin_claim'].includes(c.outcome) : c.outcome === logFilter.outcome)) && (!logFilter.seq || String(c.scanner_seq) === String(logFilter.seq))).slice(0, 150);
  const audit = ov.audit.slice(0, 60).map((a) => `<tr><td>${fmt(a.at)}</td><td>${esc(a.action)}</td><td class="mono">${esc(JSON.stringify(a.detail))}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">无</td></tr>';
  return `<section class="card"><div class="bar"><div class="eyebrow" style="margin:0">扫码记录（含被拦截的，附原因）</div><span class="spacer"></span>
      <select id="lf-out" class="inline-input"><option value="">全部结果</option><option value="success" ${logFilter.outcome === 'success' ? 'selected' : ''}>成功</option><option value="blocked" ${logFilter.outcome === 'blocked' ? 'selected' : ''}>被拦截</option>${Object.keys(OUT).filter((k) => k !== 'success').map((k) => `<option value="${k}" ${logFilter.outcome === k ? 'selected' : ''}>${OUT[k]}</option>`).join('')}</select>
      <select id="lf-seq" class="inline-input"><option value="">全部玩家</option>${names}</select></div>
      <div style="margin-top:12px">${feedRows(rows)}</div></section>
    <section class="card"><div class="eyebrow">主持人操作审计日志</div><div class="scroll-x"><table><thead><tr><th>时间</th><th>操作</th><th>详情</th></tr></thead><tbody>${audit}</tbody></table></div></section>`;
}

function tabSetup() {
  const snaps = ov.snapshots.map((s) => `<tr><td>${fmt(s.at)}</td><td>${esc(s.reason)}</td><td>${s.claimed} 块</td><td><button class="btn small" data-restore="${s.id}">恢复这个…</button></td></tr>`).join('') || '<tr><td colspan="4" class="muted">还没有快照（每次重置前会自动保存）。</td></tr>';
  const groups = ov.state.groups.map((g) => `<tr><td>${esc(g.id)}</td><td><input class="inline-input" data-gname="${esc(g.id)}" value="${esc(g.name)}" maxlength="30"></td><td><input type="color" data-gcolor="${esc(g.id)}" value="${esc(g.color)}"></td><td><button class="btn small" data-gsave="${esc(g.id)}">保存</button></td></tr>`).join('');
  return `<div class="grid2">
    <section class="card"><div class="eyebrow">重置与撤销</div>
      <div class="row"><button class="btn danger" data-do="reset">全部重置…</button><button class="btn" data-do="snapshot">📸 保存快照</button></div>
      <p class="hint">重置前系统会自动保存快照；误触了也可以在下面「恢复」。恢复后游戏处于「已暂停」，由你决定何时继续。</p>
      <div class="scroll-x"><table><thead><tr><th>时间</th><th>原因</th><th>已领取</th><th></th></tr></thead><tbody>${snaps}</tbody></table></div></section>
    <section class="card"><div class="eyebrow">组别外观</div><div class="scroll-x"><table><thead><tr><th>组</th><th>名称</th><th>颜色</th><th></th></tr></thead><tbody>${groups}</tbody></table></div>
      <p class="hint">改名/改色会同步到大荧幕和玩家手机。</p></section>
    <section class="card"><div class="eyebrow">初始化 / 模式</div>
      <div class="row"><button class="btn danger" data-do="initdemo">重新初始化 5 人 Demo…</button><button class="btn" data-do="syncpos">🎨 拼图位置对齐当前画作</button></div>
      <p class="hint">换了画作后点「对齐」：只移动画上的发光位置，玩家链接、二维码和进度都不变。</p>
      <details style="margin-top:12px"><summary>切换到正式模式（可调整组数与人数）</summary>
        <div class="stack" style="margin-top:10px">
          <div class="row"><label class="small">组数 <input id="f-groups" class="inline-input" style="width:70px" type="number" min="2" max="26" value="9"></label>
            <label class="small">每组人数 <input id="f-per" class="inline-input" style="width:70px" type="number" min="1" max="40" value="5"></label>
            <label class="small">名称 <input id="f-name" class="inline-input" value="Formal Event"></label>
            <label class="small">随机种子(选填) <input id="f-seed" class="inline-input" style="width:110px"></label></div>
          <p class="hint">或粘贴名单（每行：姓名,组别,年龄段,人物线索），会覆盖上面的组数与人数。每组人数不得超过总人数的一半。</p>
          <textarea id="f-roster" class="text-input" placeholder="小明,A,青年,戴着红色围巾&#10;小红,B,少年,"></textarea>
          <div class="row"><button class="btn" data-do="initformal">校验并初始化正式模式…</button></div></div></details></section>
    <section class="card"><div class="eyebrow">导出 / 打印 / 安全</div>
      <div class="row"><button class="btn small" data-csv="participants">参与者 CSV</button><button class="btn small" data-csv="qr">QR 分配 CSV</button><button class="btn small" data-csv="pieces">拼图状态 CSV</button><button class="btn small" data-csv="claims">扫码记录 CSV</button><button class="btn small" data-csv="audit">审计日志 CSV</button></div>
      <div class="row" style="margin-top:10px"><button class="btn small primary" data-do="cards">打印 QR 卡（含加入二维码）</button></div>
      <p class="secret">QR 卡含玩家个人加入凭证，只发给本人，勿上传公开位置；导出的 CSV 只含 token 缩略标识。</p>
      <details style="margin-top:10px"><summary>修改管理员口令</summary><div class="stack" style="margin-top:8px">
        <input id="pw-old" class="text-input" type="password" placeholder="当前口令" autocomplete="current-password">
        <input id="pw-new" class="text-input" type="password" placeholder="新口令（至少 10 位）" autocomplete="new-password">
        <button class="btn small" data-do="passcode">修改口令（会让所有已登录的管理员重新登录）</button></div></details></section></div>`;
}

// ---------------------------------------------------------------- render
function render(force = false) {
  const a = document.activeElement;
  // don't clobber a field the host is typing in (polling re-renders every 3 s) unless explicitly forced
  if (!force && (openDialog || (a && a.id !== 'pass' && root.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)))) { $('#who').innerHTML = '已登录 · <a href="#" id="logout">退出</a>'; $('#logout').onclick = logout; return; }
  const st = ov.state;
  $('#who').innerHTML = '已登录 · <a href="#" id="logout">退出</a>'; $('#logout').onclick = logout;
  const evOpts = events.map((e) => `<option value="${esc(e.slug)}" ${e.slug === event ? 'selected' : ''}>${esc(e.slug)} · ${esc(e.mode === 'demo' ? '5人 Demo' : '正式')} · ${esc(STATUS[e.status])}</option>`).join('');
  const body = { dash: tabDash, map: tabMap, players: tabPlayers, screen: tabScreen, logs: tabLogs, setup: tabSetup }[tab]();
  const y = window.scrollY;
  root.innerHTML = `
    <div class="ctrl"><div class="bar">
        <select id="ev" class="text-input" style="width:auto;padding:6px 10px" aria-label="活动">${evOpts}</select>
        <span class="pill s-${esc(st.status)}">${esc(STATUS[st.status])}</span>
        <span class="muted small">第 ${st.generation} 轮 · v${st.version} · ${st.claimed}/${st.total}</span><span class="spacer"></span>
        <button class="btn primary" data-do="start" ${st.status === 'running' || st.status === 'completed' ? 'disabled' : ''}>▶ 开始</button>
        <button class="btn" data-do="pause" ${st.status !== 'running' ? 'disabled' : ''}>⏸ 暂停</button>
        <button class="btn" data-do="end" ${st.status === 'ended' || st.status === 'lobby' ? 'disabled' : ''}>■ 结束</button>
        <a class="btn small ghost" href="/game/screen?e=${esc(event)}" target="_blank" rel="noopener">大荧幕 ↗</a></div>
      <div class="tabs" role="tablist">${TABS.map(([k, l]) => `<button class="tab" role="tab" aria-selected="${tab === k}" data-tab="${k}">${l}</button>`).join('')}</div></div>
    ${alertsHtml()}${body}`;
  window.scrollTo(0, y);
  bind();
}

function bind() {
  $('#ev').onchange = (e) => { event = e.target.value; selPiece = selPlayer = null; set(SS + '.event', event); load(false, true); };
  root.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => { tab = b.dataset.tab; set(SS + '.tab', tab); render(); }));
  root.querySelectorAll('[data-do]').forEach((b) => (b.onclick = () => doAction(b.dataset.do)));
  root.querySelectorAll('tr[data-piece], button.dot[data-piece]').forEach((b) => (b.onclick = () => { selPiece = Number(b.dataset.piece); render(); }));
  root.querySelectorAll('tr[data-player]').forEach((b) => (b.onclick = () => { selPlayer = Number(b.dataset.player); render(); }));
  root.querySelectorAll('[data-claimfor-seq]').forEach((b) => (b.onclick = () => openClaimFor({ seq: Number(b.dataset.claimforSeq), no: Number(b.dataset.claimforNo) || null })));
  root.querySelectorAll('[data-act]').forEach((b) => (b.onclick = () => doAct(b)));
  root.querySelectorAll('[data-copy]').forEach((b) => (b.onclick = async () => { try { await navigator.clipboard.writeText(b.dataset.copy); toast('加入链接已复制'); } catch { prompt('复制这个加入链接：', b.dataset.copy); } }));
  root.querySelectorAll('[data-csv]').forEach((b) => (b.onclick = () => exportCsv(b.dataset.csv)));
  root.querySelectorAll('[data-fill]').forEach((b) => (b.onclick = () => { $('#b-text').value = b.dataset.fill; }));
  root.querySelectorAll('[data-timerlabel]').forEach((b) => (b.onclick = () => { $('#t-label').value = b.dataset.timerlabel; }));
  root.querySelectorAll('[data-restore]').forEach((b) => (b.onclick = () => doRestore(Number(b.dataset.restore))));
  root.querySelectorAll('[data-gsave]').forEach((b) => (b.onclick = () => {
    const id = b.dataset.gsave;
    guard(() => api.admin.groupUpdate(token, event, id, root.querySelector(`[data-gname="${id}"]`).value, root.querySelector(`[data-gcolor="${id}"]`).value), '组别外观已保存');
  }));
  const on = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
  on('#b-send', () => screenCmd('banner', { text: $('#b-text').value, seconds: Number($('#b-secs').value) }, '公告已发送到大荧幕'));
  on('#b-clear', () => screenCmd('clear_banner', {}, '公告已撤下'));
  on('#t-start', () => screenCmd('timer', { label: $('#t-label').value, minutes: Number($('#t-min').value) }, '倒计时已开始'));
  on('#t-clear', () => screenCmd('clear_timer', {}, '倒计时已清除'));
  on('#s-go', () => screenCmd('spotlight', { piece_no: Number($('#s-piece').value), seconds: Number($('#s-secs').value) || 5 }, '聚光灯已打开'));
  on('#r-go', () => screenCmd('replay', {}, '大荧幕开始重播'));
  on('#p-toggle', () => screenCmd('preview', { on: !(ov.screen && ov.screen.preview) }, '已切换预览'));
  const cfg = () => guard(() => api.admin.setConfig(token, event, $('#c-names').checked, $('#c-targets').checked), '显示设置已保存');
  if ($('#c-names')) { $('#c-names').onchange = cfg; $('#c-targets').onchange = cfg; }
  if ($('#lf-out')) { $('#lf-out').onchange = (e) => { logFilter.outcome = e.target.value; render(true); }; $('#lf-seq').onchange = (e) => { logFilter.seq = e.target.value; render(true); }; }
}

async function doAction(a) {
  if (a === 'start') return setStatus('running');
  if (a === 'pause') return setStatus('paused');
  if (a === 'end') return setStatus('ended');
  if (a === 'reset') return doReset();
  if (a === 'initdemo') return doInitDemo();
  if (a === 'initformal') return doInitFormal();
  if (a === 'cards') return openCards();
  if (a === 'syncpos') return syncPositions();
  if (a === 'replay') return screenCmd('replay', {}, '大荧幕开始重播');
  if (a === 'preview-off') return screenCmd('preview', { on: false }, '已关闭预览');
  if (a === 'snapshot') return guard(() => api.admin.snapshot(token, event, '手动快照'), '快照已保存');
  if (a === 'passcode') {
    const r = await guard(() => api.admin.changePasscode(token, $('#pw-old').value, $('#pw-new').value));
    if (r && r.ok) { toast('口令已修改，请重新登录'); expired(); }
  }
}
async function doRestore(id) {
  if (!await confirmWord('恢复快照', '会把拼图恢复成这个快照里的样子（当前状态会先自动再存一份快照）。恢复后游戏处于「已暂停」。', 'RESTORE')) return;
  guard(() => api.admin.restore(token, event, id, 'RESTORE'), '已恢复，请检查后点「开始」');
}
async function doAct(b) {
  const act = b.dataset.act, no = Number(b.dataset.no), seq = Number(b.dataset.seq);
  if (act === 'claimfor') return openClaimFor({ no: no || null, seq: seq || undefined });
  if (act === 'withdraw') { if (await askYes(`撤回拼图 ${no}？`, '大荧幕上这块区域会柔和地暗下去，可以被重新领取。')) guard(() => api.admin.pieceAction(token, event, no, 'reset', '主持人撤回'), `拼图 ${no} 已撤回`); return; }
  if (act === 'spot') return screenCmd('spotlight', { piece_no: no }, `大荧幕正在聚光拼图 ${no}`);
  if (act === 'showqr' || act === 'showjoin') return showQrModal(seq);
  if (act === 'regenqr') { if (await askYes(`重新生成拼图 ${no} 的二维码？`, '旧二维码和旧短代码会立刻失效。请重新给持有人发新的二维码卡（可用「显示持有人二维码」）。')) guard(() => api.admin.regenQr(token, event, no), `拼图 ${no} 的二维码已更新`); return; }
  if (act === 'regenjoin') {
    if (!await askYes('重发加入链接？', '旧的个人链接立刻失效。新链接会显示出来，请发给本人。')) return;
    const r = await guard(() => api.admin.regenJoin(token, event, seq));
    if (r && r.ok) { const url = joinUrl(location.origin, r.join_token); modal(`<strong>新的加入链接</strong><p class="muted small">旧链接已失效。让玩家用手机相机扫这个二维码，或把链接发给他。</p><div class="qr-pair"><figure>${qrSvg(url)}</figure></div><input class="text-input" readonly value="${esc(url)}" onclick="this.select()"><div class="row"><button class="btn ghost" data-close>关闭</button></div>`); }
    return;
  }
  if (act === 'saveplayer') {
    const p = ov.participants.find((x) => x.seq === seq);
    return guard(() => api.admin.updateParticipant(token, event, seq, $('#e-name').value, $('#e-clue').value, $('#e-age').value), '已保存');
  }
}

// ---------------------------------------------------------------- CSV export (no full secrets)
function csvCell(v) { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
function download(name, rows) {
  const blob = new Blob(['﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
function exportCsv(kind) {
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '');
  const gname = Object.fromEntries(ov.state.groups.map((g) => [g.id, g.name]));
  if (kind === 'participants') {
    download(`participants-${event}-${stamp}.csv`, [['编号', '显示名称', '组别', '年龄段', '人物线索', '持有拼图', '要找的人'],
      ...ov.participants.map((p) => [p.code, p.name, gname[p.group] || p.group, p.age_band, p.clue, p.holder_piece_no, p.target_name])]);
  } else if (kind === 'qr') {
    download(`qr-assignment-${event}-${stamp}.csv`, [['参与者编号', '参与者', '所持拼图', '拼图归属组别', 'QR token 标识(缩略)', '短代码末4位', '加入凭证标识(缩略)'],
      ...ov.pieces.map((p) => { const pl = ov.participants.find((x) => x.seq === p.holder_seq); return [pl.code, pl.name, p.no, gname[p.owner_group] || p.owner_group, fp(p.qr_token), p.short_code.slice(-4), fp(pl.join_token)]; })]);
  } else if (kind === 'pieces') {
    download(`puzzle-status-${event}-${stamp}.csv`, [['拼图编号', '归属组别', '持有人', '是否领取', '领取者', '领取时间', '领取方式'],
      ...ov.pieces.map((p) => [p.no, gname[p.owner_group] || p.owner_group, p.holder_name, p.status === 'claimed' ? '是' : '否', p.claimed_by || (p.status === 'claimed' ? '主持人' : ''), p.claimed_at || '', p.claimed_via || ''])]);
  } else if (kind === 'claims') {
    download(`scan-audit-${event}-${stamp}.csv`, [['扫描时间', '轮次', '参与者', '参与者组', '目标拼图', '结果', '原因说明', '已撤回', '请求ID'],
      ...ov.claims.map((c) => [c.at, c.generation, c.scanner_name, c.scanner_group, c.piece_no, OUT[c.outcome] || c.outcome, explain(c), c.superseded ? '是' : '', c.request_id])]);
  } else if (kind === 'audit') {
    download(`admin-audit-${event}-${stamp}.csv`, [['时间', '操作者', '操作', '详情'], ...ov.audit.map((a) => [a.at, a.actor, a.action, JSON.stringify(a.detail)])]);
  }
  toast('已导出 CSV');
}

// ---------------------------------------------------------------- printable QR cards
function openCards() {
  const origin = location.origin, gcol = Object.fromEntries(ov.state.groups.map((g) => [g.id, g]));
  const cards = ov.participants.map((p) => {
    const piece = ov.pieces.find((x) => x.holder_seq === p.seq);
    const g = gcol[p.group];
    return `<article class="card"><header><b>${esc(p.name)}</b><span style="background:${esc(g.color)}"></span></header>
      <div class="meta">${esc(g.name)} · 编号 ${esc(p.code)}</div>
      <div class="pair"><figure>${qrSvg(joinUrl(origin, p.join_token), { label: '加入' })}<figcaption>① 我的加入二维码<br><small>只给我自己用 · 用手机相机扫描一次</small></figcaption></figure>
      <figure>${qrSvg(pieceQrUrl(origin, piece.qr_token), { label: '拼图' })}<figcaption>② 我的拼图二维码 · 拼图 ${piece.no}<br><b class="short">${esc(prettyShort(piece.short_code))}</b></figcaption></figure></div>
      <p class="rule">先完成线下互动，再让对方扫描 ②。扫描别人的二维码前，也请先完成对方的互动任务。</p></article>`;
  }).join('');
  const html = `<!doctype html><html lang="zh-Hans"><head><meta charset="utf-8"><title>QR 卡 · ${esc(event)}</title><style>
    body{font-family:"Microsoft YaHei","PingFang SC",sans-serif;margin:0;padding:12px;color:#1D2133;background:#fff}
    .toolbar{position:sticky;top:0;background:#fff;padding:8px 0 12px}
    .card{break-inside:avoid;border:1.5px solid #1D2133;border-radius:14px;padding:12px 14px;margin:0 0 12px;width:calc(50% - 8px);display:inline-block;vertical-align:top;margin-right:12px}
    header{display:flex;justify-content:space-between;align-items:center;font-size:20px} header span{width:18px;height:18px;border-radius:50%;border:1px solid #1D2133}
    .meta{color:#555;margin:2px 0 8px;font-size:13px}.pair{display:flex;gap:10px}figure{margin:0;flex:1;text-align:center;font-size:11.5px;line-height:1.4}
    figure svg{width:100%;height:auto;display:block}.short{font-family:Consolas,monospace;font-size:15px;letter-spacing:.14em}
    .rule{font-size:11px;color:#444;margin:8px 0 0} small{color:#a33}
    @media print{.toolbar{display:none}body{padding:0} .card{width:calc(50% - 10px)}}
  </style></head><body><div class="toolbar"><button onclick="print()">打印 / 另存为 PDF</button> <span style="color:#a33">含个人加入凭证 — 仅发给本人，勿公开。</span></div>${cards}</body></html>`;
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
  window.open(url, '_blank');
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// ---------------------------------------------------------------- boot
load(true);
