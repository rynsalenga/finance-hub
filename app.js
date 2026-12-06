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

if (typeof module !== 'undefined') module.exports = { summarize, debtBalance, payoffMonths, nextBill, monthlySeries, addMonths, dueDateOf, daysBetween, peso };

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
    form: { type: 'expense', category: '', shared: false, date: nowLocal() }, open: null
  };
  try { S.data = JSON.parse(LS('fh_cache') || 'null'); } catch (e) {}
  let outbox = []; try { outbox = JSON.parse(LS('fh_outbox') || '[]'); } catch (e) {}
  const saveOutbox = () => LSset('fh_outbox', JSON.stringify(outbox));
  const uid = () => Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
  const $ = s => document.querySelector(s);
  const D = () => S.data || { transactions: [], bills: [], debts: [], payments: [], today: nowLocal() };
  const today = () => nowLocal();
  const isOwner = () => true;                       // both people have full access
  const me = () => S.role || 'Ryn';
  const VIEWS = ['Ryn', 'Paolo', 'Together'];
  const curView = () => (VIEWS.includes(S.view) ? S.view : (S.role || 'Together'));
  const inView = r => curView() === 'Together' || r.person === curView();
  const scoped = () => { const d = D(); return { today: d.today, all: d, transactions: d.transactions.filter(inView), bills: d.bills.filter(inView), debts: d.debts.filter(inView), payments: d.payments }; };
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
    more: '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/></svg>'
  };

  function viewWho() {
    return `<div class="login"><h1>Who is using this device?</h1>
      <p class="mute">I'll remember this on this device. You can switch later in More.</p>
      <div class="grid2"><button data-act="iam" data-v="Ryn" style="padding:22px;font-size:18px">I'm Ryn</button><button data-act="iam" data-v="Paolo" style="padding:22px;font-size:18px">I'm Paolo</button></div></div>`;
  }

  function viewLogin() {
    return `<div class="login"><h1>Finance Hub</h1>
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
    return `${switcher()}<div class="month"><button class="ghost small" data-act="mprev">‹</button><strong>${monthLabel(S.month)}</strong><button class="ghost small" data-act="mnext">›</button></div>
      <div class="grid2">
        <div class="stat"><div class="mute">Income</div><div class="v pos">${peso(s.income)}</div></div>
        <div class="stat"><div class="mute">Spending</div><div class="v">${peso(s.spending)}</div></div>
        ${isOwner() ? `<div class="stat"><div class="mute">Debt payments</div><div class="v">${peso(s.debtPaid)}</div></div>
        <div class="stat"><div class="mute">Left (cash basis)</div><div class="v ${s.left < 0 ? 'neg' : 'pos'}">${peso(s.left)}</div></div>` : ''}
      </div>
      ${s.cardSpend ? `<p class="mute">Includes ${peso(s.cardSpend)} on credit cards, counted as cash out when you pay the card.</p>` : ''}
      <h2>Upcoming bills</h2><div class="card">${up.length ? up.map(x => billRow(x.b, x.n, false)).join('') : '<div class="empty">Nothing due in the next 14 days</div>'}</div>
      <h2>Where it went</h2><div class="card">${cats.length ? cats.map(([c, v]) => `<div style="margin-bottom:10px"><div class="row between"><span>${esc(c)}</span><strong>${peso(v)}</strong></div><div class="bar"><i style="width:${(v / top) * 100}%"></i></div></div>`).join('') : '<div class="empty">No spending logged this month</div>'}</div>
      <h2>Last 6 months</h2><div class="card"><svg class="chart" viewBox="0 0 660 134" role="img" aria-label="Income and spending, last six months">${bars}</svg>
      <div class="row mute" style="gap:14px"><span><i style="display:inline-block;width:10px;height:10px;background:#0f766e;border-radius:3px"></i> Income</span><span><i style="display:inline-block;width:10px;height:10px;background:#e0a458;border-radius:3px"></i> Spending</span></div></div>
      <h2>Recent</h2><div class="card">${recent.length ? recent.map(txRow).join('') : '<div class="empty">No entries yet. Tap Add.</div>'}</div>`;
  }

  function txRow(t) {
    const sign = t.type === 'income' ? '+' : '-';
    return `<div class="item"><div class="grow"><div class="t">${esc(t.note || t.category)}</div><div class="mute">${esc(t.date)} · ${esc(t.category)}${t.account ? ' · ' + esc(t.account) : ''}${curView() === 'Together' && t.person ? ' · ' + esc(t.person) : ''}</div></div>
      <strong class="${t.type === 'income' ? 'pos' : ''}">${sign}${peso(t.amount).replace('-', '')}</strong></div>`;
  }

  function viewAdd() {
    const f = S.form, cats = f.type === 'income' ? INCOME_CATS : EXPENSE_CATS;
    const accounts = ['Cash', 'GCash', 'Bank', ...D().debts.filter(x => x.kind === 'Credit Card').map(x => x.name)];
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
        return `<div class="card"><div class="row between"><div class="grow"><div class="t" style="font-weight:700">${esc(x.name)}</div><div class="mute">${esc(x.kind)}${curView() === 'Together' && x.person ? ' · ' + esc(x.person) : ''} · due day ${esc(x.dueDay)}${num(x.rate) ? ' · ' + num(x.rate) + '% p.a.' : ''}</div></div><div style="text-align:right"><div class="big" style="font-size:20px">${peso(bal)}</div></div></div>
          <p></p><div class="bar ${x.kind === 'Credit Card' ? 'red' : ''}"><i style="width:${x.kind === 'Credit Card' ? Math.min(100, Math.max(0, bal / Math.max(1, num(x.original)) * 100)) : pct}%"></i></div>
          <div class="mute" style="margin-top:6px">${esc(eta)}</div>
          <div class="row" style="margin-top:10px"><button class="small" data-act="openPay" data-id="${esc(x.id)}" data-k="payment">Log payment</button>${x.kind === 'Credit Card' || x.kind === 'Loan' ? `<button class="small ghost" data-act="openPay" data-id="${esc(x.id)}" data-k="charge">Add charge</button>` : ''}</div>
          ${open ? `<div style="margin-top:10px"><label>${S.open.kind === 'charge' ? 'Charge' : 'Payment'} amount</label><input id="p_amount" type="number" inputmode="decimal" step="0.01"><label>Note (optional)</label><input id="p_note"><p></p><button data-act="savePay" style="width:100%">Save ${S.open.kind}</button></div>` : ''}</div>`;
      }).join('') || '<div class="card empty">No debts yet. Add your loans, tuition balance and credit cards below.</div>'}
      <h2>Add a debt</h2><div class="card"><label for="d_name">Name</label><input id="d_name" placeholder="e.g. BDO Credit Card">
      <label for="d_person">Whose debt?</label><select id="d_person">${['Ryn', 'Paolo', 'Shared'].map(w => `<option ${me() === w ? 'selected' : ''}>${w}</option>`).join('')}</select>
      <label for="d_kind">Type</label><select id="d_kind">${DEBT_KINDS.map(k => `<option>${k}</option>`).join('')}</select>
      <div class="grid2"><div><label for="d_orig">Current balance</label><input id="d_orig" type="number" inputmode="decimal" step="0.01"></div><div><label for="d_rate">Interest % per year</label><input id="d_rate" type="number" step="0.01" value="0"></div>
      <div><label for="d_min">Monthly payment</label><input id="d_min" type="number" inputmode="decimal" step="0.01"></div><div><label for="d_day">Due day</label><input id="d_day" type="number" min="1" max="31" value="1"></div></div>
      <p class="mute">For credit cards, put the card name in "Paid with" when logging spending and the balance updates automatically.</p>
      <button data-act="addDebt" style="width:100%">Add debt</button></div>`;
  }

  function viewMore() {
    return `<h1>Settings</h1><div class="card">
      <div class="row between"><span>Signed in as</span><strong>${esc(me())}</strong></div>
      <div class="row between" style="margin-top:8px"><span>Queued offline entries</span><strong>${outbox.length}</strong></div>
      <p></p><button class="ghost" data-act="switchme" style="width:100%">Switch person (Ryn / Paolo)</button>
      <p></p><button class="ghost" data-act="sync" style="width:100%">Sync now</button>
      <p></p><button class="ghost" data-act="csv" style="width:100%">Export transactions (CSV)</button>
      <p></p><button class="danger" data-act="logout" style="width:100%">Disconnect this device</button></div>
      <p class="mute">Your data lives in your own Google Sheet. This app only talks to your private web-app URL with your access key.</p>`;
  }

  function monthLabel(ym) { return new Date(ym + '-01T00:00:00Z').toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }); }

  function render() {
    const root = $('#app');
    if (!S.url || !S.key) { root.innerHTML = viewLogin(); return; }
    if (!S.role) { root.innerHTML = viewWho(); return; }
    const views = { home: viewHome, add: viewAdd, bills: viewBills, debts: viewDebts, more: viewMore };
    const tabs = [['home', 'Home'], ['add', 'Add'], ['bills', 'Bills'], ...(isOwner() ? [['debts', 'Debts']] : []), ['more', 'More']];
    root.innerHTML = (S.offline ? '<div class="banner">Offline. Showing saved data.' + (outbox.length ? ` ${outbox.length} entr${outbox.length === 1 ? 'y' : 'ies'} waiting to sync.` : '') + '</div>' : '') +
      (S.loading && !S.data ? '<div class="empty">Loading…</div>' : views[S.tab]()) +
      `<nav><div class="in">${tabs.map(([k, l]) => `<button data-act="tab" data-v="${k}" class="${S.tab === k ? 'on' : ''}">${ICON[k]}<span>${l}</span></button>`).join('')}</div></nav>`;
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
      await onlineWrite('addDebt', { name, kind: val('d_kind'), person: val('d_person'), original: val('d_orig'), rate: val('d_rate'), minPayment: val('d_min'), dueDay: val('d_day') }, 'Debt added'); return;
    }
    if (a === 'openPay') { S.open = { debtId: id, kind: el.dataset.k }; return render(); }
    if (a === 'savePay') {
      if (num(val('p_amount')) <= 0) return toast('Enter an amount');
      await onlineWrite('addPayment', { debtId: S.open.debtId, kind: S.open.kind, amount: val('p_amount'), note: val('p_note'), date: today() }, 'Saved'); return;
    }
    if (a === 'sync') { await refresh(); toast(S.offline ? 'Still offline' : 'Synced'); return; }
    if (a === 'logout') { if (confirm('Disconnect this device? Your data stays in the Google Sheet.')) logout(); return; }
    if (a === 'csv') {
      const rows = [['date', 'type', 'category', 'amount', 'account', 'note', 'person']].concat(D().transactions.map(t => [t.date, t.type, t.category, t.amount, t.account, t.note, t.person]));
      const safe = c => { c = String(c == null ? '' : c); if (/^[=+\-@]/.test(c)) c = "'" + c; return '"' + c.replace(/"/g, '""') + '"'; };
      const blob = new Blob([rows.map(r => r.map(safe).join(',')).join('\n')], { type: 'text/csv' });
      const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = 'transactions.csv'; link.click(); return;
    }
  });

  window.addEventListener('online', () => refresh(true));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(true); });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  // One-tap setup link: https://.../finance-hub/#u=<encoded /exec url>&k=<key>
  (function () {
    const h = location.hash.slice(1); if (!h) return;
    const q = new URLSearchParams(h), u = q.get('u'), k = (q.get('k') || '').replace(/[^A-Za-z0-9]/g, '');
    if (u && k && /^https:\/\/script\.google\.com\//.test(u)) {
      S.url = u; S.key = k; S.data = null;
      LSset('fh_url', u); LSset('fh_key', k);
      try { localStorage.removeItem('fh_cache'); } catch (e) {}
    }
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
  })();
  render(); if (S.url && S.key && S.role) refresh(true);
})();
