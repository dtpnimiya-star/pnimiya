// Automatic morning report to the class educators (same content as the app's "דוח בוקר").
// Called from late.js on every run; does real work once a day, at the first run after 08:30 Israel time.
// It only queues e-mails in "mailq"; the Apps Script sender in the pnimiya Google account sends them.
const SEND_FROM = 8 * 60 + 30, SEND_UNTIL = 12 * 60;
const GRADES = ['ט', 'י', 'יא', 'יב'];
const NN_MK = { 1: '⬜ קלה –', 2: '🟪 בינונית –', 3: '⬛ חמורה –' };
const sevOf = n => [1, 2, 3].includes(n.sev) ? n.sev : 2;
const toMin = s => { const [h, m] = String(s || '0:0').split(':').map(Number); return h * 60 + (m || 0) };
const rk = k => 'd' + k.replace(/-/g, '');
function addD(ymd, n) { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const fmtShort = k => k.slice(8).replace(/^0/, '') + '/' + k.slice(5, 7).replace(/^0/, '');
const nf = new Intl.DateTimeFormat('he-IL', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });

// pure: build one text per grade from the day's data (tested locally)
function buildReports({ day, hmOf, students, night, wake, lights, status, notes, roster, app, mr }) {
  const prev = addD(day, -1), wt = app?.wakeTarget || '07:00', out = {};
  const ex = app?.excAt || '09:00';
  const exNo = app?.excNoAt || '08:30';   // marked "לא קם" and got up at/after this time
  const isExc = m => !!(m && m.s === 'up' && m.t && (toMin(hmOf(m.t)) >= toMin(ex) || (m.wasNo && toMin(hmOf(m.t)) >= toMin(exNo))));   // abnormally late wake-up
  const excTxt = m => (m.wasNo ? `סומן "לא קם"${m.noAt ? ' ב-' + hmOf(m.noAt) : ''}, ` : '') + (m.t ? 'קם ב-' + hmOf(m.t) : 'קם מאוחר');
  const isLate = m => !!(m && m.s === 'up' && (isExc(m) || (m.late != null ? m.late : m.t && toMin(hmOf(m.t)) > toMin(wt))));
  const L = Object.entries(students).map(([id, s]) => ({ id, ...s }))
    .sort((a, b) => (a.room || '').localeCompare(b.room || '', 'he', { numeric: true }) || (a.name || '').localeCompare(b.name || '', 'he'));
  for (const s of L) {
    const g = s.grade || '-'; const o = out[g] || (out[g] = { absent: [], noWake: [], sick: [], late: [], exc: [], home: [], nnH: [], apAbs: [], noRoom: [], unm: [], slept: 0, woke: 0 });
    notes.filter(x => x.night === prev && x.sid === s.id).forEach(x => o.nnH.push({ v: sevOf(x), t: s.name + ' – ' + String(x.text || '').replace(/^הערת לילה:\s*/, ''), at: x.at || 0 }));
    const n = night[s.id], m = wake[s.id], st = status[s.id];
    if (st && st.state === 'out') { o.home.push(s.name + (st.long ? ' (היעדרות ממושכת' + (st.reason ? ': ' + st.reason : '') + (st.to ? ', עד ' + fmtShort(st.to) : '') + ')' : st.reason ? ' (' + st.reason + ')' : '')); continue }
    if (!n || n.s === 'a') { if (n?.ap) o.apAbs.push(s.name + ' (' + n.r + ')'); else o.absent.push(s.name + (n?.r && n.r !== 'לא ידוע' ? ' (' + n.r + ')' : '')) }
    else { o.slept++; if (m && m.s === 'up') o.woke++; if (!m) o.unm.push(s.name) }
    { const lt = lights[s.id]; if (lt?.s === 'a') o.noRoom.push(s.name + (lt.r ? ' (' + lt.r + ')' : '')) }
    if (m) { if (m.s === 'no') o.noWake.push(s.name); else if (m.s === 'sick') o.sick.push(s.name); else if (isExc(m)) o.exc.push(s.name + ' – ' + excTxt(m) + (m.r ? ' (' + m.r + ')' : '')); else if (isLate(m)) o.late.push(s.name + (m.t ? ' – ' + hmOf(m.t) : '') + (m.r ? ' (' + m.r + ')' : '')) }
  }
  const duty = ((roster?.d || {})[rk(prev)] || []).map(x => x.n + (x.sh && x.sh !== 'כל המשמרת' ? ' (' + x.sh + ')' : '')).join(', ');
  const noMarks = !Object.keys(wake).length, res = {};
  for (const [g, o] of Object.entries(out)) {
    o.nnH.sort((a, b) => b.v - a.v || a.at - b.at); const nightN = o.nnH.map(x => NN_MK[x.v] + ' ' + x.t);
    const T = [], sec = (t, a) => { if (a.length) { T.push(t + ' (' + a.length + '):'); a.forEach(x => T.push('• ' + x)); T.push('') } };
    T.push(`דוח נוכחות בוקר – ${g === '-' ? 'ללא כיתה' : 'כיתה ' + g} – ${nf.format(new Date(day + 'T12:00:00Z'))}`, '');
    if (duty) T.push('מדריך תורן בלילה: ' + duty, '');
    { const a = String(mr?.all || '').trim(), b = String(mr?.[g] || '').trim(); if (a || b) { T.push('הערות על הערב והלילה:'); if (a) T.push(a); if (b) T.push(b); T.push('') } }
    if (noMarks) T.push('⚠️ עד 08:30 לא נרשמו סימוני השכמה במערכת, לכן אין בדוח מידע על הקימה.', '');
    else if (o.slept > 0 && o.woke === o.slept && !o.late.length && !o.exc.length) T.push('🟢 כולם קמו בזמן הבוקר.', '');
    if (nightN.length) { T.push('🌙 הערות לילה על תלמידים (' + nightN.length + ')', 'דרגת חומרה: ⬜ קלה · 🟪 בינונית · ⬛ חמורה'); nightN.forEach(x => T.push('• ' + x)); T.push('') }
    sec('🔴 לא נכחו בפנימייה הלילה – לא באישור', o.absent); sec('לא נכחו בפנימייה הלילה – באישור', o.apAbs); sec('לא היו בחדר בכיבוי אורות', o.noRoom);
    sec('🔴 לא קמו בבוקר', o.noWake); sec('חולים / נשארו בחדר', o.sick); sec('🔴 קימה מאוחרת חריגה', o.exc); sec('🟠 קמו באיחור', o.late);
    if (!noMarks) sec('⚠️ עדיין לא סומנו בהשכמה', o.unm);
    sec('בבית / מחוץ לפנימייה', o.home);
    if (!noMarks && !o.unm.length && !o.absent.length && !o.noWake.length && !o.sick.length && !o.late.length && !o.exc.length && !nightN.length) T.push('כל התלמידים נכחו וקמו בזמן.', '');
    T.push('נשלח אוטומטית ממערכת הנוכחות של הפנימייה');
    res[g] = T.join('\n');
  }
  return res;
}

// decides and queues; returns a short log object. il(ts) → {ymd, min, hm} in Israel time.
async function runMorning(db, now, il, statusOut) {
  const t = il(now); if (t.min < SEND_FROM || t.min >= SEND_UNTIL) return null;
  const appRef = db.doc('settings/app'), app = (await appRef.get()).data() || {};
  if (app.mrAuto?.d === t.ymd) return null;                                   // already handled today
  const done = (why, extra = {}) => appRef.set({ mrAuto: { d: t.ymd, at: now, why, ...extra } }, { merge: true }).then(() => ({ morning: why, ...extra }));
  if (app.mrAutoOff) return done('off');
  const E = app.educators || {}; if (!GRADES.some(g => E[g])) return done('no-emails');
  const prev = addD(t.ymd, -1), marks = async c => { const q = await db.collection(c).get(); const m = {}, x = {}; q.docs.forEach(d => (d.id[0] === '_' ? x : m)[d.id] = d.data()); return [m, x] };
  const [[night], [wake, wx]] = await Promise.all([marks('nightcount/' + prev + '/marks'), marks('morning/' + t.ymd + '/marks')]);
  if (!Object.keys(night).length && !Object.keys(wake).length) return done('nobody-in');  // Shabbat / holiday / vacation
  const [[lights], stuQ, notesQ, rosterD] = await Promise.all([marks('lights/' + prev + '/marks'), db.collection('students').get(),
    db.collection('notes').where('night', '==', prev).get(), db.doc('settings/roster').get()]);
  const texts = buildReports({ day: t.ymd, hmOf: ts => il(ts).hm, students: Object.fromEntries(stuQ.docs.map(d => [d.id, d.data()])), night, wake, lights,
    status: statusOut, notes: notesQ.docs.map(d => d.data()), roster: rosterD.data(), app, mr: wx._mr });
  const sentBefore = app.mrSent?.d === t.ymd ? { ...(app.mrSent.g || {}) } : {}, g2 = { ...sentBefore }, queued = [];
  for (const g of GRADES) {
    if (!E[g] || !texts[g] || sentBefore[g]) continue;                         // no educator, no students, or staff already sent it by hand
    const to = [...new Set([E[g], ...String(E.cc || '').split(/[,;\s]+/)].map(x => String(x || '').trim().toLowerCase()).filter(x => x.includes('@')))].join(',');  // class educator + everyone on the copy list, no duplicates
    await db.collection('mailq').add({ to, subject: `דוח נוכחות בוקר – כיתה ${g} – ${fmtShort(t.ymd)}`, text: texts[g], kind: 'morning-auto', at: now, by: 'auto' });
    g2[g] = (g2[g] || 0) + 1; queued.push(g);
  }
  await appRef.set({ mrSent: { d: t.ymd, g: g2 } }, { merge: true });
  return done('sent', { n: queued.length, g: queued, noWake: !Object.keys(wake).length });
}

module.exports = { buildReports, runMorning };
