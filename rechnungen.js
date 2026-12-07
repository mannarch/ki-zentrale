// Rechnungen: Postfach lesen (nur lesend), PDFs an Theo geben, nach Freigabe in Fakturio anlegen.
'use strict';
const fs = require('fs');
const path = require('path');

const MAIL = (() => { try { return JSON.parse(process.env.MAILBOXES || '[]'); } catch { return []; } })();
const FK_URL = (process.env.FAKTURIO_URL || '').replace(/\/$/, '');
const FK_EMAIL = process.env.FAKTURIO_EMAIL || '';
const FK_PW = process.env.FAKTURIO_PASSWORD || '';
const INTERVAL = Number(process.env.MAIL_INTERVAL_MIN || 30) * 60000;
const HINT = /rechnung|invoice|faktura|beleg|receipt|quittung|gutschrift|zahlungsbest|abrechnung|bill\b/i;

let imap = null, parser = null;
try { imap = require('imapflow'); parser = require('mailparser'); } catch { /* lokal ohne Pakete: Funktion aus */ }

const enabled = () => !!(imap && MAIL.length);
const fakturioReady = () => !!(FK_URL && FK_EMAIL && FK_PW);

// ---------- Postfach ----------
async function checkMailboxes(ctx) {
  if (!enabled()) return;
  const { db, changed, WORK, onInvoice } = ctx;
  if (!db.mail) db.mail = { seen: [], last: null, error: null, found: 0 };
  const seen = new Set(db.mail.seen);
  const dir = path.join(WORK, 'theo', 'eingang');
  fs.mkdirSync(dir, { recursive: true });
  for (const box of MAIL) {
    const client = new imap.ImapFlow({ host: box.host, port: Number(box.port || 993), secure: box.secure !== false, auth: { user: box.user, pass: box.pass }, logger: false });
    try {
      await client.connect();
      const lock = await client.getMailboxLock(box.folder || 'INBOX', { readOnly: true });
      try {
        const since = new Date(Date.now() - (db.mail.last ? 3 : 14) * 86400000);
        const uids = await client.search({ since }, { uid: true });
        for (const uid of uids.slice(-200)) {
          const key = `${box.user}:${uid}`;
          if (seen.has(key)) continue;
          seen.add(key); db.mail.seen.push(key);
          const msg = await client.fetchOne(uid, { source: true }, { uid: true });
          if (!msg || !msg.source) continue;
          const m = await parser.simpleParser(msg.source);
          const files = (m.attachments || []).filter(a => /pdf|png|jpe?g/i.test(a.contentType || '') || /\.(pdf|png|jpe?g)$/i.test(a.filename || ''));
          if (!files.length) continue;
          const text = `${m.subject || ''} ${(m.text || '').slice(0, 2000)} ${files.map(f => f.filename).join(' ')}`;
          if (!HINT.test(text)) continue;
          const day = (m.date || new Date()).toISOString().slice(0, 10);
          const saved = files.slice(0, 3).map((f, i) => {
            const safe = String(f.filename || `anhang-${i}.pdf`).replace(/[^\w.-]+/g, '_').slice(-80);
            const name = `${day}-${uid}-${safe}`;
            fs.writeFileSync(path.join(dir, name), f.content);
            return 'eingang/' + name;
          });
          db.mail.found++;
          onInvoice({ from: (m.from && m.from.text) || '', subject: m.subject || '', date: day, files: saved, box: box.user });
        }
      } finally { lock.release(); }
      await client.logout();
      db.mail.error = null;
    } catch (e) {
      db.mail.error = `${box.user}: ${e.message}`;
      try { await client.close(); } catch { /* egal */ }
    }
  }
  db.mail.seen = db.mail.seen.slice(-3000);
  db.mail.last = Date.now();
  changed();
}

// ---------- Fakturio ----------
let fkCookie = '';
async function fk(method, route, body, isForm) {
  const go = () => fetch(`${FK_URL}/api.php?r=${route}`, {
    method, headers: { 'X-Requested-With': 'fetch', cookie: fkCookie, ...(body && !isForm ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? (isForm ? body : JSON.stringify(body)) : undefined
  });
  let r = await go();
  if (r.status === 401 && route !== 'login') { await fkLogin(); r = await go(); }
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error((j && j.error) || `Fakturio-Fehler ${r.status}`);
  return j;
}
async function fkLogin() {
  const r = await fetch(`${FK_URL}/api.php?r=login`, { method: 'POST', headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' }, body: JSON.stringify({ email: FK_EMAIL, password: FK_PW }) });
  if (!r.ok) throw new Error('Fakturio-Login fehlgeschlagen (' + r.status + ')');
  const c = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [r.headers.get('set-cookie') || ''];
  fkCookie = c.map(x => x.split(';')[0]).filter(Boolean).join('; ');
}
async function fkCategories() {
  if (!fakturioReady()) return [];
  if (!fkCookie) await fkLogin();
  const m = await fk('GET', 'meta');
  return (m && m.categories) || [];
}
async function createExpense(inv, WORK) {
  if (!fakturioReady()) throw new Error('Fakturio ist noch nicht eingerichtet');
  if (!fkCookie) await fkLogin();
  const people = await fk('GET', 'customers').catch(() => []);
  const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9äöüß]/g, '');
  const want = norm(inv.lieferant);
  const sup = want ? (people || []).find(p => { const n = norm(p.company || p.name); return n && (n.includes(want) || want.includes(n)); }) : null;
  const data = {
    exp_date: inv.datum, description: String(inv.beschreibung || inv.lieferant || 'Rechnung').slice(0, 200),
    supplier_id: sup ? sup.id : null, category: inv.kategorie || 'Sonstiges',
    amount_cents: Math.round(Number(inv.betrag_brutto) * 100), vat_rate: Number(inv.ust_satz || 0),
    note: [inv.marke ? 'Marke: ' + inv.marke : '', inv.rechnungsnummer ? 'Rechnungsnr. ' + inv.rechnungsnummer : '', sup ? '' : (inv.lieferant ? 'Lieferant: ' + inv.lieferant : ''), 'angelegt von der KI-Zentrale'].filter(Boolean).join(' · ')
  };
  if (!data.exp_date || !Number.isFinite(data.amount_cents) || data.amount_cents <= 0) throw new Error('Datum oder Betrag fehlt');
  const r = await fk('POST', 'expenses', data);
  if (inv.datei) {
    const f = path.join(WORK, 'theo', inv.datei);
    if (fs.existsSync(f)) {
      const fd = new FormData();
      const type = /\.pdf$/i.test(f) ? 'application/pdf' : /\.png$/i.test(f) ? 'image/png' : 'image/jpeg';
      fd.append('file', new Blob([fs.readFileSync(f)], { type }), path.basename(f));
      await fk('POST', `expenses/${r.id}/receipt`, fd, true);
    }
  }
  return { id: r.id, supplier: sup ? (sup.company || sup.name) : null };
}

function start(ctx) {
  if (!enabled()) return;
  setTimeout(() => checkMailboxes(ctx).catch(e => console.error('Postfach', e.message)), 20000);
  setInterval(() => checkMailboxes(ctx).catch(e => console.error('Postfach', e.message)), INTERVAL);
}

module.exports = { start, enabled, fakturioReady, fkCategories, createExpense, checkMailboxes, boxes: () => MAIL.map(b => b.user) };
