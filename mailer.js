// Versand freigegebener Mail-Entwürfe über das eigene Postfach (SMTP) + Kopie in "Gesendet" (IMAP).
// Es wird NUR gesendet, wenn der Chef in der Zentrale auf "Senden" klickt.
const fs = require('fs');
const path = require('path');

const MAIL = (() => { try { return JSON.parse(process.env.MAILBOXES || '[]'); } catch { return []; } })();
const SMTP_HOST = process.env.SMTP_HOST || '';
const SMTP_PORT = Number(process.env.SMTP_PORT || 587);
const SENDER_NAME = process.env.SENDER_NAME || '';
const FROM_USER = process.env.SMTP_USER || (MAIL[0] && MAIL[0].user) || '';

let nodemailer = null, Composer = null, imap = null;
try { nodemailer = require('nodemailer'); Composer = require('nodemailer/lib/mail-composer'); imap = require('imapflow'); } catch { /* lokal ohne Pakete */ }

const box = () => MAIL.find(b => b.user === FROM_USER) || MAIL[0];
const ready = () => !!(nodemailer && SMTP_HOST && box() && box().pass);
const from = () => FROM_USER || '';
const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}$/i;

// Entwurfsdatei lesen: "An: x@y.at" / "Betreff: ..." oben, dann Leerzeile, dann Text.
// "Postbrief an: ..." => Postbrief (kein Versand).
function parseDraft(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return null; }
  const lines = raw.replace(/\r/g, '').split('\n');
  let to = '', subject = '', post = '', i = 0;
  for (; i < Math.min(lines.length, 8); i++) {
    const l = lines[i].replace(/^\*\*|\*\*$/g, '').replace(/\*\*/g, '').trim();
    let mm;
    if ((mm = /^postbrief an:\s*(.+)$/i.exec(l))) post = mm[1];
    else if ((mm = /^an:\s*(.+)$/i.exec(l))) to = mm[1].replace(/[<>]/g, '').trim();
    else if ((mm = /^betreff:\s*(.+)$/i.exec(l))) subject = mm[1].trim();
    else if (!l && (to || subject || post)) { i++; break; }
    else if (l && !to && !post) return null;
  }
  const text = lines.slice(i).join('\n').trim();
  if (post) return { post, text, file };
  if (!EMAIL.test(to) || !text) return null;
  return { to, subject: subject || '(ohne Betreff)', text, file };
}

async function send({ to, subject, text }) {
  if (!ready()) throw new Error('Mailversand ist nicht eingerichtet');
  if (!EMAIL.test(String(to || '').trim())) throw new Error('Ungültige Empfänger-Adresse');
  const b = box();
  const msg = { from: { name: SENDER_NAME, address: from() }, to: String(to).trim(), subject: String(subject || '').slice(0, 300), text: String(text || '') };
  const raw = await new Composer(msg).compile().build();
  const tr = nodemailer.createTransport({ host: SMTP_HOST, port: SMTP_PORT, secure: SMTP_PORT === 465, requireTLS: SMTP_PORT === 587, auth: { user: b.user, pass: b.pass } });
  const info = await tr.sendMail({ envelope: { from: from(), to: [msg.to] }, raw });
  let saved = false;
  try { saved = await saveSent(b, raw); } catch (e) { console.error('Gesendet-Ordner', e.message); }
  return { id: info.messageId, saved };
}

async function saveSent(b, raw) {
  if (!imap) return false;
  const client = new imap.ImapFlow({ host: b.host, port: Number(b.port || 993), secure: b.secure !== false, auth: { user: b.user, pass: b.pass }, logger: false });
  await client.connect();
  try {
    const list = await client.list();
    const sent = list.find(x => x.specialUse === '\\Sent') || list.find(x => /^(inbox[./])?(sent|gesendet|gesendete( objekte| elemente)?|sent items|sent messages)$/i.test(x.path));
    if (!sent) return false;
    await client.append(sent.path, raw, ['\\Seen']);
    return true;
  } finally { await client.logout().catch(() => {}); }
}

module.exports = { ready, from, parseDraft, send, senderName: SENDER_NAME };
