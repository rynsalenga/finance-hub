'use strict';
/* Finance Hub - front end. Pure calculation helpers are at the top (testable in Node). */

/* ================= calculation helpers ================= */
const peso = n => (n < 0 ? '-' : '') + '₱' + Math.abs(Number(n) || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = v => { const n = Number(v); return isFinite(n) ? n : 0; };
const isTrue = v => v === true || v === 'TRUE' || v === 'true' || v === 1;
const ymOf = d => String(d).slice(0, 7);
const addMonths = (ym, k) => { const y = +ym.slice(0, 4), m = +ym.slice(5, 7) - 1 + k; const d = new Date(Date.UTC(y, m, 1)); return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0'); };
const dueDateOf = (ym, day) => { const last = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).getUTCDate(); return ym + '-' + String(Math.min(num(day) || 1, last)).padStart(2, '0'); };
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);

function creditNames(debts) { return new Set(debts.filter(d => d.kind === 'Credit Card').map(d => d.name)); }

function summarize(tx, debts, ym) {
  const cards = creditNames(debts);
  let income = 0, spending = 0, debtPaid = 0, cardSpend = 0;
  const cats = {};
  tx.filter(t => ymOf(t.date) === ym).forEach(t => {
    const a = num(t.amount);
    if (t.type === 'income') income += a;
    else if (t.type === 'debt') debtPaid += a;
    else { spending += a; cats[t.category] = (cats[t.category] || 0) + a; if (cards.has(t.account)) cardSpend += a; }
  });
  const cashOut = spending - cardSpend + debtPaid;           // card spending is not cash out until the card is paid
  return { income, spending, debtPaid, cardSpend, cashOut, left: income - cashOut, cats };
}

function debtBalance(debt, payments) {
  let b = num(debt.original);
  payments.filter(p => p.debtId === debt.id).forEach(p => { b += (p.kind === 'charge' ? 1 : -1) * num(p.amount); });
  return Math.round(b * 100) / 100;
}

function payoffMonths(balance, ratePct, pay) {
  if (balance <= 0) return 0;
  if (pay <= 0) return null;
  const r = num(ratePct) / 1200;
  if (r === 0) return Math.ceil(balance / pay);
  if (pay <= r * balance) return Infinity;                     // payment never covers interest
  return Math.ceil(-Math.log(1 - (r * balance) / pay) / Math.log(1 + r));
}

// Next unpaid occurrence of a bill (this month, else next month).
function nextBill(bill, today) {
  const cur = ymOf(today);
  for (const m of [cur, addMonths(cur, 1)]) {
    if (String(bill.lastPaid || '') < m) {
      const due = dueDateOf(m, bill.dueDay), days = daysBetween(today, due);
      const status = days < 0 ? 'overdue' : days === 0 ? 'today' : days <= 5 ? 'soon' : 'later';
      return { month: m, due, days, status };
    }
  }
  return null;
}

function monthlySeries(tx, debts, endYm, n) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) { const ym = addMonths(endYm, -i); const s = summarize(tx, debts, ym); out.push({ ym, income: s.income, spending: s.spending }); }
  return out;
}


/* ================= bookkeeping engine =================
   Every entry becomes a balanced journal entry (debits = credits). Nothing extra is stored:
   the journal is rebuilt from transactions, debts, payments and money accounts.
   Account keys: A|name|person (asset), L|name|person (liability), I|category, X|category, E|name. */
const OPEN = '0000-00-00';
const KIND_OF = k => ({ A: 'Asset', L: 'Liability', I: 'Income', X: 'Expense', E: 'Equity' }[k[0]]);
const nameOfKey = k => k.split('|')[1];
const personOfKey = k => k.split('|')[2] || '';
const r2 = n => Math.round(n * 100) / 100;

function buildJournal(data) {
  const accts = (data.accounts || []), debts = (data.debts || []), tx = (data.transactions || []), pays = (data.payments || []);
  const entries = [];
  const pick = (list, name, person) => list.find(a => a.name === name && a.person === person) || list.find(a => a.name === name) || null;
  const assetKey = (name, person) => { const a = pick(accts, name, person); return a ? 'A|' + a.name + '|' + a.person : 'A|Unassigned|' + person; };
  const add = (e) => { e.lines = e.lines.filter(l => l.dr || l.cr); if (e.lines.length) entries.push(e); };
  const L = (k, dr, cr) => ({ k, dr: dr ? r2(dr) : 0, cr: cr ? r2(cr) : 0 });
  const EQ = 'E|Opening balance equity';

  accts.forEach(a => { const o = num(a.opening); if (!o) return;
    add({ id: 'open-' + a.id, date: OPEN, person: a.person, kind: 'opening', memo: 'Opening balance: ' + a.name,
      lines: [L('A|' + a.name + '|' + a.person, o > 0 ? o : 0, o < 0 ? -o : 0), L(EQ, o < 0 ? -o : 0, o > 0 ? o : 0)] }); });
  debts.forEach(d => { const o = num(d.original); if (!o) return;
    add({ id: 'open-' + d.id, date: OPEN, person: d.person, kind: 'opening', memo: 'Opening balance: ' + d.name,
      lines: [L(EQ, o, 0), L('L|' + d.name + '|' + d.person, 0, o)] }); });

  tx.forEach(t => {
    const a = num(t.amount); if (!a || t.type === 'debt') return;       // debt payments come from the payments table
    const person = t.person || 'Ryn';
    if (t.type === 'income') {
      add({ id: t.id, date: t.date, person, kind: 'income', memo: t.note || t.category, lines: [L(assetKey(t.account, person), a, 0), L('I|' + (t.category || 'Other'), 0, a)] });
    } else {
      const cards = debts.filter(d => d.kind === 'Credit Card' && d.name === t.account), card = cards.find(d => d.person === person) || cards[0];
      const cr = card ? 'L|' + card.name + '|' + card.person : assetKey(t.account, person);
      add({ id: t.id, date: t.date, person, kind: 'expense', memo: t.note || t.category, lines: [L('X|' + (t.category || 'Other'), a, 0), L(cr, 0, a)] });
    }
  });

  pays.forEach(p => {
    const d = debts.find(x => x.id === p.debtId); if (!d) return;
    const a = num(p.amount); if (!a) return;
    const dk = 'L|' + d.name + '|' + d.person;
    if (p.kind === 'payment') {
      add({ id: p.id, date: p.date, person: d.person, kind: 'debtpay', memo: 'Payment: ' + d.name, lines: [L(dk, a, 0), L(assetKey(p.account, d.person), 0, a)] });
    } else if (p.src !== 'tx' && !/^Charge: /.test(p.note || '')) {       // charges made by an expense are already booked above
      add({ id: p.id, date: p.date, person: d.person, kind: 'charge', memo: 'Charge: ' + d.name + (p.note ? ' (' + p.note + ')' : ''), lines: [L('X|Interest & fees', a, 0), L(dk, 0, a)] });
    }
  });
  entries.sort((x, y) => String(x.date).localeCompare(String(y.date)));
  return entries;
}

const inScope = (e, view) => view === 'Together' || e.person === view;

// Balance of every account up to (and including) a date, in its natural direction.
function balancesOf(entries, upTo) {
  const m = {};
  entries.forEach(e => { if (upTo && e.date > upTo) return; e.lines.forEach(l => { const o = m[l.k] || (m[l.k] = { dr: 0, cr: 0 }); o.dr += l.dr; o.cr += l.cr; }); });
  const out = {};
  Object.keys(m).forEach(k => { const debitNormal = 'AX'.includes(k[0]); out[k] = r2(debitNormal ? m[k].dr - m[k].cr : m[k].cr - m[k].dr); });
  return out;
}
const monthEnd = ym => dueDateOf(ym, 31);
const inMonth = (e, ym) => e.date !== OPEN && ymOf(e.date) === ym;

function incomeStatement(entries, ym) {
  const month = entries.filter(e => inMonth(e, ym));
  const b = balancesOf(month);
  const inc = [], exp = [];
  Object.keys(b).forEach(k => { if (k[0] === 'I') inc.push([nameOfKey(k), b[k]]); if (k[0] === 'X') exp.push([nameOfKey(k), b[k]]); });
  const sort = x => x.sort((p, q) => q[1] - p[1]);
  const income = r2(inc.reduce((s, x) => s + x[1], 0)), expenses = r2(exp.reduce((s, x) => s + x[1], 0));
  return { income: sort(inc), expenses: sort(exp), totalIncome: income, totalExpenses: expenses, net: r2(income - expenses) };
}

function balanceSheet(entries, asOf) {
  const b = balancesOf(entries, asOf);
  const pick = t => Object.keys(b).filter(k => k[0] === t).map(k => ({ key: k, name: nameOfKey(k), person: personOfKey(k), bal: b[k] })).sort((x, y) => y.bal - x.bal);
  const assets = pick('A'), liabilities = pick('L');
  const sum = l => r2(l.reduce((s, x) => s + x.bal, 0));
  const openingEquity = r2(b['E|Opening balance equity'] || 0);
  const earned = r2(Object.keys(b).reduce((s, k) => s + (k[0] === 'I' ? b[k] : k[0] === 'X' ? -b[k] : 0), 0));
  const totalAssets = sum(assets), totalLiabilities = sum(liabilities), equity = r2(openingEquity + earned);
  return { assets, liabilities, totalAssets, totalLiabilities, openingEquity, earned, equity, netWorth: r2(totalAssets - totalLiabilities), balanced: Math.abs(totalAssets - totalLiabilities - equity) < 0.005 };
}

function trialBalance(entries, asOf) {
  const m = {};
  entries.forEach(e => { if (asOf && e.date > asOf) return; e.lines.forEach(l => { const o = m[l.k] || (m[l.k] = { dr: 0, cr: 0 }); o.dr += l.dr; o.cr += l.cr; }); });
  const order = 'ALEIX';
  const rows = Object.keys(m).sort((x, y) => order.indexOf(x[0]) - order.indexOf(y[0]) || x.localeCompare(y)).map(k => {
    const net = r2(m[k].dr - m[k].cr);
    return { key: k, name: nameOfKey(k), type: KIND_OF(k), person: personOfKey(k), dr: net > 0 ? net : 0, cr: net < 0 ? -net : 0 };
  });
  const totalDr = r2(rows.reduce((s, x) => s + x.dr, 0)), totalCr = r2(rows.reduce((s, x) => s + x.cr, 0));
  return { rows, totalDr, totalCr, balanced: Math.abs(totalDr - totalCr) < 0.005 };
}

// Cash flow for a month: money moving through the asset (cash/bank/e-wallet) accounts.
function cashFlow(entries, ym) {
  const prev = addMonths(ym, -1);
  const assetNet = e => e.lines.reduce((s, l) => s + (l.k[0] === 'A' ? l.dr - l.cr : 0), 0);
  const begin = r2(entries.filter(e => e.date <= monthEnd(prev)).reduce((s, e) => s + assetNet(e), 0));
  let received = 0, spent = 0, debtPaid = 0;
  entries.filter(e => inMonth(e, ym)).forEach(e => {
    const n = assetNet(e); if (!n) return;
    if (e.kind === 'income') received += n; else if (e.kind === 'expense') spent += -n; else if (e.kind === 'debtpay') debtPaid += -n;
  });
  received = r2(received); spent = r2(spent); debtPaid = r2(debtPaid);
  return { begin, received, spent, debtPaid, change: r2(received - spent - debtPaid), end: r2(begin + received - spent - debtPaid) };
}

// Ledger for one account: lines with a running balance.
function ledgerOf(entries, key) {
  const debitNormal = 'AX'.includes(key[0]); let run = 0;
  return entries.filter(e => e.lines.some(l => l.k === key)).map(e => {
    const l = e.lines.filter(x => x.k === key).reduce((s, x) => ({ dr: s.dr + x.dr, cr: s.cr + x.cr }), { dr: 0, cr: 0 });
    run = r2(run + (debitNormal ? l.dr - l.cr : l.cr - l.dr));
    return { date: e.date, memo: e.memo, dr: l.dr, cr: l.cr, bal: run };
  });
}

if (typeof module !== 'undefined') module.exports = { buildJournal, inScope, balancesOf, incomeStatement, balanceSheet, trialBalance, cashFlow, ledgerOf, summarize, debtBalance, payoffMonths, nextBill, monthlySeries, addMonths, dueDateOf, daysBetween, peso };

/* ================= app ================= */
if (typeof document !== 'undefined') (function () {
  const LS = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const LSset = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };

  const INCOME_CATS = ['Salary', 'Freelance', 'Digital Products', 'Allowance', 'Other'];
  const EXPENSE_CATS = ['Food', 'Transport', 'Rent', 'Electricity', 'Water', 'Internet & Phone', 'Tuition', 'Entertainment', 'Subscriptions', 'Health', 'Shopping', 'Loan/Credit', 'Other'];
  const DEBT_KINDS = ['Loan', 'Credit Card', 'Tuition', 'Other'];
  const nowLocal = () => { const d = new Date(Date.now() + 8 * 3600e3); return d.toISOString().slice(0, 10); }; // Manila date

  const S = {
    url: LS('fh_url') || '', key: LS('fh_key') || '', role: ['Ryn', 'Paolo'].includes(LS('fh_role')) ? LS('fh_role') : '',
    view: LS('fh_view') || '', tab: 'home', month: ymOf(nowLocal()), data: null, offline: false, loading: false,
    form: { type: 'expense', category: '', shared: false, date: nowLocal() }, open: null,
    books: { sub: 'overview', rep: 'income', acct: '', edit: '' }
  };
  try { S.data = JSON.parse(LS('fh_cache') || 'null'); } catch (e) {}
  let outbox = []; try { outbox = JSON.parse(LS('fh_outbox') || '[]'); } catch (e) {}
  const saveOutbox = () => LSset('fh_outbox', JSON.stringify(outbox));
  const uid = () => Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
  const $ = s => document.querySelector(s);
  const D = () => S.data || { transactions: [], bills: [], debts: [], payments: [], accounts: [], today: nowLocal() };
  const today = () => nowLocal();
  const isOwner = () => true;                       // both people have full access
  const me = () => S.role || 'Ryn';
  const VIEWS = ['Ryn', 'Paolo', 'Together'];
  const curView = () => (VIEWS.includes(S.view) ? S.view : (S.role || 'Together'));
  const inView = r => curView() === 'Together' || r.person === curView();
  const scoped = () => { const d = D(); return { today: d.today, all: d, accounts: (d.accounts || []).filter(inView), transactions: d.transactions.filter(inView), bills: d.bills.filter(inView), debts: d.debts.filter(inView), payments: d.payments }; };
  const switcher = () => `<div class="seg">${VIEWS.map(v => `<button data-act="view" data-v="${v}" class="${curView() === v ? 'on' : ''}">${v}</button>`).join('')}</div>`;

  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2400); }

  /* ---------- api ---------- */
  async function api(action, data) {
    const res = await fetch(S.url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ key: S.key, user: S.role, action, data: data || {} }) });
    const j = await res.json();
    if (!j.ok) { const e = new Error(j.error || 'Request failed'); e.server = true; throw e; }
    return j;
  }

  async function refresh(silent) {
    if (!S.url || !S.key || !S.role) return;
    S.loading = true; if (!silent) render();
    try {
      await flushOutbox();
      const j = await api('bootstrap');
      S.data = j.data; S.role = j.role; S.offline = false;
      if (!VIEWS.includes(S.view)) S.view = j.role;
      LSset('fh_role', j.role); LSset('fh_cache', JSON.stringify(j.data));
    } catch (e) {
      if (e.server) { toast(e.message); if (e.message === 'Invalid key') logout(); } else S.offline = true;
    }
    S.loading = false; render();
  }

  async function flushOutbox() {
    while (outbox.length) {
      try { await api(outbox[0].action, outbox[0].data); outbox.shift(); saveOutbox(); }
      catch (e) { if (e.server) { outbox.shift(); saveOutbox(); toast('Dropped a queued entry: ' + e.message); } else throw e; }
    }
  }

  // Write that works with or without a connection (used for quick-add).
  async function queuedWrite(action, data, localApply) {
    localApply && localApply(); LSset('fh_cache', JSON.stringify(S.data));
    outbox.push({ action, data }); saveOutbox(); render();
    try { await flushOutbox(); S.offline = false; toast('Saved'); refresh(true); }
    catch (e) { S.offline = true; toast('Saved offline. Will sync when online.'); render(); }
  }

  async function onlineWrite(action, data, okMsg) {
    try { await api(action, data); toast(okMsg || 'Done'); S.open = null; await refresh(true); return true; }
    catch (e) { toast(e.server ? e.message : 'No connection. Try again online.'); return false; }
  }

  function logout() { ['fh_url', 'fh_key', 'fh_role', 'fh_cache', 'fh_view'].forEach(k => { try { localStorage.removeItem(k); } catch (e) {} }); S.url = S.key = S.role = ''; S.data = null; render(); }

  /* ---------- views ---------- */
  const ICON = {
    home: '<svg viewBox="0 0 24 24"><path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/></svg>',
    add: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/></svg>',
    bills: '<svg viewBox="0 0 24 24"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/></svg>',
    debts: '<svg viewBox="0 0 24 24"><rect x="2" y="6" width="20" height="13" rx="2"/><path d="M2 10h20M6 15h4"/></svg>',
    books: '<svg viewBox="0 0 24 24"><path d="M5 4h11a3 3 0 013 3v13H8a3 3 0 01-3-3z"/><path d="M5 17a3 3 0 013-3h11M9 8h6"/></svg>',
    more: '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/></svg>'
  };

  function viewWho() {
    return `<div class="login">${brandHero('Who is using this device?')}
      <p class="mute" style="text-align:center">I'll remember this on this device. You can switch later in More.</p>
      <div class="grid2"><button data-act="iam" data-v="Ryn" style="padding:22px;font-size:18px">I'm Ryn</button><button data-act="iam" data-v="Paolo" style="padding:22px;font-size:18px">I'm Paolo</button></div></div>`;
  }

  function viewLogin() {
    return `<div class="login">${brandHero('Your private household books')}
      <p class="mute">Easiest: open the shared setup link on this device and it connects by itself. Otherwise paste the details below.</p>
      <div class="card"><label for="lurl">Web app URL</label><input id="lurl" inputmode="url" placeholder="https://script.google.com/macros/s/.../exec" autocapitalize="off" autocorrect="off">
      <label for="lkey">Access key</label><input id="lkey" type="password" autocomplete="off" placeholder="Owner or household key">
      <p></p><button data-act="login" style="width:100%">Connect</button></div></div>`;
  }

  function viewHome() {
    const d = scoped(), s = summarize(d.transactions, d.all.debts, S.month);
    const cats = Object.entries(s.cats).sort((a, b) => b[1] - a[1]);
    const top = cats[0] ? cats[0][1] : 1;
    const series = monthlySeries(d.transactions, d.all.debts, S.month, 6);
    const mx = Math.max(1, ...series.map(x => Math.max(x.income, x.spending)));
    const bars = series.map((x, i) => {
      const w = 100, gap = 8, bw = 40, x0 = i * (w + gap) + 14;
      const hi = (x.income / mx) * 100, hs = (x.spending / mx) * 100;
      return `<rect x="${x0}" y="${110 - hi}" width="${bw}" height="${hi}" rx="3" fill="#0f766e"/><rect x="${x0 + bw + 4}" y="${110 - hs}" width="${bw}" height="${hs}" rx="3" fill="#e0a458"/><text x="${x0 + bw}" y="126" font-size="11" text-anchor="middle" fill="#667573">${x.ym.slice(5)}</text>`;
    }).join('');
    const up = d.bills.map(b => ({ b, n: nextBill(b, d.today || today()) })).filter(x => x.n && x.n.days <= 14).sort((a, b) => a.n.days - b.n.days);
    const recent = d.transactions.slice().sort((a, b) => String(b.date).localeCompare(String(a.date)) || 0).slice(0, 6);
    const bsH = balanceSheet(journal());
    const hero = `<div class="hero"><div class="lbl">Net worth &middot; ${esc(curView())}</div><div class="amt">${peso(bsH.netWorth)}</div>
      <div class="split"><div><span>You have</span><b>${peso(bsH.totalAssets)}</b></div><div><span>You owe</span><b>${peso(bsH.totalLiabilities)}</b></div></div></div>`;
    return `${switcher()}${hero}<div class="month"><button class="ghost small" data-act="mprev">‹</button><strong>${monthLabel(S.month)}</strong><button class="ghost small" data-act="mnext">›</button></div>
      <div class="grid2">
        <div class="stat"><div class="mute">Income</div><div class="v pos">${peso(s.income)}</div></div>
        <div class="stat"><div class="mute">Spending</div><div class="v">${peso(s.spending)}</div></div>
        ${isOwner() ? `<div class="stat"><div class="mute">Debt payments</div><div class="v">${peso(s.debtPaid)}</div></div>
        <div class="stat"><div class="mute">Left (cash basis)</div><div class="v ${s.left < 0 ? 'neg' : 'pos'}">${peso(s.left)}</div></div>` : ''}
      </div>
      ${s.cardSpend ? `<p class="mute">Includes ${peso(s.cardSpend)} on credit cards, counted as cash out when you pay the card.</p>` : ''}
      <div class="cols"><div class="card"><div class="ch">Upcoming bills <small>next 14 days</small></div>${up.length ? up.map(x => billRow(x.b, x.n, false)).join('') : '<div class="empty">Nothing due in the next 14 days</div>'}</div>
      <div class="card"><div class="ch">Where it went <small>${monthLabel(S.month)}</small></div>${cats.length ? cats.map(([c, v]) => `<div style="margin-bottom:10px"><div class="row between"><span>${esc(c)}</span><strong>${peso(v)}</strong></div><div class="bar"><i style="width:${(v / top) * 100}%"></i></div></div>`).join('') : '<div class="empty">No spending logged this month</div>'}</div></div>
      <div class="cols"><div class="card"><div class="ch">Income vs spending <small>last 6 months</small></div><svg class="chart" viewBox="0 0 660 134" role="img" aria-label="Income and spending, last six months">${bars}</svg>
      <div class="row mute" style="gap:14px"><span><i style="display:inline-block;width:10px;height:10px;background:#0f766e;border-radius:3px"></i> Income</span><span><i style="display:inline-block;width:10px;height:10px;background:#e0a458;border-radius:3px"></i> Spending</span></div></div>
      <div class="card"><div class="ch">Recent transactions</div>${recent.length ? recent.map(txRow).join('') : '<div class="empty">No entries yet. Tap Add.</div>'}</div></div>`;
  }

  function txRow(t) {
    const sign = t.type === 'income' ? '+' : '-';
    return `<div class="item"><div class="grow"><div class="t">${esc(t.note || t.category)}</div><div class="mute">${esc(t.date)} · ${esc(t.category)}${t.account ? ' · ' + esc(t.account) : ''}${curView() === 'Together' && t.person ? ' · ' + esc(t.person) : ''}</div></div>
      <strong class="${t.type === 'income' ? 'pos' : ''}">${sign}${peso(t.amount).replace('-', '')}</strong></div>`;
  }

  function viewAdd() {
    const f = S.form, cats = f.type === 'income' ? INCOME_CATS : EXPENSE_CATS;
    const who = f.person || me(), mine = (D().accounts || []).filter(a => a.person === who).map(a => a.name), others = (D().accounts || []).map(a => a.name);
    const money = [...new Set(mine.length ? mine : others.length ? others : ['Cash', 'GCash', 'Bank'])];
    const accounts = [...money, ...D().debts.filter(x => x.kind === 'Credit Card').map(x => x.name)];
    return `<h1>Add entry</h1><div class="card">
      <div class="seg">${isOwner() ? `<button data-act="type" data-v="expense" class="${f.type === 'expense' ? 'on' : ''}">Expense</button><button data-act="type" data-v="income" class="${f.type === 'income' ? 'on' : ''}">Income</button>` : '<button class="on">Shared expense</button>'}</div>
      <input id="f_amount" class="amount" type="number" inputmode="decimal" min="0" step="0.01" placeholder="0.00" value="${esc(f.amount || '')}" aria-label="Amount">
      <label>Category</label><div class="chips">${cats.map(c => `<button class="chip ${f.category === c ? 'on' : ''}" data-act="cat" data-v="${esc(c)}">${esc(c)}</button>`).join('')}</div>
      <label for="f_note">Note</label><input id="f_note" placeholder="What was it for?" value="${esc(f.note || '')}">
      <div class="grid2"><div><label for="f_date">Date</label><input id="f_date" type="date" value="${esc(f.date)}"></div>
      <div><label for="f_account">${f.type === 'income' ? 'Received in' : 'Paid with'}</label><select id="f_account">${accounts.map(a => `<option ${f.account === a ? 'selected' : ''}>${esc(a)}</option>`).join('')}</select></div></div>
      <label>Whose is this?</label><div class="chips">${['Ryn', 'Paolo', 'Shared'].map(w => `<button class="chip ${(f.person || me()) === w ? 'on' : ''}" data-act="who" data-v="${w}">${w}</button>`).join('')}</div>
      <p></p><button data-act="saveTx" style="width:100%">Save</button></div>`;
  }

  function billRow(b, n, withActions) {
    const pill = n.status === 'overdue' ? `<span class="pill red">${-n.days}d overdue</span>` : n.status === 'today' ? '<span class="pill red">Due today</span>' : n.status === 'soon' ? `<span class="pill amber">in ${n.days}d</span>` : `<span class="pill gray">${n.due.slice(5)}</span>`;
    return `<div class="item"><div class="grow"><div class="t">${esc(b.name)}</div><div class="mute">${peso(b.amount)} · ${esc(b.category)}${curView() === 'Together' && b.person ? ' · ' + esc(b.person) : ''}</div></div>${pill}
      <button class="small" data-act="payBill" data-id="${esc(b.id)}" data-m="${n.month}">Paid</button>${withActions ? `<button class="small ghost" data-act="delBill" data-id="${esc(b.id)}" aria-label="Remove bill">✕</button>` : ''}</div>`;
  }

  function viewBills() {
    const d = scoped(), t = d.today || today();
    const list = d.bills.map(b => ({ b, n: nextBill(b, t) })).filter(x => x.n).sort((a, b) => a.n.due.localeCompare(b.n.due));
    const total = list.filter(x => x.n.month === ymOf(t)).reduce((s, x) => s + num(x.b.amount), 0);
    return `<h1>Bills</h1>${switcher()}<div class="card row between"><div><div class="mute">Still to pay this month</div><div class="big">${peso(total)}</div></div></div>
      <div class="card">${list.length ? list.map(x => billRow(x.b, x.n, true)).join('') : '<div class="empty">No bills yet. Add rent, electricity, water, tuition, subscriptions…</div>'}</div>
      <h2>Add a recurring bill</h2><div class="card">
      <label for="b_name">Name</label><input id="b_name" placeholder="e.g. Electricity">
      <div class="grid2"><div><label for="b_amount">Amount</label><input id="b_amount" type="number" inputmode="decimal" step="0.01"></div><div><label for="b_day">Due day of month</label><input id="b_day" type="number" min="1" max="31" value="1"></div></div>
      <label for="b_cat">Category</label><select id="b_cat">${EXPENSE_CATS.map(c => `<option>${esc(c)}</option>`).join('')}</select>
      <label for="b_person">Whose bill?</label><select id="b_person">${['Ryn', 'Paolo', 'Shared'].map(w => `<option ${me() === w ? 'selected' : ''}>${w}</option>`).join('')}</select>
      <label class="check"><input type="checkbox" id="b_paid"> Already paid this month</label>
      <p></p><button data-act="addBill" style="width:100%">Add bill</button></div>`;
  }

  function viewDebts() {
    const d = scoped();
    const rows = d.debts.map(x => ({ x, bal: debtBalance(x, d.payments) }));
    const total = rows.reduce((s, r) => s + Math.max(0, r.bal), 0);
    return `<h1>Debts & cards</h1>${switcher()}<div class="card"><div class="mute">Total owed</div><div class="big neg">${peso(total)}</div></div>
      ${rows.map(({ x, bal }) => {
        const pct = num(x.original) > 0 ? Math.min(100, Math.max(0, (1 - bal / num(x.original)) * 100)) : 0;
        const m = payoffMonths(bal, x.rate, num(x.minPayment));
        const eta = bal <= 0 ? 'Paid off 🎉' : m === null ? 'Set a monthly payment to see payoff' : m === Infinity ? 'Payment too low to cover interest' : `~${m} month${m === 1 ? '' : 's'} at ${peso(x.minPayment)}/mo`;
        const open = S.open && S.open.debtId === x.id;
        return `<div class="card"><div class="row between"><div class="grow"><div class="t" style="font-weight:700">${esc(x.name)}</div><div class="mute">${esc(x.kind)}${curView() === 'Together' && x.person ? ' · ' + esc(x.person) : ''} · ${x.dueDate ? 'due ' + esc(x.dueDate) : 'due day ' + esc(x.dueDay)}${num(x.rate) ? ' · ' + num(x.rate) + '% p.a.' : ''}</div></div><div style="text-align:right"><div class="big" style="font-size:20px">${peso(bal)}</div></div></div>
          <p></p><div class="bar ${x.kind === 'Credit Card' ? 'red' : ''}"><i style="width:${x.kind === 'Credit Card' ? Math.min(100, Math.max(0, bal / Math.max(1, num(x.original)) * 100)) : pct}%"></i></div>
          <div class="mute" style="margin-top:6px">${esc(eta)}</div>
          <div class="row" style="margin-top:10px"><button class="small" data-act="openPay" data-id="${esc(x.id)}" data-k="payment">Log payment</button>${x.kind === 'Credit Card' || x.kind === 'Loan' ? `<button class="small ghost" data-act="openPay" data-id="${esc(x.id)}" data-k="charge">Add charge</button>` : ''}</div>
          ${open ? `<div style="margin-top:10px"><label>${S.open.kind === 'charge' ? 'Charge' : 'Payment'} amount</label><input id="p_amount" type="number" inputmode="decimal" step="0.01">${S.open.kind === 'payment' ? `<label for="p_account">Paid from</label><select id="p_account">${payFrom(x.person).map(a => `<option>${esc(a)}</option>`).join('')}</select>` : ''}<label>Note (optional)</label><input id="p_note"><p></p><button data-act="savePay" style="width:100%">Save ${S.open.kind}</button></div>` : ''}</div>`;
      }).join('') || '<div class="card empty">No debts yet. Add your loans, tuition balance and credit cards below.</div>'}
      <h2>Add a debt</h2><div class="card"><label for="d_name">Name</label><input id="d_name" placeholder="e.g. BDO Credit Card">
      <label for="d_person">Whose debt?</label><select id="d_person">${['Ryn', 'Paolo', 'Shared'].map(w => `<option ${me() === w ? 'selected' : ''}>${w}</option>`).join('')}</select>
      <label for="d_kind">Type</label><select id="d_kind">${DEBT_KINDS.map(k => `<option>${k}</option>`).join('')}</select>
      <div class="grid2"><div><label for="d_orig">Current balance</label><input id="d_orig" type="number" inputmode="decimal" step="0.01"></div><div><label for="d_rate">Interest % per year</label><input id="d_rate" type="number" step="0.01" value="0"></div>
      <div><label for="d_min">Monthly payment</label><input id="d_min" type="number" inputmode="decimal" step="0.01"></div><div><label for="d_day">Due day</label><input id="d_day" type="number" min="1" max="31" value="1"></div>
      <div style="grid-column:1/-1"><label for="d_due">One-time due date (optional, e.g. tuition)</label><input id="d_due" type="date"></div></div>
      <p class="mute">For credit cards, put the card name in "Paid with" when logging spending and the balance updates automatically.</p>
      <button data-act="addDebt" style="width:100%">Add debt</button></div>`;
  }


  /* ---------- books (bookkeeping) ---------- */
  const payFrom = person => { const l = (D().accounts || []).filter(a => a.person === person).map(a => a.name); const all = (D().accounts || []).map(a => a.name); return [...new Set(l.length ? l : all.length ? all : ['Cash', 'GCash', 'Bank'])]; };
  const journal = () => buildJournal(D()).filter(e => inScope(e, curView()));
  const lbl = k => esc(nameOfKey(k)) + (curView() === 'Together' && personOfKey(k) ? ' <span class="mute">· ' + esc(personOfKey(k)) + '</span>' : '');
  const cell = n => `<td class="num">${n ? peso(n) : ''}</td>`;
  const monthNav = () => `<div class="month"><button class="ghost small" data-act="mprev">‹</button><strong>${monthLabel(S.month)}</strong><button class="ghost small" data-act="mnext">›</button></div>`;
  const BSUBS = [['overview', 'Overview'], ['accounts', 'Accounts'], ['journal', 'Journal'], ['reports', 'Reports']];

  function viewBooks() {
    const B = S.books, J = journal();
    const subs = `<div class="seg">${BSUBS.map(([k, l]) => `<button data-act="bsub" data-v="${k}" class="${B.sub === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;
    const body = { overview: booksOverview, accounts: booksAccounts, journal: booksJournal, reports: booksReports }[B.sub](J);
    return `<h1>Books</h1>${switcher()}${subs}${body}`;
  }

  function booksOverview(J) {
    const bs = balanceSheet(J), is = incomeStatement(J, S.month), cf = cashFlow(J, S.month);
    const unassigned = bs.assets.filter(a => a.name === 'Unassigned');
    const noAccounts = !(D().accounts || []).length;
    return `${noAccounts ? `<div class="card"><strong>Start your books</strong><p class="mute">Add your money accounts (cash, GCash, bank) with what is in them today. Debts and cards are added in the Debts tab. Then net worth and the reports fill in by themselves.</p><button data-act="bsub" data-v="accounts" style="width:100%">Set opening balances</button></div>` : ''}
      <div class="card"><div class="mute">Net worth</div><div class="big ${bs.netWorth < 0 ? 'neg' : 'pos'}">${peso(bs.netWorth)}</div>
        <div class="grid2" style="margin-top:10px"><div><div class="mute">Money you have</div><strong>${peso(bs.totalAssets)}</strong></div><div><div class="mute">Money you owe</div><strong class="neg">${peso(bs.totalLiabilities)}</strong></div></div></div>
      ${unassigned.length ? `<div class="banner">Some entries use an account that is not in your books (${unassigned.map(a => peso(a.bal)).join(', ')} under "Unassigned"). Add that account under Accounts, or log with an existing one.</div>` : ''}
      ${monthNav()}
      <div class="grid2"><div class="stat"><div class="mute">Income</div><div class="v pos">${peso(is.totalIncome)}</div></div><div class="stat"><div class="mute">Expenses</div><div class="v">${peso(is.totalExpenses)}</div></div>
        <div class="stat"><div class="mute">Profit / (loss)</div><div class="v ${is.net < 0 ? 'neg' : 'pos'}">${peso(is.net)}</div></div><div class="stat"><div class="mute">Cash at month end</div><div class="v">${peso(cf.end)}</div></div></div>
      <p class="mute">${bs.balanced ? '✓ Books balance (assets = liabilities + equity).' : '⚠ Books do not balance. Something is off in the entries.'}</p>`;
  }

  function booksAccounts(J) {
    const bs = balanceSheet(J), isScope = curView();
    const accts = (D().accounts || []).filter(inView), debts = D().debts.filter(inView);
    const bal = balancesOf(J);
    const edit = id => S.books.edit === id ? `<div class="row" style="margin-top:8px"><input id="o_val" type="number" inputmode="decimal" step="0.01" placeholder="Opening balance" style="flex:1"><button class="small" data-act="saveOpen" data-id="${esc(id)}">Save</button></div>` : '';
    const money = accts.map(a => `<div class="item" style="flex-wrap:wrap"><div class="grow"><div class="t">${esc(a.name)}</div><div class="mute">Opening ${peso(a.opening)}${isScope === 'Together' ? ' · ' + esc(a.person) : ''}</div></div><strong>${peso(bal['A|' + a.name + '|' + a.person] || 0)}</strong>
      <button class="small ghost" data-act="editOpen" data-id="${esc(a.id)}" data-t="a">Opening</button><button class="small ghost" data-act="ledger" data-k="${esc('A|' + a.name + '|' + a.person)}">Ledger</button><button class="small ghost" data-act="delAcct" data-id="${esc(a.id)}" aria-label="Remove account">✕</button>
      <div style="width:100%">${edit(a.id)}</div></div>`).join('');
    const owe = debts.map(d => `<div class="item" style="flex-wrap:wrap"><div class="grow"><div class="t">${esc(d.name)}</div><div class="mute">${esc(d.kind)} · opening ${peso(d.original)}${isScope === 'Together' ? ' · ' + esc(d.person) : ''}</div></div><strong class="neg">${peso(bal['L|' + d.name + '|' + d.person] || 0)}</strong>
      <button class="small ghost" data-act="editOpen" data-id="${esc(d.id)}" data-t="d">Opening</button><button class="small ghost" data-act="ledger" data-k="${esc('L|' + d.name + '|' + d.person)}">Ledger</button><div style="width:100%">${edit(d.id)}</div></div>`).join('');
    const plAccts = k => Object.keys(bal).filter(x => x[0] === k).sort();
    return `<h2>Money accounts (assets)</h2><div class="card">${money || '<div class="empty">No accounts yet. Add one below.</div>'}</div>
      <h2>What you owe (liabilities)</h2><div class="card">${owe || '<div class="empty">No debts yet. Add loans and cards in the Debts tab.</div>'}</div>
      <h2>Income &amp; expense accounts</h2><div class="card"><div class="mute">These are created automatically from your categories.</div><div class="chips">${plAccts('I').concat(plAccts('X')).map(k => `<button class="chip" data-act="ledger" data-k="${esc(k)}">${esc(KIND_OF(k).slice(0, 3))}: ${esc(nameOfKey(k))}</button>`).join('') || '<span class="mute">None yet</span>'}</div></div>
      <h2>Add a money account</h2><div class="card"><label for="ac_name">Name</label><input id="ac_name" placeholder="e.g. GCash, BDO Savings, Cash on hand">
      <label for="ac_person">Whose account?</label><select id="ac_person">${['Ryn', 'Paolo', 'Shared'].map(w => `<option ${me() === w ? 'selected' : ''}>${w}</option>`).join('')}</select>
      <label for="ac_open">How much is in it today?</label><input id="ac_open" type="number" inputmode="decimal" step="0.01" placeholder="0.00">
      <p class="mute">This is the opening balance. From here on every entry moves it up or down.</p><button data-act="addAcct" style="width:100%">Add account</button></div>`;
  }

  function booksJournal(J) {
    const B = S.books, keys = Object.keys(balancesOf(J)).sort();
    const sel = `<label for="l_acct">Ledger for account</label><select id="l_acct"><option value="">Choose an account…</option>${keys.map(k => `<option value="${esc(k)}" ${B.acct === k ? 'selected' : ''}>${esc(KIND_OF(k))}: ${esc(nameOfKey(k))}${personOfKey(k) ? ' (' + esc(personOfKey(k)) + ')' : ''}</option>`).join('')}</select>`;
    let led = '';
    if (B.acct && keys.includes(B.acct)) {
      const rows = ledgerOf(J, B.acct);
      led = `<h2>Ledger: ${esc(nameOfKey(B.acct))}</h2><div class="card scroll"><table class="tbl"><tr><th>Date</th><th>Description</th><th class="num">Debit</th><th class="num">Credit</th><th class="num">Balance</th></tr>${rows.map(r => `<tr><td>${r.date === OPEN ? 'Opening' : esc(r.date)}</td><td>${esc(r.memo)}</td>${cell(r.dr)}${cell(r.cr)}<td class="num"><strong>${peso(r.bal)}</strong></td></tr>`).join('')}</table></div>`;
    }
    const recent = J.slice().reverse().slice(0, 60);
    return `<div class="card">${sel}</div>${led}<h2>Journal (latest first)</h2><div class="card scroll">${recent.length ? `<table class="tbl"><tr><th>Date</th><th>Account</th><th class="num">Debit</th><th class="num">Credit</th></tr>${recent.map(e => `<tr class="jh"><td colspan="4"><strong>${e.date === OPEN ? 'Opening' : esc(e.date)}</strong> · ${esc(e.memo)}${curView() === 'Together' ? ' · ' + esc(e.person) : ''}</td></tr>${e.lines.map(l => `<tr><td></td><td class="${l.cr ? 'ind' : ''}">${lbl(l.k)}</td>${cell(l.dr)}${cell(l.cr)}</tr>`).join('')}`).join('')}</table>` : '<div class="empty">No entries yet</div>'}</div>`;
  }

  function booksReports(J) {
    const B = S.books, asOf = monthEnd(S.month);
    const tabs = [['income', 'Income'], ['balance', 'Balance sheet'], ['cash', 'Cash flow'], ['trial', 'Trial balance']];
    const seg = `<div class="seg">${tabs.map(([k, l]) => `<button data-act="rep" data-v="${k}" class="${B.rep === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;
    let out = '';
    const line = (n, v, cls) => `<tr><td>${n}</td><td class="num ${cls || ''}">${peso(v)}</td></tr>`;
    const tot = (n, v) => `<tr class="tot"><td>${n}</td><td class="num">${peso(v)}</td></tr>`;
    if (B.rep === 'income') {
      const r = incomeStatement(J, S.month);
      out = `<table class="tbl"><tr><th colspan="2">Income</th></tr>${r.income.map(([n, v]) => line(esc(n), v)).join('') || '<tr><td class="mute" colspan="2">None</td></tr>'}${tot('Total income', r.totalIncome)}
        <tr><th colspan="2">Expenses</th></tr>${r.expenses.map(([n, v]) => line(esc(n), v)).join('') || '<tr><td class="mute" colspan="2">None</td></tr>'}${tot('Total expenses', r.totalExpenses)}${tot(r.net < 0 ? 'Net loss' : 'Net profit', r.net)}</table>`;
    } else if (B.rep === 'balance') {
      const r = balanceSheet(J, asOf);
      out = `<div class="mute">As of ${esc(asOf)}</div><table class="tbl"><tr><th colspan="2">Assets</th></tr>${r.assets.map(a => line(lbl(a.key), a.bal)).join('') || '<tr><td class="mute" colspan="2">None</td></tr>'}${tot('Total assets', r.totalAssets)}
        <tr><th colspan="2">Liabilities</th></tr>${r.liabilities.map(a => line(lbl(a.key), a.bal)).join('') || '<tr><td class="mute" colspan="2">None</td></tr>'}${tot('Total liabilities', r.totalLiabilities)}
        <tr><th colspan="2">Equity</th></tr>${line('Opening balances', r.openingEquity)}${line('Profit since start', r.earned)}${tot('Total equity', r.equity)}${tot('Liabilities + equity', r.totalLiabilities + r.equity)}</table>
        <p class="mute">${r.balanced ? '✓ Assets equal liabilities plus equity.' : '⚠ Out of balance.'}</p>`;
    } else if (B.rep === 'cash') {
      const r = cashFlow(J, S.month);
      out = `<table class="tbl">${line('Cash at start of month', r.begin)}<tr><th colspan="2">Operating</th></tr>${line('Money received', r.received, 'pos')}${line('Money spent', -r.spent)}<tr><th colspan="2">Debts</th></tr>${line('Loan and card payments', -r.debtPaid)}${tot('Net change in cash', r.change)}${tot('Cash at end of month', r.end)}</table>
        <p class="mute">Cash means your money accounts (cash, e-wallets, bank). Card spending counts as cash out when you pay the card.</p>`;
    } else {
      const r = trialBalance(J, asOf);
      out = `<div class="mute">As of ${esc(asOf)}</div><table class="tbl"><tr><th>Account</th><th class="num">Debit</th><th class="num">Credit</th></tr>${r.rows.map(x => `<tr><td>${esc(x.type.slice(0, 3))}: ${lbl(x.key)}</td>${cell(x.dr)}${cell(x.cr)}</tr>`).join('')}<tr class="tot"><td>Total</td><td class="num">${peso(r.totalDr)}</td><td class="num">${peso(r.totalCr)}</td></tr></table>
        <p class="mute">${r.balanced ? '✓ Debits equal credits.' : '⚠ Debits and credits differ.'}</p>`;
    }
    const csvBtn = `<p></p><button class="ghost" data-act="csvJournal" style="width:100%">Export journal (CSV)</button>`;
    return `${seg}${monthNav()}<div class="card scroll">${out}</div>${csvBtn}`;
  }

  function viewMore() {
    return `<h1>Settings</h1><div class="card">
      <div class="row between"><span>Signed in as</span><strong>${esc(me())}</strong></div>
      <div class="row between" style="margin-top:8px"><span>Queued offline entries</span><strong>${outbox.length}</strong></div>
      <p></p><button class="ghost" data-act="switchme" style="width:100%">Switch person (Ryn / Paolo)</button>
      <p></p><button class="ghost" data-act="sync" style="width:100%">Sync now</button>
      <p></p><button class="ghost" data-act="calsync" style="width:100%">Update due dates in Google Calendar</button>
      <p></p><button class="ghost" data-act="csv" style="width:100%">Export transactions (CSV)</button>
      <p></p><button class="danger" data-act="logout" style="width:100%">Disconnect this device</button></div>
      <p class="mute">Your data lives in your own Google Sheet. This app only talks to your private web-app URL with your access key.</p>`;
  }

  function monthLabel(ym) { return new Date(ym + '-01T00:00:00Z').toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }); }

  const LOGO = '<svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="rgba(255,255,255,.18)"/><path d="M8 22V13M14 22V9M20 22v-7M26 22V11" stroke="#fff" stroke-width="2.6" stroke-linecap="round" fill="none" transform="translate(-2 1)"/></svg>';
  const brandHero = sub => `<div class="hero-login"><div class="logo">${LOGO}</div><h1>Finance Hub</h1><p>${sub}</p></div>`;
  ICON.report = '<svg viewBox="0 0 24 24"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>';
  ICON.journal = '<svg viewBox="0 0 24 24"><rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 8h6M9 12h6M9 16h3"/></svg>';
  ICON.acct = '<svg viewBox="0 0 24 24"><path d="M3 9l9-5 9 5M5 10v8M10 10v8M14 10v8M19 10v8M3 20h18"/></svg>';
  ICON.over = '<svg viewBox="0 0 24 24"><rect x="3" y="3" width="8" height="8" rx="1.5"/><rect x="13" y="3" width="8" height="5" rx="1.5"/><rect x="13" y="11" width="8" height="10" rx="1.5"/><rect x="3" y="14" width="8" height="7" rx="1.5"/></svg>';
  const TITLES = { home: 'Dashboard', add: 'New transaction', bills: 'Bills', debts: 'Debts & loans', books: 'Books', more: 'Settings' };

  function sidebar(tabs) {
    const item = (k, l, extra) => `<button data-act="tab" data-v="${k}" data-t="${k}" class="${S.tab === k && !extra ? 'on' : ''}">${ICON[k]}<span>${l}</span></button>`;
    const sub = ([k, l]) => `<button class="sub ${S.tab === 'books' && S.books.sub === k ? 'on' : ''}" data-act="gobooks" data-v="${k}" data-t="books">${ICON[{ overview: 'over', accounts: 'acct', journal: 'journal', reports: 'report' }[k]]}<span>${l}</span></button>`;
    return `<aside class="side"><div class="logo-row">${LOGO}<div><b>Finance Hub</b><small>Personal books</small></div></div>
      <button class="newbtn" data-act="tab" data-v="add" data-t="add">+ New transaction</button>
      <div class="grp">Overview</div>${item('home', 'Dashboard')}${item('bills', 'Bills')}${isOwner() ? item('debts', 'Debts & loans') : ''}
      <div class="grp">Bookkeeping</div>${BSUBS.map(sub).join('')}
      <div class="grp">Account</div>${item('more', 'Settings')}
      <div class="me"><span class="av">${esc((me() || '?')[0])}</span><div><b>${esc(me())}</b><small><i class="dot ${S.offline ? 'off' : ''}"></i>${S.offline ? 'Offline' : 'Synced'}</small></div></div></aside>`;
  }
  const topbar = () => `<header class="top"><div class="mbrand">${LOGO}<b>Finance Hub</b></div><h2 class="ptitle">${TITLES[S.tab]}${S.tab === 'books' ? ' <span>/ ' + (BSUBS.find(x => x[0] === S.books.sub) || [])[1] + '</span>' : ''}</h2>
    <div class="tools"><button class="small" data-act="sync" title="Sync now">&#8635; Sync</button><button class="small newtop" data-act="tab" data-v="add" data-t="add">+ New</button><span class="av">${esc((me() || '?')[0])}</span></div></header>`;

  function render() {
    const root = $('#app');
    document.body.dataset.tab = (S.url && S.key && S.role) ? S.tab : 'login';
    if (!S.url || !S.key) { root.innerHTML = viewLogin(); return; }
    if (!S.role) { root.innerHTML = viewWho(); return; }
    const views = { home: viewHome, add: viewAdd, bills: viewBills, debts: viewDebts, books: viewBooks, more: viewMore };
    const tabs = [['home', 'Home'], ['add', 'Add'], ['bills', 'Bills'], ...(isOwner() ? [['debts', 'Debts']] : []), ['books', 'Books'], ['more', 'More']];
    root.innerHTML = `<div class="shell">${sidebar(tabs)}<div class="content">${topbar()}<main>` + (S.offline ? '<div class="banner">Offline. Showing saved data.' + (outbox.length ? ` ${outbox.length} entr${outbox.length === 1 ? 'y' : 'ies'} waiting to sync.` : '') + '</div>' : '') +
      (S.loading && !S.data ? '<div class="empty">Loading…</div>' : views[S.tab]()) + '</main></div></div>' +
      `<nav class="bot"><div class="in">${tabs.map(([k, l]) => `<button data-act="tab" data-v="${k}" data-t="${k}" class="${S.tab === k ? 'on' : ''}">${ICON[k]}<span>${l}</span></button>`).join('')}</div></nav>`;
  }

  /* ---------- events ---------- */
  const val = id => { const e = document.getElementById(id); return e ? e.value : ''; };
  const chk = id => { const e = document.getElementById(id); return !!(e && e.checked); };
  function captureForm() {
    if (S.tab !== 'add') return;
    S.form.amount = val('f_amount'); S.form.note = val('f_note'); S.form.date = val('f_date') || today();
    S.form.account = val('f_account');
  }

  document.addEventListener('click', async ev => {
    const el = ev.target.closest('[data-act]'); if (!el) return;
    const a = el.dataset.act, v = el.dataset.v, id = el.dataset.id;
    if (a === 'login') {
      // Forgiving paste: pull the /exec link out of whatever was pasted (spaces, quotes, backticks, extra text)
      const rawUrl = val('lurl'), found = rawUrl.match(/https:\/\/script\.google\.com\/[^\s'"`<>]*?\/exec/);
      const url = found ? found[0] : rawUrl.replace(/[`'"\s]/g, '');
      const key = val('lkey').replace(/[`'"\s]/g, '');
      if (!found && !/^https:\/\/script\.google(usercontent)?\.com\//.test(url)) return toast('Paste the link that starts with https://script.google.com/macros/s/ and ends with /exec');
      if (!key) return toast('Enter your access key');
      S.url = url; S.key = key; LSset('fh_url', url); LSset('fh_key', key); await refresh(); return;
    }
    if (a === 'tab') { captureForm(); S.tab = v; S.open = null; render(); window.scrollTo(0, 0); return; }
    if (a === 'mprev') { S.month = addMonths(S.month, -1); return render(); }
    if (a === 'mnext') { S.month = addMonths(S.month, 1); return render(); }
    if (a === 'type') { captureForm(); S.form.type = v; S.form.category = ''; return render(); }
    if (a === 'iam') { S.role = v; S.view = v; LSset('fh_role', v); LSset('fh_view', v); await refresh(); return; }
    if (a === 'switchme') { S.role = ''; S.view = ''; try { localStorage.removeItem('fh_role'); localStorage.removeItem('fh_view'); } catch (e) {} return render(); }
    if (a === 'view') { captureForm(); S.view = v; LSset('fh_view', v); return render(); }
    if (a === 'who') { captureForm(); S.form.person = v; return render(); }
    if (a === 'cat') { captureForm(); S.form.category = v; return render(); }
    if (a === 'saveTx') {
      captureForm();
      const amount = num(S.form.amount);
      if (amount <= 0) return toast('Enter an amount');
      const tx = { id: uid(), date: S.form.date || today(), type: S.form.type, category: S.form.category || 'Other', amount, account: S.form.account || 'Cash', note: (S.form.note || '').trim(), person: S.form.person || me() };
      S.form = { type: S.form.type, category: '', person: S.form.person, date: today() };
      await queuedWrite('addTransaction', tx, () => { D().transactions.push(Object.assign({}, tx, { by: S.role })); if (!S.data) S.data = D(); });
      S.tab = 'home'; S.month = ymOf(tx.date); render(); return;
    }
    if (a === 'payBill') { el.disabled = true; await onlineWrite('payBill', { id, month: el.dataset.m, date: today() }, 'Marked paid and logged'); return; }
    if (a === 'delBill') { if (confirm('Remove this bill? Past payments stay in your history.')) await onlineWrite('deactivateBill', { id }, 'Bill removed'); return; }
    if (a === 'addBill') {
      const name = val('b_name').trim(); if (!name) return toast('Enter a bill name'); if (num(val('b_amount')) <= 0) return toast('Enter the amount');
      const ok = await onlineWrite('addBill', { name, amount: val('b_amount'), dueDay: val('b_day'), category: val('b_cat'), person: val('b_person'), paidThisMonth: chk('b_paid') }, 'Bill added');
      if (ok) render(); return;
    }
    if (a === 'addDebt') {
      const name = val('d_name').trim(); if (!name) return toast('Enter a name'); if (num(val('d_orig')) <= 0) return toast('Enter the current balance');
      await onlineWrite('addDebt', { name, kind: val('d_kind'), person: val('d_person'), original: val('d_orig'), rate: val('d_rate'), minPayment: val('d_min'), dueDay: val('d_day'), dueDate: val('d_due') }, 'Debt added'); return;
    }
    if (a === 'openPay') { S.open = { debtId: id, kind: el.dataset.k }; return render(); }
    if (a === 'savePay') {
      if (num(val('p_amount')) <= 0) return toast('Enter an amount');
      await onlineWrite('addPayment', { debtId: S.open.debtId, kind: S.open.kind, amount: val('p_amount'), note: val('p_note'), account: val('p_account'), date: today() }, 'Saved'); return;
    }
    if (a === 'gobooks') { S.tab = 'books'; S.books.sub = v; S.books.edit = ''; render(); window.scrollTo(0, 0); return; }
    if (a === 'bsub') { S.books.sub = v; S.books.edit = ''; render(); window.scrollTo(0, 0); return; }
    if (a === 'rep') { S.books.rep = v; return render(); }
    if (a === 'ledger') { S.books.acct = el.dataset.k; S.books.sub = 'journal'; render(); window.scrollTo(0, 0); return; }
    if (a === 'editOpen') { S.books.edit = S.books.edit === id ? '' : id; S.books.editType = el.dataset.t; return render(); }
    if (a === 'saveOpen') {
      const o = val('o_val'); if (o === '' || !isFinite(Number(o))) return toast('Enter the opening balance');
      const body = S.books.editType === 'd' ? { debtId: id, opening: o } : { accountId: id, opening: o };
      S.books.edit = ''; await onlineWrite('setOpening', body, 'Opening balance updated'); return;
    }
    if (a === 'addAcct') {
      const name = val('ac_name').trim(); if (!name) return toast('Enter an account name');
      const o = val('ac_open'); if (o !== '' && !isFinite(Number(o))) return toast('Enter a number for the balance');
      await onlineWrite('addAccount', { name, person: val('ac_person'), opening: o || 0 }, 'Account added'); return;
    }
    if (a === 'delAcct') { if (confirm('Remove this account from your books? Past entries that used it will show under Unassigned.')) await onlineWrite('deactivateAccount', { id }, 'Account removed'); return; }
    if (a === 'csvJournal') {
      const rows = [['date', 'person', 'description', 'account', 'debit', 'credit']];
      journal().forEach(e => e.lines.forEach(l => rows.push([e.date === OPEN ? 'opening' : e.date, e.person, e.memo, KIND_OF(l.k) + ': ' + nameOfKey(l.k), l.dr || '', l.cr || ''])));
      const safe = c => { c = String(c == null ? '' : c); if (/^[=+\-@]/.test(c)) c = "'" + c; return '"' + c.replace(/"/g, '""') + '"'; };
      const blob = new Blob([rows.map(r => r.map(safe).join(',')).join('\n')], { type: 'text/csv' });
      const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = 'journal.csv'; link.click(); return;
    }
    if (a === 'calsync') { el.disabled = true; await onlineWrite('syncCalendar', {}, 'Calendar updated: Finance Hub Due Dates'); return; }
    if (a === 'sync') { await refresh(); toast(S.offline ? 'Still offline' : 'Synced'); return; }
    if (a === 'logout') { if (confirm('Disconnect this device? Your data stays in the Google Sheet.')) logout(); return; }
    if (a === 'csv') {
      const rows = [['date', 'type', 'category', 'amount', 'account', 'note', 'person']].concat(D().transactions.map(t => [t.date, t.type, t.category, t.amount, t.account, t.note, t.person]));
      const safe = c => { c = String(c == null ? '' : c); if (/^[=+\-@]/.test(c)) c = "'" + c; return '"' + c.replace(/"/g, '""') + '"'; };
      const blob = new Blob([rows.map(r => r.map(safe).join(',')).join('\n')], { type: 'text/csv' });
      const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = 'transactions.csv'; link.click(); return;
    }
  });

  document.addEventListener('change', ev => { if (ev.target.id === 'l_acct') { S.books.acct = ev.target.value; render(); } });
  window.addEventListener('online', () => refresh(true));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(true); });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  // One-tap setup link: https://.../finance-hub/#k=<key>   (the longer #u=<url>&k=<key> form still works)
  // The backend address is not a secret on its own: every request still needs the key.
  const DEFAULT_URL = 'https://script.google.com/macros/s/AKfycbzsBGPONrREFg1odZS4misRkC8AR98S0p_hOkwJrS7reOx6EFZacS3DUfQOIRBycUaY/exec';
  (function () {
    const h = location.hash.slice(1); if (!h) return;
    const q = new URLSearchParams(h), k = (q.get('k') || '').replace(/[^A-Za-z0-9]/g, '');
    const u = q.get('u') || DEFAULT_URL;
    if (u && k && /^https:\/\/script\.google\.com\//.test(u)) {
      S.url = u; S.key = k; S.data = null;
      LSset('fh_url', u); LSset('fh_key', k);
      try { localStorage.removeItem('fh_cache'); } catch (e) {}
    }
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
  })();
  render(); if (S.url && S.key && S.role) refresh(true);
})();
