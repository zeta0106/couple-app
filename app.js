/* =========================================================
   🔑 PASTE YOUR FIREBASE CONFIG HERE
   (unchanged from Stage 2 — your values are already in here)
   ========================================================= */
const firebaseConfig = {
  apiKey: "AIzaSyBSNiAIUUPmlZyA7SiKyVDjaIkg4ghRvKc",
  authDomain: "couple-app-404e7.firebaseapp.com",
  projectId: "couple-app-404e7",
  storageBucket: "couple-app-404e7.firebasestorage.app",
  messagingSenderId: "858494787816",
  appId: "1:858494787816:web:d742df8031abecd234695d",
  measurementId: "G-PJMLK8MVRX"
};
/* ===================== (do not edit below) ================ */

import { initializeApp } from
  "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, signInAnonymously, onAuthStateChanged } from
  "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, doc, getDoc, setDoc, onSnapshot,
  runTransaction, serverTimestamp,
  updateDoc, deleteField
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const app  = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db   = getFirestore(app);

/* =========================================================
   STATE
   ========================================================= */
let currentUid      = null;
let currentCoupleId = null;
let partnerUid      = null;   // resolved from the couple doc (Stage 4)
let userUnsub       = null;   // user-doc listener (routing)
let appDataUnsub    = null;   // shared app_data listener (battery + verdict + stage 4)
let batteryInited   = false;  // ensures we attach Battery API listeners once
let lastAppData     = {};     // cache of latest snapshot (for re-render after partner resolves)

/* =========================================================
   SCREEN MANAGER
   ========================================================= */
const screens = {
  loading: document.getElementById('screen-loading'),
  pairing: document.getElementById('screen-pairing'),
  app:     document.getElementById('screen-app'),
};

function showScreen(name) {
  for (const [key, el] of Object.entries(screens)) el.hidden = key !== name;
}

/* =========================================================
   AUTH BOOTSTRAP
   ========================================================= */
onAuthStateChanged(auth, async (user) => {
  try {
    if (!user) {
      await signInAnonymously(auth);
      return; // this fires onAuthStateChanged again, now with a user
    }
    currentUid = user.uid;
    await ensureUserDoc(user.uid);
    watchUserDoc(user.uid);
  } catch (err) {
    console.error('Auth bootstrap failed:', err);
    showScreen('pairing');
  }
});

async function ensureUserDoc(uid) {
  const ref  = doc(db, 'users', uid);
  const snap = await getDoc(ref);
  if (!snap.exists()) {
    await setDoc(ref, {
      user_id: uid, name: null, couple_id: null, created_at: serverTimestamp(),
    });
  }
}

/* The single routing source of truth. Also boots/tears down couple data. */
function watchUserDoc(uid) {
  if (userUnsub) userUnsub();
  const ref = doc(db, 'users', uid);

  userUnsub = onSnapshot(
    ref,
    (snap) => {
      const data = snap.data();
      if (data && data.couple_id) {
        if (currentCoupleId !== data.couple_id) {
          currentCoupleId = data.couple_id;
          startCoupleData(currentCoupleId);
        }
        showScreen('app');
      } else {
        currentCoupleId = null;
        stopCoupleData();
        showScreen('pairing');
      }
    },
    (err) => {
      console.error('user-doc listener failed:', err);
      showScreen('pairing');
    }
  );
}

/* =========================================================
   PAIRING — panel switching
   ========================================================= */
const panels = document.querySelectorAll('.onboard__panel');
function showPanel(name) { panels.forEach((p) => { p.hidden = p.dataset.panel !== name; }); }

document.getElementById('btn-show-generate')
  .addEventListener('click', () => { showPanel('generate'); handleGenerate(); });
document.getElementById('btn-show-join')
  .addEventListener('click', () => { showPanel('join'); focusCodeInput(); });
document.querySelectorAll('[data-back]')
  .forEach((b) => b.addEventListener('click', () => showPanel('choice')));

/* =========================================================
   PAIRING — GENERATE (host)
   ========================================================= */
const codeDisplay = document.getElementById('code-display');

async function handleGenerate() {
  codeDisplay.textContent = '······';
  let code, free = false, tries = 0;
  while (!free && tries < 5) {
    code = String(Math.floor(100000 + Math.random() * 900000));
    const exists = await getDoc(doc(db, 'pairing_codes', code));
    free = !exists.exists();
    tries++;
  }
  await setDoc(doc(db, 'pairing_codes', code), {
    host_user_id: currentUid, claimed: false, created_at: serverTimestamp(),
  });
  codeDisplay.textContent = code;
}

/* =========================================================
   PAIRING — JOIN (guest)
   ========================================================= */
const codeInput  = document.getElementById('code-input');
const joinSubmit = document.getElementById('btn-join-submit');
const joinError  = document.getElementById('join-error');

function focusCodeInput() {
  joinError.hidden = true; codeInput.value = ''; joinSubmit.disabled = true;
  setTimeout(() => codeInput.focus(), 120);
}

codeInput.addEventListener('input', () => {
  codeInput.value = codeInput.value.replace(/\D/g, '').slice(0, 6);
  joinSubmit.disabled = codeInput.value.length !== 6;
  joinError.hidden = true;
});

joinSubmit.addEventListener('click', () => handleJoin(codeInput.value));

const ERRORS = {
  INVALID: "We couldn't find that code. Double-check it.",
  CLAIMED: 'That code has already been used.',
  SELF:    "That's your own code — share it with your partner instead.",
  UNKNOWN: 'Something went wrong. Please try again.',
};

async function handleJoin(code) {
  joinSubmit.disabled = true; joinError.hidden = true;
  const coupleId = `couple_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const codeRef  = doc(db, 'pairing_codes', code);

  try {
    await runTransaction(db, async (tx) => {
      const codeSnap = await tx.get(codeRef);
      if (!codeSnap.exists())          throw new Error('INVALID');
      const { host_user_id, claimed } = codeSnap.data();
      if (claimed)                     throw new Error('CLAIMED');
      if (host_user_id === currentUid) throw new Error('SELF');

      tx.set(doc(db, 'couples', coupleId), {
        couple_id: coupleId, partner_1: host_user_id, partner_2: currentUid,
        created_at: serverTimestamp(),
      });
      tx.set(doc(db, 'app_data', coupleId), {
        doc_id: coupleId, battery: {}, verdict: null,
        fairshare: {}, mentioned: {}, pulse: {},
      });
      tx.set(doc(db, 'users', host_user_id), { couple_id: coupleId }, { merge: true });
      tx.set(doc(db, 'users', currentUid),   { couple_id: coupleId }, { merge: true });
      tx.update(codeRef, { claimed: true, couple_id: coupleId });
    });
  } catch (err) {
    const key = ['INVALID', 'CLAIMED', 'SELF'].includes(err.message) ? err.message : 'UNKNOWN';
    if (key === 'UNKNOWN') console.error('Pairing failed:', err);
    joinError.textContent = ERRORS[key]; joinError.hidden = false; joinSubmit.disabled = false;
  }
}

/* =========================================================
   DEV HELPER — unpair
   ========================================================= */
const unpairBtn = document.getElementById('btn-unpair');
if (unpairBtn) {
  unpairBtn.addEventListener('click', async () => {
    if (!currentUid) return;
    await setDoc(doc(db, 'users', currentUid), { couple_id: null }, { merge: true });
  });
}

/* =========================================================
   START / STOP COUPLE-SCOPED DATA  (Stage 3 + 4)
   One listener drives Battery, Verdict, FairShare AND Mentioned.
   ========================================================= */
function startCoupleData(coupleId) {
  stopCoupleData();
  resolvePartner(coupleId);                 // learn partner's uid once
  const ref = doc(db, 'app_data', coupleId);

  appDataUnsub = onSnapshot(ref, (snap) => {
    const data = snap.data() || {};
    lastAppData = data;
    renderBatteries(data.battery   || {});
    renderVerdict(  data.verdict   || null);
    renderFairShare(data.fairshare || {});
    renderMentioned(data.mentioned || {});
  });

  initBattery();
}

function stopCoupleData() {
  if (appDataUnsub) { appDataUnsub(); appDataUnsub = null; }
  // reset Stage-4 session state so reopening doesn't re-toast old events
  partnerUid    = null;
  mentionBooted = false;
  seenMentions.clear();
  lastAppData   = {};
}

async function resolvePartner(coupleId) {
  try {
    const c = (await getDoc(doc(db, 'couples', coupleId))).data();
    if (c) partnerUid = c.partner_1 === currentUid ? c.partner_2 : c.partner_1;
    // re-render now that we know who the partner is
    renderFairShare(lastAppData.fairshare || {});
  } catch (e) { console.warn('Partner resolve failed:', e); }
}

/* =========================================================
   BATTERY MODULE  (Stage 3)
   ========================================================= */
const meCard       = document.getElementById('batt-card-me');
const partnerCard  = document.getElementById('batt-card-partner');
const partnerHint  = document.getElementById('partner-hint');
const manualWrap   = document.getElementById('batt-manual');
const slider       = document.getElementById('batt-slider');
const sliderOut    = document.getElementById('batt-slider-out');

function pushBattery(level, charging, manual = false) {
  if (!currentCoupleId || !currentUid) return;
  setDoc(
    doc(db, 'app_data', currentCoupleId),
    { battery: { [currentUid]: { level, charging, manual, updated_at: serverTimestamp() } } },
    { merge: true }
  ).catch((e) => console.warn('Battery write failed:', e));
}

function initBattery() {
  if (batteryInited) return;
  batteryInited = true;

  if ('getBattery' in navigator) {
    navigator.getBattery().then((bat) => {
      const update = () => pushBattery(Math.round(bat.level * 100), bat.charging, false);
      update();
      bat.addEventListener('levelchange', update);
      bat.addEventListener('chargingchange', update);
    }).catch(enableManualBattery);
  } else {
    enableManualBattery();
  }
}

function enableManualBattery() {
  manualWrap.hidden = false;
  const send = throttle(() => {
    const v = Number(slider.value);
    sliderOut.textContent = v + '%';
    pushBattery(v, false, true);
  }, 350);
  slider.addEventListener('input', () => { sliderOut.textContent = slider.value + '%'; send(); });
  pushBattery(Number(slider.value), false, true);
}

function renderBatteries(map) {
  const pUid = Object.keys(map).find((k) => k !== currentUid);
  renderBattery(meCard, map[currentUid]);
  renderBattery(partnerCard, pUid ? map[pUid] : null);
  partnerHint.hidden = !!pUid;
}

function renderBattery(card, d) {
  const fill     = card.querySelector('.batt__fill');
  const pct      = card.querySelector('.batt-card__pct');
  const charging = card.querySelector('.batt-card__charging');

  if (!d || typeof d.level !== 'number') {
    fill.style.width = '0%';
    pct.textContent = '—';
    charging.hidden = true;
    card.classList.remove('is-low', 'is-mid', 'is-high', 'is-charging');
    return;
  }

  const lvl = Math.max(0, Math.min(100, Math.round(d.level)));
  fill.style.width = lvl + '%';
  pct.textContent = lvl + '%';
  charging.hidden = !d.charging;

  card.classList.toggle('is-charging', !!d.charging);
  card.classList.toggle('is-low',  !d.charging && lvl <= 20);
  card.classList.toggle('is-mid',  !d.charging && lvl > 20 && lvl <= 50);
  card.classList.toggle('is-high', !d.charging && lvl > 50);
}

/* =========================================================
   VERDICT MODULE  (Stage 3)
   ========================================================= */
const verdictCoin   = document.getElementById('verdict-coin');
const verdictFace   = document.getElementById('verdict-face');
const verdictResult = document.getElementById('verdict-result');
const verdictMeta   = document.getElementById('verdict-meta');
const btnCoin       = document.getElementById('btn-coin');
const btnYesNo      = document.getElementById('btn-yesno');

let lastVerdictNonce = null;
let verdictBooted    = false;

function castVerdict(type) {
  if (!currentCoupleId) return;
  const result = type === 'coin'
    ? (Math.random() < 0.5 ? 'Heads' : 'Tails')
    : (Math.random() < 0.5 ? 'Yes'   : 'No');

  setDoc(
    doc(db, 'app_data', currentCoupleId),
    { verdict: { type, result, by: currentUid, at: serverTimestamp(), nonce: Date.now() } },
    { merge: true }
  ).catch((e) => console.warn('Verdict write failed:', e));
}

btnCoin.addEventListener('click',  () => { tapFeedback(); castVerdict('coin'); });
btnYesNo.addEventListener('click', () => { tapFeedback(); castVerdict('yesno'); });

function faceFor(v) {
  if (v.type === 'coin') return v.result === 'Heads' ? 'H' : 'T';
  return v.result === 'Yes' ? '✓' : '✕';
}

function renderVerdict(v) {
  if (!v) { verdictBooted = true; return; }

  const isNew = v.nonce !== lastVerdictNonce;
  lastVerdictNonce = v.nonce;

  verdictFace.textContent   = faceFor(v);
  verdictResult.textContent = v.result;
  const who = v.by === currentUid ? 'You' : 'Partner';
  verdictMeta.textContent   = `${who} • ${timeAgo(v.at)}`;

  if (isNew && verdictBooted) animateCoin();
  verdictBooted = true;
}

function animateCoin() {
  verdictCoin.classList.remove('is-flipping');
  void verdictCoin.offsetWidth;
  verdictCoin.classList.add('is-flipping');
}

/* =========================================================
   FAIRSHARE MODULE  (Stage 4)
   ========================================================= */
const fairInput   = document.getElementById('fair-input');
const fairAdd     = document.getElementById('fair-add');
const fairList    = document.getElementById('fair-list');
const fairBalance = document.getElementById('fair-balance');

fairInput.addEventListener('input', () => { fairAdd.disabled = !fairInput.value.trim(); });
fairInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitTask(); });
fairAdd.addEventListener('click', submitTask);

function submitTask() {
  addFairTask(fairInput.value);
  fairInput.value = '';
  fairAdd.disabled = true;
}

function addFairTask(title) {
  if (!currentCoupleId || !title.trim()) return;
  const id = `task_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  setDoc(doc(db, 'app_data', currentCoupleId), {
    fairshare: { [id]: {
      title: title.trim(), doer: 'both', manager: currentUid,
      created_by: currentUid, created_at: serverTimestamp(),
    } }
  }, { merge: true }).catch((e) => console.warn('Task add failed:', e));
}

function updateFairField(id, field, val) {
  setDoc(doc(db, 'app_data', currentCoupleId),
    { fairshare: { [id]: { [field]: val } } }, { merge: true }
  ).catch((e) => console.warn('Task update failed:', e));
}

function deleteFairTask(id) {
  updateDoc(doc(db, 'app_data', currentCoupleId),
    { [`fairshare.${id}`]: deleteField() }
  ).catch((e) => console.warn('Task delete failed:', e));
}

fairList.addEventListener('click', (e) => {
  const seg = e.target.closest('.seg__btn');
  if (seg) {
    const id    = seg.closest('.fair-row').dataset.id;
    const field = seg.closest('.seg').dataset.field;   // 'doer' | 'manager'
    tapFeedback();
    updateFairField(id, field, stateToVal(seg.dataset.state));
    return;
  }
  const del = e.target.closest('.fair-del');
  if (del) { tapFeedback(); deleteFairTask(del.closest('.fair-row').dataset.id); }
});

function valToState(v) {
  if (v === 'both') return 'both';
  if (v === currentUid) return 'me';
  if (v === partnerUid) return 'partner';
  return 'both';
}
function stateToVal(s) {
  if (s === 'me') return currentUid;
  if (s === 'partner') return partnerUid;
  return 'both';
}

function renderFairShare(map) {
  const tasks = Object.entries(map)
    .map(([id, v]) => ({ id, ...v }))
    .sort((a, b) => (a.created_at?.seconds || 0) - (b.created_at?.seconds || 0));

  fairList.innerHTML = tasks.length
    ? tasks.map(taskRow).join('')
    : `<p class="fair-empty">No tasks yet. Add the things that take mental
       energy — remembering, planning, organising.</p>`;

  renderBalance(tasks);
}

function taskRow(t) {
  return `
  <div class="fair-row" data-id="${t.id}">
    <div class="fair-row__title">${escapeHtml(t.title)}</div>
    <button class="fair-del" aria-label="Delete">✕</button>
    <div class="fair-seg-group">
      ${segControl('Does it', 'doer', t.doer)}
      ${segControl('Remembers it', 'manager', t.manager)}
    </div>
  </div>`;
}

function segControl(label, field, stored) {
  const state = valToState(stored);
  const opt = (s, txt) =>
    `<button class="seg__btn ${state === s ? 'is-on' : ''}" data-state="${s}">${txt}</button>`;
  return `
  <div class="seg" data-field="${field}">
    <span class="seg__label">${label}</span>
    <div class="seg__opts">${opt('me', 'You')}${opt('both', 'Both')}${opt('partner', 'Partner')}</div>
  </div>`;
}

function renderBalance(tasks) {
  let me = 0, both = 0, partner = 0;
  tasks.forEach((t) => {
    if (t.manager === currentUid) me++;
    else if (t.manager === 'both') both++;
    else partner++;
  });
  const total = tasks.length || 1;
  const mePct = Math.round(((me + both / 2) / total) * 100);
  fairBalance.innerHTML = `
    <div class="balance__bar"><span style="width:${mePct}%"></span></div>
    <div class="balance__legend">
      <span>You remember ${me}</span><span>Shared ${both}</span><span>Partner ${partner}</span>
    </div>`;
}

/* =========================================================
   MENTIONED MODULE  (Stage 4) — real-time pings
   ========================================================= */
const mentionWrap = document.getElementById('mention-buttons');
const mentionFeed = document.getElementById('mention-feed');

const MENTIONS = [
  { emoji: '💭', text: 'Thinking of you' },
  { emoji: '🙏', text: 'Thank you' },
  { emoji: '💕', text: 'Miss you' },
  { emoji: '☕', text: 'Coffee?' },
  { emoji: '🏠', text: 'On my way home' },
];

let mentionBooted = false;        // skip toasting events that existed at load
const seenMentions = new Set();   // ids we've already processed this session

mentionWrap.innerHTML = MENTIONS
  .map((m, i) => `<button class="chip" data-i="${i}">${m.emoji} ${m.text}</button>`)
  .join('');

mentionWrap.addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  tapFeedback();
  sendMention(MENTIONS[chip.dataset.i]);
});

/* Free-text ping — reuses the same sendMention pipeline */
const noteInput = document.getElementById('note-input');
const noteSend  = document.getElementById('note-send');

noteInput.addEventListener('input', () => {
  noteSend.disabled = !noteInput.value.trim();
});
noteInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') submitNote();
});
noteSend.addEventListener('click', submitNote);

function submitNote() {
  const text = noteInput.value.trim();
  if (!text) return;
  tapFeedback();
  sendMention({ emoji: '💌', text });
  noteInput.value = '';
  noteSend.disabled = true;
}

function sendMention(m) {
  if (!currentCoupleId) return;
  const id = `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  setDoc(doc(db, 'app_data', currentCoupleId), {
    mentioned: { [id]: {
      emoji: m.emoji, text: m.text, by: currentUid,
      at: serverTimestamp(), nonce: Date.now(),
    } }
  }, { merge: true }).catch((e) => console.warn('Mention send failed:', e));
}

function renderMentioned(map) {
  const items = Object.entries(map)
    .map(([id, v]) => ({ id, ...v }))
    .sort((a, b) => (b.nonce || 0) - (a.nonce || 0));   // newest first

  // 1) render the feed (latest 20)
  mentionFeed.innerHTML = items.length
    ? items.slice(0, 20).map((m) => `
        <div class="mention-item">
          <span class="mention-item__emoji">${m.emoji}</span>
          <span>${escapeHtml(m.text)}</span>
          <span class="mention-item__meta">${m.by === currentUid ? 'You' : 'Partner'} • ${timeAgo(m.at)}</span>
        </div>`).join('')
    : `<p class="mention-empty">No pings yet. Send one above 👆</p>`;

  // 2) on first snapshot, mark everything seen — don't toast history
  if (!mentionBooted) {
    items.forEach((m) => seenMentions.add(m.id));
    mentionBooted = true;
    return;
  }

  // 3) toast any NEW event that came from your partner
  items.forEach((m) => {
    if (seenMentions.has(m.id)) return;
    seenMentions.add(m.id);
    if (m.by !== currentUid) {
      showToast(`${m.emoji} ${m.text}`);
      tapFeedback();
    }
  });

  pruneMentions(map);   // keep the doc small
}

// keep only the newest ~20 to avoid the 1 MB doc limit
function pruneMentions(map) {
  const ids = Object.entries(map)
    .sort((a, b) => (b[1].nonce || 0) - (a[1].nonce || 0))
    .slice(20)
    .map(([id]) => id);
  if (!ids.length) return;
  const patch = {};
  ids.forEach((id) => { patch[`mentioned.${id}`] = deleteField(); });
  updateDoc(doc(db, 'app_data', currentCoupleId), patch).catch(() => {});
}

/* =========================================================
   SMALL UTILITIES
   ========================================================= */
function throttle(fn, ms) {
  let last = 0, timer = null;
  return (...args) => {
    const now = Date.now();
    const remaining = ms - (now - last);
    if (remaining <= 0) { last = now; fn(...args); }
    else { clearTimeout(timer); timer = setTimeout(() => { last = Date.now(); fn(...args); }, remaining); }
  };
}

function timeAgo(ts) {
  const d = ts && typeof ts.toDate === 'function' ? ts.toDate() : new Date();
  const s = Math.floor((Date.now() - d.getTime()) / 1000);
  if (s < 60)    return 'just now';
  if (s < 3600)  return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  return Math.floor(s / 86400) + 'd ago';
}

function showToast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('is-show');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('is-show'), 3200);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* =========================================================
   TAB BAR ROUTER  (Stage 1)
   ========================================================= */
const tabBar = document.getElementById('tab-bar');
const tabs   = Array.from(tabBar.querySelectorAll('.tab'));
const views  = Array.from(document.querySelectorAll('.view'));

function switchView(targetId) {
  views.forEach((view) => {
    const active = view.id === targetId;
    view.classList.toggle('is-active', active);
    view.hidden = !active;
    if (active) view.scrollTop = 0;
  });
  tabs.forEach((tab) => tab.classList.toggle('is-active', tab.dataset.target === targetId));
}

function tapFeedback() { if (navigator.vibrate) navigator.vibrate(8); }

tabBar.addEventListener('click', (e) => {
  const tab = e.target.closest('.tab');
  if (!tab || tab.classList.contains('is-active')) return;
  tapFeedback();
  switchView(tab.dataset.target);
});

switchView('view-home');

/* =========================================================
   SERVICE WORKER
   ========================================================= */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch((err) => console.warn('SW reg failed:', err));
  });
}