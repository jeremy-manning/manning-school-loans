// Dependency-free tests for loan_logic.js:  node test_logic.js
const L = require('./loan_logic.js');
let failed = 0, passed = 0;
function eq(name, got, want){
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) passed++; else { failed++; console.log(`FAIL ${name}\n   got  ${g}\n   want ${w}`); }
}
const b = {id:'k', semester_cap:5000, grad_term:'2028-SP'};
let n = 0;
const t = (kind, amount, d, status='approved', extra={}) =>
  ({id:'t'+(++n), borrower_id:'k', kind, amount, txn_date:d, status, created_at:d+'T15:00:00Z', ...extra});
const brief = S => ({next:S.next && S.next.date, amt:S.next && S.next.amount, overdue:S.overdue, behind:S.behind, n:S.rows.length});
const total = S => L.round2(S.rows.reduce((s, r) => s + r.amount, 0));

// ---- money parsing
eq('money plain', L.parseMoney('250'), 250);
eq('money formatted', L.parseMoney('$1,250.50'), 1250.5);
eq('money junk', Number.isNaN(L.parseMoney('12abc')), true);
eq('money 3 decimals', Number.isNaN(L.parseMoney('1.234')), true);
eq('money empty', Number.isNaN(L.parseMoney('')), true);

// ---- semesters
eq('spring', L.currentTerm('2027-06-30'), '2027-SP');
eq('fall', L.currentTerm('2027-07-01'), '2027-FA');
eq('four school years', L.termsFor(b), ['2024-FA','2025-SP','2025-FA','2026-SP','2026-FA','2027-SP','2027-FA','2028-SP']);

// ---- which semesters are offered and shown (graduating Spring 2028; "today" is Dec 2026)
eq('a borrower can ask for this semester onward', L.requestableTerms(b, '2026-12-18'), ['2026-FA','2027-SP','2027-FA','2028-SP']);
eq('nothing to ask for after graduation', L.requestableTerms(b, '2028-07-01'), []);
eq('empty past semesters are hidden', L.visibleTerms(b, [], '2026-12-18'), ['2026-FA','2027-SP','2027-FA','2028-SP']);
const pastData = [{id:'p1', borrower_id:'k', kind:'draw', amount:4000, term:'2025-SP', status:'approved', txn_date:'2025-01-08'},
                  {id:'p2', borrower_id:'k', kind:'draw', amount:900, term:'2025-FA', status:'rejected', txn_date:'2025-08-20'},
                  {id:'p3', borrower_id:'k', kind:'draw', amount:700, term:'2024-FA', status:'voided', txn_date:'2024-08-20'},
                  {id:'p4', borrower_id:'other', kind:'draw', amount:500, term:'2026-SP', status:'approved', txn_date:'2026-01-08'}];
eq('a past semester with money against it is shown', L.visibleTerms(b, pastData, '2026-12-18'), ['2025-SP','2026-FA','2027-SP','2027-FA','2028-SP']);
eq('after graduation only semesters with loans remain', L.visibleTerms(b, pastData, '2028-07-01'), ['2025-SP']);
eq('after graduation with no loans, nothing is shown', L.visibleTerms(b, [], '2028-07-01'), []);

// ---- semester limit
const draws = [t('draw',3000,'2026-08-18','approved',{term:'2026-FA'}), t('draw',1500,'2026-12-10','pending',{term:'2026-FA'}),
               t('draw',900,'2026-09-01','rejected',{term:'2026-FA'}), t('draw',700,'2026-09-02','voided',{term:'2026-FA'})];
eq('term use ignores rejected and removed', L.termUse(b, draws, '2026-FA'), {approved:3000, pending:1500, left:500});
eq('within limit', L.capError(b, draws, '2026-FA', 500), null);
eq('over limit', /over the/.test(L.capError(b, draws, '2026-FA', 500.01)), true);
eq('after graduation', L.capError(b, draws, '2028-FA', 100), 'That semester is after graduation.');

// ---- balance
const mix = [t('draw',1000,'2026-08-01'), t('payment',100,'2026-09-01'), t('adjustment',50,'2026-09-02'),
             t('payment',75,'2026-09-03','pending'), t('payment',60,'2026-09-04','rejected'), t('draw',400,'2026-09-05','voided')];
eq('balance counts approved only', L.computeLoan(b, mix), {borrowed:1000, paid:100, reduced:50, balance:850});

// ---- payment plans: $100 a month from Jan 15, $1,000 owed
const plan = {mode:'amount', monthly_amount:100, first_due:'2027-01-15', updated_at:'2026-12-18T17:00:00Z'};
const base = [t('draw',1000,'2026-08-01')];
const S = (today, txns, p = plan) => L.planSchedule(b, p, txns, today);

eq('before first payment', brief(S('2026-12-20', base)), {next:'2027-01-15', amt:100, overdue:false, behind:0, n:10});

const onTime = [...base, t('payment',100,'2027-01-14')];
eq('paid on time: next is Feb', brief(S('2027-01-14', onTime)), {next:'2027-02-15', amt:100, overdue:false, behind:0, n:9});
eq('paid on time: Feb turns past due if missed', brief(S('2027-02-16', onTime)), {next:'2027-02-15', amt:100, overdue:true, behind:1, n:9});

const late = [...base, t('payment',100,'2027-01-20')];
eq('late Jan payment covers Jan', brief(S('2027-01-21', late)), {next:'2027-02-15', amt:100, overdue:false, behind:0, n:9});
eq('late Jan payment does NOT also cover Feb', brief(S('2027-02-01', late)), {next:'2027-02-15', amt:100, overdue:false, behind:0, n:9});
eq('...and Feb goes past due', brief(S('2027-02-16', late)), {next:'2027-02-15', amt:100, overdue:true, behind:1, n:9});

eq('missed Jan stays past due into Feb', brief(S('2027-02-01', base)), {next:'2027-01-15', amt:100, overdue:true, behind:1, n:10});
eq('two missed', brief(S('2027-02-16', base)), {next:'2027-01-15', amt:100, overdue:true, behind:2, n:10});
eq('two missed: past-due amount', S('2027-02-16', base).pastDue, 200);

const small = [...base, t('payment',50,'2026-12-19')];
eq('a part payment is credit, not a full installment', brief(S('2026-12-20', small)), {next:'2027-01-15', amt:50, overdue:false, behind:0, n:10});
eq('schedule always adds up to the balance', total(S('2026-12-20', small)), 950);

const ahead = [...base, t('payment',250,'2027-01-10')];
eq('paying ahead covers later installments', brief(S('2027-01-11', ahead)), {next:'2027-03-15', amt:50, overdue:false, behind:0, n:8});

const waiting = [...base, t('payment',100,'2027-01-14','pending')];
eq('a payment waiting for approval counts', brief(S('2027-01-16', waiting)), {next:'2027-02-15', amt:100, overdue:false, behind:0, n:9});
const refused = [...base, t('payment',100,'2027-01-14','rejected')];
eq('a rejected payment does not', brief(S('2027-01-16', refused)), {next:'2027-01-15', amt:100, overdue:true, behind:1, n:10});

const earlier = [...base, t('payment',100,'2026-12-01')];
eq('a payment from before the plan lowers the balance only', brief(S('2026-12-20', earlier)), {next:'2027-01-15', amt:100, overdue:false, behind:0, n:9});
const sameDayBefore = [...base, t('payment',100,'2026-12-18','approved',{created_at:'2026-12-18T16:00:00Z'})];
eq('same day, entered before the plan was saved', brief(S('2026-12-20', sameDayBefore)).next, '2027-01-15');
const sameDayAfter = [...base, t('payment',100,'2026-12-18','approved',{created_at:'2026-12-18T18:00:00Z'})];
eq('same day, entered after the plan was saved', brief(S('2026-12-20', sameDayAfter)).next, '2027-02-15');

const borrowedMore = [...onTime, t('draw',500,'2027-02-01')];
eq('new borrowing extends the schedule', brief(S('2027-02-02', borrowedMore)), {next:'2027-02-15', amt:100, overdue:false, behind:0, n:14});
eq('...and still adds up', total(S('2027-02-02', borrowedMore)), 1400);

const paidOff = [...base, t('payment',1000,'2027-01-10')];
eq('paid off', brief(S('2027-01-11', paidOff)), {next:null, amt:null, overdue:false, behind:0, n:0});

eq('day 31 falls back to month end', brief(S('2027-02-10', [...base, t('payment',100,'2027-01-31')], {...plan, first_due:'2027-01-31'})).next, '2027-02-28');

// ---- payment plans: pay $1,000 off in 3 payments, Jan–Mar
const p3 = {mode:'by_date', end_date:'2027-03-15', first_due:'2027-01-15', updated_at:'2026-12-18T17:00:00Z'};
eq('by date: three payments', S('2026-12-20', base, p3).rows.map(r => r.amount), [333.34, 333.33, 333.33]);
const p3paid = [...base, t('payment',333.34,'2027-01-15')];
eq('by date: after the first', S('2027-01-16', p3paid, p3).rows.map(r => [r.date, r.amount]), [['2027-02-15',333.33],['2027-03-15',333.33]]);
eq('by date: missed first stays past due', brief(S('2027-02-01', base, p3)), {next:'2027-01-15', amt:333.34, overdue:true, behind:1, n:3});
eq('by date: missed everything, all due', brief(S('2027-06-20', base, p3)), {next:'2027-01-15', amt:333.34, overdue:true, behind:3, n:3});
eq('by date: adds up when behind', total(S('2027-06-20', base, p3)), 1000);
const p3more = [...p3paid, t('draw',600,'2027-01-20')];
eq('by date: new borrowing raises the remaining payments', S('2027-01-21', p3more, p3).rows.map(r => r.amount), [633.33, 633.33]);

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
