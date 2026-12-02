// Big-screen controller. The SERVER state is the only truth: every poll returns the complete state, so a
// reload / reconnect always restores exactly what is lit. Animations and sounds are driven by the DIFFERENCE
// between what is already on screen and the newest server state - never by one-shot socket messages.
import { api, ApiError } from './api.js';
import { CONFIG } from './config.js';
import { PaintingStage } from './painting.js';
import { Sky } from './sky.js';
import { GameAudio } from './audio.js';
import { easeOutCubic, easeInOutSine } from './painting-model.mjs';

const qs = new URLSearchParams(location.search);
const EVENT = (qs.get('e') || CONFIG.defaultEvent || 'demo').toLowerCase();
const $ = (s) => document.querySelector(s);
const LS_CALM = 'hl.screen.calm', LS_VOL = 'hl.screen.vol', LS_MUTE = 'hl.screen.mute';
const ls = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* noop */ } } };

const mqReduced = matchMedia('(prefers-reduced-motion: reduce)');
let calm = qs.get('calm') === '1' || ls.get(LS_CALM) === '1' || mqReduced.matches;
const audio = new GameAudio();
audio.volume = Number(ls.get(LS_VOL) ?? 60) / 100;
audio.muted = qs.get('mute') === '1' || ls.get(LS_MUTE) === '1';

// ------------------------------------------------------------ layout (fixed 1920x1080 stage scaled to the window)
const stageEl = $('#stage');
function fit() {
  const s = Math.min(innerWidth / 1920, innerHeight / 1080);
  stageEl.style.transform = `translate(${-960 * s}px, ${-540 * s}px) scale(${s})`;
  sky.resize(); skyDirty = true;
}
let skyDirty = true;

// ------------------------------------------------------------ state
let stage = null;                 // PaintingStage once the image is ready
let anims = [];                   // per piece index: {p, from, to, t0, dur, glow:boolean}
let indexByNo = new Map();
let pieceInfo = [];               // per piece index: {no, x, y}
let curGen = null, curMode = null;
let lastVersion = -1;
let first = true;
let net = 'connecting', fails = 0, lastOkAt = 0;
let latest = null;
const played = new Set();         // sound dedupe: `${gen}:${no}:${claimed_at}`
let finale = { shown: false, t0: 0, lift: 0, soundedFor: null };
let toastTimer = null;
const particles = [];
const motes = Array.from({ length: 26 }, () => ({ x: Math.random() * 1920, y: Math.random() * 1080, v: 4 + Math.random() * 9, s: 0.8 + Math.random() * 1.4, ph: Math.random() * 6.28, a: 0.15 + Math.random() * 0.3 }));

const sky = new Sky($('#sky'), { reduced: calm });
const fx = $('#fx').getContext('2d');
const PAINT = { left: 661, top: 70, w: 598, h: 940 };

// ------------------------------------------------------------ painting load
const img = new Image();
img.decoding = 'async';
img.onload = () => {
  stage = new PaintingStage($('#painting'), img);
  // NOTE: must NOT rebuild `anims` here - the first server state may already have been applied (instant restore on reload).
  if (pieceInfo.length) stage.setSeeds(pieceInfo.map((p) => ({ x: p.x, y: p.y })));
  needsPaint = true;
};
img.onerror = () => showBanner('画作图片载入失败，请刷新页面。');
img.src = '/game/assets/img/van-loo-1751-adoration-of-the-angels.jpg';

let needsPaint = true;

function setupPieces(s) {
  const pcs = [...s.pieces].sort((a, b) => a.no - b.no);
  pieceInfo = pcs.map((p) => ({ no: p.no, x: Number(p.x), y: Number(p.y) }));
  indexByNo = new Map(pieceInfo.map((p, i) => [p.no, i]));
  anims = pieceInfo.map(() => ({ p: 0, from: 0, to: 0, t0: 0, dur: 0, glow: false, key: null }));
  if (stage) stage.setSeeds(pieceInfo.map((p) => ({ x: p.x, y: p.y })));
  const dots = $('#p-dots'); dots.innerHTML = '';
  for (let i = 0; i < Math.min(pcs.length, 60); i++) dots.appendChild(document.createElement('i'));
}

// ------------------------------------------------------------ applying server state
function applyState(s) {
  latest = s;
  if (!s.ok) { showNoEvent(s); return; }
  hideBanner('noevent');
  // The piece layout (count / seed positions) changing means a different puzzle -> rebuild instantly.
  // A new generation with the SAME layout (admin reset) keeps the animation state so lit areas fade out gently.
  const layoutChanged = first || indexByNo.size !== s.pieces.length
    || s.pieces.some((p) => !indexByNo.has(p.no) || Math.abs(pieceInfo[indexByNo.get(p.no)].x - Number(p.x)) > 1e-6
      || Math.abs(pieceInfo[indexByNo.get(p.no)].y - Number(p.y)) > 1e-6);
  if (layoutChanged) setupPieces(s);
  const instant = first || layoutChanged;
  curGen = s.generation; curMode = s.mode;

  const serverNow = Date.parse(s.server_time);
  const now = performance.now();
  let startedSomething = false;
  for (const p of s.pieces) {
    const i = indexByNo.get(p.no); const a = anims[i];
    const lit = p.status === 'claimed';
    if (lit) {
      const key = `${s.generation}:${p.no}:${p.claimed_at}`;
      if (a.to !== 1 || a.key !== key) {
        if (instant) { a.p = 1; a.from = 1; a.to = 1; a.dur = 0; a.key = key; played.add(key); }
        else if (a.to !== 1) {
          const fresh = serverNow - Date.parse(p.claimed_at) < 9000;     // older than 9s => silent catch-up (e.g. after reconnect)
          a.from = a.p; a.to = 1; a.t0 = now; a.dur = calm ? 1300 : 2000; a.glow = !calm; a.key = key;
          startedSomething = true;
          if (!played.has(key)) {
            played.add(key);
            if (fresh) { announce(p, s); if (!audio.chime(p.order || 1)) soundBlockedHint(); if (!calm) burst(i, a.dur); }
          }
        } else a.key = key;
      }
    } else if (a.to !== 0) {
      a.from = a.p; a.to = 0; a.t0 = now; a.dur = instant ? 0 : 1500; a.glow = false; a.key = null;
      if (instant) a.p = 0;
      startedSomething = true;
    }
  }

  // progress panel
  $('#p-claimed').textContent = s.claimed;
  $('#p-total').textContent = s.total;
  [...$('#p-dots').children].forEach((d, i) => d.classList.toggle('on', i < s.claimed));
  statusNote(s);

  // completion / finale
  const complete = s.total > 0 && s.claimed >= s.total;
  if (complete && !finale.shown) {
    finale.shown = true;
    if (instant) { finale.t0 = now - 20000; finale.lift = 1; finale.soundedFor = `${s.generation}`; }
    else {
      finale.t0 = now + (startedSomething ? 2300 : 400);
      if (finale.soundedFor !== `${s.generation}`) {
        finale.soundedFor = `${s.generation}`;
        setTimeout(() => { if (!audio.finale()) soundBlockedHint(); }, Math.max(0, finale.t0 - now));
      }
    }
  } else if (!complete && finale.shown) {
    finale.shown = false; finale.t0 = now; finale.soundedFor = null;
  }
  first = false; needsPaint = true; skyDirty = true;
}

function statusNote(s) {
  const n = $('#status-note');
  let t = '';
  if (s.status === 'lobby') t = '等待活动开始 …';
  else if (s.status === 'paused') t = '活动暂停中';
  else if (s.status === 'ended' && s.claimed < s.total) t = '活动已结束';
  n.textContent = t; n.classList.toggle('on', !!t);
}

function announce(p, s) {
  if (!p.by) return;
  const t = $('#toast');
  t.textContent = `✦ ${p.by} 点亮了一块拼图`;
  t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 6000);
}

function burst(i, dur) {
  // a few faint motes of light along the expanding edge of the reveal
  const pi = pieceInfo[i]; const cx = PAINT.left + pi.x * PAINT.w, cy = PAINT.top + pi.y * PAINT.h;
  const n = 22;
  for (let k = 0; k < n; k++) {
    const delay = (k / n) * dur * 0.8;
    setTimeout(() => {
      const ang = Math.random() * 6.283, R = (0.05 + 0.5 * (delay / dur + 0.2)) * PAINT.h * (0.4 + Math.random() * 0.6);
      particles.push({ x: cx + Math.cos(ang) * R * 0.7, y: cy + Math.sin(ang) * R, vx: (Math.random() - 0.5) * 10, vy: -(8 + Math.random() * 16),
        life: 1800 + Math.random() * 1400, age: 0, s: 1.2 + Math.random() * 1.8 });
      needsPaint = true;
    }, delay);
  }
}

// ------------------------------------------------------------ frame loop
let lastSky = 0, lastFrame = performance.now(), lastLift = -1;
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(100, now - lastFrame); lastFrame = now;

  // piece animations
  let animating = false;
  const prog = new Array(anims.length), glow = new Array(anims.length);
  for (let i = 0; i < anims.length; i++) {
    const a = anims[i];
    if (a.dur > 0 && a.p !== a.to) {
      const u = Math.min(1, Math.max(0, (now - a.t0) / a.dur));
      a.p = a.from + (a.to - a.from) * (a.to === 1 ? easeOutCubic(u) : easeInOutSine(u));
      if (u >= 1) { a.p = a.to; a.dur = 0; }
      animating = true;
      glow[i] = a.glow && a.to === 1 ? Math.pow(Math.sin(Math.PI * Math.min(1, u)), 1.3) : 0;
    } else glow[i] = 0;
    prog[i] = a.p;
  }
  if (stage && (animating || needsPaint)) { stage.draw(prog, glow); needsPaint = animating; }

  // finale swell: sky lift + texts
  const claimed = latest && latest.ok ? latest.claimed : 0, total = latest && latest.ok ? latest.total : 1;
  const liftTarget = finale.shown ? easeInOutSine(Math.min(1, Math.max(0, (now - finale.t0) / (calm ? 2500 : 7000)))) : 0;
  finale.lift = liftTarget >= finale.lift ? liftTarget : Math.max(liftTarget, finale.lift - dt / 3000);   // swell slowly, recede slowly
  const lift = finale.lift;
  const tt = finale.shown ? now - finale.t0 : -1;
  document.body.classList.toggle('done', finale.shown && tt > 1200);
  $('#verse').classList.toggle('show', finale.shown && tt > (calm ? 200 : 1600));
  $('#explain').classList.toggle('show', finale.shown && tt > (calm ? 500 : 3200));

  // sky: ~30fps (1fps when calm, plus redraw on change)
  const skyEvery = calm ? 1000 : 33;
  if (now - lastSky > skyEvery || skyDirty || lift !== lastLift) {
    lastLift = lift;
    sky.reduced = calm;
    sky.draw(now / 1000, { warmth: total ? claimed / total : 0, lift });
    lastSky = now; skyDirty = false;
  }

  // particles + motes (skipped entirely when calm)
  fx.clearRect(0, 0, 1920, 1080);
  if (!calm) {
    fx.globalCompositeOperation = 'lighter';
    for (const m of motes) {
      m.y -= m.v * dt / 1000; m.x += Math.sin(now / 3000 + m.ph) * 4 * dt / 1000;
      if (m.y < -10) { m.y = 1090; m.x = Math.random() * 1920; }
      fx.fillStyle = `rgba(255,224,170,${m.a * (0.6 + 0.4 * Math.sin(now / 1800 + m.ph)) * (0.4 + 0.6 * (claimed / Math.max(1, total)))})`;
      fx.beginPath(); fx.arc(m.x, m.y, m.s, 0, 6.283); fx.fill();
    }
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i]; p.age += dt;
      if (p.age >= p.life) { particles.splice(i, 1); continue; }
      p.x += p.vx * dt / 1000; p.y += p.vy * dt / 1000;
      const a = Math.pow(1 - p.age / p.life, 1.6) * Math.min(1, p.age / 250);
      fx.fillStyle = `rgba(255,232,190,${0.16 * a})`; fx.beginPath(); fx.arc(p.x, p.y, p.s * 4, 0, 6.283); fx.fill();
      fx.fillStyle = `rgba(255,244,214,${0.85 * a})`; fx.beginPath(); fx.arc(p.x, p.y, p.s, 0, 6.283); fx.fill();
    }
    fx.globalCompositeOperation = 'source-over';
  }
}

// ------------------------------------------------------------ sync loop (polling is the source of truth)
function setNet(v) {
  if (net === v) return;
  net = v;
  $('#netchip').dataset.state = v;
  $('#hud').classList.toggle('pinned', v === 'down');
  if (v === 'down') showBanner('网络连接中断，正在重新连接… 画面可能不是最新状态', 'net');
  else hideBanner('net');
  renderNetText();
}
function renderNetText() {
  const t = $('#nettext');
  if (net === 'ok') t.textContent = '已同步 ' + new Date(lastOkAt).toLocaleTimeString('zh-CN', { hour12: false });
  else if (net === 'down') t.textContent = '同步中断';
  else t.textContent = '连接中';
}
const banners = new Map();
function showBanner(text, key = 'x') { banners.set(key, text); paintBanner(); }
function hideBanner(key) { banners.delete(key); paintBanner(); }
function paintBanner() {
  const b = $('#banner');
  const t = [...banners.values()][0];
  b.hidden = !t; if (t) b.textContent = t;
}
function showNoEvent(s) {
  showBanner(s.error === 'NO_EVENT' ? '游戏尚未初始化 — 请在 Admin 页面初始化 Demo' : '后端未就绪', 'noevent');
}

async function poll() {
  let delay = document.hidden ? 3000 : 1000;
  try {
    const s = await api.state(EVENT, { timeoutMs: 4500 });
    const wasDown = net === 'down';
    fails = 0; lastOkAt = Date.now(); setNet('ok'); hideBanner('backend'); renderNetText();
    if (wasDown || s.version !== lastVersion || !s.ok || first) { lastVersion = s.version ?? -1; applyState(s); }
  } catch (e) {
    fails++;
    if (e instanceof ApiError) { showBanner('后端尚未就绪（数据库未部署或配置错误）', 'backend'); }
    if (fails >= 2) setNet('down');
    delay = Math.min(8000, 1000 * Math.pow(1.6, Math.min(fails, 6)));
  }
  setTimeout(poll, delay);
}

// heartbeat so the admin can see this screen is in sync
const screenId = (() => { let id = ls.get('hl.screen.id'); if (!id) { id = 'scr-' + Math.random().toString(36).slice(2, 10); ls.set('hl.screen.id', id); } return id; })();
setInterval(() => {
  if (!latest || !latest.ok) return;
  api.heartbeat(EVENT, screenId, lastVersion, anims.filter((a) => a.p >= 1).length, net === 'ok' ? 'ok' : 'down').catch(() => {});
}, 6000);

// ------------------------------------------------------------ audio / HUD / veil
function soundBlockedHint() { if (!audio.muted) $('#audiochip').hidden = false; }
audio.onstate = (st) => { $('#audiochip').hidden = st === 'running' || audio.muted; };
async function enableSound() {
  const ok = await audio.unlock();
  $('#audiochip').hidden = ok || audio.muted;
  return ok;
}
function startShow(withSound) {
  $('#veil').classList.add('gone');
  setTimeout(() => { $('#veil').style.display = 'none'; }, 1500);
  if (withSound) enableSound().then((ok) => { if (ok) audio.chime(1); });
  else { audio.setMuted(true); syncSoundBtn(); }
}
$('#start-sound').addEventListener('click', (e) => { e.stopPropagation(); startShow(true); });
$('#start-silent').addEventListener('click', (e) => { e.stopPropagation(); startShow(false); });
document.addEventListener('pointerdown', () => { if (audio.blocked && !audio.muted && $('#veil').classList.contains('gone')) enableSound(); }, { passive: true });

function syncSoundBtn() {
  const b = $('#btn-sound'); b.textContent = audio.muted ? '🔇' : '🔊'; b.setAttribute('aria-pressed', String(audio.muted));
  $('#volume').value = Math.round(audio.volume * 100);
}
$('#btn-sound').addEventListener('click', async () => {
  audio.setMuted(!audio.muted); ls.set(LS_MUTE, audio.muted ? '1' : '0'); syncSoundBtn();
  if (!audio.muted) enableSound();
});
$('#volume').addEventListener('input', (e) => { audio.setVolume(e.target.value / 100); ls.set(LS_VOL, e.target.value); if (audio.muted) { audio.setMuted(false); ls.set(LS_MUTE, '0'); } syncSoundBtn(); });
function setCalm(v) { calm = v; ls.set(LS_CALM, v ? '1' : '0'); document.body.classList.toggle('calm', v); $('#btn-calm').setAttribute('aria-pressed', String(v)); sky.reduced = v; skyDirty = true; }
$('#btn-calm').addEventListener('click', () => setCalm(!calm));
const toggleFull = () => { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen && document.documentElement.requestFullscreen().catch(() => {}); };
$('#btn-full').addEventListener('click', toggleFull);
addEventListener('keydown', (e) => {
  if (e.target && e.target.tagName === 'INPUT') return;
  const k = e.key.toLowerCase();
  if (k === 'f') toggleFull();
  else if (k === 'm') $('#btn-sound').click();
  else if (k === 'c') setCalm(!calm);
  else if ((k === 'enter' || k === ' ') && !$('#veil').classList.contains('gone')) startShow(true);
});
mqReduced.addEventListener && mqReduced.addEventListener('change', (e) => { if (e.matches) setCalm(true); });

// cursor / HUD auto-hide when idle (presentation mode)
let idleTimer; const wake = () => { document.body.classList.remove('idle'); clearTimeout(idleTimer); idleTimer = setTimeout(() => document.body.classList.add('idle'), 4000); };
addEventListener('mousemove', wake); addEventListener('keydown', wake); wake();

// ------------------------------------------------------------ boot
addEventListener('resize', fit);
fit(); setCalm(calm); syncSoundBtn();
requestAnimationFrame(frame);
poll();
if (qs.get('autostart') === '1') startShow(qs.get('mute') !== '1');

// debugging / test hooks (read-only views)
window.__screen = {
  get net() { return net; }, get gen() { return curGen; }, get version() { return lastVersion; },
  get lit() { return anims.filter((a) => a.p >= 1).length; }, get progress() { return anims.map((a) => +a.p.toFixed(3)); },
  get finale() { return { shown: finale.shown }; }, get calm() { return calm; },
  get played() { return [...played]; }, get audioState() { return audio.ctx ? audio.ctx.state : 'none'; },
  audio,
};
