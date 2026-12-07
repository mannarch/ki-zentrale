// KI-Zentrale: kleiner Server ohne Abhängigkeiten (Node 18+).
// Startet Claude Code (claude -p) mit der SKILL.md des jeweiligen KI-Mitarbeiters.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const crypto = require('crypto');
const rech = require('./rechnungen');
const mailer = require('./mailer');

const ROOT = __dirname;
const PORT = Number(process.env.PORT || 4321);
const HOSTS = (process.env.HOST || '127.0.0.1').split(',').map(s => s.trim()).filter(Boolean);
const TOKEN = process.env.ZENTRALE_TOKEN || '';
const CLAUDE = process.env.CLAUDE_BIN || 'claude';
const MODEL = process.env.CLAUDE_MODEL || '';
const TOOLS = process.env.CLAUDE_TOOLS || 'Read,Write,Edit,Glob,Grep,WebSearch,WebFetch';
const IS_WIN = process.platform === 'win32';
const EXTRA_DIRS = (process.env.EXTRA_DIRS || '').split(path.delimiter).map(s => s.trim()).filter(Boolean);

const CONFIG_FILE = path.join(ROOT, 'team.json');
const DB_FILE = path.join(ROOT, 'data', 'db.json');
const SKILLS = path.join(ROOT, 'skills');
const WISSEN = path.join(ROOT, 'wissen');
const WORK = path.join(ROOT, 'arbeit');

const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
let config = readJSON(CONFIG_FILE, { brands: [], teams: [], staff: [] });
const brandIntro = () => {
  const bs = config.brands || [];
  if (!bs.length) return 'Details zur Firma in Firmen.md im Firmenwissen.';
  return `Du arbeitest für ${bs.length === 1 ? 'diese Marke' : bs.length + ' Marken desselben Chefs'}: ${bs.map(b => `${b.name}${b.desc ? ' (' + b.desc + ')' : ''}`).join(' und ')}. Details in Firmen.md im Firmenwissen.`;
};
const brandName = b => ((config.brands || []).find(x => x.id === b) || {}).name || '';
let db = readJSON(DB_FILE, null) || { nextId: 1, cards: [], questions: [], done: [], goals: [], briefing: null, runs: [] };
if (!db.schedules) db.schedules = [
  { id: 's1', on: true, time: '06:30', days: [1, 2, 3, 4, 5], last: localDate(), who: 'finn', brand: 'musterbuch', task: 'Morgen-Recherche: Finde 5 neue Friseur-, Kosmetik- oder Nagelstudios in der Region, die Termine nur per Telefon, WhatsApp oder Mail vergeben. Nicht doppelt zu den bestehenden Lead-Listen.' },
  { id: 's2', on: true, time: '06:45', days: [1, 2, 3, 4, 5], last: localDate(), who: 'finn', brand: 'musterweb', task: 'Morgen-Recherche: Finde 5 neue kleine Betriebe in der Region (Gastro, Handwerk, Direktvermarkter) mit fehlender, veralteter oder langsamer Website. Nicht doppelt zu den bestehenden Lead-Listen.' },
  { id: 's4', on: true, time: '07:45', days: [1, 2, 3, 4, 5], last: localDate(), who: 'clara', brand: null, task: 'Morgen-Briefing für heute. Fasse zusammen, was Finn und Nora heute früh vorbereitet haben, und was in den Rückfragen auf den Chef wartet.' }
];
if (process.env.BRANDFORGE_URL && !db.bfDefaults) {
  db.bfDefaults = true;
  db.schedules.push({ id: 'bf1', on: true, time: '08:00', days: [1], last: localDate(), who: 'bruno', brand: ((config.brands || [])[0] || {}).id || null, task: 'Wochenstart: Tipps und Einblicke für Salons rund um Online-Terminbuchung', bf: { slug: ((config.brands || [])[0] || {}).bf || '', count: 6, platform: 'instagram' } });
}
for (const r of db.runs) if (r.status === 'läuft') { r.status = 'abgebrochen'; r.ended = Date.now(); }

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
    const tmp = DB_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db, null, 1));
    fs.renameSync(tmp, DB_FILE);
  }, 150);
}
const id = () => db.nextId++;
const staff = who => config.staff.find(s => s.id === who);
const team = tid => config.teams.find(t => t.id === tid);

// ---------- Live-Updates (Server-Sent Events) ----------
const clients = new Set();
function changed() { save(); for (const res of clients) res.write('data: state\n\n'); }

// ---------- Claude Code starten ----------
const running = new Map(); // runId -> child process

function skillText(s) {
  try { return fs.readFileSync(path.join(SKILLS, s.skill), 'utf8'); } catch { return '(Keine Arbeitsanweisung gefunden.)'; }
}

function buildPrompt(s, task, brand) {
  const t = s.team ? team(s.team) : null;
  return [
    `Du bist ${s.name}, KI-Mitarbeiter für "${s.role}"${t ? ` im Bereich ${t.name}` : ''}.`,
    brandIntro(),
    brand ? `Marke für diesen Auftrag: ${brandName(brand)}.` : `Die Marke ist nicht vorgegeben: erkenne sie aus dem Auftrag. Ist sie unklar und wichtig, arbeite für die passendere und nenne sie in der Zusammenfassung.`,
    `Dein Chef gibt dir einen Auftrag. Arbeite ihn nach deiner Arbeitsanweisung ab.`,
    '', '# Deine Arbeitsanweisung', skillText(s), '',
    '# Firmenwissen',
    `Im Ordner ${WISSEN} liegen Firmen.md, Tonalitaet.md, Leads.md sowie je Marke Unterordner (Marken-ID, z. B. musterbuch/ und musterweb/) mit Preisen und Leistungen. Lies, was du brauchst.`, '',
    '# Regeln',
    '- Lege jedes Ergebnis als Datei im aktuellen Arbeitsordner ab (Markdown, außer der Auftrag verlangt etwas anderes).',
    '- Schicke nie etwas nach außen: keine Mails, keine Posts, keine Zahlungen. Schreib stattdessen einen Entwurf.',
    '- Brauchst du eine Entscheidung vom Chef, beende deine Antwort mit genau einer Zeile: RÜCKFRAGE: <deine Frage>',
    '- Schließe mit einer kurzen Zusammenfassung auf Deutsch (2 bis 4 Sätze): was du gemacht hast und welche Datei(en) entstanden sind.',
    '', '# Auftrag', task
  ].join('\n');
}

function quoteWin(a) { return /[\s"&|<>^]/.test(a) ? '"' + a.replace(/"/g, '""') + '"' : a; }

function describeTool(c) {
  const i = c.input || {};
  const d = i.file_path || i.path || i.pattern || i.query || i.url || i.command || '';
  const names = { Read: 'Liest', Write: 'Schreibt', Edit: 'Bearbeitet', Glob: 'Sucht Dateien', Grep: 'Durchsucht', WebSearch: 'Sucht im Web', WebFetch: 'Öffnet Seite', Bash: 'Befehl' };
  return `${names[c.name] || c.name} ${String(d).replace(ROOT + path.sep, '')}`.trim();
}

function startRun(who, task, opts = {}) {
  const s = staff(who);
  if (!s) throw new Error('Unbekannter Mitarbeiter');
  const cwd = path.join(WORK, s.id);
  fs.mkdirSync(cwd, { recursive: true });
  const run = { id: id(), who, task, from: opts.from || null, dirs: opts.dirs || [], invoice: opts.invoice || null, auto: !!opts.auto, brand: opts.brand || null, status: 'läuft', log: [], result: '', started: Date.now(), ended: null, session: opts.resume || null, card: opts.card || null, cost: 0 };
  db.runs.unshift(run);
  db.runs = db.runs.slice(0, 80);

  if (s.team && !run.card) {
    const t = team(s.team);
    const card = { id: id(), team: s.team, col: Math.min(1, t.cols.length - 1), who, t: (opts.title || task).slice(0, 120), brand: opts.brand || null, glow: 0, run: run.id, busy: 1 };
    db.cards.push(card);
    run.card = card.id;
  } else if (run.card) {
    const card = db.cards.find(c => c.id === run.card);
    if (card) { card.busy = 1; card.glow = 0; card.run = run.id; }
  }

  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits',
    '--allowedTools', TOOLS, '--add-dir', WISSEN, ...EXTRA_DIRS.flatMap(d => ['--add-dir', d]), ...(opts.dirs || []).flatMap(d => ['--add-dir', d])];
  if (!/\bBash\b/.test(TOOLS)) args.push('--disallowedTools', 'Bash');
  if (MODEL) args.push('--model', MODEL);
  if (opts.resume) args.push('--resume', opts.resume);
  const prompt = opts.resume ? task : buildPrompt(s, task, opts.brand);

  let child;
  try {
    child = IS_WIN
      ? spawn([CLAUDE, ...args].map(quoteWin).join(' '), { cwd, shell: true, windowsHide: true })
      : spawn(CLAUDE, args, { cwd });
  } catch (e) { finish(run, 'Fehler', 'Claude Code konnte nicht gestartet werden: ' + e.message); return run; }
  running.set(run.id, child);
  child.stdin.end(prompt);

  let buf = '', errBuf = '';
  child.stdout.on('data', chunk => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
      if (!line) continue;
      let ev; try { ev = JSON.parse(line); } catch { continue; }
      if (ev.session_id) run.session = ev.session_id;
      if (ev.type === 'assistant' && ev.message && Array.isArray(ev.message.content)) {
        for (const c of ev.message.content) {
          if (c.type === 'tool_use') { run.log.push({ k: 'tool', t: describeTool(c) }); if ((c.name === 'Write' || c.name === 'Edit') && c.input && c.input.file_path) { run.files = run.files || []; if (!run.files.includes(c.input.file_path)) run.files.push(c.input.file_path); } }
          else if (c.type === 'text' && c.text.trim()) run.log.push({ k: 'text', t: c.text.trim().slice(0, 600) });
        }
        run.log = run.log.slice(-200);
        changed();
      } else if (ev.type === 'result') {
        run.result = ev.result || '';
        run.cost = ev.total_cost_usd || 0;
        if (ev.is_error) run.status = 'Fehler';
      }
    }
  });
  child.stderr.on('data', c => { errBuf = (errBuf + c).slice(-2000); });
  child.on('error', e => finish(run, 'Fehler', 'Claude Code nicht gefunden (' + e.message + '). Ist "claude" installiert und angemeldet?'));
  child.on('close', code => {
    if (run.ended) return;
    if (code !== 0 && !run.result) finish(run, 'Fehler', errBuf.trim() || ('Beendet mit Code ' + code));
    else finish(run, run.status === 'Fehler' ? 'Fehler' : 'fertig');
  });
  changed();
  return run;
}

function finish(run, status, errMsg) {
  if (run.ended) return;
  running.delete(run.id);
  run.status = status; run.ended = Date.now();
  if (errMsg) { run.result = errMsg; run.log.push({ k: 'err', t: errMsg.slice(0, 600) }); }
  const s = staff(run.who);
  const card = db.cards.find(c => c.id === run.card);
  if (card) { card.busy = 0; card.glow = 1; if (status === 'fertig') card.col = Math.min(2, team(card.team).cols.length - 1); }
  if (!s.team && status === 'fertig') db.briefing = { text: run.result, at: Date.now(), run: run.id };
  if (run.invoice && status === 'fertig') {
    const mm = /RECHNUNG:\s*(\{[\s\S]*?\})\s*$/m.exec(run.result || '');
    let inv = null; try { inv = mm && JSON.parse(mm[1]); } catch { inv = null; }
    if (/KEINE_RECHNUNG/.test(run.result || '')) {
      db.done.unshift({ who: run.who, t: 'Keine Rechnung: ' + run.invoice.subject.slice(0, 80), d: 'Theo hat die Mail geprüft, es ist keine Eingangsrechnung.', at: Date.now() });
      if (card) db.cards = db.cards.filter(c => c !== card);
      changed(); return;
    }
    if (inv) {
      inv.datei = inv.datei || run.invoice.files[0];
      const eur = Number(inv.betrag_brutto || 0).toLocaleString('de-AT', { style: 'currency', currency: 'EUR' });
      db.questions.unshift({ id: id(), who: run.who, run: run.id, card: run.card, hot: 1, kind: 'rechnung', inv,
        t: `Neue Rechnung: ${inv.lieferant || '?'}, ${eur}${inv.kategorie ? ', ' + inv.kategorie : ''}. In Fakturio anlegen?`,
        d: `Aus: ${run.invoice.from} · Betreff: ${run.invoice.subject}` });
      changed(); return;
    }
  }
  const m = /RÜCKFRAGE:\s*(.+)\s*$/i.exec(run.result || '');
  // Übergabe auch dann, wenn der Mitarbeiter am Ende noch eine Rückfrage stellt (z. B. „wo suche ich als Nächstes?“)
  const handed = status === 'fertig' && s.next ? handoff(run, s) : null;
  const drafts = status === 'fertig' ? draftQuestions(run, (run.files || []).map(f => path.isAbsolute(f) ? f : path.join(WORK, run.who, f))) : 0;
  const summary = (run.result || '').replace(/RÜCKFRAGE:.*$/is, '').replace(/RECHNUNG:.*$/is, '').trim();
  db.questions.unshift({
    id: id(), who: run.who, run: run.id, card: run.card, hot: 1,
    kind: m && !drafts ? 'frage' : (status === 'fertig' ? 'ergebnis' : 'fehler'),
    t: drafts ? `${s.name}: ${drafts} Entwurf${drafts > 1 ? 'e' : ''} fertig (einzeln unten). Notizen dazu:` : m ? m[1].slice(0, 300) : (status === 'fertig' ? 'Ergebnis prüfen: ' + run.task.slice(0, 80) : 'Problem bei: ' + run.task.slice(0, 80)),
    d: summary.slice(0, 1500) + (handed ? '\n\n→ ' + staff(handed.who).name + ' arbeitet schon weiter: ' + handed.label : '')
  });
  changed();
}

// Brief-/Mail-Entwürfe (brief-*.md) als eigene Rückfragen mit "Senden"-Knopf
function draftQuestions(run, files) {
  let n = 0;
  for (const f of files) {
    if (!/brief-[^/\\]*\.md$/i.test(f)) continue;
    const rel = path.relative(WORK, f);
    if (rel.startsWith('..') || db.questions.some(q => q.draft && q.draft.rel === rel)) continue;
    const d = mailer.parseDraft(f);
    if (!d) continue;
    const firma = path.basename(f, '.md').replace(/^brief-/, '').replace(/-/g, ' ');
    if (d.post) db.questions.unshift({ id: id(), who: run.who, run: run.id, card: run.card, hot: 0, kind: 'post', draft: { rel, post: d.post, text: d.text },
      t: `Postbrief an ${firma}: ausdrucken und per Post schicken?`, d: 'An: ' + d.post });
    else db.questions.unshift({ id: id(), who: run.who, run: run.id, card: run.card, hot: 1, kind: 'mail', draft: { rel, to: d.to, subject: d.subject, text: d.text, brand: run.brand },
      t: `Mail an ${firma} senden?`, d: '' });
    n++;
  }
  return n;
}

// Übergabe an den nächsten Mitarbeiter (team.json: "next": {"who": "...", "task": "...", "label": "..."})
function handoff(run, s) {
  const nx = s.next;
  if (!nx || !staff(nx.who)) return null;
  const dir = path.join(WORK, s.id);
  // 1. Dateien, die der Lauf wirklich geschrieben/bearbeitet hat  2. im Ergebnis genannte Dateien
  const written = (run.files || []).map(f => path.isAbsolute(f) ? f : path.join(dir, f));
  const named = ((run.result || '').match(/[\w.-]*leads[\w.-]*\.md/gi) || []).map(f => path.join(dir, path.basename(f)));
  const files = [...new Set([...written, ...named])]
    .filter(f => /leads[^/]*\.md$/i.test(f) && path.dirname(f) === dir && fs.existsSync(f));
  if (nx.needsFile && !files.length) return null;
  let brand = run.brand;
  if (!brand) {
    const bs = [...new Set(files.map(f => ((config.brands || []).find(b => path.basename(f).toLowerCase().includes(b.id)) || {}).id).filter(Boolean))];
    if (bs.length === 1) brand = bs[0];
  }
  const task = nx.task
    .replace('{DATEIEN}', files.join(', '))
    .replace('{VON}', s.name)
    + '\n\nZusammenfassung von ' + s.name + ':\n' + (run.result || '').replace(/RÜCKFRAGE:.*$/is, '').slice(0, 3000);
  try {
    startRun(nx.who, task, { brand, from: run.id, dirs: [dir], title: nx.title || 'Weiter von ' + s.name });
    return { who: nx.who, label: nx.label || 'übernommen' };
  } catch (e) { console.error('Übergabe', e.message); return null; }
}

// ---------- Brandforge ----------
const BF_URL = (process.env.BRANDFORGE_URL || '').replace(/\/$/, '');
const BF_PW = process.env.BRANDFORGE_PASSWORD || '';
const BF_PUBLIC = process.env.BRANDFORGE_PUBLIC || '';
let bfCookie = '';
async function bfLogin() {
  const r = await fetch(BF_URL + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: BF_PW }) });
  if (!r.ok) throw new Error('Brandforge-Login fehlgeschlagen (' + r.status + ')');
  bfCookie = (r.headers.get('set-cookie') || '').split(';')[0];
}
async function bf(pathname, opts = {}, raw = false) {
  if (!BF_URL) throw new Error('Brandforge ist nicht verbunden');
  if (!bfCookie) await bfLogin();
  const go = () => fetch(BF_URL + pathname, { ...opts, headers: { ...(opts.headers || {}), cookie: bfCookie, ...(opts.body ? { 'content-type': 'application/json' } : {}) } });
  let r = await go();
  if (r.status === 401) { await bfLogin(); r = await go(); }
  if (raw) return r;
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || ('Brandforge-Fehler ' + r.status));
  return j;
}
async function bfIdeas({ slug, count, platform, occasion, auto }) {
  const c = Math.min(20, Math.max(1, Number(count) || 8));
  const pf = String(platform || 'instagram');
  const r = await bf(`/api/brands/${encodeURIComponent(slug)}/ideas`, { method: 'POST', body: JSON.stringify({ count: c, platform: pf, occasion: String(occasion || '').slice(0, 200) }) });
  if (!db.bfJobs) db.bfJobs = [];
  db.bfJobs.unshift({ id: r.job.id, slug, count: c, platform: pf, occasion: String(occasion || '').slice(0, 200), auto: !!auto, status: r.job.status, started: Date.now(), last: '' });
  db.bfJobs = db.bfJobs.slice(0, 40);
  changed();
  return r.job;
}
async function bfPoll() {
  if (!BF_URL || !db.bfJobs) return;
  for (const j of db.bfJobs.filter(x => x.status === 'queued' || x.status === 'running')) {
    try {
      const r = await bf('/api/jobs/' + j.id);
      const last = (r.log || []).slice(-1)[0] || '';
      if (r.status !== j.status || last !== j.last) { j.status = r.status; j.last = String(last).slice(0, 200); changed(); }
      if (r.status === 'done' || r.status === 'error') {
        j.ended = Date.now();
        const name = ((await bf('/api/brands').catch(() => [])).find(b => b.slug === j.slug) || {}).name || j.slug;
        db.questions.unshift({ id: id(), who: 'bruno', hot: 1, kind: r.status === 'done' ? 'ergebnis' : 'fehler', bf: j.slug,
          t: r.status === 'done' ? `${j.count} neue Post-Ideen für ${name} (${j.platform})` : `Brandforge-Problem bei ${name}`,
          d: r.status === 'done' ? `Die Ideen und Vorschauen liegen in Brandforge. Dort behalten oder verwerfen (swipen) und danach an Postiz geben.${j.occasion ? '\nAnlass: ' + j.occasion : ''}` : String(r.error || 'Unbekannter Fehler') });
        changed();
      }
    } catch (e) {
      if (/404|nicht gefunden/i.test(e.message)) { j.status = 'error'; j.last = 'Job nicht mehr bekannt (Brandforge neu gestartet?)'; changed(); }
    }
  }
}
setInterval(bfPoll, 15000);

// ---------- Rechnungen aus dem Postfach ----------
let fkCats = null;
const mailCtx = {
  db, WORK, changed: () => changed(),
  onInvoice: async (m) => {
    if (fkCats === null) fkCats = await rech.fkCategories().catch(() => []);
    const task = [
      `Neue Mail mit möglicher Rechnung im Postfach ${m.box}.`, `Absender: ${m.from}`, `Betreff: ${m.subject}`, `Datum der Mail: ${m.date}`,
      `Anhänge (in deinem Arbeitsordner): ${m.files.join(', ')}`, '',
      'Lies den Anhang. Ist es eine Eingangsrechnung oder ein Zahlungsbeleg an eine unserer Marken (' + ((config.brands || []).map(b => b.name).join(', ') || 'unsere Firma') + '), ermittle die Daten.',
      fkCats && fkCats.length ? `Kategorie MUSS eine von diesen sein: ${fkCats.join(', ')}.` : 'Kategorie: kurz und passend (z. B. Hosting, Software, Büro).',
      'Kleinunternehmer: ust_satz ist 0, betrag_brutto ist der Gesamtbetrag, den wir zahlen.',
      'Ist es KEINE Rechnung (z. B. Werbung, Angebot, Mahnung ohne neue Rechnung, Ausgangsrechnung von uns selbst), antworte nur mit KEINE_RECHNUNG und einem Satz warum.',
      'Sonst beende deine Antwort mit genau einer Zeile:',
      'RECHNUNG: {"datum":"JJJJ-MM-TT","lieferant":"...","beschreibung":"...","rechnungsnummer":"...","betrag_brutto":12.34,"ust_satz":0,"kategorie":"...","marke":"' + ((config.brands || []).map(b => b.name).concat('beide').join('|')) + '","datei":"' + m.files[0] + '"}',
      'Lege KEINE Dateien an. Das ist nur eine Prüfung.'
    ].join('\n');
    try { startRun('theo', task, { invoice: m, auto: true, title: 'Rechnung? ' + (m.subject || m.from) }); } catch (e) { console.error('Rechnung', e.message); }
  }
};
rech.start(mailCtx);

// ---------- Zeitplan ----------
function localDate(d = new Date()) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
function runSchedule(sc, today) {
  if (sc.bf) return bfIdeas({ slug: sc.bf.slug, count: sc.bf.count, platform: sc.bf.platform, occasion: sc.task, auto: true }).catch(e => console.error('Brandforge-Zeitplan', e.message));
  return startRun(sc.who, sc.task.replace(/HEUTE/g, today), { brand: sc.brand || null, auto: true });
}
function tick() {
  const now = new Date();
  const hm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const today = localDate(now);
  for (const sc of db.schedules) {
    if (!sc.on || sc.last === today || !sc.days.includes(now.getDay()) || hm < sc.time) continue;
    // nur nachholen, wenn höchstens 2 Stunden verpasst (z. B. Neustart)
    const [h, m] = sc.time.split(':').map(Number);
    if ((now.getHours() * 60 + now.getMinutes()) - (h * 60 + m) > 120) { sc.last = today; save(); continue; }
    sc.last = today;
    try { runSchedule(sc, today); }
    catch (e) { console.error('Zeitplan', sc.id, e.message); }
  }
}
setInterval(tick, 30000);
setTimeout(tick, 5000);

// ---------- HTTP ----------
function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function body(req) {
  return new Promise((ok, no) => {
    let b = ''; req.on('data', c => { b += c; if (b.length > 2e6) req.destroy(); });
    req.on('end', () => { try { ok(b ? JSON.parse(b) : {}); } catch (e) { no(e); } });
  });
}
function listFiles(dir, base = '') {
  let out = [];
  for (const e of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
    if (e.name.startsWith('.')) continue;
    const rel = base ? base + '/' + e.name : e.name;
    if (e.isDirectory()) out = out.concat(listFiles(path.join(dir, e.name), rel));
    else { const st = fs.statSync(path.join(dir, e.name)); out.push({ name: rel, size: st.size, mtime: st.mtimeMs }); }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}
function safeJoin(base, rel) {
  const p = path.resolve(base, rel);
  return p.startsWith(path.resolve(base) + path.sep) ? p : null;
}
function authed(req) {
  if (!TOKEN) return true;
  const c = /(?:^|;\s*)zt=([^;]+)/.exec(req.headers.cookie || '');
  return c && c[1] === crypto.createHash('sha256').update(TOKEN).digest('hex');
}

function loginPage(msg) {
  return `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>KI-Zentrale</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f6f4;color:#15161a;font:16px/1.5 system-ui,sans-serif}form{background:#fff;border:1px solid #e6e6e3;border-radius:16px;padding:28px;width:min(360px,90vw);display:grid;gap:12px}h1{margin:0;font-size:26px}input{font:inherit;font-size:16px;border:1px solid #ddd;border-radius:10px;padding:10px 12px;min-height:44px}button{font:inherit;font-weight:600;border:0;border-radius:10px;background:#15161a;color:#fff;min-height:44px}p{margin:0;color:#d9480f}</style></head>
<body><form method="post" action="/login"><h1>KI-Zentrale</h1><label for="code">Zugangscode</label><input id="code" name="code" type="password" autocomplete="current-password" autofocus required>${msg ? `<p>${msg}</p>` : ''}<button>Anmelden</button></form></body></html>`;
}

function publicState() {
  return {
    brands: config.brands || [], teams: config.teams,
    staff: config.staff.map(s => ({ ...s, busy: [...running.keys()].some(r => (db.runs.find(x => x.id === r) || {}).who === s.id) })),
    cards: db.cards, questions: db.questions, done: db.done.slice(0, 40), goals: db.goals, briefing: db.briefing,
    runs: db.runs.slice(0, 40), schedules: db.schedules, bf: !!BF_URL, bfPublic: BF_PUBLIC, send: { on: mailer.ready(), from: mailer.from(), name: mailer.senderName }, mail: { on: rech.enabled(), boxes: rech.boxes(), last: db.mail && db.mail.last, error: db.mail && db.mail.error, found: (db.mail && db.mail.found) || 0, fakturio: rech.fakturioReady() }, bfJobs: (db.bfJobs || []).slice(0, 12)
  };
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;
  try {
    if (TOKEN && p === '/login' && req.method === 'POST') {
      const raw = await new Promise(ok => { let b = ''; req.on('data', c => { b += c; if (b.length > 4000) req.destroy(); }); req.on('end', () => ok(b)); });
      const code = new URLSearchParams(raw).get('code') || '';
      if (code.length === TOKEN.length && crypto.timingSafeEqual(Buffer.from(code), Buffer.from(TOKEN))) {
        res.writeHead(302, { 'Set-Cookie': `zt=${crypto.createHash('sha256').update(TOKEN).digest('hex')}; HttpOnly; Secure; SameSite=Strict; Max-Age=31536000; Path=/`, Location: '/' });
        return res.end();
      }
      await new Promise(r => setTimeout(r, 1500));
      return send(res, 401, loginPage('Falscher Code.'), 'text/html; charset=utf-8');
    }
    if (TOKEN && p === '/login') {
      if (u.searchParams.get('token') === TOKEN) {
        res.writeHead(302, { 'Set-Cookie': `zt=${crypto.createHash('sha256').update(TOKEN).digest('hex')}; HttpOnly; SameSite=Strict; Max-Age=31536000; Path=/`, Location: '/' });
        return res.end();
      }
      return send(res, 401, 'Falscher Zugangscode.', 'text/plain; charset=utf-8');
    }
    if (!authed(req)) return p.startsWith('/api') ? send(res, 401, { error: 'Nicht angemeldet' }) : send(res, 401, loginPage(''), 'text/html; charset=utf-8');

    if (req.method === 'GET' && (p === '/' || p === '/index.html'))
      return send(res, 200, fs.readFileSync(path.join(ROOT, 'public', 'index.html')), 'text/html; charset=utf-8');
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write('data: state\n\n'); clients.add(res);
      const ka = setInterval(() => res.write(': ping\n\n'), 25000);
      req.on('close', () => { clients.delete(res); clearInterval(ka); });
      return;
    }
    if (req.method === 'GET' && p === '/api/state') return send(res, 200, publicState());

    if (req.method === 'POST' && p === '/api/run') {
      const b = await body(req);
      if (!b.who || !String(b.task || '').trim()) return send(res, 400, { error: 'Auftrag fehlt' });
      if ((staff(b.who) || {}).bf) return send(res, 400, { error: 'Bruno bekommt Aufträge über den Brandforge-Bereich' });
      const brand = (config.brands || []).some(x => x.id === b.brand) ? b.brand : null;
      return send(res, 200, startRun(b.who, String(b.task).trim().slice(0, 8000), { brand }));
    }
    let m;
    if (req.method === 'POST' && (m = /^\/api\/runs\/(\d+)\/weiter$/.exec(p))) {
      const run = db.runs.find(r => r.id === +m[1]);
      if (!run || run.status !== 'fertig') return send(res, 404, { error: 'Lauf nicht gefunden oder nicht fertig' });
      const h = handoff(run, staff(run.who));
      if (!h) return send(res, 400, { error: 'Keine Übergabe möglich (keine Lead-Datei gefunden)' });
      changed(); return send(res, 200, h);
    }
    if (req.method === 'POST' && (m = /^\/api\/runs\/(\d+)\/stop$/.exec(p))) {
      const c = running.get(+m[1]); if (c) c.kill();
      const r = db.runs.find(x => x.id === +m[1]); if (r) finish(r, 'abgebrochen');
      return send(res, 200, { ok: 1 });
    }
    if (req.method === 'POST' && (m = /^\/api\/cards\/(\d+)\/(move|done|back)$/.exec(p))) {
      const c = db.cards.find(x => x.id === +m[1]);
      if (!c) return send(res, 404, { error: 'Karte nicht gefunden' });
      const t = team(c.team);
      if (m[2] === 'move') { c.col = Math.min(c.col + 1, t.cols.length - 1); c.glow = 0; }
      if (m[2] === 'back') { c.col = Math.max(c.col - 1, 0); }
      if (m[2] === 'done') { db.cards = db.cards.filter(x => x !== c); db.done.unshift({ who: c.who, t: c.t, d: 'Abgeschlossen.', at: Date.now() }); }
      changed(); return send(res, 200, { ok: 1 });
    }
    if (req.method === 'POST' && p === '/api/cards') {
      const b = await body(req); const t = team(b.team);
      if (!t || !String(b.t || '').trim()) return send(res, 400, { error: 'Titel fehlt' });
      db.cards.push({ id: id(), team: t.id, col: 0, who: b.who || null, t: String(b.t).slice(0, 160), brand: (config.brands || []).some(x => x.id === b.brand) ? b.brand : null, glow: 0 });
      changed(); return send(res, 200, { ok: 1 });
    }
    if (req.method === 'POST' && (m = /^\/api\/questions\/(\d+)$/.exec(p))) {
      const b = await body(req);
      const q = db.questions.find(x => x.id === +m[1]);
      if (!q) return send(res, 404, { error: 'Rückfrage nicht gefunden' });
      const s = staff(q.who); const run = db.runs.find(r => r.id === q.run);
      if (q.kind === 'mail' && b.answer !== 'send' && b.answer !== 'no') return send(res, 409, { error: 'Bitte Seite neu laden und auf „Senden“ klicken.' });
      if (q.kind === 'mail' && b.answer === 'send') {
        const to = String(b.to || q.draft.to).trim(), subject = String(b.subject || q.draft.subject), text = String(b.text || q.draft.text);
        if (q.sending) return send(res, 409, { error: 'Wird schon gesendet' });
        q.sending = 1;
        let r;
        try { r = await mailer.send({ to, subject, text }); } catch (e) { q.sending = 0; return send(res, 500, { error: 'Senden fehlgeschlagen: ' + e.message }); }
        db.questions = db.questions.filter(x => x !== q);
        try { fs.appendFileSync(path.join(WORK, q.draft.rel), `\n\n<!-- GESENDET ${new Date().toISOString()} an ${to} -->\n`); } catch {}
        db.sent = [{ to, subject, at: Date.now(), who: q.who, rel: q.draft.rel }, ...(db.sent || [])].slice(0, 200);
        const card = db.cards.find(c => c.id === q.card);
        if (card) card.glow = 0;
        db.done.unshift({ who: q.who, t: `Mail gesendet an ${to}`, d: `Betreff: ${subject}${r.saved ? ' · liegt in deinem Gesendet-Ordner' : ''}`, at: Date.now() });
        changed(); return send(res, 200, { ok: 1 });
      }
      if (q.kind === 'rechnung' && b.answer === 'yes') {
        if (b.inv && typeof b.inv === 'object') Object.assign(q.inv, b.inv);
        const r = await rech.createExpense(q.inv, WORK);
        db.questions = db.questions.filter(x => x !== q);
        const card = db.cards.find(c => c.id === q.card);
        if (card) { card.glow = 0; card.col = team(card.team).cols.length - 1; }
        db.done.unshift({ who: q.who, t: q.t.replace(/ In Fakturio anlegen\?$/, ''), d: `In Fakturio als Ausgabe angelegt${r.supplier ? ' (Lieferant ' + r.supplier + ')' : ''}, Beleg angehängt.`, at: Date.now() });
        changed(); return send(res, 200, { ok: 1 });
      }
      db.questions = db.questions.filter(x => x !== q);
      const card = db.cards.find(c => c.id === q.card);
      const text = String(b.text || '').trim();
      if (text && run && run.session) {
        db.done.unshift({ who: q.who, t: q.t, d: 'Deine Antwort: ' + text.slice(0, 200), at: Date.now() });
        startRun(q.who, 'Antwort vom Chef: ' + text + (run.invoice ? '\nGib danach wieder genau eine Zeile RECHNUNG: {...} mit den korrigierten Daten aus.' : ''), { resume: run.session, card: q.card, brand: run.brand, invoice: run.invoice });
      } else if (b.answer === 'yes') {
        if (card) { card.glow = 0; card.col = Math.min(card.col + 1, team(card.team).cols.length - 1); }
        db.done.unshift({ who: q.who, t: q.t, d: 'Von dir freigegeben.', at: Date.now() });
      } else {
        if (card) card.glow = 0;
        db.done.unshift({ who: q.who, t: q.t, d: `Abgelehnt. ${s ? s.name : ''} wartet auf einen neuen Auftrag.`, at: Date.now() });
      }
      changed(); return send(res, 200, { ok: 1 });
    }
    if (req.method === 'POST' && p === '/api/schedules') {
      const b = await body(req);
      if (b.remove) db.schedules = db.schedules.filter(x => x.id !== b.remove);
      else if (b.toggle) { const x = db.schedules.find(y => y.id === b.toggle); if (x) x.on = !x.on; }
      else if (b.runNow) { const x = db.schedules.find(y => y.id === b.runNow); if (x) runSchedule(x, localDate()); }
      else {
        if (!staff(b.who) || !/^\d\d:\d\d$/.test(b.time || '') || !(String(b.task || '').trim() || b.bf)) return send(res, 400, { error: 'Mitarbeiter, Uhrzeit und Auftrag nötig' });
        const bfc = b.bf && b.bf.slug ? { slug: String(b.bf.slug), count: Math.min(20, Math.max(1, Number(b.bf.count) || 8)), platform: String(b.bf.platform || 'instagram') } : null;
        const days = (Array.isArray(b.days) ? b.days : [1, 2, 3, 4, 5]).map(Number).filter(d => d >= 0 && d <= 6);
        const n = new Date(), passed = `${String(n.getHours()).padStart(2, '0')}:${String(n.getMinutes()).padStart(2, '0')}` > b.time;
        db.schedules.push({ id: 'u' + Date.now().toString(36), on: true, time: b.time, last: passed ? localDate(n) : null, days, who: b.who, brand: (config.brands || []).some(x => x.id === b.brand) ? b.brand : null, task: String(b.task || '').slice(0, 4000), bf: bfc });
      }
      changed(); return send(res, 200, { ok: 1 });
    }
    if (p.startsWith('/api/bf/') || p.startsWith('/bf/files/')) {
      if (req.method === 'GET' && p === '/api/bf/overview') {
        const [brands, meta] = await Promise.all([bf('/api/brands'), bf('/api/meta')]);
        const details = await Promise.all(brands.map(b => bf('/api/brands/' + encodeURIComponent(b.slug)).then(d => (d.batches || []).slice(0, 4)).catch(() => [])));
        return send(res, 200, { public: BF_PUBLIC, platforms: meta.platforms || ['instagram'], brands: brands.map((b, i) => ({ slug: b.slug, name: b.name, oneLiner: b.oneLiner, colors: b.colors, logo: b.logo, busy: b.busy, automation: b.automation, batches: details[i] })), jobs: (db.bfJobs || []).slice(0, 12) });
      }
      if (req.method === 'POST' && p === '/api/bf/ideas') {
        const b = await body(req);
        if (!b.slug) return send(res, 400, { error: 'Marke fehlt' });
        return send(res, 200, await bfIdeas(b));
      }
      if (req.method === 'GET' && p.startsWith('/bf/files/')) {
        const r = await bf(p.slice(3), {}, true);
        if (!r.ok) return send(res, r.status, 'Nicht gefunden', 'text/plain');
        res.writeHead(200, { 'Content-Type': r.headers.get('content-type') || 'application/octet-stream', 'Cache-Control': 'private, max-age=3600' });
        return res.end(Buffer.from(await r.arrayBuffer()));
      }
      return send(res, 404, { error: 'Nicht gefunden' });
    }
    if (process.env.ZENTRALE_TEST && req.method === 'POST' && p === '/api/test/invoice') { await mailCtx.onInvoice(await body(req)); return send(res, 200, { ok: 1 }); }
    if (req.method === 'POST' && p === '/api/mail/check') {
      rech.checkMailboxes(mailCtx).catch(e => console.error('Postfach', e.message));
      return send(res, 200, { ok: 1 });
    }
    if (req.method === 'POST' && p === '/api/goals') {
      const b = await body(req);
      if (b.add) db.goals.push({ t: String(b.add).slice(0, 200), ok: false });
      if (Number.isInteger(b.toggle) && db.goals[b.toggle]) db.goals[b.toggle].ok = !db.goals[b.toggle].ok;
      if (Number.isInteger(b.remove)) db.goals.splice(b.remove, 1);
      changed(); return send(res, 200, { ok: 1 });
    }
    if ((m = /^\/api\/skill\/([\w-]+)$/.exec(p))) {
      const s = staff(m[1]); if (!s) return send(res, 404, { error: 'Unbekannt' });
      const f = path.join(SKILLS, s.skill);
      if (req.method === 'GET') return send(res, 200, { path: s.skill, text: fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '' });
      if (req.method === 'PUT') {
        const b = await body(req); fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, String(b.text || '')); return send(res, 200, { ok: 1 });
      }
    }
    if (req.method === 'GET' && p === '/api/wissen') return send(res, 200, listFiles(WISSEN));
    if (req.method === 'GET' && (m = /^\/api\/files\/([\w-]+)$/.exec(p))) return send(res, 200, listFiles(path.join(WORK, m[1])));
    if (req.method === 'GET' && (m = /^\/datei\/(wissen|arbeit)\/(.+)$/.exec(p))) {
      const f = safeJoin(m[1] === 'wissen' ? WISSEN : WORK, decodeURIComponent(m[2]));
      if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return send(res, 404, 'Nicht gefunden', 'text/plain');
      const ext = path.extname(f).toLowerCase();
      const types = { '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.html': 'text/plain; charset=utf-8' };
      return send(res, 200, fs.readFileSync(f), types[ext] || 'text/plain; charset=utf-8');
    }
    send(res, 404, { error: 'Nicht gefunden' });
  } catch (e) {
    send(res, 500, { error: e.message });
  }
});

let started = 0;
for (const h of HOSTS) {
  const srv = HOSTS.length === 1 ? server : http.createServer(server.listeners('request')[0]);
  srv.on('error', e => console.error(`Kann nicht auf ${h}:${PORT} lauschen: ${e.message}`));
  srv.listen(PORT, h, () => { started++; console.log(`KI-Zentrale läuft: http://${h}:${PORT}`); });
}
process.on('SIGINT', () => { for (const c of running.values()) c.kill(); save(); setTimeout(() => process.exit(0), 300); });
