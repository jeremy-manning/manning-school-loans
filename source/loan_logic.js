/* ==================================================================
   LOAN LOGIC — pure functions, no page and no database.
   Loaded by the page (inlined by build_static.py) and by the tests.
   ================================================================== */
const round2 = n => Math.round(n * 100) / 100;
const ceil2 = n => Math.ceil(round2(n * 100)) / 100;
const pad = n => String(n).padStart(2, '0');
function localISO(ts){ const d = ts ? new Date(ts) : new Date(); return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`; }
const todayISO = () => localISO();
const ym = iso => iso.slice(0, 7);

/* "1,250.50", "$40" -> number; anything else -> NaN */
function parseMoney(s){
  const t = String(s ?? '').replace(/[$,\s]/g, '');
  return /^\d+(\.\d{0,2})?$|^\.\d{1,2}$/.test(t) ? round2(Number(t)) : NaN;
}

/* ---------- semesters (Fall & Spring only) ---------- */
const termRank = t => { const [y, s] = t.split('-'); return Number(y) * 2 + (s === 'FA' ? 1 : 0); };
const termFromRank = r => `${Math.floor(r / 2)}-${r % 2 ? 'FA' : 'SP'}`;
const termLabel = t => (t.endsWith('FA') ? 'Fall ' : 'Spring ') + t.slice(0, 4);
function currentTerm(today = todayISO()){ return `${today.slice(0, 4)}-${Number(today.slice(5, 7)) <= 6 ? 'SP' : 'FA'}`; }
function termsFor(b){ const g = termRank(b.grad_term); return Array.from({length: 8}, (_, i) => termFromRank(g - 7 + i)); } // four school years
/* Semesters a borrower can still ask for: this one through graduation. A
   semester that has ended is closed to new requests (a parent can still
   record money that was given for it). */
function requestableTerms(b, today = todayISO()){
  const now = termRank(currentTerm(today));
  return termsFor(b).filter(t => termRank(t) >= now);
}
/* Semesters worth showing: the ones still open, plus any past one that has
   money recorded or requested against it. Empty past semesters are left out. */
function visibleTerms(b, txns, today = todayISO()){
  const now = termRank(currentTerm(today));
  const used = new Set(txns.filter(t => t.borrower_id === b.id && t.kind === 'draw' && isLive(t) && t.term).map(t => t.term));
  const all = new Set([...termsFor(b), ...used]);
  return [...all].filter(t => termRank(t) >= now ? termRank(t) <= termRank(b.grad_term) || used.has(t) : used.has(t))
                 .sort((x, y) => termRank(x) - termRank(y));
}

/* Entries that count toward limits and schedules: approved, or still waiting. */
const isLive = t => t.status === 'approved' || t.status === 'pending';

function termUse(b, txns, term, excludeId){
  let approved = 0, pending = 0;
  for (const t of txns) {
    if (t.borrower_id !== b.id || t.kind !== 'draw' || t.term !== term || t.id === excludeId) continue;
    if (t.status === 'approved') approved += Number(t.amount);
    else if (t.status === 'pending') pending += Number(t.amount);
  }
  return {approved, pending, left: round2(Number(b.semester_cap) - approved - pending)};
}
function capError(b, txns, term, amount, excludeId, fmt = n => '$' + n){
  if (termRank(term) > termRank(b.grad_term)) return 'That semester is after graduation.';
  const u = termUse(b, txns, term, excludeId);
  if (amount > u.left + 0.001) return `That's over the ${fmt(b.semester_cap)} limit for ${termLabel(term)}. Only ${fmt(Math.max(u.left, 0))} is left.`;
  return null;
}

/* ---------- the loan math (no interest) ---------- */
function computeLoan(b, txns){
  let borrowed = 0, paid = 0, reduced = 0;
  for (const t of txns) {
    if (t.borrower_id !== b.id || t.status !== 'approved') continue;
    const amt = Number(t.amount);
    if (t.kind === 'draw') borrowed += amt; else if (t.kind === 'payment') paid += amt; else reduced += amt;
  }
  return { borrowed, paid, reduced, balance: round2(borrowed - paid - reduced) };
}

/* ---------- payment plans ----------
   A plan is either "pay $X a month" or "pay it off by a certain month".
   Payments fall due monthly, starting on plan.first_due.

   What is still owed always comes from the live balance, so the schedule
   follows new borrowing and payments on its own. Which payment is NEXT is
   worked out by walking the due dates in order and paying them off, oldest
   first, with the money paid since the plan was saved:

     * a payment covers an installment only if it is big enough; a smaller
       one is carried forward as credit toward that installment
     * a late payment covers the installment it is late for, not the next one
     * a missed installment stays "past due" until it is paid

   Payments still waiting for a parent's approval count as paid. */
function addMonths(iso, k, day){
  const [y, m] = iso.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + k, 1)), Y = t.getUTCFullYear(), M = t.getUTCMonth();
  const last = new Date(Date.UTC(Y, M + 1, 0)).getUTCDate();
  return `${Y}-${pad(M + 1)}-${pad(Math.min(day, last))}`;
}

function planSchedule(b, plan, txns, today = todayISO()){
  const mine = txns.filter(t => t.borrower_id === b.id);
  const L = computeLoan(b, txns);
  const pendingPay = round2(mine.filter(t => t.kind === 'payment' && t.status === 'pending').reduce((s, t) => s + Number(t.amount), 0));
  const bal = round2(L.balance - pendingPay);

  const day = Number(plan.first_due.slice(8, 10));
  const due = k => addMonths(plan.first_due, k, day);
  const A = Number(plan.monthly_amount);
  let N = 0;                                   // 'by_date': how many payments the plan has
  if (plan.mode === 'by_date') { while (N < 600 && ym(due(N)) <= ym(plan.end_date)) N++; N = Math.max(N, 1); }

  // Payments made since the plan was saved go toward its installments.
  const savedOn = localISO(plan.updated_at), savedAt = Date.parse(plan.updated_at);
  const towardPlan = t => t.kind === 'payment' && isLive(t) &&
    (t.txn_date > savedOn || (t.txn_date === savedOn && !(Date.parse(t.created_at) < savedAt)));
  let credit = round2(mine.filter(towardPlan).reduce((s, t) => s + Number(t.amount), 0));
  const paidBefore = mine.filter(t => t.kind === 'payment' && isLive(t) && !towardPlan(t)).reduce((s, t) => s + Number(t.amount), 0);
  // What was owed as of a date, before any of the plan's own payments.
  const owedAsOf = d => round2(mine.reduce((s, t) => {
    if (t.status !== 'approved' || t.kind === 'payment' || (d < today && t.txn_date > d)) return s;
    return s + (t.kind === 'draw' ? 1 : -1) * Number(t.amount);
  }, 0) - paidBefore);

  let next = null, covered = 0;
  for (let k = 0; k < 600; k++) {
    const d = due(k), owed = round2(owedAsOf(d) - covered);
    if (owed <= 0.005) { if (d >= today) break; continue; }       // nothing was owed on that date
    const inst = plan.mode === 'amount' ? Math.min(A, owed)
               : k < N - 1 ? Math.min(ceil2(owed / (N - k)), owed) : owed;
    if (credit >= inst - 0.005) { credit = round2(credit - inst); covered = round2(covered + inst); continue; }
    next = {k, date: d, amount: round2(inst - credit)};
    break;
  }

  const rows = [];
  if (bal > 0.005 && next) {
    let r = bal;
    const first = round2(Math.min(next.amount, r));
    r = round2(r - first);
    rows.push({date: next.date, amount: first, left: r});
    if (plan.mode === 'amount') {
      for (let k = next.k + 1; r > 0.005 && rows.length < 600; k++) {
        const amt = round2(Math.min(A, r)); r = round2(r - amt);
        rows.push({date: due(k), amount: amt, left: r});
      }
    } else {
      const dates = []; for (let k = next.k + 1; k < N; k++) dates.push(due(k));
      if (!dates.length) { rows[0].amount = round2(first + r); rows[0].left = 0; }   // at or past the payoff date: it's all due
      else {
        const per = ceil2(r / dates.length);
        dates.forEach((dt, i) => { const amt = round2(i === dates.length - 1 ? r : Math.min(per, r)); r = round2(r - amt); if (amt > 0.005) rows.push({date: dt, amount: amt, left: r}); });
      }
    }
  }
  const late = rows.filter(x => x.date < today);
  return { bal, pendingPay, rows, next: rows[0] || null,
           overdue: late.length > 0, behind: late.length,
           pastDue: round2(late.reduce((s, x) => s + x.amount, 0)) };
}

if (typeof module !== 'undefined') module.exports = {
  round2, parseMoney, localISO, todayISO, termRank, termFromRank, termLabel, currentTerm, termsFor,
  requestableTerms, visibleTerms,
  termUse, capError, computeLoan, addMonths, planSchedule, isLive,
};
