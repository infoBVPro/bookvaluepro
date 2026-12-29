// bvp-outcomes.js — "Record outcome" (2026-12-22)
// Include AFTER bvp-supabase.js. Used by Renewal Outreach, Clients and Leads.
//
// One form for what a client decided: Switched, Staying put, Follow up later or
// Left. A won lead uses the same form to become a client. Everything is saved by
// the database functions in bvp_outcomes_migration_17.sql, in one step each.
//
//   bvpOutcomes.load(agentIds)            → loads outcomes; .ready is false if the table isn't there
//   bvpOutcomes.pendingFor({policyId|leadId})
//   bvpOutcomes.isHeld(policy)            → not on outreach right now (waiting, staying put, follow-up later)
//   bvpOutcomes.open({ policy | lead, agentId, book, warn, onSaved })
//   bvpOutcomes.issue(outcome, {...})     → confirm what the carrier issued
//   bvpOutcomes.close(outcome, 'declined' | 'withdrawn', onSaved)
//   bvpOutcomes.backOnOutreach(policyId, onSaved) · bvpOutcomes.undo(newPolicyId, onSaved)
window.bvpOutcomes = (function () {
  const esc = bvpEsc;
  const iso = d => new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
  const today = () => iso(new Date());
  const day = s => s ? new Date(String(s).slice(0, 10) + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '';
  const plan = s => s ? (/plan/i.test(s) ? s : 'Plan ' + s) : '';
  const fullName = x => [x.first_name, x.last_name].filter(Boolean).join(' ') || 'Unnamed';
  const LEFT_REASONS = ['Cancelled coverage', 'Moved to Medicare Advantage', 'Went with another agent', 'Couldn\'t reach them', 'Passed away', 'Other'];

  let ready = false, list = [], ctx = null;

  // ── DATA ──
  async function load(agentIds) {
    const { data, error } = await bvp.from('client_outcomes').select('*')
      .in('agent_id', [].concat(agentIds)).order('created_at', { ascending: false }).limit(5000);
    ready = !error; list = data || [];
    if (error) console.warn('client_outcomes:', error.message);
    return list;
  }
  const pendingFor = ({ policyId, leadId }) => list.find(o => o.status === 'pending'
    && (policyId ? String(o.policy_id) === String(policyId) : String(o.lead_id) === String(leadId))) || null;
  const followUpDue = p => !!p.follow_up_on && String(p.follow_up_on).slice(0, 10) <= today();
  const isHeld = p => !!pendingFor({ policyId: p.id })
    || (!!p.outreach_hold_until && String(p.outreach_hold_until).slice(0, 10) > today())
    || (!!p.follow_up_on && !followUpDue(p));
  const describe = o => { const n = o.new_policy || {}; return `${bvpCarrierDisplay(n.company)} ${plan(n.plan_type)}, $${Number(n.curr_prem || 0).toFixed(2)}/mo, effective ${day(n.eff_date)}`; };

  // Staying put: back on outreach the next time this client's yearly outreach month
  // comes around, skipping one that's less than six months away (that's the
  // renewal they've just decided about).
  function holdUntil(p) {
    const lead = +(localStorage.getItem('bvp_lead_months') || 3);
    const m = Number(p.eff_month) || (p.eff_date ? Number(String(p.eff_date).slice(5, 7)) : 0);
    const now = new Date(), soonest = new Date(now.getFullYear(), now.getMonth() + 6, now.getDate());
    if (!m) return iso(new Date(now.getFullYear() + 1, now.getMonth(), 1));
    const d = new Date(now.getFullYear(), m - 1 - lead, 1);
    while (d < soonest) d.setFullYear(d.getFullYear() + 1);
    return iso(d);
  }

  // ── FORM ──
  const css = `
.oc-overlay{position:fixed;inset:0;z-index:600;background:rgba(7,22,13,.55);display:flex;align-items:center;justify-content:center;padding:20px;font-family:'DM Sans',sans-serif}
.oc-box{background:#fff;border-radius:16px;width:100%;max-width:600px;max-height:92vh;overflow-y:auto;box-shadow:0 20px 60px rgba(0,0,0,.25);color:#1a1a1a}
.oc-head{padding:20px 24px 14px;border-bottom:1px solid #dde8e2;display:flex;justify-content:space-between;gap:12px}
.oc-title{font-family:'DM Serif Display',serif;font-size:22px;color:#0d2e1e;line-height:1.2}
.oc-sub{font-size:13px;color:#556b5e;margin-top:3px}
.oc-x{border:none;background:#eef1f0;border-radius:50%;width:30px;height:30px;cursor:pointer;font-size:15px;flex-shrink:0;color:#5a6472}
.oc-body{padding:18px 24px}
.oc-choices{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.oc-choice{text-align:left;font:inherit;background:#f7faf8;border:1.5px solid #dde8e2;border-radius:11px;padding:12px 14px;cursor:pointer}
.oc-choice:hover{border-color:#3da272}
.oc-choice[aria-checked="true"]{border-color:#1a5c3a;background:#e6f5ee}
.oc-choice b{display:block;font-size:14px;color:#0d2e1e}.oc-choice span{font-size:12px;color:#556b5e}
.oc-fields{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:16px}
.oc-f{display:flex;flex-direction:column;gap:4px;min-width:0}.oc-f.full{grid-column:1/-1}
.oc-f label,.oc-lab{font-size:12px;font-weight:600;color:#5a6472}
.oc-f input,.oc-f select{font:inherit;font-size:14px;padding:9px 10px;border:1.5px solid #cfded6;border-radius:8px;background:#fff;width:100%;box-sizing:border-box;color:#1a1a1a}
.oc-f input:focus,.oc-f select:focus{outline:none;border-color:#3da272;box-shadow:0 0 0 3px rgba(61,162,114,.15)}
.oc-hint{font-size:12px;color:#556b5e;line-height:1.45}
.oc-radio{display:flex;gap:8px;align-items:flex-start;font-size:13.5px;padding:3px 0;cursor:pointer}
.oc-radio input{width:auto;margin-top:3px}
.oc-warn{background:#fff8e6;border:1px solid #f0d9a6;color:#6b4a00;border-radius:9px;padding:9px 12px;font-size:12.5px;margin-bottom:14px}
.oc-err{background:#fdecea;border:1px solid #f5c6c2;color:#a93226;border-radius:9px;padding:9px 12px;font-size:13px;margin-top:14px}
.oc-foot{padding:14px 24px;border-top:1px solid #dde8e2;display:flex;gap:10px;align-items:center;background:#f7faf8;border-radius:0 0 16px 16px}
.oc-go{font:inherit;font-weight:600;font-size:14px;background:#1a5c3a;color:#fff;border:none;border-radius:9px;padding:10px 20px;cursor:pointer}
.oc-go:disabled{opacity:.45;cursor:not-allowed}.oc-cancel{font:inherit;font-size:14px;background:#fff;border:1px solid #dde8e2;border-radius:9px;padding:10px 16px;cursor:pointer;color:#556b5e}
.oc-link{font:inherit;font-size:13px;background:none;border:none;color:#1a5c3a;text-decoration:underline;cursor:pointer;margin-left:auto}
.oc-box :focus-visible{outline:2px solid #1a5c3a;outline-offset:2px}
@media(max-width:560px){.oc-choices,.oc-fields{grid-template-columns:1fr}}`;
  document.head.appendChild(Object.assign(document.createElement('style'), { textContent: css }));

  const $ = id => document.getElementById(id);
  const field = (id, label, html, full) => `<div class="oc-f${full ? ' full' : ''}"><label for="${id}">${label}</label>${html}</div>`;
  const input = (id, type, v, extra = '') => `<input id="${id}" type="${type}" value="${esc(v ?? '')}" ${extra}/>`;
  const options = (rows, sel, first) => (first ? `<option value="">${first}</option>` : '') + rows.map(([v, t]) => `<option value="${esc(v)}" ${v === sel ? 'selected' : ''}>${esc(t)}</option>`).join('');

  function policyFields() {
    const { person, seed, isLead, confirming } = ctx;
    const gen = BVP_CARRIERS.filter(c => c.is_generic).map(c => [c.name, 'Another carrier (standard rates)']);
    const carriers = [...bvpCarrierList({ includeGeneric: false }).map(c => [c.name, c.display_name || c.name]), ...gen];
    const plans = BVP_PLAN_CHOICES.map(k => ['Plan ' + k, 'Plan ' + k]);
    const planNow = bvpPlanCanon(seed.plan_type);
    const written = ['Underwritten', 'OpenEnrollment', 'StateGuaranteedIssue', 'FederalGuaranteedIssue', 'Disabled'].map(k => [k, bvpEnrollDisplay(k)]);
    const split = seed.comm_prem && Math.abs(seed.comm_prem - seed.curr_prem) > 0.004;
    return `<div class="oc-fields">
      ${isLead ? field('oc-first', 'First name', input('oc-first', 'text', person.first_name)) + field('oc-last', 'Last name', input('oc-last', 'text', person.last_name))
        + field('oc-dob', 'Date of birth', input('oc-dob', 'date', person.dob)) + field('oc-state', 'State', `<select id="oc-state">${options(BVP_ALL_STATES.slice().sort().map(s => [s, s]), bvpNormalizeState(person.issued_state), 'Choose…')}</select>`) : ''}
      ${field('oc-carrier', 'New carrier', `<select id="oc-carrier">${options(carriers, seed.company, 'Choose…')}</select>`)}
      ${field('oc-plan', 'Plan', `<select id="oc-plan">${options(plans, planNow ? 'Plan ' + planNow : '', 'Choose…')}</select>`)}
      ${field('oc-prem', 'Monthly premium', input('oc-prem', 'number', seed.curr_prem ? Number(seed.curr_prem).toFixed(2) : '', 'min="0" step="0.01" inputmode="decimal" placeholder="0.00"'))}
      ${field('oc-eff', 'Effective date', input('oc-eff', 'date', seed.eff_date))}
      ${field('oc-written', 'Written as', `<select id="oc-written">${options(written, seed.enrollment_type, 'Choose…')}</select>`, true)}
      <div class="oc-f full bvp-money"><label for="oc-comm">Commissionable premium per month, if different</label>${input('oc-comm', 'number', split ? Number(seed.comm_prem).toFixed(2) : '', 'min="0" step="0.01" inputmode="decimal" placeholder="Same as the premium"')}</div>
      ${confirming ? '' : `<div class="oc-f full"><span class="oc-lab">Where is the application?</span>
        <label class="oc-radio"><input type="radio" name="oc-when" value="pending" checked/> <span>Sent, waiting on the carrier</span></label>
        <label class="oc-radio"><input type="radio" name="oc-when" value="issued"/> <span>Already issued</span></label>
        <span class="oc-hint" id="oc-when-hint"></span></div>`}
    </div>`;
  }

  function detail(kind) {
    const p = ctx.policy;
    if (kind === 'switched' || kind === 'won_lead') return policyFields();
    if (kind === 'staying') return `<div class="oc-fields">
        ${field('oc-prem', 'New monthly premium, if it changed', input('oc-prem', 'number', '', `min="0" step="0.01" inputmode="decimal" placeholder="Now ${Number(p.curr_prem || 0).toFixed(2)}"`), true)}
        <div class="oc-f full"><span class="oc-hint">They come off outreach until ${esc(new Date(holdUntil(p) + 'T12:00:00').toLocaleDateString('en-US', { month: 'long', year: 'numeric' }))}, when it's time to talk about their next renewal. The commissionable premium stays as it is.</span></div></div>`;
    if (kind === 'follow_up') { const d = new Date(); d.setDate(d.getDate() + 30); const t = new Date(); t.setDate(t.getDate() + 1);
      return `<div class="oc-fields">${field('oc-date', 'Follow up on', input('oc-date', 'date', iso(d), `min="${iso(t)}"`))}
        ${field('oc-note', 'Note (optional)', input('oc-note', 'text', '', 'maxlength="500" placeholder="e.g. wants to talk after the holidays"'), true)}
        <div class="oc-f full"><span class="oc-hint">Please don't include health information in notes.</span></div></div>`; }
    return `<div class="oc-fields">${field('oc-reason', 'Reason (optional)', `<select id="oc-reason">${options(LEFT_REASONS.map(r => [r, r]), '', '—')}</select>`, true)}
      <div class="oc-f full"><span class="oc-hint">They're marked lapsed and stop counting in your book value and outreach. You can mark them active again from their record.</span></div></div>`;
  }

  function whenHint() {
    const el = $('oc-when-hint'); if (!el) return;
    const issued = document.querySelector('input[name="oc-when"]:checked').value === 'issued';
    el.textContent = ctx.isLead
      ? (issued ? "They're added to your clients now." : "They stay a lead until you mark the application issued.")
      : (issued ? 'The old policy is closed and the new one takes its place now.' : 'The current policy stays in your book until you mark this issued.');
  }

  function pick(kind) {
    ctx.kind = kind;
    document.querySelectorAll('.oc-choice').forEach(b => b.setAttribute('aria-checked', String(b.dataset.k === kind)));
    $('oc-detail').innerHTML = detail(kind);
    $('oc-error').innerHTML = '';
    $('oc-go').disabled = false;
    $('oc-go').textContent = ctx.confirming ? 'Mark issued' : 'Save outcome';
    document.querySelectorAll('input[name="oc-when"]').forEach(r => r.onchange = whenHint);
    whenHint();
  }

  function show(title, sub, kinds) {
    hide();
    ctx.back = document.activeElement;
    const el = document.createElement('div');
    el.className = 'oc-overlay'; el.id = 'oc-overlay';
    el.innerHTML = `<div class="oc-box" role="dialog" aria-modal="true" aria-labelledby="oc-title">
      <div class="oc-head"><div><div class="oc-title" id="oc-title">${esc(title)}</div><div class="oc-sub">${esc(sub)}</div></div><button type="button" class="oc-x" aria-label="Close">✕</button></div>
      <div class="oc-body">${ctx.warn ? `<div class="oc-warn">${esc(ctx.warn)}</div>` : ''}
        ${kinds ? `<div class="oc-choices" role="radiogroup" aria-label="What did they decide?">${kinds.map(([k, t, s]) => `<button type="button" class="oc-choice" role="radio" aria-checked="false" data-k="${k}"><b>${t}</b><span>${s}</span></button>`).join('')}</div>` : ''}
        <div id="oc-detail"></div><div id="oc-error" role="alert"></div></div>
      <div class="oc-foot"><button type="button" class="oc-go" id="oc-go" disabled>Save outcome</button><button type="button" class="oc-cancel">Cancel</button>${ctx.onlyWon ? '<button type="button" class="oc-link" id="oc-only">Just mark as won, don\'t add a client</button>' : ''}</div></div>`;
    document.body.appendChild(el);
    el.querySelector('.oc-x').onclick = el.querySelector('.oc-cancel').onclick = hide;
    el.onmousedown = e => { if (e.target === el) hide(); };
    el.querySelectorAll('.oc-choice').forEach(b => b.onclick = () => pick(b.dataset.k));
    $('oc-go').onclick = save;
    if ($('oc-only')) $('oc-only').onclick = () => { const f = ctx.onlyWon; hide(); f(); };
    el.querySelector(kinds ? '.oc-choice' : '.oc-x').focus();
  }
  function hide() { const el = $('oc-overlay'); if (el) { el.remove(); if (ctx && ctx.back && ctx.back.focus) ctx.back.focus(); } }
  // Capture phase, so Escape closes this form and not the panel underneath it.
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('oc-overlay')) { e.stopImmediatePropagation(); hide(); } }, true);

  const nextFirst = () => { const d = new Date(); return iso(new Date(d.getFullYear(), d.getMonth() + 1, 1)); };

  function open({ policy, lead, agentId, book, warn, onSaved, onlyWon }) {
    if (lead) {
      ctx = { isLead: true, lead, agentId, book, onSaved, onlyWon, warn, person: { ...lead, issued_state: lead.state, dob: '' },
        seed: { plan_type: lead.interested_plan, curr_prem: lead.estimated_premium, eff_date: nextFirst(), enrollment_type: '' } };
      show('Won: ' + fullName(lead), 'Add their new policy to your clients', null);
      pick('won_lead');
      return;
    }
    const gi = policy.gi;
    ctx = { policy, agentId, book, onSaved, warn, person: policy,
      seed: { plan_type: policy.plan_type, eff_date: nextFirst(), enrollment_type: gi && gi.noUnderwriting ? '' : 'Underwritten' } };
    show(fullName(policy), `${bvpCarrierDisplay(policy.company)} ${plan(policy.plan_type)} · what did they decide?`, [
      ['switched', 'Switched', 'Moving to a new policy'], ['staying', 'Staying put', 'Keeping what they have'],
      ['follow_up', 'Follow up later', 'Not decided yet'], ['left', 'Left', 'No longer your client']]);
  }

  // The carrier approved it: same form, filled in, so the final premium and date can be corrected.
  function issue(outcome, { policy, lead, agentId, book, onSaved }) {
    const n = outcome.new_policy || {};
    ctx = { confirming: outcome, isLead: !!lead, lead, policy, agentId, book, onSaved, seed: n,
      person: lead ? { ...lead, ...n } : policy };
    show('Issued: ' + fullName(lead || policy), 'Check these against what the carrier issued', null);
    pick(lead ? 'won_lead' : 'switched');
  }

  const fail = msg => { $('oc-error').innerHTML = `<div class="oc-err">${esc(msg)}</div>`; const b = $('oc-go'); b.disabled = false; b.textContent = ctx.confirming ? 'Mark issued' : 'Save outcome'; };
  const val = id => { const el = $(id); return el ? el.value.trim() : ''; };

  // The new policy as a row for the book (same columns the Upload page saves).
  function buildRow() {
    const pers = ctx.isLead
      ? { first_name: val('oc-first') || null, last_name: val('oc-last') || null, dob: val('oc-dob') || null, issued_state: val('oc-state') || null, email: ctx.lead.email || null, phone: ctx.lead.phone || null }
      : (({ first_name, last_name, dob, issued_state, email, phone }) => ({ first_name, last_name, dob: dob ? String(dob).slice(0, 10) : null, issued_state: bvpNormalizeState(issued_state), email, phone }))(ctx.policy);
    const prem = bvpReadMoney(val('oc-prem')), comm = bvpReadMoney(val('oc-comm')), eff = val('oc-eff'), written = val('oc-written');
    if (ctx.isLead && !pers.first_name && !pers.last_name) return { error: 'Enter a name.' };
    if (!pers.dob || !pers.issued_state) return { error: ctx.isLead ? 'Enter their date of birth and state. They\'re needed to value the policy.' : 'This client is missing a birth date or state. Add it on their client record first.' };
    if (pers.dob > today()) return { error: 'The date of birth is in the future.' };
    if (!val('oc-carrier')) return { error: 'Choose the new carrier.' };
    if (!val('oc-plan')) return { error: 'Choose the plan.' };
    if (!(prem > 0)) return { error: 'Enter the monthly premium.' };
    if (!eff) return { error: 'Enter the effective date.' };
    if (eff < pers.dob) return { error: 'The effective date is before the date of birth.' };
    if (!written) return { error: 'Choose how it was written. It decides the commission.' };
    const dur = bvpDurationYr(eff), prio = bvpCalcPriority(pers.dob, eff, dur, written);
    return { row: { ...pers, company: val('oc-carrier'), plan_type: val('oc-plan'), curr_prem: prem, comm_prem: comm > 0 ? comm : prem, premium_mode: 'monthly',
      eff_date: eff, eff_month: Number(eff.slice(5, 7)), duration_yr: dur, attained_age: bvpAttainedAge(pers.dob), enrollment_type: written,
      priority: prio, calc_priority: prio, curr_pcts: [], ren_pcts: [] } };
  }

  async function valueOf(row) {
    if (window.BVP_LOA) return null;
    try {
      const b = ctx.book || {};
      const [e] = await bvpEnrichPolicies(ctx.agentId, [bvpPreparePolicy({ ...row, status: 'active' })], Number(b.discount_rate) || 10, Number(b.savings_pct) || 10, { retentionPct: bvpRetentionPct(b) });
      return Math.round(e.curr_npv * 100) / 100;
    } catch (e) { console.warn('outcome value:', e); return null; }
  }

  async function save() {
    const kind = ctx.kind, btn = $('oc-go'), c = ctx;
    btn.disabled = true; btn.textContent = 'Saving…';
    const p = { outcome: kind, policy_id: c.policy ? c.policy.id : null, lead_id: c.lead ? c.lead.id : null };
    if (c.policy && !window.BVP_LOA && c.policy.curr_npv != null) p.ltv_before = Math.round(c.policy.curr_npv * 100) / 100;
    let msg;
    if (kind === 'switched' || kind === 'won_lead') {
      const { row, error } = buildRow();
      if (error) return fail(error);
      p.row = row;
      p.status = c.confirming ? 'issued' : document.querySelector('input[name="oc-when"]:checked').value;
      if (p.status === 'issued') p.ltv_after = await valueOf(row);
      msg = p.status === 'issued' ? (c.isLead ? `${fullName(row)} is now a client` : `${fullName(c.policy)} moved to ${bvpCarrierDisplay(row.company)}`) : 'Saved. Mark it issued when the carrier approves it.';
    } else if (kind === 'staying') {
      const raw = val('oc-prem'), v = raw ? bvpReadMoney(raw) : null;
      if (raw && !(v > 0)) return fail('Enter the new premium, or leave it blank if it didn\'t change.');
      if (v) p.curr_prem = v;
      p.hold_until = holdUntil(c.policy); msg = 'Saved. They\'re off outreach until their next renewal.';
    } else if (kind === 'follow_up') {
      p.follow_up_on = val('oc-date'); p.note = val('oc-note');
      if (!p.follow_up_on || p.follow_up_on <= today()) return fail('Choose a date after today.');
      msg = 'Saved. They\'ll be back on outreach ' + day(p.follow_up_on) + '.';
    } else { p.reason = val('oc-reason'); msg = 'Saved. They\'re marked as lapsed.'; }

    const { data, error } = c.confirming
      ? await bvp.rpc('bvp_finish_outcome', { p_outcome: c.confirming.id, p_result: 'issued', p })
      : await bvp.rpc('bvp_record_outcome', { p });
    if (error) return fail(/could not find the function|PGRST202/i.test((error.message || '') + error.code) ? 'This needs a one-time database update (migration 17).' : error.message);
    hide();
    if (c.onSaved) await c.onSaved(msg, data || {});
  }

  async function close(outcome, result, onSaved) {
    const { error } = await bvp.rpc('bvp_finish_outcome', { p_outcome: outcome.id, p_result: result, p: {} });
    if (onSaved) await onSaved(error ? '⚠ ' + error.message : result === 'declined' ? 'Marked declined. They\'re back on outreach.' : 'Application withdrawn', {});
  }
  async function backOnOutreach(policyId, onSaved) {
    const { error } = await bvp.from('policies').update({ outreach_hold_until: null, follow_up_on: null }).eq('id', policyId);
    if (onSaved) await onSaved(error ? '⚠ ' + error.message : 'Back on outreach', {});
  }
  // Undo is for mistakes: offered for 30 days after a policy is marked issued.
  const canUndo = newPolicyId => list.some(o => o.status === 'issued' && String(o.new_policy_id) === String(newPolicyId) && Date.now() - new Date(o.decided_at) < 30 * 864e5);
  async function undo(newPolicyId, onSaved) {
    if (!confirm('Undo this? The new policy is removed, and the old record goes back to how it was.')) return;
    const { error } = await bvp.rpc('bvp_undo_outcome', { p_new_policy: newPolicyId });
    if (onSaved) await onSaved(error ? '⚠ ' + error.message : 'Undone', { undone: !error });
  }

  return { load, pendingFor, followUpDue, isHeld, describe, holdUntil, open, issue, close, backOnOutreach, undo, canUndo, day,
    get ready() { return ready; }, get list() { return list; } };
})();
