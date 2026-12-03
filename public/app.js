'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const KEY = 'barz_key', ACC = 'barz_acc';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const keyQ = () => encodeURIComponent(localStorage.getItem(KEY) || '');
const photoUrl = (acc, id) => `/api/photo/${acc}/${id}?k=${keyQ()}`;
const mediaUrl = (id) => `/api/media/${id}?k=${keyQ()}`;
const fixUrl = (u) => { u = (u || '').trim(); return u && !/^(https?:|tg:|mailto:)/i.test(u) ? 'https://' + u : u; };
const fmtDate = (t) => new Date(t).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });

function toast(msg, type = 'ok') {
  const box = $('#toast'); if (!box) return;
  const d = document.createElement('div'); d.className = type; d.textContent = msg; box.appendChild(d);
  setTimeout(() => d.remove(), 4200);
}
async function api(path, opts = {}) {
  const headers = { 'x-key': localStorage.getItem(KEY) || '' };
  let body = opts.body;
  if (body && !(body instanceof FormData)) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(body); }
  const r = await fetch('/api' + path, { method: opts.method || 'GET', headers, body });
  if (r.status === 401) {
    const k = prompt('Masukkan Kunci Akses BARZ:');
    if (k) { localStorage.setItem(KEY, k); return api(path, opts); }
    throw new Error('Kunci akses diperlukan');
  }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Terjadi kesalahan');
  return d;
}
const avatar = (acc, id, name) => `<span class="av">${esc((name || '?').trim().charAt(0).toUpperCase())}<img loading="lazy" src="${photoUrl(acc, id)}" alt="" onerror="this.remove()"></span>`;

document.addEventListener('DOMContentLoaded', () => {
  const p = document.body.dataset.page;
  if (p === 'login') initLogin();
  if (p === 'dashboard') initDash();
});

/* =================== LOGIN =================== */
async function initLogin() {
  let pid = null, qrTimer = null;
  const steps = ['stPhone', 'stCode', 'stPass', 'stQr'];
  const show = (id) => steps.forEach((x) => $('#' + x).classList.toggle('hide', x !== id));
  const done = (acc) => { localStorage.setItem(ACC, acc.id); location.href = '/dashboard.html'; };
  const stopQr = () => { clearInterval(qrTimer); qrTimer = null; };
  const busy = (btn, on) => { btn.disabled = on; };

  let list = [];
  try {
    const r = await api('/accounts'); list = r.accounts;
    if (!r.configured) { const w = $('#warn'); w.classList.remove('hide'); w.textContent = 'API_ID / API_HASH belum diisi di server (.env / Variables Railway).'; }
  } catch (e) { toast(e.message, 'err'); }
  const add = new URLSearchParams(location.search).has('add');
  if (list.length && !add) {
    $('#saved').classList.remove('hide'); $('#loginBox').classList.add('hide');
    $('#savedList').innerHTML = list.map((a) => `<div class="accrow">${avatar(a.id, a.id, a.name)}<div class="grow" style="flex:1"><b>${esc(a.name)}</b><div class="small mut">${esc(a.phone || a.username || a.id)}</div></div><button class="btn-p sm" data-use="${a.id}">Masuk</button></div>`).join('');
    $('#savedList').addEventListener('click', (e) => { const b = e.target.closest('[data-use]'); if (b) done({ id: b.dataset.use }); });
    $('#btnAdd').onclick = () => { $('#saved').classList.add('hide'); $('#loginBox').classList.remove('hide'); };
  }

  $('#tabPhone').onclick = () => { stopQr(); $('#tabPhone').classList.add('on'); $('#tabQr').classList.remove('on'); show(pid ? 'stCode' : 'stPhone'); };
  $('#tabQr').onclick = async () => {
    $('#tabQr').classList.add('on'); $('#tabPhone').classList.remove('on'); show('stQr'); stopQr();
    try {
      const r = await api('/qr/start', { method: 'POST' });
      pid = r.pid; if (r.qr) $('#qrImg').src = r.qr;
      qrTimer = setInterval(async () => {
        try {
          const s = await api('/qr/status?pid=' + pid);
          if (s.qr) $('#qrImg').src = s.qr;
          if (s.status === 'ok') { stopQr(); done(s.account); }
          if (s.status === '2fa') { stopQr(); show('stPass'); }
        } catch (e) { stopQr(); toast(e.message, 'err'); }
      }, 2000);
    } catch (e) { toast(e.message, 'err'); }
  };
  $('#btnSend').onclick = async () => {
    const phone = $('#phone').value.trim();
    if (!phone) return toast('Isi nomor HP dulu', 'err');
    busy($('#btnSend'), true);
    try { const r = await api('/auth/send-code', { method: 'POST', body: { phone } }); pid = r.pid; show('stCode'); $('#code').focus(); }
    catch (e) { toast(e.message, 'err'); }
    busy($('#btnSend'), false);
  };
  $('#btnBack1').onclick = () => { pid = null; show('stPhone'); };
  $('#btnVerify').onclick = async () => {
    busy($('#btnVerify'), true);
    try {
      const r = await api('/auth/verify', { method: 'POST', body: { pid, code: $('#code').value } });
      if (r.need2fa) { show('stPass'); $('#pass').focus(); } else done(r.account);
    } catch (e) { toast(e.message, 'err'); }
    busy($('#btnVerify'), false);
  };
  $('#btnPass').onclick = async () => {
    busy($('#btnPass'), true);
    try { const r = await api('/auth/password', { method: 'POST', body: { pid, password: $('#pass').value } }); done(r.account); }
    catch (e) { toast(e.message, 'err'); }
    busy($('#btnPass'), false);
  };
  $('#phone').addEventListener('keydown', (e) => e.key === 'Enter' && $('#btnSend').click());
  $('#code').addEventListener('keydown', (e) => e.key === 'Enter' && $('#btnVerify').click());
  $('#pass').addEventListener('keydown', (e) => e.key === 'Enter' && $('#btnPass').click());
}

/* =================== DASHBOARD =================== */
const S = { acc: null, accounts: [], dialogs: [], sel: new Set(), filter: 'all', media: [], buttons: [[]], mode: 'direct', source: null, editTpl: null, job: null, sch: 'now', range: null };
const EMOJI = '😀 😁 😂 🤣 😊 😍 😘 😎 🤩 🥳 😉 🙏 👍 👏 🙌 💪 🔥 ✨ ⭐ 🌟 💯 ✅ ❌ ⚡ 💥 🎉 🎁 🛒 💰 💸 💳 📈 🚀 📢 📣 📞 ☎️ 💬 📲 📱 🔔 ⏰ 📅 🔗 👉 👈 👇 👆 ➡️ ⬇️ ✔️ ❤️ 💙 💜 🖤 🤝 🏆 🥇 🆓 🆕 🔝 🛍️ 📦 🚚 💎 👑 🎯 ⚠️ ❗ ❓ 💡 📌 📍 🔥 🤑 😱 🥰 😇 🤗 🙈 👀 💌 🎵'.split(' ');

async function initDash() {
  try { S.accounts = (await api('/accounts')).accounts; } catch (e) { toast(e.message, 'err'); }
  if (!S.accounts.length) return (location.href = '/index.html');
  S.acc = localStorage.getItem(ACC);
  if (!S.accounts.find((a) => a.id === S.acc)) S.acc = S.accounts[0].id;
  localStorage.setItem(ACC, S.acc);
  renderAccSel(); initTabs(); initEditor(); initMedia(); initButtons(); initSettings(); initTargets(); initMode(); initSend();
  renderMedia(); renderButtons(); renderPreview(); loadDialogs();
}

function renderAccSel() {
  const s = $('#accSel');
  s.innerHTML = S.accounts.map((a) => `<option value="${a.id}" ${a.id === S.acc ? 'selected' : ''}>${esc(a.name)} ${esc(a.phone)}</option>`).join('');
  s.onchange = () => { S.acc = s.value; localStorage.setItem(ACC, S.acc); S.source = null; loadDialogs(); renderPreview(); };
}
function switchTab(t) {
  $$('.nav button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
  $$('.tab').forEach((x) => x.classList.toggle('active', x.id === 'tab-' + t));
  if (t === 'history') loadHistory(); if (t === 'tpl') loadTemplates(); if (t === 'sched') loadSchedules(); if (t === 'acc') renderAccounts();
}
function initTabs() { $$('.nav button').forEach((b) => (b.onclick = () => switchTab(b.dataset.tab))); }

/* ---------- target ---------- */
function initTargets() {
  $('#tSearch').oninput = renderTargets;
  $('#tReload').onclick = () => loadDialogs(true);
  $('#tFilter').onclick = (e) => {
    const b = e.target.closest('[data-f]'); if (!b) return;
    S.filter = b.dataset.f; $$('#tFilter button').forEach((x) => x.classList.toggle('on', x === b)); renderTargets();
  };
  $$('[data-sel]').forEach((b) => (b.onclick = () => {
    const k = b.dataset.sel;
    if (k === 'none') S.sel.clear();
    else S.dialogs.filter((d) => (k === 'all' ? d.type !== 'user' : d.type === k)).forEach((d) => S.sel.add(d.id));
    renderTargets();
  }));
  $('#tList').addEventListener('change', (e) => {
    const id = e.target.dataset.id; if (!id) return;
    e.target.checked ? S.sel.add(id) : S.sel.delete(id);
    $('#tCount').textContent = S.sel.size;
  });
}
async function loadDialogs(force) {
  $('#tList').innerHTML = '<div class="empty">Memuat daftar chat...</div>';
  try { S.dialogs = (await api(`/dialogs?acc=${S.acc}${force ? '&refresh=1' : ''}`)).dialogs; }
  catch (e) { toast(e.message, 'err'); S.dialogs = []; }
  S.sel.clear(); renderTargets(); fillSource();
}
function renderTargets() {
  const q = $('#tSearch').value.toLowerCase();
  const list = S.dialogs.filter((d) => (S.filter === 'all' || d.type === S.filter) && d.name.toLowerCase().includes(q));
  const tl = { group: 'Grup', channel: 'Channel', user: 'Pribadi' };
  $('#tList').innerHTML = list.map((d) => `<label class="trow"><input type="checkbox" data-id="${d.id}" ${S.sel.has(d.id) ? 'checked' : ''}>${avatar(S.acc, d.id, d.name)}<span class="tn"><b>${esc(d.name)}</b><span class="small mut">${d.members ? d.members.toLocaleString('id-ID') + ' member' : '—'}</span></span><span class="badge">${tl[d.type]}</span></label>`).join('') || '<div class="empty">Tidak ada chat ditemukan.</div>';
  $('#tCount').textContent = S.sel.size;
}

/* ---------- mode & sumber ---------- */
function initMode() {
  $$('input[name=mode]').forEach((r) => (r.onchange = () => {
    S.mode = r.value;
    $('#srcBox').classList.toggle('hide', S.mode === 'direct');
    $('#composeWrap').classList.toggle('dim', S.mode !== 'direct');
    renderPreview();
  }));
  $('#btnLoadMsgs').onclick = async () => {
    const chat = $('#srcChat').value; if (!chat) return;
    $('#msgList').innerHTML = '<div class="empty">Memuat...</div>';
    try { renderMsgs((await api(`/messages?acc=${S.acc}&chat=${encodeURIComponent(chat)}`)).messages, chat); }
    catch (e) { $('#msgList').innerHTML = ''; toast(e.message, 'err'); }
  };
  $('#btnParse').onclick = () => {
    const m = $('#srcLink').value.trim().match(/t\.me\/(c\/)?([^/\s?]+)\/(\d+)/i);
    if (!m) return toast('Link pesan tidak valid. Contoh: https://t.me/channel/123', 'err');
    const chat = m[1] ? '-100' + m[2] : m[2];
    setSource({ chat, msgId: m[3], chatName: m[1] ? 'channel' : '@' + m[2], text: '' });
  };
}
function fillSource() {
  $('#srcChat').innerHTML = S.dialogs.filter((d) => d.type !== 'user').map((d) => `<option value="${d.id}">${esc(d.name)}</option>`).join('');
}
function renderMsgs(ms, chat) {
  const name = (S.dialogs.find((d) => d.id === chat) || {}).name || chat;
  $('#msgList').innerHTML = ms.map((m) => `<label class="trow"><input type="radio" name="srcMsg" value="${m.id}"><span class="tn"><b>${esc(m.text || (m.media ? '[Media]' : '[Pesan kosong]'))}</b><span class="small mut">#${m.id} • ${fmtDate(m.date)}</span></span></label>`).join('') || '<div class="empty">Tidak ada pesan.</div>';
  $$('input[name=srcMsg]', $('#msgList')).forEach((r) => (r.onchange = () => {
    const m = ms.find((x) => String(x.id) === r.value);
    setSource({ chat, msgId: m.id, chatName: name, text: m.text || (m.media ? '[Media]' : '') });
  }));
}
function setSource(s) {
  S.source = s;
  $('#srcInfo').textContent = `Sumber: ${s.chatName} • pesan #${s.msgId}`;
  renderPreview();
}

/* ---------- editor ---------- */
function initEditor() {
  const ed = $('#editor');
  document.execCommand('defaultParagraphSeparator', false, 'div');
  $('#emojiBox').innerHTML = EMOJI.map((e) => `<span>${e}</span>`).join('');
  $('#emojiBox').addEventListener('mousedown', (e) => {
    e.preventDefault(); const s = e.target.closest('span'); if (!s) return;
    ed.focus(); document.execCommand('insertText', false, s.textContent);
  });
  $$('[data-cmd]').forEach((b) => b.addEventListener('mousedown', (e) => { e.preventDefault(); cmd(b.dataset.cmd); }));
  ed.addEventListener('input', renderPreview);
  ed.addEventListener('paste', (e) => { e.preventDefault(); document.execCommand('insertText', false, (e.clipboardData || window.clipboardData).getData('text/plain')); });
  document.addEventListener('mousedown', (e) => { if (!e.target.closest('#tools')) $('#emojiBox').classList.add('hide'); });
  $('#lkCancel').onclick = () => $('#linkModal').classList.add('hide');
  $('#lkPreset').onclick = () => { $('#lkText').value = 'ORDER DISINI'; $('#lkUrl').value = 'https://smm.barz.web.id'; };
  $('#lkOk').onclick = () => {
    const url = fixUrl($('#lkUrl').value), text = $('#lkText').value.trim();
    if (!url || !text) return toast('Teks dan link wajib diisi', 'err');
    $('#linkModal').classList.add('hide');
    ed.focus();
    if (S.range) { const sel = getSelection(); sel.removeAllRanges(); sel.addRange(S.range); }
    document.execCommand('insertHTML', false, `<a href="${esc(url)}">${esc(text)}</a>`);
    renderPreview();
  };
}
function selText() {
  const sel = getSelection();
  if (!sel.rangeCount || !$('#editor').contains(sel.anchorNode)) return '';
  return sel.toString();
}
function wrapSel(fn) {
  const t = selText();
  if (!t) return toast('Blok dulu teks yang mau diformat', 'err');
  document.execCommand('insertHTML', false, fn(esc(t).replace(/\n/g, '<br>')));
  renderPreview();
}
function cmd(c) {
  const ed = $('#editor');
  if (c !== 'emoji') $('#emojiBox').classList.add('hide');
  if (['bold', 'italic', 'underline'].includes(c)) { ed.focus(); document.execCommand(c); }
  else if (c === 'strike') { ed.focus(); document.execCommand('strikeThrough'); }
  else if (c === 'code') wrapSel((t) => `<code>${t}</code>`);
  else if (c === 'spoiler') wrapSel((t) => `<span class="spoiler">${t}</span>`);
  else if (c === 'quote') wrapSel((t) => `<blockquote>${t}</blockquote>`);
  else if (c === 'heading') wrapSel((t) => `<b class="hd">${t}</b>`);
  else if (c === 'hash') { ed.focus(); document.execCommand('insertText', false, '#'); }
  else if (c === 'mention') { ed.focus(); document.execCommand('insertText', false, '@'); }
  else if (c === 'emoji') $('#emojiBox').classList.toggle('hide');
  else if (c === 'link') {
    const sel = getSelection();
    S.range = sel.rangeCount && ed.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
    $('#lkText').value = selText(); $('#lkUrl').value = '';
    $('#linkModal').classList.remove('hide'); $('#lkText').value ? $('#lkUrl').focus() : $('#lkText').focus();
  }
  renderPreview();
}
// Ubah isi editor menjadi {text, entities} (offset UTF-16, sama seperti Telegram)
function toEntities(root) {
  let out = ''; const ents = [];
  const blocks = new Set(['DIV', 'P', 'BLOCKQUOTE', 'H1', 'H2', 'H3', 'LI', 'PRE']);
  const nl = () => { if (out && !out.endsWith('\n')) out += '\n'; };
  (function walk(n) {
    if (n.nodeType === 3) { out += n.nodeValue.replace(/\u00a0/g, ' ').replace(/\u200b/g, ''); return; }
    if (n.nodeType !== 1) return;
    const t = n.tagName;
    if (t === 'BR') { out += '\n'; return; }
    const blk = blocks.has(t); if (blk) nl();
    const start = out.length;
    n.childNodes.forEach(walk);
    const len = out.length - start;
    let type = null, url;
    if (t === 'B' || t === 'STRONG' || /^H\d$/.test(t)) type = 'bold';
    else if (t === 'I' || t === 'EM') type = 'italic';
    else if (t === 'U') type = 'underline';
    else if (t === 'S' || t === 'STRIKE' || t === 'DEL') type = 'strike';
    else if (t === 'CODE') type = 'code';
    else if (t === 'PRE') type = 'pre';
    else if (t === 'BLOCKQUOTE') type = 'quote';
    else if (t === 'A') { type = 'link'; url = fixUrl(n.getAttribute('href')); }
    else if (t === 'SPAN' && n.classList.contains('spoiler')) type = 'spoiler';
    if (type && len > 0) ents.push({ type, offset: start, length: len, ...(url ? { url } : {}) });
    if (blk) nl();
  })(root);
  const text = out.replace(/\s+$/, '');
  const fin = ents.map((e) => ({ ...e, length: Math.min(e.length, text.length - e.offset) })).filter((e) => e.length > 0).sort((a, b) => a.offset - b.offset);
  return { text, entities: fin };
}

/* ---------- media ---------- */
function initMedia() {
  const drop = $('#drop'), inp = $('#fileIn');
  drop.onclick = () => inp.click();
  inp.onchange = () => { upload([...inp.files]); inp.value = ''; };
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => upload([...e.dataTransfer.files]));
}
async function upload(files) {
  files = files.filter((f) => /^(image|video)\//.test(f.type) || /\.gif$/i.test(f.name));
  if (!files.length) return toast('Hanya gambar / video / GIF', 'err');
  for (const f of files) {
    if (S.media.length >= 10) { toast('Maksimal 10 media', 'err'); break; }
    toast('Mengunggah ' + f.name + '...');
    const fd = new FormData(); fd.append('files', f);
    try { S.media.push(...(await api('/upload', { method: 'POST', body: fd })).files); renderMedia(); renderPreview(); }
    catch (e) { toast(e.message, 'err'); }
  }
}
function renderMedia() {
  $('#thumbs').innerHTML = S.media.map((m, i) => `<div class="thumb">${/^video/.test(m.mime) ? `<video src="${mediaUrl(m.id)}" muted></video>` : `<img src="${mediaUrl(m.id)}" alt="">`}<button data-rm="${i}" aria-label="Hapus">×</button></div>`).join('');
  $$('[data-rm]', $('#thumbs')).forEach((b) => (b.onclick = () => { S.media.splice(+b.dataset.rm, 1); renderMedia(); renderPreview(); }));
}

/* ---------- tombol ---------- */
function initButtons() {
  $('#btnAddBtn').onclick = () => {
    let last = S.buttons[S.buttons.length - 1];
    if (!last || last.length >= 3) { last = []; S.buttons.push(last); }
    last.push({ text: '', url: '' }); renderButtons();
  };
  $('#btnAddRow').onclick = () => { S.buttons.push([{ text: '', url: '' }]); renderButtons(); };
  $('#btnPreset').onclick = () => { S.buttons = [[{ text: '🛒 ORDER', url: 'https://smm.barz.web.id' }, { text: '📞 CS', url: 'https://t.me/username' }]]; renderButtons(); renderPreview(); };
  $('#btnRows').addEventListener('input', (e) => {
    const t = e.target; if (t.dataset.r === undefined) return;
    S.buttons[+t.dataset.r][+t.dataset.b][t.dataset.f] = t.value; renderPreview();
  });
  $('#btnRows').addEventListener('click', (e) => {
    const b = e.target.closest('[data-del]'); if (!b) return;
    const [r, i] = b.dataset.del.split(',').map(Number);
    S.buttons[r].splice(i, 1); S.buttons = S.buttons.filter((x) => x.length); renderButtons(); renderPreview();
  });
}
function renderButtons() {
  $('#btnRows').innerHTML = S.buttons.map((row, r) => `<div class="brow">${row.map((b, i) => `<div class="bi"><input data-r="${r}" data-b="${i}" data-f="text" placeholder="Teks tombol" value="${esc(b.text)}"><input data-r="${r}" data-b="${i}" data-f="url" placeholder="Link tujuan" value="${esc(b.url)}"><button class="sm btn-d" data-del="${r},${i}">Hapus</button></div>`).join('')}</div>`).join('');
}
const getButtons = () => S.buttons.map((r) => r.filter((b) => b.text.trim() && b.url.trim()).map((b) => ({ text: b.text.trim(), url: fixUrl(b.url) }))).filter((r) => r.length);

/* ---------- preview ---------- */
function renderPreview() {
  const bub = $('#pvBubble'); let html = '';
  const time = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  if (S.mode !== 'direct') {
    const s = S.source;
    if (S.mode === 'forward' && s) html += `<div class="fwd">Diteruskan dari <b>${esc(s.chatName)}</b></div>`;
    html += s ? `<div>${esc(s.text || '(pesan sumber)')}</div>` : '<div class="mut">Pilih pesan sumber...</div>';
    $('#pvBtns').innerHTML = '';
  } else {
    if (S.media.length) html += `<div class="pm">${S.media.slice(0, 4).map((m) => /^video/.test(m.mime) ? `<video src="${mediaUrl(m.id)}" muted></video>` : `<img src="${mediaUrl(m.id)}" alt="">`).join('')}</div>`;
    const ed = $('#editor'), { text } = toEntities(ed);
    if (text) html += ed.innerHTML.replace(/(^|[\s>])([#@][\w\u00C0-\u024F]+)/g, '$1<span class="tgl">$2</span>');
    else if (!S.media.length) html += '<span class="mut">Preview pesan muncul di sini</span>';
    $('#charCount').textContent = text.length + ' karakter' + (S.media.length && text.length > 1024 ? ' • caption >1024, teks dikirim terpisah' : '');
    $('#pvBtns').innerHTML = getButtons().map((r) => `<div>${r.map((b) => `<span>${esc(b.text)}</span>`).join('')}</div>`).join('');
  }
  bub.innerHTML = html + `<div class="ft">${time}<i>✓✓</i></div>`;
}

/* ---------- setting & kirim ---------- */
function initSettings() {
  $$('[data-sch]').forEach((b) => (b.onclick = () => {
    S.sch = b.dataset.sch; $$('[data-sch]').forEach((x) => x.classList.toggle('on', x === b));
    $('#setAt').classList.toggle('hide', S.sch !== 'at'); $('#setRep').classList.toggle('hide', S.sch !== 'repeat');
  }));
}
function buildPayload() {
  const { text, entities } = toEntities($('#editor'));
  const sch = { type: S.sch };
  if (S.sch === 'at') sch.at = $('#setAt').value ? new Date($('#setAt').value).toISOString() : '';
  if (S.sch === 'repeat') sch.hours = $('#setHours').value;
  return {
    account: S.acc, mode: S.mode, targets: [...S.sel],
    names: Object.fromEntries(S.dialogs.filter((d) => S.sel.has(d.id)).map((d) => [d.id, d.name])),
    text, entities, media: S.media.map(({ id, name, mime }) => ({ id, name, mime })), buttons: getButtons(), source: S.source,
    delay: $('#setDelay').value, randomDelay: $('#setRandom').checked, delayMin: $('#setMin').value, delayMax: $('#setMax').value,
    pin: $('#setPin').checked, deleteOld: $('#setDel').checked, silent: $('#setSilent').checked, linkPreview: $('#setLP').checked, schedule: sch,
  };
}
function initSend() {
  $('#btnGo').onclick = async () => {
    const p = buildPayload();
    if (!p.targets.length) return toast('Pilih minimal 1 target dulu', 'err');
    if (p.mode === 'direct' && !p.text && !p.media.length) return toast('Isi teks atau tambahkan media', 'err');
    if (p.mode !== 'direct' && !p.source) return toast('Pilih pesan sumber dulu', 'err');
    if (p.schedule.type === 'at' && !p.schedule.at) return toast('Pilih tanggal & jam jadwal', 'err');
    const aksi = { now: 'Kirim sekarang', at: 'Jadwalkan', repeat: 'Kirim berulang' }[p.schedule.type];
    if (!confirm(`${aksi} ke ${p.targets.length} target?`)) return;
    $('#btnGo').disabled = true;
    try {
      const r = await api('/send', { method: 'POST', body: p });
      if (r.scheduled) { toast('Promosi dijadwalkan. Lihat di tab Jadwal.'); switchTab('sched'); }
      else { if (r.repeating) toast('Kirim berulang aktif. Atur di tab Jadwal.'); pollJob(r.jobId); }
    } catch (e) { toast(e.message, 'err'); }
    $('#btnGo').disabled = false;
  };
  $('#btnCancel').onclick = async () => { if (S.job) { await api(`/jobs/${S.job}/cancel`, { method: 'POST' }).catch(() => {}); toast('Menghentikan pengiriman...'); } };
  $('#btnSaveTpl').onclick = saveTemplate;
}
async function pollJob(id) {
  S.job = id; $('#prog').classList.remove('hide'); $('#btnCancel').classList.remove('hide');
  while (true) {
    let j;
    try { j = await api('/jobs/' + id); } catch (e) { toast(e.message, 'err'); break; }
    renderJob(j);
    if (j.status !== 'berjalan') { toast(`Selesai: ${j.ok} sukses, ${j.fail} gagal`, j.fail ? 'err' : 'ok'); break; }
    await sleep(1200);
  }
  $('#btnCancel').classList.add('hide'); S.job = null;
}
function renderJob(j) {
  $('#barFill').style.width = (j.total ? (j.done / j.total) * 100 : 0) + '%';
  $('#progTxt').innerHTML = `${j.status === 'berjalan' ? 'Mengirim' : 'Status: ' + esc(j.status)} <b>${j.done}/${j.total}</b> • <span class="ok">Sukses ${j.ok}</span> • <span class="er">Gagal ${j.fail}</span>`;
  $('#logs').innerHTML = j.logs.slice().reverse().map((l) => `<div class="log"><span class="${l.ok ? 'ok' : 'er'}">${l.ok ? '✔' : '✖'}</span><b>${esc(l.name)}</b><span class="mut">${esc(l.msg)}</span></div>`).join('');
}

/* ---------- template ---------- */
async function saveTemplate() {
  const data = { html: $('#editor').innerHTML, media: S.media, buttons: S.buttons };
  if (!toEntities($('#editor')).text && !S.media.length) return toast('Isi dulu teks atau media', 'err');
  try {
    if (S.editTpl) {
      await api('/templates/' + S.editTpl, { method: 'PUT', body: { data } });
      toast('Template diperbarui'); S.editTpl = null; $('#btnSaveTpl').textContent = '💾 Simpan sebagai Template';
    } else {
      const name = prompt('Nama template (contoh: PROMO SMM BARZ):'); if (!name || !name.trim()) return;
      await api('/templates', { method: 'POST', body: { name, data } }); toast('Template tersimpan');
    }
  } catch (e) { toast(e.message, 'err'); }
}
async function loadTemplates() {
  const box = $('#tplList'); box.innerHTML = '<div class="empty">Memuat...</div>';
  try {
    const list = (await api('/templates')).templates;
    box.innerHTML = list.map((t) => { const tmp = document.createElement('div'); tmp.innerHTML = t.data.html || ''; return `<div class="item"><div class="t">${esc(t.name)}</div><div class="small mut" style="margin:4px 0 10px">${esc((tmp.textContent || '').slice(0, 140))}${(t.data.media || []).length ? ' • ' + t.data.media.length + ' media' : ''}</div><div class="row"><button class="btn-p sm" data-use="${t.id}">Pakai</button><button class="sm" data-edit="${t.id}">Edit</button><button class="sm btn-d" data-del="${t.id}">Hapus</button></div></div>`; }).join('') || '<div class="empty">Belum ada template. Buat promosi di tab Kirim lalu klik "Simpan sebagai Template".</div>';
    box.onclick = async (e) => {
      const b = e.target.closest('button'); if (!b) return;
      const id = b.dataset.use || b.dataset.edit || b.dataset.del; const t = list.find((x) => x.id === id);
      if (b.dataset.del) { if (!confirm('Hapus template ini?')) return; await api('/templates/' + id, { method: 'DELETE' }); return loadTemplates(); }
      $('#editor').innerHTML = t.data.html || ''; S.media = t.data.media || []; S.buttons = (t.data.buttons && t.data.buttons.length) ? t.data.buttons : [[]];
      S.editTpl = b.dataset.edit ? id : null;
      $('#btnSaveTpl').textContent = S.editTpl ? '💾 Perbarui Template "' + t.name + '"' : '💾 Simpan sebagai Template';
      $$('input[name=mode]')[0].click();
      renderMedia(); renderButtons(); renderPreview(); switchTab('send');
      toast(S.editTpl ? 'Mode edit template. Ubah lalu klik Perbarui.' : 'Template dimuat');
    };
  } catch (e) { box.innerHTML = ''; toast(e.message, 'err'); }
}

/* ---------- riwayat, jadwal, akun ---------- */
async function loadHistory() {
  const box = $('#histList'); box.innerHTML = '<div class="empty">Memuat...</div>';
  try {
    const list = (await api('/history')).history;
    box.innerHTML = list.map((h) => `<div class="item"><div class="t">${esc(h.title)}</div><div class="small mut">${fmtDate(h.at)} • ${h.targets} target • <span class="ok">${h.ok} sukses</span> • <span class="er">${h.fail} gagal</span> • ${esc(h.status)}</div><div class="row" style="margin-top:10px"><button class="btn-p sm" data-re="${h.id}">Kirim Ulang</button><button class="sm" data-lg="${h.id}">Detail Log</button><button class="sm btn-d" data-dl="${h.id}">Hapus</button></div><div class="logs hide" id="lg-${h.id}"></div></div>`).join('') || '<div class="empty">Belum ada riwayat pengiriman.</div>';
    box.onclick = async (e) => {
      const b = e.target.closest('button'); if (!b) return;
      try {
        if (b.dataset.re) { if (!confirm('Kirim ulang promosi ini?')) return; const r = await api(`/history/${b.dataset.re}/resend`, { method: 'POST' }); switchTab('send'); pollJob(r.jobId); }
        if (b.dataset.dl) { await api('/history/' + b.dataset.dl, { method: 'DELETE' }); loadHistory(); }
        if (b.dataset.lg) {
          const el = $('#lg-' + b.dataset.lg);
          if (!el.classList.toggle('hide') === false) return;
          const lg = (await api('/history')).history.find((x) => x.id === b.dataset.lg).logs || [];
          el.innerHTML = lg.map((l) => `<div class="log"><span class="${l.ok ? 'ok' : 'er'}">${l.ok ? '✔' : '✖'}</span><b>${esc(l.name)}</b><span class="mut">${esc(l.msg)}</span></div>`).join('') || '<div class="empty">Belum ada log.</div>';
        }
      } catch (err) { toast(err.message, 'err'); }
    };
  } catch (e) { box.innerHTML = ''; toast(e.message, 'err'); }
}
async function loadSchedules() {
  const box = $('#schedList'); box.innerHTML = '<div class="empty">Memuat...</div>';
  try {
    const list = (await api('/schedules')).schedules;
    box.innerHTML = list.map((s) => `<div class="item"><div class="t">${esc(s.snippet)}</div><div class="small mut">Berikutnya: ${fmtDate(s.nextRun)} • ${s.targets} target • ${s.repeatHours ? 'berulang tiap ' + s.repeatHours + ' jam' : 'sekali kirim'}</div><div class="row" style="margin-top:10px"><button class="sm btn-d" data-x="${s.id}">Batalkan</button></div></div>`).join('') || '<div class="empty">Tidak ada jadwal aktif.</div>';
    box.onclick = async (e) => { const b = e.target.closest('[data-x]'); if (!b) return; await api('/schedules/' + b.dataset.x, { method: 'DELETE' }); loadSchedules(); };
  } catch (e) { box.innerHTML = ''; toast(e.message, 'err'); }
}
function renderAccounts() {
  const box = $('#accList');
  box.innerHTML = S.accounts.map((a) => `<div class="item"><div class="row">${avatar(a.id, a.id, a.name)}<div style="flex:1"><div class="t">${esc(a.name)} ${a.id === S.acc ? '<span class="badge">Aktif</span>' : ''}</div><div class="small mut">${esc(a.phone)} ${a.username ? '• @' + esc(a.username) : ''}</div></div></div><div class="row" style="margin-top:10px">${a.id !== S.acc ? `<button class="btn-p sm" data-use="${a.id}">Pakai Akun Ini</button>` : ''}<button class="sm btn-d" data-out="${a.id}">Logout</button></div></div>`).join('');
  box.onclick = async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.use) { S.acc = b.dataset.use; localStorage.setItem(ACC, S.acc); renderAccSel(); loadDialogs(); renderAccounts(); toast('Akun diganti'); }
    if (b.dataset.out) {
      if (!confirm('Logout akun ini? Session di server akan dihapus.')) return;
      try { await api('/accounts/' + b.dataset.out, { method: 'DELETE' }); } catch (err) { return toast(err.message, 'err'); }
      S.accounts = S.accounts.filter((a) => a.id !== b.dataset.out);
      if (!S.accounts.length) return (location.href = '/index.html');
      if (S.acc === b.dataset.out) { S.acc = S.accounts[0].id; localStorage.setItem(ACC, S.acc); loadDialogs(); }
      renderAccSel(); renderAccounts();
    }
  };
}
