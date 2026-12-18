/* ==================================================================
   THE PAGE — data layer, rendering and forms.
   Settings come from supabase-config.js. Add ?demo to the address to
   click around with pretend data; nothing is saved in demo mode.
   ================================================================== */
const DEMO = new URLSearchParams(location.search).has('demo');

/* ---------- small helpers ---------- */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmtMoney = n => new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(Math.abs(n) < 0.005 ? 0 : n);
const fmtDate = iso => { const [y,m,d] = iso.split('-').map(Number); return new Date(y,m-1,d).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}); };
const monthLabel = iso => { const [y,m] = iso.split('-').map(Number); return new Date(y,m-1,1).toLocaleDateString('en-US',{month:'long',year:'numeric'}); };
function toast(msg){ const t=$('#toast'); t.textContent=msg; t.classList.add('show'); clearTimeout(toast._t); toast._t=setTimeout(()=>t.classList.remove('show'),2600); }
/* Money fields are text boxes on purpose: a number box changes its value when
   the mouse wheel passes over it. */
const moneyInput = (name, value = '') => `<input name="${name}" type="text" inputmode="decimal" autocomplete="off" placeholder="0.00" value="${esc(value)}">`;

/* ==================================================================
   DATA LAYER: Supabase for real, or an in-memory demo
   ================================================================== */
function makeSupabaseApi(){
  const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { db: { schema: SUPABASE_SCHEMA } });
  const chk = ({data, error}) => { if (error) { const e = new Error(error.message); e.code = error.code; throw e; } return data; };
  const emailOf = s => s?.user?.email?.toLowerCase() || null;
  return {
    demo:false,
    async session(){ const {data} = await sb.auth.getSession(); return emailOf(data.session); },
    onChange(cb){ sb.auth.onAuthStateChange((_e, s) => setTimeout(() => cb(emailOf(s)), 0)); },
    // shouldCreateUser:false — only people a parent has invited can sign in.
    async signIn(email){ chk(await sb.auth.signInWithOtp({ email, options:{ shouldCreateUser:false, emailRedirectTo: location.origin + location.pathname } })); },
    async signOut(){ await sb.auth.signOut(); },
    async load(){
      const [p,b,t,pl] = await Promise.all([
        sb.from('parents').select('email'),
        sb.from('borrowers').select('*').order('grad_term'),
        sb.from('transactions').select('*').order('txn_date',{ascending:false}).order('created_at',{ascending:false}),
        sb.from('payment_plans').select('*'),
      ]);
      return { isParent: chk(p).length > 0, borrowers: chk(b), txns: chk(t), plans: chk(pl) };
    },
    async addTxn(p){ chk(await sb.from('transactions').insert(p)); },
    async setStatus(id, status){ chk(await sb.from('transactions').update({status}).eq('id', id)); },
    async cancelTxn(id){ chk(await sb.from('transactions').delete().eq('id', id)); },
    async savePlan(p){ chk(await sb.from('payment_plans').upsert(p, {onConflict:'borrower_id'})); },
    async deletePlan(bid){ chk(await sb.from('payment_plans').delete().eq('borrower_id', bid)); },
  };
}

function makeDemoApi(){
  const parents = ['parent@example.com'];
  const borrowers = [
    {id:'a', name:'Alex', email:'alex@example.com', grad_term:'2028-SP', semester_cap:5000},
    {id:'s', name:'Sam', email:'sam@example.com', grad_term:'2029-SP', semester_cap:5000},
  ];
  let n = 1;
  const mk = (borrower_id, kind, amount, term, txn_date, status, note, by) =>
    ({id:'t'+(n++), borrower_id, kind, amount, term, txn_date, status, note, created_by:by, created_at:txn_date+'T12:00:00Z'});
  let txns = [
    mk('a','draw',4000,'2024-FA','2024-08-19','approved','Fall tuition gap','alex@example.com'),
    mk('a','draw',5000,'2025-SP','2025-01-08','approved','Spring tuition + books','alex@example.com'),
    mk('a','payment',500,null,'2025-08-01','approved','Zelle, summer job','alex@example.com'),
    mk('a','draw',4500,'2025-FA','2025-08-20','approved','Housing deposit','alex@example.com'),
    mk('a','draw',5000,'2026-SP','2026-01-07','approved','Spring tuition','alex@example.com'),
    mk('a','draw',3000,'2026-FA','2026-08-18','approved','Fall tuition','alex@example.com'),
    mk('a','draw',1500,'2026-FA','2026-12-10','pending','Laptop died','alex@example.com'),
    mk('a','payment',200,null,'2026-12-12','pending','Venmo','alex@example.com'),
    mk('s','draw',5000,'2025-FA','2025-08-22','approved','Freshman fall','sam@example.com'),
    mk('s','draw',4200,'2026-SP','2026-01-09','approved','Spring tuition','sam@example.com'),
    mk('s','adjustment',500,null,'2026-06-01','approved','Dean\'s list bonus','parent@example.com'),
    mk('s','draw',2500,'2026-FA','2026-08-21','approved','Fall housing','sam@example.com'),
  ];
  let plans = [{borrower_id:'s', mode:'amount', monthly_amount:150, end_date:null, first_due:'2027-01-15', updated_at:'2026-12-01T12:00:00Z'}];
  let viewer = 'parent@example.com';
  const isParent = () => parents.includes(viewer);
  const clone = o => JSON.parse(JSON.stringify(o));
  return {
    demo:true,
    viewers:[{email:'parent@example.com',label:'Parent'},{email:'alex@example.com',label:'Alex'},{email:'sam@example.com',label:'Sam'}],
    get viewer(){ return viewer; },
    setViewer(e){ viewer = e; },
    async session(){ return viewer; },
    onChange(){}, async signIn(){}, async signOut(){},
    async load(){
      const bs = isParent() ? borrowers : borrowers.filter(b => b.email===viewer);
      const ids = bs.map(b => b.id);
      const ts = txns.filter(t => ids.includes(t.borrower_id))
        .sort((a,b) => b.txn_date.localeCompare(a.txn_date) || b.created_at.localeCompare(a.created_at));
      return { isParent:isParent(), borrowers:clone(bs), txns:clone(ts), plans:clone(plans.filter(p => ids.includes(p.borrower_id))) };
    },
    async addTxn(p){
      if (!isParent()) { if (!['draw','payment'].includes(p.kind)) throw new Error('Only parents can lower a balance'); p.status='pending'; }
      const b = borrowers.find(x => x.id===p.borrower_id);
      if (p.kind==='draw' && !isParent() && termRank(p.term) < termRank(currentTerm())) throw new Error('That semester has already ended');
      if (p.kind==='draw') { const e = capError(b, txns, p.term, p.amount, null, fmtMoney); if (e) throw new Error(e); }
      txns.push({...p, id:'t'+(n++), created_by:viewer, created_at:new Date().toISOString()});
    },
    async setStatus(id, status){
      const t = txns.find(x => x.id===id); if (!t) return;
      if (t.kind==='draw' && status==='approved') { const e = capError(borrowers.find(b => b.id===t.borrower_id), txns, t.term, t.amount, t.id, fmtMoney); if (e) throw new Error(e); }
      t.status = status;
    },
    async cancelTxn(id){ txns = txns.filter(t => t.id!==id); },
    async savePlan(p){ plans = plans.filter(x => x.borrower_id!==p.borrower_id).concat({...p, updated_at:new Date().toISOString()}); },
    async deletePlan(bid){ plans = plans.filter(x => x.borrower_id!==bid); },
  };
}

const api = DEMO ? makeDemoApi() : makeSupabaseApi();

/* ==================================================================
   STATE + RENDERING
   ================================================================== */
const state = { email:null, isParent:false, borrowers:[], txns:[], plans:[], activeId:null, loaded:false, showAll:false };

async function refresh(){
  state.email = await api.session();
  if (state.email) {
    try {
      Object.assign(state, await api.load(), {loaded:true});
      if (!state.borrowers.find(b => b.id===state.activeId)) state.activeId = state.borrowers[0]?.id || null;
    } catch (e) {
      // PGRST106: the loans schema isn't switched on in the API settings yet.
      // That is a setup problem, not a "you're not allowed" problem.
      const msg = e.code==='PGRST106'
        ? 'The loan records can\'t be reached yet. Setup isn\'t finished on the database side.'
        : `Couldn't load your loan: ${esc(e.message)}`;
      $('#who').innerHTML = `<span>${esc(state.email)}</span>`;
      $('#app').innerHTML = `<div class="card"><p class="err">${msg}</p><div class="actions"><button class="primary" data-act="recheck">Try again</button></div></div>`;
      return;
    }
  }
  render();
}

function render(){
  const who = $('#who');
  if (!state.email) { who.innerHTML = ''; renderSignIn(); return; }
  who.innerHTML = DEMO ? '' : `<span>${esc(state.email)}</span><button class="link" data-act="signout">Sign out</button>`;

  let h = '';
  if (DEMO) h += `<div class="banner"><b>Demo mode.</b> Pretend data; nothing is saved. View as:
      <select id="viewas">${api.viewers.map(v => `<option value="${v.email}" ${v.email===api.viewer?'selected':''}>${v.label}</option>`).join('')}</select></div>`;

  if (!state.isParent && state.borrowers.length===0) {
    // "Check again" comes first: being added works on the session you already
    // have, and signing out would cost another sign-in email.
    h += `<div class="card"><p>This email (${esc(state.email)}) isn't set up yet. Ask Mom or Dad to add you, then check again.</p>
          <div class="actions"><button class="primary" data-act="recheck">Check again</button></div></div>`;
  } else if (state.isParent) {
    h += pendingCard();
    h += `<div class="tabs">${state.borrowers.map(b => `<button class="tab ${b.id===state.activeId?'active':''}" data-act="tab" data-id="${b.id}">${esc(b.name)}</button>`).join('')}</div>`;
    const b = state.borrowers.find(x => x.id===state.activeId);
    if (b) h += loanView(b);
  } else {
    h += loanView(state.borrowers[0]);
  }
  $('#app').innerHTML = h;
  const va = $('#viewas'); if (va) va.onchange = () => { api.setViewer(va.value); state.activeId=null; refresh(); };
}

function renderSignIn(){
  $('#app').innerHTML = `
    <div class="card signin">
      <h2>Sign in</h2>
      <p style="margin:0;color:var(--muted);font-size:14px">Enter your email and we'll send you a sign-in link. No password needed.</p>
      <form id="signinForm">
        <label for="em">Email</label>
        <input id="em" type="email" required autocomplete="email">
        <div class="buttons" style="margin-top:14px"><button class="primary" type="submit">Email me a link</button></div>
        <div class="err" id="signinMsg"></div>
      </form>
    </div>`;
  $('#signinForm').onsubmit = async e => {
    e.preventDefault();
    const msg = $('#signinMsg');
    try { await api.signIn($('#em').value.trim().toLowerCase()); msg.style.color='var(--accent)'; msg.textContent='Check your email for the sign-in link.'; }
    catch (err) {
      msg.style.color='';
      msg.textContent = /signups? not allowed/i.test(err.message)
        ? 'That email isn\'t set up for this site. Use the one Mom or Dad has on file.'
        : err.message;
    }
  };
}

const kindName = {draw:'Money taken', payment:'Payment', adjustment:'Reduced by parents'};
const statusName = {pending:'pending', rejected:'rejected', voided:'removed'};
function whoName(email){
  const b = state.borrowers.find(x => x.email.toLowerCase()===String(email).toLowerCase());
  return b ? b.name : 'Parent';
}

function pendingCard(){
  const p = state.txns.filter(t => t.status==='pending').sort((a,b) => a.created_at.localeCompare(b.created_at));
  if (!p.length) return `<div class="card"><h2>Waiting for approval</h2><p class="empty">Nothing to approve right now.</p></div>`;
  return `<div class="card"><h2>Waiting for approval (${p.length})</h2><div class="list">${p.map(t => {
    const b = state.borrowers.find(x => x.id===t.borrower_id);
    const u = t.kind==='draw' ? termUse(b, state.txns, t.term, t.id) : null;
    const extra = u ? ` · ${termLabel(t.term)} · ${fmtMoney(u.approved)} already approved this semester` : '';
    return `<div class="row">
      <div class="date">${fmtDate(t.txn_date)}</div>
      <div class="what"><b>${esc(b?.name)}</b>: ${t.kind==='draw' ? 'wants money' : 'says they paid'}<div class="note">${esc(t.note)}${extra}</div></div>
      <div class="amt ${t.kind==='draw'?'':'minus'}">${t.kind==='draw'?'':'−'}${fmtMoney(t.amount)}</div>
      <div class="ctl"><button class="small ok" data-act="approve" data-id="${t.id}">Approve</button><button class="small no" data-act="reject" data-id="${t.id}">Reject</button></div>
    </div>`; }).join('')}</div></div>`;
}

function loanView(b){
  const L = computeLoan(b, state.txns), parent = state.isParent;
  const mine = state.txns.filter(t => t.borrower_id===b.id);
  const pendingTotal = (k) => mine.filter(t => t.kind===k && t.status==='pending').reduce((s,t) => s+Number(t.amount), 0);
  const pd = pendingTotal('draw'), pp = pendingTotal('payment');
  const pendingNote = (pd||pp) ? `<div class="sub">Waiting for approval: ${[pd?fmtMoney(pd)+' requested':'', pp?fmtMoney(pp)+' in payments':''].filter(Boolean).join(', ')}.</div>` : '';

  const actions = parent
    ? `<button class="primary" data-act="form" data-kind="draw" data-id="${b.id}">Record money given</button>
       <button data-act="form" data-kind="payment" data-id="${b.id}">Record payment</button>
       <button data-act="form" data-kind="adjustment" data-id="${b.id}">Lower balance</button>`
    : `<button class="primary" data-act="form" data-kind="draw" data-id="${b.id}">Request money</button>
       <button data-act="form" data-kind="payment" data-id="${b.id}">Report a payment</button>`;

  const cur = currentTerm();
  const terms = visibleTerms(b, state.txns).map(t => {
    const u = termUse(b, state.txns, t), cap = Number(b.semester_cap);
    const wa = Math.min(100, u.approved/cap*100), wp = Math.min(100-wa, u.pending/cap*100);
    return `<div class="term ${t===cur?'current':''}">
      <div class="name">${termLabel(t)} <span>${t===cur?'this semester':''}</span></div>
      <div class="bar"><i class="a" style="width:${wa}%"></i><i class="p" style="width:${wp}%"></i></div>
      <div class="nums">${fmtMoney(u.approved)} of ${fmtMoney(cap)}${u.pending?` · ${fmtMoney(u.pending)} pending`:''}</div>
    </div>`;
  }).join('');

  const rows = mine.map(t => {
    const minus = t.kind!=='draw';
    const pill = t.status!=='approved' ? `<span class="pill ${t.status}">${statusName[t.status]}</span>` : '';
    let ctl = '';
    if (parent) {
      if (t.status==='pending') ctl = `<button class="small ok" data-act="approve" data-id="${t.id}">Approve</button><button class="small no" data-act="reject" data-id="${t.id}">Reject</button>`;
      else if (t.status==='approved') ctl = `<button class="small" data-act="void" data-id="${t.id}" title="Take this entry off the loan. It stays in the history, marked removed.">Remove</button>`;
    } else if (t.status==='pending') ctl = `<button class="small" data-act="cancel" data-id="${t.id}">Cancel</button>`;
    const sub = [t.term ? termLabel(t.term) : '', t.note ? esc(t.note) : '', parent ? 'by '+esc(whoName(t.created_by)) : ''].filter(Boolean).join(' · ');
    return `<div class="row ${t.status==='rejected'?'rejectedrow':''} ${t.status==='voided'?'voidedrow':''}">
      <div class="date">${fmtDate(t.txn_date)}</div>
      <div class="what"><b>${kindName[t.kind]}</b>${pill}<div class="note">${sub}</div></div>
      <div class="amt ${minus?'minus':''}">${minus?'−':''}${fmtMoney(t.amount)}</div>
      <div class="ctl">${ctl}</div>
    </div>`;
  }).join('');

  const gradTxt = termLabel(b.grad_term);
  return `
    <div class="card">
      <div class="hero">
        <div>
          <div class="label">${esc(b.name)}'s balance due</div>
          <div class="big">${fmtMoney(L.balance)}</div>
          <div class="sub">No interest. Pay back whenever you can.</div>
          ${pendingNote}
        </div>
        <div class="actions">${actions}</div>
      </div>
      <div class="tiles">
        <div class="tile"><div class="label">Total borrowed</div><div class="val">${fmtMoney(L.borrowed)}</div></div>
        <div class="tile"><div class="label">Total paid back</div><div class="val">${fmtMoney(L.paid)}</div></div>
        <div class="tile"><div class="label">Reduced by Mom &amp; Dad</div><div class="val">${fmtMoney(L.reduced)}</div></div>
        <div class="tile"><div class="label">Graduates</div><div class="val">${gradTxt}</div></div>
      </div>
    </div>
    ${planCard(b)}
    <div class="card">
      <h2>Per-semester limit: ${fmtMoney(b.semester_cap)} (Fall &amp; Spring)</h2>
      <div class="terms">${terms || '<p class="empty">No semesters to show. Borrowing ended at graduation.</p>'}</div>
    </div>
    <div class="card">
      <h2>History</h2>
      <div class="list">${rows || '<p class="empty">Nothing yet.</p>'}</div>
    </div>`;
}

/* ---------- payment plan card ---------- */
function planCard(b){
  const plan = state.plans.find(p => p.borrower_id===b.id), parent = state.isParent;
  if (!plan) return `<div class="card"><h2>Payment plan</h2>
      <div class="plan"><p class="empty" style="margin:0">No plan yet. ${parent ? esc(b.name)+' can' : 'You can'} pick a monthly amount or a payoff date, and change it anytime.</p>
      <button class="primary" data-act="plan" data-id="${b.id}">Set up a payment plan</button></div></div>`;

  const S = planSchedule(b, plan, state.txns);
  const ctl = `<div class="actions"><button data-act="plan" data-id="${b.id}">Change plan</button><button data-act="unplan" data-id="${b.id}">Remove plan</button></div>`;
  if (!S.next) return `<div class="card"><h2>Payment plan</h2><div class="plan">
      <div><div class="big">Nothing due</div><div class="sub">${S.pendingPay ? 'Paid off once the payment waiting for approval is confirmed.' : 'There\'s no balance right now.'}</div></div>${ctl}</div></div>`;

  const today = todayISO();
  const last = S.rows[S.rows.length-1], n = S.rows.length;
  const how = plan.mode==='amount' ? `${fmtMoney(plan.monthly_amount)} a month` : `Paid off by ${monthLabel(plan.end_date)}`;
  const shown = state.showAll ? S.rows : S.rows.slice(0, 6);
  const rows = shown.map((r,i) => `<div class="row ${r.date < today ? 'pastdue' : ''}">
      <div class="date">${fmtDate(r.date)}</div>
      <div class="what">${r.date < today ? '<b>Past due</b>' : i===0 ? '<b>Next payment</b>' : ''}<div class="note">${fmtMoney(r.left)} left after this</div></div>
      <div class="amt">${fmtMoney(r.amount)}</div></div>`).join('');
  const more = n > 6 ? `<button class="link" data-act="showall" style="margin-top:8px">${state.showAll ? 'Show less' : `Show all ${n} payments`}</button>` : '';
  const lateNote = S.behind > 1 ? ` · ${S.behind} payments behind, ${fmtMoney(S.pastDue)} past due` : '';
  return `<div class="card"><h2>Payment plan: ${how}</h2>
    <div class="plan">
      <div>
        <div class="label sub">Next payment${S.overdue ? '<span class="pill overdue">past due</span>' : ''}</div>
        <div class="big">${fmtMoney(S.next.amount)} <span style="font-size:16px;font-weight:500;color:var(--muted)">${S.overdue ? 'was due' : 'on'} ${fmtDate(S.next.date)}</span></div>
        <div class="sub">${n} payment${n===1?'':'s'} left · last one ${monthLabel(last.date)}${lateNote}${S.pendingPay ? ` · counts the ${fmtMoney(S.pendingPay)} waiting for approval` : ''}</div>
      </div>
      <div class="actions"><button class="primary" data-act="paid" data-id="${b.id}">Paid</button><button data-act="plan" data-id="${b.id}">Change plan</button><button data-act="unplan" data-id="${b.id}">Remove</button></div>
    </div>
    <div class="sched list">${rows}</div>${more}
  </div>`;
}

function openPlanForm(borrowerId){
  const b = state.borrowers.find(x => x.id===borrowerId), parent = state.isParent, dlg = $('#dlg');
  const existing = state.plans.find(p => p.borrower_id===b.id);
  const cur = existing ? planSchedule(b, existing, state.txns) : null;
  const today = todayISO();
  const nextMonth = addMonths(today.slice(0,7)+'-01', 1, 1);
  // Changing a plan starts it fresh, so never offer a date that has already passed.
  const defFirst = cur?.next && cur.next.date >= today ? cur.next.date : nextMonth;
  const mode = existing?.mode || 'amount';
  const defAmt = existing?.mode==='amount' ? existing.monthly_amount : (cur?.next?.amount || '');
  const defN = cur?.rows.length || 12;
  dlg.innerHTML = `<form id="planForm"><h3>${existing ? 'Change' : 'Set up'} ${parent ? esc(b.name)+"'s" : 'your'} payment plan</h3>
    <p class="hint">You can change this anytime. The schedule updates on its own as money is borrowed or paid back.</p>
    <div class="seg">
      <label><input type="radio" name="mode" value="amount" ${mode==='amount'?'checked':''}> Pay a set amount each month</label>
      <label><input type="radio" name="mode" value="by_date" ${mode==='by_date'?'checked':''}> Pay it off over a set time</label>
    </div>
    <div data-show="amount"><label>How much each month?</label>${moneyInput('amount', defAmt)}</div>
    <div data-show="by_date"><label>How many monthly payments?</label><input name="months" type="text" inputmode="numeric" autocomplete="off" value="${defN}"></div>
    <label>First payment date (repeats monthly on this day)</label><input name="first" type="date" value="${defFirst}" min="${today}" required>
    <div class="preview" id="planPreview"></div>
    <div class="err" id="formErr"></div>
    <div class="buttons"><button type="button" data-act="close">Cancel</button><button class="primary" type="submit">Save plan</button></div></form>`;
  const f = $('#planForm'), el = f.elements;
  const build = () => {
    const m = f.querySelector('input[name=mode]:checked').value, first = el.first.value;
    if (!first) return null;
    if (m==='amount') { const a = parseMoney(el.amount.value); return a > 0 ? {borrower_id:b.id, mode:m, monthly_amount:a, end_date:null, first_due:first} : null; }
    const n = /^\d+$/.test(el.months.value.trim()) ? Number(el.months.value) : NaN; if (!(n >= 1 && n <= 240)) return null;
    return {borrower_id:b.id, mode:m, monthly_amount:null, end_date:addMonths(first, n-1, Number(first.slice(8,10))), first_due:first};
  };
  const update = () => {
    const m = f.querySelector('input[name=mode]:checked').value;
    f.querySelectorAll('[data-show]').forEach(d => d.style.display = d.dataset.show===m ? '' : 'none');
    const p = build(), out = $('#planPreview');
    if (!p) { out.textContent = m==='amount' ? 'Enter a monthly amount.' : 'Enter the number of payments (1 to 240).'; return; }
    const S = planSchedule(b, {...p, updated_at:new Date().toISOString()}, state.txns);
    if (!S.next) { out.textContent = 'Nothing is owed right now. The plan will kick in once there\'s a balance.'; return; }
    const last = S.rows[S.rows.length-1], n = S.rows.length;
    out.innerHTML = m==='amount'
      ? `${n} payment${n===1?'':'s'} of ${fmtMoney(p.monthly_amount)}${last.amount < p.monthly_amount - 0.005 && n>1 ? ` (the last one is ${fmtMoney(last.amount)})` : ''}. Paid off in <b>${monthLabel(last.date)}</b>.`
      : `About <b>${fmtMoney(S.next.amount)} a month</b> for ${n} month${n===1?'':'s'}. Paid off in <b>${monthLabel(last.date)}</b>.`;
    if (n > 120) out.innerHTML += ` That's over ${Math.floor(n/12)} years.`;
  };
  f.addEventListener('input', update); f.addEventListener('change', update); update();
  dlg.showModal();
  f.onsubmit = async e => {
    e.preventDefault();
    const p = build(); if (!p) { $('#formErr').textContent = 'Fill in the plan first.'; return; }
    try { await api.savePlan(p); dlg.close(); toast('Plan saved'); await refresh(); }
    catch (ex) { $('#formErr').textContent = ex.message; }
  };
}

/* ---------- forms ---------- */
function openForm(kind, borrowerId, prefill = {}){
  const b = state.borrowers.find(x => x.id===borrowerId), parent = state.isParent, dlg = $('#dlg');
  const today = todayISO();
  let title, hint, fields;
  if (kind==='draw') {
    // A parent can record money for any of the four school years, including
    // ones that have ended; a borrower can only ask for this semester onward.
    const terms = parent ? termsFor(b) : requestableTerms(b);
    if (!terms.length) { toast('Borrowing ended at graduation.'); return; }
    const def = terms.includes(currentTerm()) ? currentTerm() : terms.find(t => termRank(t) > termRank(currentTerm())) || terms[terms.length-1];
    const opts = terms.map(t => { const u = termUse(b, state.txns, t);
      return `<option value="${t}" ${u.left<=0?'disabled':''} ${t===def?'selected':''}>${termLabel(t)}: ${fmtMoney(Math.max(u.left,0))} left</option>`; }).join('');
    title = parent ? `Record money given to ${esc(b.name)}` : 'Request money';
    hint = parent ? 'Saved as approved right away.' : `Mom or Dad will approve it. Limit is ${fmtMoney(b.semester_cap)} per semester.`;
    fields = `<label>Semester</label><select name="term" required>${opts}</select>
      <label>Amount</label>${moneyInput('amount')}
      ${parent ? `<label>Date given</label><input name="txn_date" type="date" value="${today}" max="${today}" required>` : ''}
      <label>What's it for?</label><input name="note" maxlength="200" placeholder="${parent?'Optional':'e.g., spring tuition, books'}" ${parent?'':'required'}>`;
  } else if (kind==='payment') {
    title = parent ? `Record a payment from ${esc(b.name)}` : 'Report a payment';
    hint = parent ? 'Saved as approved right away.' : 'Once Mom or Dad confirm they got it, your balance goes down.';
    fields = `<label>Amount</label>${moneyInput('amount')}
      <label>Date paid</label><input name="txn_date" type="date" value="${today}" max="${today}" required>
      <label>How did you pay?</label><input name="note" maxlength="200" placeholder="e.g., Zelle, Venmo, check">`;
  } else {
    title = `Lower ${esc(b.name)}'s balance`;
    hint = 'Takes this amount off what they owe. Shows in their history as "Reduced by parents."';
    fields = `<label>Amount to take off</label>${moneyInput('amount')}
      <label>Date</label><input name="txn_date" type="date" value="${today}" max="${today}" required>
      <label>Note (they'll see this)</label><input name="note" maxlength="200" placeholder="e.g., Graduation gift">`;
  }
  dlg.innerHTML = `<form method="dialog" id="txnForm"><h3>${title}</h3><p class="hint">${hint}</p>${fields}
    <div class="err" id="formErr"></div>
    <div class="buttons"><button type="button" data-act="close">Cancel</button><button class="primary" type="submit">${parent?'Save':'Send'}</button></div></form>`;
  dlg.showModal();
  if (prefill.amount) dlg.querySelector('[name=amount]').value = Number(prefill.amount).toFixed(2);
  if (prefill.note) dlg.querySelector('[name=note]').value = prefill.note;
  $('#txnForm').onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target), err = $('#formErr');
    const amount = parseMoney(f.get('amount'));
    if (!(amount > 0)) { err.textContent = 'Enter an amount, like 250 or 250.00.'; return; }
    const p = { borrower_id:b.id, kind, amount, note:(f.get('note')||'').trim() || null,
                term: kind==='draw' ? f.get('term') : null,
                txn_date: f.get('txn_date') || today, status: parent ? 'approved' : 'pending' };
    if (kind==='draw') { const ce = capError(b, state.txns, p.term, amount, null, fmtMoney); if (ce) { err.textContent = ce; return; } }
    if (kind!=='draw') { const bal = computeLoan(b, state.txns).balance; if (amount > bal + 0.005 && !confirm(`That's more than the ${fmtMoney(bal)} balance. Save anyway?`)) return; }
    try { await api.addTxn(p); dlg.close(); toast(parent ? 'Saved' : 'Sent for approval'); await refresh(); }
    catch (ex) { err.textContent = ex.message; }
  };
}

/* ---------- clicks ---------- */
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  const act = el.dataset.act, id = el.dataset.id;
  try {
    if (act==='tab') { state.activeId = id; render(); }
    else if (act==='form') openForm(el.dataset.kind, id);
    else if (act==='close') $('#dlg').close();
    else if (act==='plan') openPlanForm(id);
    else if (act==='showall') { state.showAll = !state.showAll; render(); }
    else if (act==='recheck') await refresh();
    else if (act==='paid') {
      const b = state.borrowers.find(x => x.id===id), S = planSchedule(b, state.plans.find(p => p.borrower_id===id), state.txns);
      openForm('payment', id, { amount: S.next.amount, note: `Payment plan: ${monthLabel(S.next.date)}` });
    }
    else if (act==='unplan') { if (confirm('Remove this payment plan?')) { await api.deletePlan(id); toast('Plan removed'); await refresh(); } }
    else if (act==='approve') { await api.setStatus(id,'approved'); toast('Approved'); await refresh(); }
    else if (act==='reject') { await api.setStatus(id,'rejected'); toast('Rejected'); await refresh(); }
    else if (act==='void') {
      const t = state.txns.find(x => x.id===id), b = state.borrowers.find(x => x.id===t.borrower_id);
      if (confirm(`Remove this ${kindName[t.kind].toLowerCase()} of ${fmtMoney(t.amount)}? It will stop counting, stay in the history marked "removed", and ${b.name} will get an email.`)) {
        await api.setStatus(id,'voided'); toast('Removed'); await refresh();
      }
    }
    else if (act==='cancel') { if (confirm('Cancel this request?')) { await api.cancelTxn(id); toast('Cancelled'); await refresh(); } }
    else if (act==='signout') {
      // The sign-in is shared with the family's other pages at this address.
      const q = state.isParent ? 'Sign out? This also signs you out of the other family pages on this site.' : 'Sign out?';
      if (confirm(q)) { await api.signOut(); state.email=null; render(); }
    }
  } catch (ex) { alert(ex.message); }
});

api.onChange(email => { if (email !== state.email) refresh(); });
refresh();
