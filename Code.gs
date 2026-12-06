/**
 * Finance Hub - backend (Google Apps Script, bound to your Google Sheet)
 *
 * Two people share one app: Ryn and Paolo. Every entry has a "person": Ryn, Paolo or Shared.
 * One shared key (OWNER_KEY) opens the app. The app asks "Ryn or Paolo?" on each device and sends
 * that name along; both can see everything (the Together view shows it all).
 *
 * Setup once: run setup(), then showKeys(), then Deploy > New deployment > Web app
 * (Execute as: Me, Who has access: Anyone). To update later: Deploy > Manage deployments >
 * edit > Version: New version.
 *
 * Security: the URL alone does nothing. Every request needs a key.
 */

const TABS = {
  App_Transactions: ['id', 'date', 'type', 'category', 'amount', 'account', 'note', 'shared', 'by', 'voided', 'person'],
  App_Bills:        ['id', 'name', 'category', 'amount', 'dueDay', 'account', 'shared', 'active', 'lastPaid', 'person'],
  App_Debts:        ['id', 'name', 'kind', 'original', 'rate', 'minPayment', 'dueDay', 'active', 'person', 'dueDate'],
  App_Payments:     ['id', 'date', 'debtId', 'kind', 'amount', 'note', 'by', 'account', 'src'],
  App_Accounts:     ['id', 'name', 'type', 'person', 'opening', 'active']
};
const DATE_COLS = { App_Transactions: [2], App_Payments: [2] };
const PEOPLE = ['Ryn', 'Paolo', 'Shared'];
const TZ = 'Asia/Manila';
const ensured_ = {};

/* ---------- setup ---------- */
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(TABS).forEach(function (name) {
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    if (sh.getLastRow() === 0) {
      sh.getRange(1, 1, 1, TABS[name].length).setValues([TABS[name]]).setFontWeight('bold').setBackground('#e8f0fe');
      sh.setFrozenRows(1);
    }
    (DATE_COLS[name] || []).forEach(function (c) { sh.getRange(2, c, sh.getMaxRows() - 1, 1).setNumberFormat('@'); });
  });
  const p = PropertiesService.getScriptProperties();
  if (!p.getProperty('OWNER_KEY')) p.setProperty('OWNER_KEY', newKey_());
  Logger.log('Setup done. Run showKeys() next.');
}

function showKeys() {
  const p = PropertiesService.getScriptProperties();
  Logger.log('Shared access key: ' + p.getProperty('OWNER_KEY'));
}

function rotateKeys() {
  const p = PropertiesService.getScriptProperties();
  p.setProperty('OWNER_KEY', newKey_());
  p.deleteProperty('HOUSEHOLD_KEY');
  showKeys();
}

function installTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (['dailyReminders', 'syncCalendar'].indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('dailyReminders').timeBased().atHour(8).everyDays(1).inTimezone(TZ).create();
  ScriptApp.newTrigger('syncCalendar').timeBased().atHour(7).everyDays(1).inTimezone(TZ).create();
}

function newKey_() {
  return Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 8);
}

/* ---------- web endpoints ---------- */
function doGet() {
  return json_({ ok: true, app: 'Finance Hub API' });
}

function doPost(e) {
  let req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'Bad request' }); }
  const user = userFor_(req.key, req.user);
  if (!user) return json_({ ok: false, error: 'Invalid key' });

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    const fn = ACTIONS[req.action];
    if (!fn) return json_({ ok: false, error: 'Unknown action' });
    return json_({ ok: true, role: user, data: fn(req.data || {}, user) });
  } catch (err) {
    return json_({ ok: false, error: String(err.message || err) });
  } finally {
    try { lock.releaseLock(); } catch (x) {}
  }
}

// One shared key. The device says who is using it; anything unexpected falls back to Ryn.
function userFor_(key, claimed) {
  if (!key) return null;
  const p = PropertiesService.getScriptProperties();
  if (key !== p.getProperty('OWNER_KEY')) return null;
  return (claimed === 'Ryn' || claimed === 'Paolo') ? claimed : 'Ryn';
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

/* ---------- actions ---------- */
const ACTIONS = {
  bootstrap: function (d, user) {
    const withPerson = function (r) { r.person = personOf_(r); return r; };
    return {
      me: user,
      today: today_(),
      transactions: readTable_('App_Transactions').filter(function (r) { return !truthy_(r.voided); }).map(withPerson),
      bills: readTable_('App_Bills').filter(function (r) { return truthy_(r.active); }).map(withPerson),
      debts: readTable_('App_Debts').filter(function (r) { return truthy_(r.active); }).map(withPerson),
      payments: readTable_('App_Payments'),
      accounts: readTable_('App_Accounts').filter(function (r) { return truthy_(r.active); }).map(withPerson)
    };
  },

  addTransaction: function (d, user) {
    const amount = positive_(d.amount);
    const type = d.type === 'income' ? 'income' : 'expense';
    if (d.id && findRow_('App_Transactions', d.id)) return { id: d.id, duplicate: true };   // offline retry safe
    const person = validPerson_(d.person, user);
    const row = {
      id: d.id || id_(), date: validDate_(d.date), type: type,
      category: clean_(d.category) || 'Other', amount: amount, account: clean_(d.account),
      note: clean_(d.note), shared: person === 'Shared', by: user, voided: false, person: person
    };
    append_('App_Transactions', row);
    // Spending on a credit card raises that card's balance
    if (type === 'expense' && row.account) {
      const card = readTable_('App_Debts').filter(function (x) {
        return truthy_(x.active) && x.kind === 'Credit Card' && x.name === row.account;
      })[0];
      if (card) append_('App_Payments', { id: id_(), date: row.date, debtId: card.id, kind: 'charge', amount: amount, note: 'Charge: ' + row.category, by: user, src: 'tx' });
    }
    return { id: row.id };
  },

  voidTransaction: function (d, user) {
    const r = findRow_('App_Transactions', d.id);
    if (!r) throw new Error('Not found');
    setCell_('App_Transactions', r.row, 'voided', true);
    return { id: d.id };
  },

  addBill: function (d, user) {
    const day = Math.min(31, Math.max(1, parseInt(d.dueDay, 10) || 1));
    const person = validPerson_(d.person, user);
    const row = {
      id: id_(), name: clean_(d.name), category: clean_(d.category) || 'Bills',
      amount: positive_(d.amount), dueDay: day, account: clean_(d.account),
      shared: person === 'Shared', active: true,
      lastPaid: d.paidThisMonth ? today_().slice(0, 7) : '', person: person
    };
    if (!row.name) throw new Error('Name required');
    append_('App_Bills', row);
    return { id: row.id };
  },

  deactivateBill: function (d, user) {
    const r = findRow_('App_Bills', d.id);
    if (!r) throw new Error('Not found');
    setCell_('App_Bills', r.row, 'active', false);
    return { id: d.id };
  },

  // Marks a bill paid for a month and records the expense. Safe against double-taps.
  payBill: function (d, user) {
    const r = findRow_('App_Bills', d.id);
    if (!r) throw new Error('Bill not found');
    const month = /^\d{4}-\d{2}$/.test(d.month) ? d.month : today_().slice(0, 7);
    if (String(r.obj.lastPaid) >= month) throw new Error('Already marked paid for ' + month);
    const amount = d.amount ? positive_(d.amount) : positive_(r.obj.amount);
    const person = personOf_(r.obj);
    append_('App_Transactions', {
      id: id_(), date: validDate_(d.date), type: 'expense', category: r.obj.category,
      amount: amount, account: r.obj.account, note: 'Bill: ' + r.obj.name,
      shared: person === 'Shared', by: user, voided: false, person: person
    });
    setCell_('App_Bills', r.row, 'lastPaid', month);
    return { id: d.id, month: month };
  },

  addDebt: function (d, user) {
    const person = validPerson_(d.person, user);
    const row = {
      id: id_(), name: clean_(d.name), kind: clean_(d.kind) || 'Loan',
      original: positive_(d.original), rate: Math.max(0, Number(d.rate) || 0),
      minPayment: Math.max(0, Number(d.minPayment) || 0),
      dueDay: Math.min(31, Math.max(1, parseInt(d.dueDay, 10) || 1)), active: true, person: person,
      dueDate: /^\d{4}-\d{2}-\d{2}$/.test(String(d.dueDate || '')) ? String(d.dueDate) : ''
    };
    if (!row.name) throw new Error('Name required');
    append_('App_Debts', row);
    return { id: row.id };
  },

  // Bookkeeping: money accounts (cash, GCash, bank...). Opening balance = what was in it when the books started.
  addAccount: function (d, user) {
    const name = clean_(d.name); if (!name) throw new Error('Name required');
    const person = validPerson_(d.person, user);
    const dup = readTable_('App_Accounts').filter(function (a) { return truthy_(a.active) && a.name === name && personOf_(a) === person; })[0];
    if (dup) throw new Error('You already have an account called ' + name);
    const opening = Math.round((Number(d.opening) || 0) * 100) / 100;
    const row = { id: id_(), name: name, type: 'Asset', person: person, opening: opening, active: true };
    append_('App_Accounts', row);
    return { id: row.id };
  },

  setOpening: function (d, user) {
    const opening = Math.round((Number(d.opening) || 0) * 100) / 100;
    if (d.accountId) {
      const r = findRow_('App_Accounts', d.accountId); if (!r) throw new Error('Account not found');
      setCell_('App_Accounts', r.row, 'opening', opening);
    } else {
      const r = findRow_('App_Debts', d.debtId); if (!r) throw new Error('Debt not found');
      if (opening < 0) throw new Error('Balance cannot be negative');
      setCell_('App_Debts', r.row, 'original', opening);
    }
    return { ok: true };
  },

  deactivateAccount: function (d, user) {
    const r = findRow_('App_Accounts', d.id); if (!r) throw new Error('Account not found');
    setCell_('App_Accounts', r.row, 'active', false);
    return { id: d.id };
  },

  // Give a debt one fixed due date (instead of repeating monthly), or clear it with an empty value.
  setDebtDue: function (d, user) {
    const r = findRow_('App_Debts', d.debtId); if (!r) throw new Error('Debt not found');
    const v = String(d.dueDate || '');
    if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error('Date must look like 2027-03-01');
    setCell_('App_Debts', r.row, 'dueDate', v);
    if (v) setCell_('App_Debts', r.row, 'dueDay', parseInt(v.slice(8, 10), 10));
    return { ok: true };
  },

  syncCalendar: function (d, user) { return syncCalendar(); },

  // Append-only: payments and charges are never edited or deleted.
  addPayment: function (d, user) {
    const debt = findRow_('App_Debts', d.debtId);
    if (!debt) throw new Error('Debt not found');
    const kind = d.kind === 'charge' ? 'charge' : 'payment';
    const amount = positive_(d.amount);
    const date = validDate_(d.date);
    const from = clean_(d.account);
    append_('App_Payments', { id: id_(), date: date, debtId: d.debtId, kind: kind, amount: amount, note: clean_(d.note), by: user, account: kind === 'payment' ? from : '', src: '' });
    if (kind === 'payment') {
      const person = personOf_(debt.obj);
      append_('App_Transactions', {
        id: id_(), date: date, type: 'debt', category: 'Debt Payment', amount: amount,
        account: from, note: 'Paid: ' + debt.obj.name, shared: person === 'Shared', by: user, voided: false, person: person
      });
    }
    return { ok: true };
  }
};

/* ---------- what is due (shared by the email reminders and the calendar) ---------- */
const CAL_NAME = 'Finance Hub Due Dates';

function addDays_(s, n) { return new Date(Date.parse(s + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10); }
function debtBalance_(d, pays) {
  let b = Number(d.original) || 0;
  pays.forEach(function (p) { if (p.debtId === d.id) b += (p.kind === 'charge' ? 1 : -1) * (Number(p.amount) || 0); });
  return Math.round(b * 100) / 100;
}
function monthsBetween_(from, to) {
  const out = []; let y = +from.slice(0, 4), m = +from.slice(5, 7);
  const ey = +to.slice(0, 4), em = +to.slice(5, 7);
  while (y < ey || (y === ey && m <= em)) { out.push(y + '-' + ('0' + m).slice(-2)); m++; if (m > 12) { m = 1; y++; } }
  return out;
}

// Every payment that is coming up in the next `days` days.
//  Bills: this month if unpaid (overdue ones included), then following months.
//  Debts: only future dates. Tuition and cards without a minimum show once; installment loans show as many
//  times as payments remain. A payment logged this month removes this month's occurrence.
function upcomingDues_(days) {
  const now = today_(), end = addDays_(now, days), cur = now.slice(0, 7), months = monthsBetween_(now, end);
  const out = [], pays = readTable_('App_Payments');
  readTable_('App_Bills').filter(function (b) { return truthy_(b.active); }).forEach(function (b) {
    months.forEach(function (m) {
      if (String(b.lastPaid) >= m) return;
      const date = dueDate_(m, b.dueDay);
      if (date > end || (date < now && m !== cur)) return;
      out.push({ key: 'B|' + b.id + '|' + date, date: date, kind: 'Bill', name: b.name, amount: Number(b.amount) || 0, person: personOf_(b) });
    });
  });
  readTable_('App_Debts').filter(function (d) { return truthy_(d.active); }).forEach(function (d) {
    const bal = debtBalance_(d, pays); if (bal <= 0) return;
    const min = Number(d.minPayment) || 0;
    const paidNow = pays.some(function (p) { return p.debtId === d.id && p.kind === 'payment' && String(p.date).slice(0, 7) === cur; });
    const one = /^\d{4}-\d{2}-\d{2}$/.test(String(d.dueDate || '')) ? String(d.dueDate) : '';   // a single fixed due date (e.g. tuition)
    if (one) {
      if (one >= now && one <= end) out.push({ key: 'D|' + d.id + '|' + one, date: one, kind: 'Payment', name: d.name, amount: min > 0 ? Math.min(min, bal) : bal, person: personOf_(d) });
      return;
    }
    const limit = (d.kind === 'Tuition' || min <= 0) ? 1 : Math.ceil(bal / min);
    let n = 0;
    months.forEach(function (m) {
      if (n >= limit || (m === cur && paidNow)) return;
      const date = dueDate_(m, d.dueDay);
      if (date < now) return;
      n++;
      if (date > end) return;
      out.push({ key: 'D|' + d.id + '|' + date, date: date, kind: d.kind === 'Credit Card' ? 'Card' : 'Payment', name: d.name, amount: min > 0 ? Math.min(min, bal) : bal, person: personOf_(d) });
    });
  });
  out.sort(function (a, b) { return a.date.localeCompare(b.date); });
  return out;
}
const money_ = function (n) { return 'P' + (Math.round(n * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
const titleOf_ = function (d) { return d.kind + ' due: ' + d.name + ' ' + money_(d.amount); };

/* ---------- daily email (due in the next 3 days, plus overdue bills) ---------- */
function dailyReminders() {
  const now = today_();
  const lines = upcomingDues_(3).map(function (d) {
    const days = daysBetween_(now, d.date);
    return '[' + d.person + '] ' + (days < 0 ? 'OVERDUE ' : days === 0 ? 'DUE TODAY ' : 'Due in ' + days + 'd ') + '- ' + d.name + ' (' + money_(d.amount) + ') ' + d.date;
  });
  if (!lines.length) return;
  const to = PropertiesService.getScriptProperties().getProperty('REMINDER_EMAIL') || Session.getEffectiveUser().getEmail();
  MailApp.sendEmail(to, 'Finance Hub: ' + lines.length + ' due soon', lines.join('\n') + '\n\nOpen Finance Hub and tap Paid / Log payment after you pay, so the reminders stop.');
}

/* ---------- calendar: all-day events in their own calendar, kept in step with what is due ---------- */
function syncCalendar() {
  const cal = CalendarApp.getCalendarsByName(CAL_NAME)[0] || CalendarApp.createCalendar(CAL_NAME, { timeZone: TZ });
  const now = today_();
  const dues = upcomingDues_(75).filter(function (d) { return d.date >= now; });
  const want = {}; dues.forEach(function (d) { want[d.key] = d; });
  const from = Utilities.parseDate(now, TZ, 'yyyy-MM-dd'), to = Utilities.parseDate(addDays_(now, 100), TZ, 'yyyy-MM-dd');
  const have = {};
  cal.getEvents(from, to).forEach(function (ev) {
    const m = /FH:(\S+)/.exec(ev.getDescription() || ''); if (!m) return;            // never touch events we did not create
    const w = want[m[1]];
    if (!w || have[m[1]]) { ev.deleteEvent(); return; }                              // paid, removed or duplicate
    have[m[1]] = true;
    if (ev.getTitle() !== titleOf_(w)) ev.setTitle(titleOf_(w));
  });
  let added = 0;
  dues.forEach(function (d) {
    if (have[d.key]) return;
    const ev = cal.createAllDayEvent(titleOf_(d), Utilities.parseDate(d.date, TZ, 'yyyy-MM-dd'), { description: 'FH:' + d.key + '\nPerson: ' + d.person + '\nOpen Finance Hub and log the payment when done.' });
    ev.removeAllReminders(); ev.addPopupReminder(900); ev.addEmailReminder(900);    // 9am the day before
    added++;
  });
  return { calendar: CAL_NAME, events: dues.length, added: added };
}

/* ---------- helpers ---------- */
function validPerson_(p, fallback) { return PEOPLE.indexOf(p) >= 0 ? p : fallback; }
// Rows created before the person column existed: shared rows -> Shared, the rest -> Ryn
function personOf_(r) { return PEOPLE.indexOf(r.person) >= 0 ? r.person : (truthy_(r.shared) ? 'Shared' : 'Ryn'); }
function truthy_(v) { return v === true || v === 'TRUE' || v === 'true' || v === 1; }
function clean_(s) { return String(s == null ? '' : s).replace(/^[=+@-]+(?=.)/, "'$&").trim().slice(0, 200); } // blocks formula injection
function positive_(n) { n = Number(n); if (!isFinite(n) || n <= 0) throw new Error('Amount must be greater than 0'); return Math.round(n * 100) / 100; }
function id_() { return Utilities.getUuid().slice(0, 12); }
function today_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'); }
function validDate_(s) { return /^\d{4}-\d{2}-\d{2}$/.test(String(s)) ? String(s) : today_(); }
function dueDate_(month, day) {
  const y = parseInt(month.slice(0, 4), 10), m = parseInt(month.slice(5, 7), 10);
  const last = new Date(y, m, 0).getDate();
  return month + '-' + ('0' + Math.min(Number(day) || 1, last)).slice(-2);
}
function daysBetween_(a, b) { return Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 86400000); }

function sheet_(name) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) {                                   // tabs added in later versions are created on first use
    if (!TABS[name]) throw new Error('Unknown tab ' + name);
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, TABS[name].length).setValues([TABS[name]]).setFontWeight('bold').setBackground('#e8f0fe');
    sh.setFrozenRows(1);
  }
  if (!ensured_[name]) {                      // add any new columns (e.g. person) to older tabs
    const head = sh.getRange(1, 1, 1, Math.max(1, sh.getLastColumn())).getValues()[0].filter(function (h) { return h !== ''; });
    TABS[name].forEach(function (h) {
      if (head.indexOf(h) < 0) { sh.getRange(1, head.length + 1).setValue(h).setFontWeight('bold').setBackground('#e8f0fe'); head.push(h); }
    });
    ensured_[name] = true;
  }
  return sh;
}
function readTable_(name) {
  const sh = sheet_(name);
  const vals = sh.getDataRange().getValues();
  if (vals.length < 2) return [];
  const head = vals[0];
  return vals.slice(1).filter(function (r) { return r[0] !== ''; }).map(function (r) {
    const o = {};
    head.forEach(function (h, i) {
      let v = r[i];
      if (v instanceof Date) v = Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
      o[h] = v;
    });
    return o;
  });
}
function append_(name, obj) {
  const sh = sheet_(name);
  sh.appendRow(TABS[name].map(function (h) { return obj[h] === undefined ? '' : obj[h]; }));
}
function findRow_(name, id) {
  const sh = sheet_(name);
  const vals = sh.getDataRange().getValues();
  const head = vals[0];
  for (let i = 1; i < vals.length; i++) {
    if (String(vals[i][0]) === String(id)) {
      const o = {};
      head.forEach(function (h, j) { o[h] = vals[i][j]; });
      return { row: i + 1, obj: o };
    }
  }
  return null;
}
function setCell_(name, row, col, value) {
  sheet_(name).getRange(row, TABS[name].indexOf(col) + 1).setValue(value);
}
