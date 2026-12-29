// bvp-supabase.js — BookValuePro shared Supabase client v2
// Include via: <script src="bvp-supabase.js"></script>
// Requires: <script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>

const BVP_URL  = 'https://wspxgkbcdkvlripmvnjh.supabase.co';
const BVP_ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6IndzcHhna2JjZGt2bHJpcG12bmpoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzc1NTY1MDYsImV4cCI6MjA5MzEzMjUwNn0.LwaD7RdXqS1-VrRGZHY2p0PzTXspvLUpt1XY2ldKhKk';

const bvp = window.supabase.createClient(BVP_URL, BVP_ANON);

// LOA agents don't see commission-based figures. Pages mark those elements
// .bvp-money; .bvp-loa-only elements show only to LOA agents.
(function () {
  const st = document.createElement('style');
  st.textContent = 'html.bvp-loa .bvp-money{display:none !important}.bvp-loa-only{display:none !important}html.bvp-loa .bvp-loa-only{display:revert !important}[data-bvp-beta-only][hidden],[data-bvp-no-beta][hidden]{display:none !important}';
  // Side menu: on short windows (or when zoomed in) the lower menu items, such as
  // Market Intelligence, fell below the bottom of the screen with no way to reach them.
  // The menu now scrolls up and down instead; items keep their full size.
  st.textContent += '.bvp-sidenav{overflow-y:auto !important;overflow-x:hidden !important;scrollbar-width:thin;scrollbar-color:rgba(122,191,154,.35) transparent}'
    + '.bvp-sidenav-logo,.bvp-sidenav-steps,.bvp-sidenav-bottom{flex-shrink:0}';
  document.head.appendChild(st);
})();
// True for an LOA agent (set by bvpRequireAuth before the page renders).
window.BVP_LOA = false;

// ── CONSTANTS ─────────────────────────────────────────────────
const BVP_ENROLLMENT_TYPES = [
  'OpenEnrollment', 'Underwritten',
  'FederalGuaranteedIssue', 'StateGuaranteedIssue', 'Disabled',
];

const BVP_GI_TYPES = [
  'FederalGuaranteedIssue', 'StateGuaranteedIssue', 'Disabled',
];

// ── ADMIN ACCESS ─────────────────────────────────────────────
// Single source of truth for who can see/use the admin tools.
// bookvaluepro-admin.html also enforces this server-side-of-the-UI
// (redirects away if the signed-in email isn't on this list).
// Keep in sync with public.bvp_is_admin() in the database (migration 14) and
// ADMIN_EMAILS in the contact-alert server function.
const BVP_ADMIN_EMAILS = ['info@bookvaluepro.com', 'jason@bookvaluepro.com', 'josh@bookvaluepro.com'];

function bvpIsAdmin(email) {
  return !!email && BVP_ADMIN_EMAILS.includes(String(email).trim().toLowerCase());
}

// Shows the "Admin" link in the side nav only for whitelisted emails.
// Call once per page, right after the auth session is confirmed.
function bvpSetAdminNavVisible(email) {
  const el = document.getElementById('bvp-sidenav-admin');
  if (!el) return;
  const yes = bvpIsAdmin(email);
  document.documentElement.classList.toggle('bvp-admin', yes);
  el.style.display = yes ? 'flex' : 'none';
}

// Enrollment type display name map — populated at runtime from enrollment_types table.
// Keys are camelCase DB values; values are human-readable display names.
// Falls back to the key itself if not yet loaded.
const BVP_ENROLL_DISPLAY = {
  'OpenEnrollment':          'Open Enrollment',
  'Underwritten':            'Underwritten',
  'FederalGuaranteedIssue':  'Federal Guaranteed Issue',
  'StateGuaranteedIssue':    'State Guaranteed Issue',
  'Disabled':                'Disabled',
};

// Fetches enrollment_types from Supabase and updates BVP_ENROLL_DISPLAY with DB display_names.
// Call once at app init. Safe to call multiple times.
async function bvpLoadEnrollmentTypes() {
  const { data, error } = await bvp.from('enrollment_types').select('name, display_name');
  if (error) { console.warn('bvpLoadEnrollmentTypes:', error); return; }
  data.forEach(row => {
    if (row.display_name) BVP_ENROLL_DISPLAY[row.name] = row.display_name;
  });
}

// Returns the human-readable display name for an enrollment type key.
function bvpEnrollDisplay(key) {
  return BVP_ENROLL_DISPLAY[key] || key;
}

// Medicare Supplement plans.
//   bvpPlanCanon(planType) → the plan as written in a standard way: 'A' … 'N',
//     'HD F' or 'HD G'; null when it isn't a standardized plan (or is missing).
//     Understands "Plan G", "G", "PLAN-G", "High Deductible Plan G", "HDG",
//     "HD-G", "Medicare Supplement Plan N", "G - High Deductible".
//   bvpPlanKey(planType) → the commission_rates plan whose rates value it:
//     'A', 'F', 'G', 'HD F', 'HD G' or 'N'. Plans with no rates of their own use
//     the nearest one (Josh, 2026-12-07): B → A, C → F, D → G, every other → G.
//     null when it isn't a standardized plan.
//   bvpNormalizePlan(planType) → bvpPlanKey, or 'G' for the math.
const BVP_RATE_PLANS = ['A', 'F', 'G', 'HD F', 'HD G', 'N'];
const BVP_PLAN_RATE_FALLBACK = { B: 'A', C: 'F', D: 'G' }; // any other letter → G
const BVP_PLAN_CHOICES = ['A', 'B', 'C', 'D', 'F', 'HD F', 'G', 'HD G', 'K', 'L', 'M', 'N'];
function bvpPlanCanon(planType) {
  if (!planType) return null;
  let s = String(planType).toUpperCase()
    .replace(/MEDICARE\s+SUPPLEMENT|MED\s*SUPP?\b|\bPLAN\b/g, ' ')
    .replace(/[^A-Z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  const compact = s.replace(/\s/g, '');
  let m = compact.match(/^HD([FG])$/) || compact.match(/^([FG])HD$/);
  if (m) return 'HD ' + m[1];
  const hd = /HIGH\s*DEDUCTIBLE|\bHI\s*DED|\bHD\b/.test(s);
  const letters = s.replace(/HIGH\s*DEDUCTIBLE|\bHI\s*DED\w*|\bHD\b/g, ' ').split(' ').filter(t => /^[A-N]$/.test(t));
  if (letters.length !== 1) return null;
  const L = letters[0];
  if (hd) return (L === 'F' || L === 'G') ? 'HD ' + L : null;
  return L;
}
function bvpPlanKey(planType) {
  const c = bvpPlanCanon(planType);
  if (!c) return null;
  return BVP_RATE_PLANS.includes(c) ? c : (BVP_PLAN_RATE_FALLBACK[c] || 'G');
}
function bvpNormalizePlan(planType) {
  return bvpPlanKey(planType) || 'G';
}

// Text from a file or a user, made safe to put inside HTML.
function bvpEsc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ── UPLOAD / EDIT VALUE READERS (2026-11-30) ──────────────────
// Shared by the Upload page and the Clients page so a value typed in either
// place is read the same way.

// How a client pays. comm_prem / curr_prem are always stored MONTHLY.
const BVP_PREMIUM_MODES = {
  monthly:    { label: 'Monthly',     perYear: 12 },
  quarterly:  { label: 'Quarterly',   perYear: 4  },
  semiannual: { label: 'Semi-annual', perYear: 2  },
  annual:     { label: 'Annual',      perYear: 1  },
};
// "M", "Mo", "Monthly", "12", "EFT monthly" → 'monthly'; "Q"/"Qtrly"/"4" → 'quarterly';
// "S", "SA", "Semi-Annual", "Half yearly", "2" → 'semiannual'; "A", "Ann", "Yearly", "1" → 'annual'.
// Number codes mean different things in different systems: payments per year
// (12 = monthly, 1 = annual) or months between payments (1 = monthly, 12 = annual).
// numberScheme: 'perYear' (default) or 'months'; the Upload page picks it from
// the whole column (any 3 or 6 means months between payments).
// EFT / ACH / PAC / bank draft are monthly drafts.
function bvpPremiumModeOf(raw, numberScheme = 'perYear') {
  if (raw == null) return null;
  const s = String(raw).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    const map = numberScheme === 'months' ? { 1: 'monthly', 3: 'quarterly', 6: 'semiannual', 12: 'annual' }
                                          : { 12: 'monthly', 4: 'quarterly', 2: 'semiannual', 1: 'annual' };
    return map[n] || null;
  }
  if (/^(m|mo|mon|mth|mthly|month|monthly)$/.test(s) || /\bmonth|\beft\b|\bach\b|\bpac\b|bank draft|\bdraft/.test(s)) return 'monthly';
  if (/^(q|qtr|qtrly|quarter|quarterly)$/.test(s) || /\bquarter/.test(s)) return 'quarterly';
  if (/^(s|sa|semi|semi annual|semiannual|semi annually|half|half year|half yearly|biannual|bi annual)$/.test(s) || /\bsemi\b|\bsemi ?annual|\bhalf/.test(s)) return 'semiannual';
  if (/^(a|an|ann|annual|annually|year|yearly|yr)$/.test(s) || /\bannual|\byear/.test(s)) return 'annual';
  return null;
}
// An amount paid per `mode` as a monthly amount.
function bvpToMonthly(amount, mode) {
  const m = BVP_PREMIUM_MODES[mode] || BVP_PREMIUM_MODES.monthly;
  return amount == null ? null : Math.round(amount * m.perYear / 12 * 100) / 100;
}

// "OE", "Open Enrollment", "UW", "Underwritten", "Full underwriting", "State GI",
// "Birthday rule", "GI", "Guaranteed Issue", "Federal GI", "Disabled", "Under 65"
// → the enrollment_types key. Plain "GI" means federal guaranteed issue.
function bvpEnrollmentTypeOf(raw) {
  if (raw == null) return null;
  const s = String(raw).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!s) return null;
  if (/disab|under 65|u65|\bssdi\b/.test(s)) return 'Disabled';
  if (/state|birthday|anniversary rule|\bsgi\b/.test(s)) return 'StateGuaranteedIssue';
  if (/^(gi|fgi)$|guarant|federal/.test(s)) return 'FederalGuaranteedIssue';
  if (/^(oe|oep|open)$|open enrol/.test(s)) return 'OpenEnrollment';
  if (/^(uw|u w|mu)$|underwr|medical/.test(s)) return 'Underwritten';
  return null;
}
// Enrollment types that always sit in Loyalty Watch (Josh, 2026-11-30).
const BVP_LOYALTY_ONLY_TYPES = ['FederalGuaranteedIssue', 'Disabled'];

// Money from text: "$1,234.56", "1234.5", "(12.00)". Blank or unreadable → null.
function bvpReadMoney(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === 'number') return isFinite(val) ? val : null;
  const s = String(val).trim();
  if (!s) return null;
  const neg = /^\(.*\)$/.test(s) || /^-/.test(s);
  const cleaned = s.replace(/[^0-9.]/g, '');
  if (!cleaned || (cleaned.match(/\./g) || []).length > 1) return null;
  const n = parseFloat(cleaned);
  return isNaN(n) ? null : (neg ? -n : n);
}

// A date as 'YYYY-MM-DD', or null when it can't be read. Accepts:
//   2026-01-15 · 1/15/1949 · 01-15-1949 · 1.15.1949 · Jan 15 1949 · 15-Jan-1949 ·
//   19490115 · Excel date numbers (e.g. 17913) · Date objects.
// Day-first (15/01/1949) is used only when the first number can't be a month.
// Two-digit years: a birth date ('dob') is always in the past (49 → 1949);
// other dates go to the nearest century that isn't more than 2 years ahead.
function bvpReadDate(val, kind = 'date') {
  if (val === null || val === undefined || val === '') return null;
  const today = new Date();
  const ymd = (y, m, d) => {
    if (!(y >= 1850 && y <= 2200 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCMonth() !== m - 1) return null; // e.g. Feb 30
    return dt.toISOString().slice(0, 10);
  };
  const fullYear = y2 => {
    if (y2 >= 100) return y2;
    const nowY = today.getFullYear();
    let y = 2000 + y2;
    if (kind === 'dob') { if (y > nowY) y -= 100; }
    else if (y > nowY + 2) y -= 100;
    return y;
  };
  if (val instanceof Date) return isNaN(val) ? null : ymd(val.getFullYear(), val.getMonth() + 1, val.getDate());
  const s = String(val).trim();
  let m;
  // Excel serial day number (days since 1899-12-30), e.g. 17913 = 1949-01-15.
  if ((/^\d{5}(\.\d+)?$/.test(s) || (/^\d{4}(\.\d+)?$/.test(s) && Number(s) > 2200)) && Number(s) < 80000) {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(s)) * 864e5);
    return d.toISOString().slice(0, 10);
  }
  if ((m = s.match(/^(\d{4})(\d{2})(\d{2})$/))) return ymd(+m[1], +m[2], +m[3]);                    // 19490115
  if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T].*)?$/))) return ymd(+m[1], +m[2], +m[3]); // 1949-01-15
  if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})(?:[ T].*)?$/))) {                      // 1/15/49
    let a = +m[1], b = +m[2];
    const y = fullYear(+m[3]);
    if (a > 12 && b <= 12) [a, b] = [b, a];  // day first
    return ymd(y, a, b);
  }
  const MONTHS = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
  if ((m = s.match(/^(\d{1,2})[\s-]+([a-z]{3,})\.?[\s-,]+(\d{2}|\d{4})$/i))) {                           // 15-Jan-1949
    const mi = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase());
    return mi < 0 ? null : ymd(fullYear(+m[3]), mi + 1, +m[1]);
  }
  if ((m = s.match(/^([a-z]{3,})\.?\s+(\d{1,2}),?\s+(\d{2}|\d{4})$/i))) {                                // Jan 15, 1949
    const mi = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
    return mi < 0 ? null : ymd(fullYear(+m[3]), mi + 1, +m[2]);
  }
  return null;
}

// ── CARRIERS ──────────────────────────────────────────────────
// Single source of truth: the `carriers` table in Supabase (see
// claude/carriers_table_migration.sql). No carrier names are hard-coded
// anywhere on the site — to add a carrier, insert a row in `carriers`.
//
//   name          — internal key stored in policies.company, policies.ren_carrier,
//                   commission_rates.carrier and every uw_* table's carrier column
//   display_name  — what agents see in dropdowns
//   aliases       — other spellings found in agents' upload files (used to
//                   auto-match the carrier column on the Upload page)
//   is_generic    — the fallback rate schedule (exactly one row)
//   include_in_uw — shows as a chip on the UW Assistant page
//
// Call `await bvpLoadCarriers()` once before using the sync helpers below.
let BVP_CARRIERS = [];          // active rows from the carriers table, in display order
let _bvpCarriersPromise = null;

async function bvpLoadCarriers(force = false) {
  if (_bvpCarriersPromise && !force) return _bvpCarriersPromise;
  _bvpCarriersPromise = (async () => {
    const { data, error } = await bvp
      .from('carriers')
      .select('name, display_name, aliases, is_generic, include_in_uw, sort_order')
      .eq('is_active', true)
      .order('sort_order', { ascending: true })
      .order('display_name', { ascending: true });
    if (error) {
      console.error('bvpLoadCarriers: could not load the carriers table —', error);
      _bvpCarriersPromise = null; // allow a retry on the next call
      BVP_CARRIERS = [];
      return BVP_CARRIERS;
    }
    BVP_CARRIERS = (data || []).map(c => ({ ...c, aliases: c.aliases || [] }));
    return BVP_CARRIERS;
  })();
  return _bvpCarriersPromise;
}

// Internal name of the fallback ("generic") rate schedule, or null if none is configured.
function bvpGenericCarrier() {
  const g = BVP_CARRIERS.find(c => c.is_generic);
  return g ? g.name : null;
}

// Carrier rows, optionally excluding the generic row and/or limited to UW carriers.
function bvpCarrierList({ includeGeneric = true, uwOnly = false } = {}) {
  return BVP_CARRIERS.filter(c =>
    (includeGeneric || !c.is_generic) && (!uwOnly || (c.include_in_uw && !c.is_generic)));
}

// Internal names of the carriers shown on the UW Assistant.
function bvpUWCarriers() {
  return bvpCarrierList({ includeGeneric: false, uwOnly: true }).map(c => c.name);
}

// Display name for an internal carrier key (falls back to the key itself).
function bvpCarrierDisplay(name) {
  if (!name) return name;
  const c = BVP_CARRIERS.find(r => r.name === name);
  return (c && c.display_name) || name;
}

// Matches a free-text carrier string (e.g. from an upload file) to a carrier's
// internal name using name, display_name and aliases. Case/punctuation-insensitive.
// Returns null when nothing matches.
function bvpMatchCarrier(raw) {
  const norm = v => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const target = norm(raw);
  if (!target) return null;
  const hit = BVP_CARRIERS.find(c =>
    [c.name, c.display_name, ...(c.aliases || [])].some(v => norm(v) === target));
  return hit ? hit.name : null;
}

// ── AUTH ──────────────────────────────────────────────────────
const BVP_IDLE_TIMEOUT_MS = 4 * 60 * 60 * 1000; // 4 hours
const BVP_LAST_ACTIVE_KEY = 'bvp_last_active';

function bvpTrackActivity() {
  localStorage.setItem(BVP_LAST_ACTIVE_KEY, Date.now().toString());
}

function bvpIsSessionExpired() {
  const last = parseInt(localStorage.getItem(BVP_LAST_ACTIVE_KEY) || '0');
  if (!last) return false;
  return (Date.now() - last) > BVP_IDLE_TIMEOUT_MS;
}

let _bvpIdleTimer = null;
function bvpStartIdleTimer() {
  if (_bvpIdleTimer) return;
  const reset = () => bvpTrackActivity();
  ['mousedown','mousemove','keydown','touchstart','scroll','click'].forEach(evt => {
    document.addEventListener(evt, reset, { passive: true });
  });
  _bvpIdleTimer = setInterval(async () => {
    if (bvpIsSessionExpired()) {
      clearInterval(_bvpIdleTimer);
      await bvp.auth.signOut();
      localStorage.removeItem(BVP_LAST_ACTIVE_KEY);
      window.location.href = 'index.html';
    }
  }, 5 * 60 * 1000);
}

// Signed-in check only (no plan check). Used by the Plans and Account pages,
// which people without an active plan still need to reach.
async function bvpRequireLogin() {
  if (bvpIsSessionExpired()) {
    await bvp.auth.signOut();
    localStorage.removeItem(BVP_LAST_ACTIVE_KEY);
    window.location.href = 'index.html';
    return null;
  }
  const { data: { session } } = await bvp.auth.getSession();
  if (!session) { window.location.href = 'index.html'; return null; }
  bvpTrackActivity();
  bvpStartIdleTimer();
  bvpInstallUserMenu(session);
  return session;
}

// Signed in AND has access (beta tester, admin, active/trial plan, or a seat
// on a paying agency). Everyone else is sent to the Plans page.
// Every tool page calls this.
async function bvpRequireAuth() {
  const session = await bvpRequireLogin();
  if (!session) return null;
  let access = await bvpGetAccess();
  if (!access.has_access) { window.location.href = BVP_PLANS_PAGE; return null; }
  if (await bvpMaybeStartBetaAgency(access)) access = await bvpGetAccess(true);
  // Unfinished setup → the setup pages first (agency setup, then your profile).
  if (await bvpEnforceSetup(access)) return null;
  bvpAddAccountNav(access);
  return session;
}

// ── ACCESS & BILLING ─────────────────────────────────────────
const BVP_PLANS_PAGE   = 'bookvaluepro-plans.html';
const BVP_ACCOUNT_PAGE = 'bookvaluepro-account.html';
const BVP_CONTACT_PAGE = 'bookvaluepro-contact.html';

// Display prices — must match the prices set up in Stripe.
const BVP_PRICING = {
  individual_monthly: { label: 'Individual — Monthly', amount: 44.99, interval: 'month' },
  individual_annual:  { label: 'Individual — Annual',  amount: 499,   interval: 'year'  },
  agency:             { label: 'Agency',               amount: 400,   interval: 'month', includedLicenses: 10, extraLicense: 40 },
};
// Free-trial length in days. Must match the trial set in Stripe /
// the create-checkout-session function. All trial wording on the site
// (home, Plans, Account) is filled in from this value.
const BVP_TRIAL_DAYS = 14;

// "14 days" / "14-day" wording for the trial.
function bvpTrialText(kind) {
  const d = BVP_TRIAL_DAYS;
  if (kind === 'adj') return `${d}-day`;
  return `${d} ${d === 1 ? 'day' : 'days'}`;
}

// Date the trial ends if started today.
function bvpTrialEndDate(from) {
  const d = from ? new Date(from) : new Date();
  d.setDate(d.getDate() + BVP_TRIAL_DAYS);
  return d;
}

// Fill any element marked data-bvp-trial="days" or "adj" with the trial wording.
function bvpFillTrialText(root) {
  (root || document).querySelectorAll('[data-bvp-trial]').forEach(el => {
    el.textContent = bvpTrialText(el.getAttribute('data-bvp-trial'));
  });
}
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => bvpFillTrialText());
  else bvpFillTrialText();
}

// Monthly agency price for a given number of licenses in use.
function bvpAgencyMonthly(licenses) {
  const p = BVP_PRICING.agency;
  return p.amount + Math.max(0, (licenses || 1) - p.includedLicenses) * p.extraLicense;
}

// ── OPEN BETA (migration 9) ──────────────────────────────────
// The beta end date and on/off switch live in the beta_program table (Admin →
// Beta testers). While it runs, everyone signed in has free access; on the day
// after ends_on, people without a plan go to the Plans page as usual.
let _bvpBetaProgram;
async function bvpGetBetaProgram() {
  if (_bvpBetaProgram !== undefined) return _bvpBetaProgram;
  const { data, error } = await bvp.from('beta_program').select('open_signup, ends_on').eq('id', 1).maybeSingle();
  if (error || !data) { if (error) console.warn('bvpGetBetaProgram:', error.message); _bvpBetaProgram = null; return null; }
  const today = new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD, local
  _bvpBetaProgram = { open: !!data.open_signup, endsOn: data.ends_on, running: !!data.open_signup && today <= data.ends_on };
  return _bvpBetaProgram;
}

// "March 31, 2027" from a YYYY-MM-DD date (no time-zone shift).
function bvpFmtDay(ymd) {
  if (!ymd) return '';
  const [y, m, d] = String(ymd).slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
}

// Pages mark beta wording with:
//   data-bvp-beta-only  → shown only while the beta runs
//   data-bvp-no-beta    → shown only when it doesn't
//   data-bvp-beta-end   → filled with the end date ("March 31, 2027")
async function bvpFillBetaText(root) {
  root = root || document;
  if (!root.querySelector('[data-bvp-beta-only],[data-bvp-no-beta],[data-bvp-beta-end]')) return null;
  const prog = await bvpGetBetaProgram().catch(() => null);
  const on = !!(prog && prog.running);
  root.querySelectorAll('[data-bvp-beta-only]').forEach(el => { el.hidden = !on; });
  root.querySelectorAll('[data-bvp-no-beta]').forEach(el => { el.hidden = on; });
  root.querySelectorAll('[data-bvp-beta-end]').forEach(el => { el.textContent = prog ? bvpFmtDay(prog.endsOn) : ''; });
  return prog;
}
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => bvpFillBetaText());
  else bvpFillBetaText();
}

// Someone who chose "I run an agency" at sign-up gets their agency created
// (free, no Stripe) the first time they're signed in during the beta.
// Returns true if an agency was just created.
async function bvpMaybeStartBetaAgency(access) {
  if (!access || access.reason !== 'beta' || access.agency_id) return false;
  const { data: { user } } = await bvp.auth.getUser();
  const meta = (user && user.user_metadata) || {};
  if (meta.signup_type !== 'agency' || meta.agency_started || !meta.agency_name) return false;
  const { error } = await bvp.rpc('bvp_beta_start_agency', { p_name: meta.agency_name });
  if (error) { console.warn('bvpMaybeStartBetaAgency:', error.message); return false; }
  await bvp.auth.updateUser({ data: { agency_started: true } }).catch(() => {});
  _bvpAccessCache = null; _bvpSetupCache = null;
  return true;
}

// Start an agency during the beta from the Account page.
async function bvpStartBetaAgency(name) {
  const { error } = await bvp.rpc('bvp_beta_start_agency', { p_name: name });
  if (error) throw new Error(error.message);
  await bvp.auth.updateUser({ data: { signup_type: 'agency', agency_name: name, agency_started: true } }).catch(() => {});
  _bvpAccessCache = null; _bvpSetupCache = null;
}

let _bvpAccessCache = null;

// Returns { has_access, reason, plan, status, trial_ends_at, current_period_end,
//           cancel_at_period_end, agency_id, role, beta_ends_on }
// reason: admin | beta | individual | agency_owner | agency_member
//         | agency_inactive | no_plan | signed_out
async function bvpGetAccess(force = false) {
  if (_bvpAccessCache && !force) return _bvpAccessCache;
  const { data, error } = await bvp.rpc('bvp_my_access');
  if (error) {
    // If the check itself can't run, don't lock people out of the page —
    // the database rules (migration 2) still block unpaid access to data.
    console.warn('bvpGetAccess:', error.message);
    return { has_access: true, reason: 'unknown', error: error.message };
  }
  _bvpAccessCache = data || { has_access: false, reason: 'no_plan' };
  _bvpRememberNavAccess(_bvpAccessCache);
  return _bvpAccessCache;
}

// Calls one of our Supabase Edge Functions and returns its JSON.
// Throws an Error with a readable message on failure.
async function bvpCallFunction(name, body = {}) {
  const { data, error } = await bvp.functions.invoke(name, { body });
  if (error) {
    let msg = error.message || 'Request failed';
    try { const j = await error.context.json(); if (j && j.error) msg = j.error; } catch (_) {}
    throw new Error(msg);
  }
  return data;
}

// The folder this site is served from (so Stripe can send people back here).
function bvpSiteBase() {
  return new URL('.', window.location.href).href;
}

async function bvpStartCheckout(plan, agencyName = '') {
  const { url } = await bvpCallFunction('create-checkout-session', { plan, agencyName, returnBase: bvpSiteBase() });
  window.location.href = url;
}

async function bvpOpenBillingPortal() {
  const { url } = await bvpCallFunction('customer-portal', { returnBase: bvpSiteBase() });
  window.location.href = url;
}

// Adds "Contact Us" (everyone) and, for agency owners, "Agency" + "Team" links
// to the bottom of the side nav on every tool page.
function _bvpNavLink(id, href, label, svgPaths) {
  const a = document.createElement('a');
  a.href = href;
  a.className = 'bvp-sidenav-item';
  a.id = id;
  a.innerHTML = '<span class="bvp-sidenav-node"><svg viewBox="0 0 24 24">' + svgPaths + '</svg></span><span class="bvp-sidenav-label">' + label + '</span>';
  // Match on page + its ?view= (so "Agency Outreach" and "Renewal Outreach" light up separately).
  const here = location.pathname.split('/').pop() + (new URLSearchParams(location.search).get('view') === 'agency' ? '?view=agency' : '');
  if (here === href) a.classList.add('active');
  return a;
}

// ── NAME MENU (top right) ─────────────────────────────────────
// Replaces the email + "Sign out" button in the header of every signed-in page
// with the agent's initials and name. Clicking it opens: name and email,
// Account, Sign out. (Contact Us stays in the side menu.)
// Pages keep writing to their #agent-email / #agent-name spans; those spans are
// simply hidden. Pages whose header has no Sign out button are left alone.
const _BVP_MENU_CSS = `
.bvp-um{position:relative;flex-shrink:0;font-family:'DM Sans',sans-serif}
.bvp-um-btn{display:flex;align-items:center;gap:9px;background:transparent;border:1px solid rgba(122,191,154,.3);border-radius:22px;padding:4px 12px 4px 4px;color:#cfe8da;cursor:pointer;font:inherit;font-size:13px;max-width:260px}
.bvp-um-btn:hover,.bvp-um-btn[aria-expanded="true"]{border-color:#3da272;color:#fff}
.bvp-um-btn:focus-visible{outline:2px solid #3da272;outline-offset:2px}
.bvp-um-av{width:28px;height:28px;border-radius:50%;flex-shrink:0;background:#1a5c3a;border:1.5px solid #3da272;color:#fff;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:600;letter-spacing:.03em}
.bvp-um-name{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bvp-um-caret{width:10px;height:10px;flex-shrink:0;stroke:currentColor;fill:none;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round;transition:transform .15s}
.bvp-um-btn[aria-expanded="true"] .bvp-um-caret{transform:rotate(180deg)}
.bvp-um-pop{position:absolute;right:0;top:calc(100% + 8px);min-width:240px;background:#fff;border:1px solid #dde8e2;border-radius:12px;box-shadow:0 12px 32px rgba(13,46,30,.18);padding:6px;z-index:900;display:none}
.bvp-um-pop.open{display:block}
.bvp-um-who{padding:10px 12px 12px;border-bottom:1px solid #eef3f0;margin-bottom:6px}
.bvp-um-who b{display:block;color:#0d2e1e;font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bvp-um-who span{display:block;color:#556b5e;font-size:12px;margin-top:2px;word-break:break-all}
.bvp-um-item{display:flex;align-items:center;gap:10px;width:100%;padding:9px 12px;border:none;background:none;border-radius:8px;color:#1a1a1a;font:inherit;font-size:14px;text-decoration:none;cursor:pointer;text-align:left}
.bvp-um-item:hover,.bvp-um-item:focus-visible{background:#e6f5ee;color:#1a5c3a;outline:none}
.bvp-um-item.current{color:#1a5c3a;font-weight:600}
.bvp-um-item svg{width:16px;height:16px;flex-shrink:0;stroke:currentColor;fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.bvp-um-sep{height:1px;background:#eef3f0;margin:6px 4px}
.bvp-um-hide{display:none !important}
@media (max-width:640px){.bvp-um-name,.bvp-um-caret{display:none}.bvp-um-btn{padding:3px;border-radius:50%}}`;

function _bvpInitials(name, email) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return String(email || '?').slice(0, 1).toUpperCase();
}

function _bvpEsc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
}

// The agent's name: licensing name, else sender-profile name, else nothing.
// Cached for the browser session so the menu doesn't flicker between pages.
async function _bvpMenuName(session) {
  const key = 'bvp_menu_name_' + session.user.id;
  try { const c = sessionStorage.getItem(key); if (c !== null) return c; } catch (_) {}
  let name = '';
  try {
    const [{ data: lic }, { data: prof }] = await Promise.all([
      bvp.from('agent_licensing').select('full_name').eq('user_id', session.user.id).maybeSingle(),
      bvp.from('agent_profiles').select('display_name').eq('user_id', session.user.id).maybeSingle(),
    ]);
    name = ((lic && lic.full_name) || (prof && prof.display_name) || '').trim();
  } catch (_) {}
  try { sessionStorage.setItem(key, name); } catch (_) {}
  return name;
}

// Call after the agent's name changes (e.g. on the Account page) to refresh it.
function bvpClearMenuName() {
  try { Object.keys(sessionStorage).filter(k => k.startsWith('bvp_menu_name_')).forEach(k => sessionStorage.removeItem(k)); } catch (_) {}
}

async function bvpInstallUserMenu(session) {
  if (!session || document.getElementById('bvp-um')) return;
  const signout = document.querySelector('header .bvp-signout[onclick*="bvpSignOut"], header .btn-signout[onclick*="bvpSignOut"]');
  if (!signout) return;

  if (!document.getElementById('bvp-um-css')) {
    const st = document.createElement('style');
    st.id = 'bvp-um-css'; st.textContent = _BVP_MENU_CSS;
    document.head.appendChild(st);
  }

  const email = session.user.email || '';
  const here = location.pathname.split('/').pop();
  const wrap = document.createElement('div');
  wrap.className = 'bvp-um'; wrap.id = 'bvp-um';
  wrap.innerHTML = `
    <button type="button" class="bvp-um-btn" aria-haspopup="menu" aria-expanded="false" aria-controls="bvp-um-pop">
      <span class="bvp-um-av" aria-hidden="true"></span>
      <span class="bvp-um-name"></span>
      <svg class="bvp-um-caret" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5l3 3 3-3"/></svg>
    </button>
    <div class="bvp-um-pop" id="bvp-um-pop" role="menu">
      <div class="bvp-um-who"><b></b><span>${_bvpEsc(email)}</span></div>
      <a role="menuitem" class="bvp-um-item${here === BVP_ACCOUNT_PAGE ? ' current' : ''}" href="${BVP_ACCOUNT_PAGE}">
        <svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.2 3.6-7 8-7s8 2.8 8 7"/></svg>Account</a>
      <div class="bvp-um-sep" role="separator"></div>
      <button role="menuitem" type="button" class="bvp-um-item" data-act="signout">
        <svg viewBox="0 0 24 24"><path d="M15 4h3a2 2 0 012 2v12a2 2 0 01-2 2h-3"/><path d="M10 17l-5-5 5-5"/><path d="M5 12h11"/></svg>Sign out</button>
    </div>`;

  // Hide the old email text and Sign out button; put the menu where they were.
  const parent = signout.parentElement;
  parent.querySelectorAll(':scope > .bvp-agent-email, :scope > .agent-email').forEach(el => el.classList.add('bvp-um-hide'));
  signout.classList.add('bvp-um-hide');
  parent.insertBefore(wrap, signout);

  const btn = wrap.querySelector('.bvp-um-btn');
  const pop = wrap.querySelector('.bvp-um-pop');
  const items = () => [...pop.querySelectorAll('.bvp-um-item')];
  const setName = (name) => {
    const label = name || email;
    wrap.querySelector('.bvp-um-av').textContent = _bvpInitials(name, email);
    wrap.querySelector('.bvp-um-name').textContent = label;
    wrap.querySelector('.bvp-um-who b').textContent = label;
    btn.setAttribute('aria-label', `Account menu for ${label}`);
    btn.title = email;
  };
  const open = (focusFirst) => {
    pop.classList.add('open'); btn.setAttribute('aria-expanded', 'true');
    if (focusFirst) items()[0].focus();
  };
  const close = (refocus) => {
    if (!pop.classList.contains('open')) return;
    pop.classList.remove('open'); btn.setAttribute('aria-expanded', 'false');
    if (refocus) btn.focus();
  };

  setName('');
  btn.addEventListener('click', () => pop.classList.contains('open') ? close(false) : open(false));
  btn.addEventListener('keydown', e => { if (e.key === 'ArrowDown') { e.preventDefault(); open(true); } });
  pop.addEventListener('keydown', e => {
    const list = items(), i = list.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); close(true); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); list[(i + 1) % list.length].focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); list[(i - 1 + list.length) % list.length].focus(); }
    else if (e.key === 'Tab') close(false);
  });
  document.addEventListener('click', e => { if (!wrap.contains(e.target)) close(false); });
  pop.querySelector('[data-act="signout"]').addEventListener('click', () => { bvpClearMenuName(); bvpSignOut(); });

  setName(await _bvpMenuName(session));
}

// Agency roles. Managers (owner + admins) see the team's books and can send
// outreach for any team client; only the owner changes the team or billing.
function bvpAgencyRole(access) { return (access && access.agency_id && access.role) || null; }
function bvpIsAgencyManager(access) { return ['owner', 'admin'].includes(bvpAgencyRole(access)); }
function bvpIsAgencyOwner(access) { return bvpAgencyRole(access) === 'owner'; }

function bvpAddAccountNav(access) {
  const bottom = document.querySelector('.bvp-sidenav-bottom');
  if (!bottom) return;
  // Drawn early from the remembered answer? Undo whatever no longer applies.
  if (!bvpIsAgencyManager(access)) {
    ['bvp-sidenav-agency-group', 'bvp-sidenav-agency', 'bvp-sidenav-agency-clients',
     'bvp-sidenav-agency-outreach', 'bvp-sidenav-team'].forEach(id => document.getElementById(id)?.remove());
  } else if (!bvpIsAgencyOwner(access)) {
    document.getElementById('bvp-sidenav-team')?.remove();
  }
  const first = bottom.firstChild;
  if (bvpIsAgencyManager(access) && !document.getElementById('bvp-sidenav-agency')) {
    // An "Agency" group at the end of the main menu.
    const steps = document.querySelector('.bvp-sidenav-steps') || bottom;
    const sep = document.createElement('div');
    sep.className = 'bvp-sidenav-group';
    sep.id = 'bvp-sidenav-agency-group';
    sep.style.cssText = 'margin:10px 21px 4px;padding-top:10px;border-top:1px solid rgba(61,162,114,0.15);font-size:10px;letter-spacing:.12em;text-transform:uppercase;color:rgba(122,191,154,.55);white-space:nowrap;height:24px;';
    sep.innerHTML = '<span class="bvp-sidenav-label" style="font-size:10px;">Agency</span>'; // hidden until the menu expands
    steps.appendChild(sep);
    steps.appendChild(_bvpNavLink('bvp-sidenav-agency', BVP_AGENCY_PAGE, 'Agency Overview',
      '<path d="M3 21h18"/><path d="M5 21V8l7-5 7 5v13"/><path d="M9 21v-6h6v6"/>'));
    steps.appendChild(_bvpNavLink('bvp-sidenav-agency-clients', BVP_AGENCY_CLIENTS_PAGE, 'Agency Clients',
      '<circle cx="9" cy="8" r="3.2"/><path d="M3.5 20c0-3.3 2.5-5.5 5.5-5.5s5.5 2.2 5.5 5.5"/><circle cx="17" cy="8.5" r="2.4"/><path d="M15.5 14.7c2.6.3 4.5 2.3 4.5 5.3"/>'));
    steps.appendChild(_bvpNavLink('bvp-sidenav-agency-outreach', BVP_AGENCY_OUTREACH_PAGE, 'Agency Outreach',
      '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m2 7 10 7 10-7"/>'));
    if (bvpIsAgencyOwner(access)) {
      steps.appendChild(_bvpNavLink('bvp-sidenav-team', BVP_TEAM_PAGE, 'Team',
        '<circle cx="9" cy="8" r="3.2"/><path d="M3.5 20c0-3.3 2.5-5.5 5.5-5.5s5.5 2.2 5.5 5.5"/><path d="M17 11v6M14 14h6"/>'));
    }
    // On short screens the longer menu may need to scroll.
    const nav = document.getElementById('bvp-sidenav');
    if (nav) nav.style.overflowY = 'auto';
  }
  // Account and Sign out live in the name menu at the top right (bvpInstallUserMenu).
  // "Contact Us" stays in the side menu, at the top of the bottom section.
  if (!document.getElementById('bvp-sidenav-contact')) {
    bottom.insertBefore(_bvpNavLink('bvp-sidenav-contact', BVP_CONTACT_PAGE, 'Contact Us',
      '<path d="M21 11.5a8.4 8.4 0 01-12.3 7.5L3 21l2-5.4A8.4 8.4 0 1121 11.5z"/><path d="M9.8 9.3a2.3 2.3 0 014.4.9c0 1.5-2.2 2-2.2 3.3"/><path d="M12 16.3h.01"/>'), bottom.firstChild);
  }
}

// ── AGENCIES ─────────────────────────────────────────────────
const BVP_AGENCY_PAGE = 'bookvaluepro-agency.html';
const BVP_TEAM_PAGE   = 'bookvaluepro-agency-team.html';
const BVP_JOIN_PAGE   = 'bookvaluepro-join.html';
const BVP_AGENCY_CLIENTS_PAGE  = 'bookvaluepro-agency-clients.html';
const BVP_AGENCY_OUTREACH_PAGE = 'bookvaluepro-outreach.html?view=agency';

// A team member's name for display: their sender-profile name, else their email.
function bvpMemberLabel(m) { return (m && (m.display_name || m.email)) || 'Agent'; }

// Loads every team member's active book, enriched with their OWN commission
// rates and assumptions (the same numbers each agent sees on their dashboard).
// Returns [{ member, book, policies, savingsPct, discountPct, error }].
// onAgent(result, done, total) is called as each agent finishes.
async function bvpLoadTeamBooks(roster, onAgent = null, concurrency = 4) {
  const results = [];
  const queue = [...roster];
  let done = 0;
  await bvpLoadCarriers().catch(() => {});
  const worker = async () => {
    while (queue.length) {
      const member = queue.shift();
      const r = { member, book: null, policies: [], savingsPct: 10, discountPct: 10, error: null };
      try {
        r.book = await bvpGetActiveBook(member.user_id);
        if (r.book) {
          r.discountPct = Number(r.book.discount_rate) || 10;
          r.savingsPct = Number(r.book.savings_pct) || 10;
          const raw = await bvpGetPolicies(r.book.id);
          if (raw.length) r.policies = await bvpEnrichPolicies(member.user_id, raw, r.discountPct, r.savingsPct, { retentionPct: bvpRetentionPct(r.book) });
        }
      } catch (err) {
        console.error('bvpLoadTeamBooks', member.email, err);
        r.error = err.message || String(err);
      }
      results.push(r);
      done += 1;
      if (onAgent) onAgent(r, done, roster.length);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, queue.length)) }, worker));
  return results;
}

// Sends non-managers away from agency pages. Returns the access object, or null.
async function bvpRequireAgencyManager() {
  const access = await bvpGetAccess();
  if (!bvpIsAgencyManager(access)) { window.location.replace(BVP_ACCOUNT_PAGE); return null; }
  return access;
}

// Calls the agency-team server function. Throws an Error with a readable message.
async function bvpAgencyAction(action, payload = {}) {
  return bvpCallFunction('agency-team', { action, ...payload, returnBase: bvpSiteBase() });
}

// The owner's team: [{ user_id, email, role, joined_at }]. Empty for non-owners.
async function bvpGetAgencyRoster() {
  const { data, error } = await bvp.rpc('bvp_agency_roster');
  if (error) { console.error('bvpGetAgencyRoster:', error); return []; }
  return data || [];
}

async function bvpGetAgency(agencyId) {
  const { data, error } = await bvp.from('agencies').select('*').eq('id', agencyId).maybeSingle();
  if (error) { console.error('bvpGetAgency:', error); return null; }
  return data;
}

async function bvpGetAgencyInvites(agencyId) {
  const { data, error } = await bvp.from('agency_invites')
    .select('id, email, status, created_at, expires_at')
    .eq('agency_id', agencyId).eq('status', 'pending')
    .order('created_at', { ascending: false });
  if (error) { console.error('bvpGetAgencyInvites:', error); return []; }
  return data || [];
}

// ── ACCOUNT SETUP (migration 6) ──────────────────────────────
const BVP_AGENCY_SETUP_PAGE  = 'bookvaluepro-agency-setup.html';
const BVP_PROFILE_SETUP_PAGE = 'bookvaluepro-profile-setup.html';
// Pages that never redirect to setup (setup itself, billing, joining).
const BVP_SETUP_EXEMPT_PAGES = [BVP_AGENCY_SETUP_PAGE, BVP_PROFILE_SETUP_PAGE, 'bookvaluepro-account.html',
  'bookvaluepro-plans.html', 'bookvaluepro-join.html', 'bookvaluepro-unsubscribe.html', 'index.html', ''];

let _bvpSetupCache = null;
// { agency_id, role, model, is_loa, agency_setup_needed, profile_needed, beta_ends_on }
// If the setup check can't run (e.g. migration 6 not run yet), nothing is required.
async function bvpGetSetup(force = false) {
  if (_bvpSetupCache && !force) return _bvpSetupCache;
  const { data, error } = await bvp.rpc('bvp_my_setup');
  if (error) {
    console.warn('bvpGetSetup:', error.message);
    return { is_loa: false, agency_setup_needed: false, profile_needed: false, error: error.message };
  }
  _bvpSetupCache = data || {};
  return _bvpSetupCache;
}

function bvpIsLOA(setup) { return !!(setup && setup.is_loa); }

// Where to come back to after setup.
function bvpSetupNext() {
  const next = new URLSearchParams(location.search).get('next');
  // Only same-site page names, never a full address.
  return next && /^bookvaluepro-[a-z0-9-]+\.html(\?[^#]*)?$/i.test(next) ? next : null;
}

// Sends the person to whichever setup page they still need. Returns true if redirecting.
async function bvpEnforceSetup(access) {
  if (access && access.reason === 'admin') return false;  // site admins aren't agents
  const page = location.pathname.split('/').pop();
  const setup = await bvpGetSetup();
  if (bvpIsLOA(setup)) {
    // Hides every element marked .bvp-money (see the style rule at the top of this file).
    window.BVP_LOA = true;
    document.documentElement.classList.add('bvp-loa');
    document.querySelectorAll('#step-commissions, .bvp-sidenav-item[href="bookvaluepro-commissions.html"]')
      .forEach(el => { el.style.display = 'none'; });
  }
  if (BVP_SETUP_EXEMPT_PAGES.includes(page)) return false;
  const next = encodeURIComponent(page + location.search);
  if (setup.agency_setup_needed) { window.location.replace(BVP_AGENCY_SETUP_PAGE + '?next=' + next); return true; }
  if (setup.profile_needed)      { window.location.replace(BVP_PROFILE_SETUP_PAGE + '?next=' + next); return true; }
  return false;
}

// Settings: every number calculations and limits use. Most specific wins:
// your own → your agency's → the site's. Nothing has a fallback in code; if the
// settings can't be loaded, this throws so the page can say so.
let _bvpSettingsCache = null;
async function bvpGetSettings(force = false) {
  if (_bvpSettingsCache && !force) return _bvpSettingsCache;
  const { data, error } = await bvp.rpc('bvp_my_settings');
  if (error || !data || !Object.keys(data).length) throw new Error('Settings could not be loaded' + (error ? ': ' + error.message : '.'));
  _bvpSettingsCache = data;
  return data;
}

// Settings for a team member (owner/admin viewing their book).
async function bvpGetSettingsFor(userId) {
  const { data, error } = await bvp.rpc('bvp_settings_for', { p_user: userId });
  if (error || !data || !Object.keys(data).length) throw new Error('Settings could not be loaded' + (error ? ': ' + error.message : '.'));
  return data;
}

// Labels, units and ranges for the settings screens.
async function bvpGetSettingDefinitions() {
  const { data, error } = await bvp.from('site_settings').select('*').order('sort_order');
  if (error) throw new Error('Settings could not be loaded: ' + error.message);
  return data || [];
}

// ── AGENCY MODEL: LOA ONLY (since 2026-11-24) ─────────────────
// Every agency works the LOA way: the agency holds the carrier contracts and
// owns the book, and 100% of the commission goes to the agency. Agents
// (role 'agent') see clients, schedule, State GI dates and outreach but no
// commission-based figures. The owner and admins see everything. There is no
// Contracted / Split / Override option any more; the database (migration 9)
// makes every member LOA and decides who is restricted by role.

// The "how your team works" explanation, shown the same way on Agency setup
// and the Team page. Pages put <div data-bvp-team-explainer></div> where it goes.
const BVP_TEAM_EXPLAINER_HTML = `
  <div class="bvp-explainer" style="background:#e6f5ee;border:1px solid #b8dfc8;border-radius:12px;padding:14px 16px;color:#1a5c3a;font-size:13.5px;line-height:1.6;">
    <div style="font-weight:700;font-size:14px;margin-bottom:6px;color:#0d2e1e;">How your team works in BookValuePro</div>
    <p style="margin:0 0 8px;">Your agents sell under your agency's carrier contracts, so every client and every commission dollar belongs to your agency.</p>
    <p style="margin:0 0 8px;">Your agents get everything they need to serve their clients: their client list, renewal reminders, State GI dates, and email outreach. Commission amounts and book value stay private to you and your admins.</p>
    <p style="margin:0;">If an agent leaves, their clients stay with your agency. You choose who on your team takes them over.</p>
  </div>`;
function bvpFillTeamExplainer(root) {
  (root || document).querySelectorAll('[data-bvp-team-explainer]').forEach(el => { el.innerHTML = BVP_TEAM_EXPLAINER_HTML; });
}

// Remembers the role an invitee gets when they join ('agent' or 'admin').
// The database (migration 9) applies it the moment they join the agency.
async function bvpSaveInviteRole(agencyId, email, role, userId) {
  const row = { agency_id: agencyId, email: email.toLowerCase(), model: 'loa',
                invite_role: role === 'admin' ? 'admin' : 'agent', created_by: userId };
  const { error } = await bvp.from('agency_pending_terms').upsert(row, { onConflict: 'agency_id,email' });
  if (error) throw new Error('Could not save the invite: ' + error.message);
}

// { email: 'admin' | 'agent' } for the agency's pending invites (owner only).
async function bvpGetInviteRoles(agencyId) {
  const { data, error } = await bvp.from('agency_pending_terms').select('email, invite_role').eq('agency_id', agencyId);
  if (error) { console.warn('bvpGetInviteRoles:', error.message); return {}; }
  return Object.fromEntries((data || []).map(r => [r.email, r.invite_role || 'agent']));
}

// ── VIEW-ONLY MODE (agency owner looking at an agent's book) ──
// Pages that support it call bvpResolveViewAgent(session) and use the returned
// agentId instead of session.user.id. With ?agent=<id> in the address, an agency
// owner sees that agent's book read-only; everyone else sees their own book.
let BVP_READ_ONLY = false;
let BVP_VIEW_AGENT_ID = null; // set while viewing an agent's book

async function bvpResolveViewAgent(session) {
  const requested = new URLSearchParams(location.search).get('agent');
  if (!requested || requested === session.user.id) return { agentId: session.user.id, readOnly: false };
  const roster = await bvpGetAgencyRoster();
  const member = roster.find(m => m.user_id === requested);
  if (!member) {
    // Not one of your agents: show your own book.
    history.replaceState(null, '', location.pathname);
    return { agentId: session.user.id, readOnly: false };
  }
  BVP_READ_ONLY = true;
  BVP_VIEW_AGENT_ID = member.user_id;
  bvpShowReadOnlyBar(member);
  return { agentId: member.user_id, readOnly: true, agentEmail: member.email };
}

function bvpShowReadOnlyBar(member) {
  document.body.classList.add('bvp-readonly');
  if (!document.getElementById('bvp-readonly-style')) {
    const st = document.createElement('style');
    st.id = 'bvp-readonly-style';
    st.textContent = `
      .bvp-readonly-bar{position:sticky;top:0;z-index:150;background:#fff4dc;color:#6b4a00;border-bottom:1px solid #f0d9a6;
        font-family:'DM Sans',sans-serif;font-size:13px;padding:9px 20px;display:flex;align-items:center;gap:14px;flex-wrap:wrap;}
      .bvp-readonly-bar strong{color:#4a3300;}
      .bvp-readonly-bar a{color:#6b4a00;font-weight:600;text-decoration:underline;}
      .bvp-readonly-bar .sp{flex:1;}
      body.bvp-readonly .edit-toggle, body.bvp-readonly #btn-save, body.bvp-readonly #btn-cancel,
      body.bvp-readonly .priority-override-hint button { display:none !important; }`;
    document.head.appendChild(st);
  }
  const bar = document.createElement('div');
  bar.className = 'bvp-readonly-bar';
  const id = encodeURIComponent(member.user_id);
  const safe = String(member.email).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
  bar.innerHTML = `<span>👁 Viewing <strong>${safe}</strong>'s book: <strong>view only</strong></span>
    <a href="bookvaluepro-dashboard.html?agent=${id}">Dashboard</a>
    <a href="bookvaluepro-clients.html?agent=${id}">Clients</a>
    <a href="${BVP_AGENCY_OUTREACH_PAGE}&agent=${id}">Outreach</a>
    <span class="sp"></span>
    <a href="${BVP_AGENCY_PAGE}">← Back to Agency Overview</a>`;
  const header = document.querySelector('.bvp-header');
  if (header && header.parentNode) header.parentNode.insertBefore(bar, header.nextSibling);
  else document.body.prepend(bar);
}

// ── BETA TESTERS (admin only) ─────────────────────────────────
async function bvpGetBetaTesters() {
  const { data, error } = await bvp.from('beta_testers').select('*').order('created_at', { ascending: false });
  if (error) { console.error('bvpGetBetaTesters:', error); return null; }
  return data || [];
}

async function bvpAddBetaTester(email, note = null, endsOn = null, addedBy = null) {
  const { error } = await bvp.from('beta_testers').insert({
    email: email.trim().toLowerCase(), note: note || null, ends_on: endsOn || null, added_by: addedBy || null,
  });
  if (error) { console.error('bvpAddBetaTester:', error); return error.code === '23505' ? 'That email is already on the list.' : error.message; }
  return null;
}

async function bvpUpdateBetaTester(email, fields) {
  const { error } = await bvp.from('beta_testers').update(fields).eq('email', email);
  if (error) { console.error('bvpUpdateBetaTester:', error); return error.message; }
  return null;
}

async function bvpRemoveBetaTester(email) {
  const { error } = await bvp.from('beta_testers').delete().eq('email', email);
  if (error) { console.error('bvpRemoveBetaTester:', error); return error.message; }
  return null;
}

async function bvpSignOut() {
  clearInterval(_bvpIdleTimer);
  localStorage.removeItem(BVP_LAST_ACTIVE_KEY);
  await bvp.auth.signOut();
  window.location.href = 'index.html';
}

// Smart redirect — plans page if no access, else dashboard if book exists, upload if not
async function bvpSmartRedirect(agentId) {
  let access = await bvpGetAccess(true);
  if (!access.has_access) { window.location.href = BVP_PLANS_PAGE; return; }
  if (await bvpMaybeStartBetaAgency(access)) { window.location.href = BVP_AGENCY_SETUP_PAGE; return; }
  const book = await bvpGetActiveBook(agentId);
  if (book && book.policy_count > 0) {
    window.location.href = 'bookvaluepro-dashboard.html';
  } else {
    window.location.href = 'bookvaluepro-upload.html';
  }
}

// ── BOOKS ─────────────────────────────────────────────────────

async function bvpGetAllBooks(agentId) {
  const { data, error } = await bvp
    .from('books')
    .select('*')
    .eq('agent_id', agentId)
    .order('uploaded_at', { ascending: false });
  if (error) { console.error('bvpGetAllBooks:', error); return []; }
  return data;
}

async function bvpGetActiveBook(agentId) {
  const { data, error } = await bvp
    .from('books')
    .select('*')
    .eq('agent_id', agentId)
    .eq('is_active', true)
    .order('uploaded_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) { console.error('bvpGetActiveBook:', error); return null; }
  return data;
}

async function bvpSetActiveBook(agentId, bookId) {
  const { error: e1 } = await bvp.from('books').update({ is_active: false }).eq('agent_id', agentId);
  if (e1) { console.error('bvpSetActiveBook deactivate:', e1); return false; }
  const { error: e2 } = await bvp.from('books').update({ is_active: true }).eq('id', bookId).eq('agent_id', agentId);
  if (e2) { console.error('bvpSetActiveBook activate:', e2); return false; }
  return true;
}

async function bvpUploadBook(agentId, fileName, policies, mode = 'version', versionName = null, agentEmail = null) {
  let bookId;
  let isNewBook = false;
  let previousCount = 0;

  if (mode === 'append') {
    const active = await bvpGetActiveBook(agentId);
    if (!active) { console.error('bvpUploadBook: no active book to append to'); return null; }
    bookId = active.id;
    previousCount = active.policy_count || 0;
    // NOTE: policy_count is finalized below, only after every row is confirmed inserted.
  } else {
    await bvp.from('books').update({ is_active: false }).eq('agent_id', agentId);
    const { data: book, error } = await bvp.from('books').insert({
      agent_id:     agentId,
      agent_email:  agentEmail || null,
      file_name:    fileName,
      version_name: versionName || fileName,
      is_active:    true,
      policy_count: 0, // placeholder — set to the real inserted count once the loop below succeeds
    }).select().single();
    if (error) { console.error('bvpUploadBook insert book error:', error); throw new Error('Book insert failed: ' + (error.message || JSON.stringify(error))); }
    bookId = book.id;
    isNewBook = true;

    // Fresh replace — clear any stale rows before inserting the new set
    await bvp.from('policies').delete().eq('book_id', bookId);
  }

  // Insert in chunks, tracking exactly which rows land (by id) so a failed
  // chunk can be rolled back precisely instead of leaving a partial book.
  const CHUNK = 100;
  const insertedIds = [];
  for (let i = 0; i < policies.length; i += CHUNK) {
    const chunk = policies.slice(i, i + CHUNK).map(p => ({ ...p, book_id: bookId, agent_id: agentId }));
    const { data, error } = await bvp.from('policies').insert(chunk).select('id');
    if (error) {
      console.error(`bvpUploadBook: chunk at rows ${i}-${i + chunk.length - 1} failed —`, error);

      // Roll back only the rows THIS call inserted — never touch pre-existing data.
      if (insertedIds.length > 0) {
        await bvp.from('policies').delete().in('id', insertedIds);
      }
      if (isNewBook) {
        // The book has no valid data at all — remove the orphaned row entirely
        // rather than leaving a book stuck at policy_count: 0 with no policies.
        await bvp.from('books').delete().eq('id', bookId);
      }
      // (append mode: existing book/count is left untouched since nothing was added)

      return null;
    }
    (data || []).forEach(r => insertedIds.push(r.id));
  }

  // Every row is confirmed committed — now it's safe to record the real count.
  if (mode === 'append') {
    await bvp.from('books').update({
      policy_count: previousCount + insertedIds.length,
      uploaded_at:  new Date().toISOString(),
      ...(agentEmail ? { agent_email: agentEmail } : {}),
    }).eq('id', bookId);
  } else {
    await bvp.from('books').update({ policy_count: insertedIds.length }).eq('id', bookId);
  }

  return bookId;
}

// ── MERGE UPLOADS (2026-12-04) ───────────────────────────────
// A client upload UPDATES the agent's book instead of replacing it:
//   • each file row is matched to a client already in the book
//       1st: name + birth date + carrier + effective date + state (bvpClientKey)
//       2nd: name + birth date + carrier, when that's unique on both sides
//            (catches a moved client or a corrected effective date)
//   • matched → updated from the file, except fields the agent changed on the
//     Clients page (edited_fields) and except blanks/unreadable values in the
//     file (a good value on file is never erased)
//   • not matched → added as a new client
//   • active clients of the SAME carrier(s) as the file that aren't in it →
//     flagged (missing_from_upload_at). Nothing is ever deleted by an upload.
// Columns the agent can protect by editing, grouped as they're edited.
const BVP_EDIT_GROUPS = {
  first_name: ['first_name'], last_name: ['last_name'], email: ['email'], phone: ['phone'],
  plan_type: ['plan_type'], dob: ['dob', 'attained_age'], eff_date: ['eff_date', 'eff_month', 'duration_yr'],
  issued_state: ['issued_state'], enrollment_type: ['enrollment_type'],
  premium: ['curr_prem', 'comm_prem', 'premium_mode', 'premium_checked'],
};
// Upload field key → the columns it fills.
const BVP_UPLOAD_COLUMNS = {
  FirstName: ['first_name'], LastName: ['last_name'], Email: ['email'], Phone: ['phone'],
  PlanType: ['plan_type'], DOB: ['dob', 'attained_age'], EffectiveDte: ['eff_date', 'eff_month', 'duration_yr'],
  IssuedState: ['issued_state'],
  CurrPremium: ['curr_prem'], CommPremium: ['comm_prem'],
};
// Which edit group protects a column.
const _bvpGroupOf = col => Object.keys(BVP_EDIT_GROUPS).find(g => BVP_EDIT_GROUPS[g].includes(col));
// upload_issues key → edit group.
const _BVP_ISSUE_GROUP = { dob: 'dob', eff_date: 'eff_date', issued_state: 'issued_state', curr_prem: 'premium', comm_prem: 'premium', premium_mode: 'premium', enrollment_type: 'enrollment_type' };

// Looser match key: names + birth date + carrier.
function bvpClientKeyLoose(p) {
  const n = v => String(v || '').toLowerCase().replace(/[^a-z]/g, '');
  const first = n(p.first_name), last = n(p.last_name);
  const dob = p.dob ? String(p.dob).slice(0, 10) : '';
  if (!dob || !(first || last)) return null;
  return [first, last, dob, n(p.company)].join('|');
}

// Pairs file rows with existing clients, in passes from most to least certain.
// Each pass only pairs clients not paired by an earlier pass:
//   1. name + birth date + carrier + effective date + state (bvpClientKey)
//   2. the same, with the effective date compared by MONTH. Clients uploaded
//      before full dates were stored have the 1st of the month on file
//      (migration 8), so "2019-01-15" in a new file must still match
//      "2019-01-01". Also covers files with no names (birth date + carrier +
//      effective month + state). Must be unique on both sides.
//   3. name + birth date + carrier (a moved client or a corrected effective
//      date). Must be unique on both sides.
// Policy numbers are deliberately NOT stored or used (Josh, 2026-12-07:
// treated as PHI; the database isn't set up for HIPAA).
// Returns { pairs: [[fileRow, existing]], added: [fileRow], matchedIds: Set }.
function bvpClientKeyMonth(p) {
  const n = v => String(v || '').toLowerCase().replace(/[^a-z]/g, '');
  const dob = p.dob ? String(p.dob).slice(0, 10) : '';
  if (!dob) return null;
  const eff = p.eff_date ? String(p.eff_date).slice(0, 7) : '';
  if (!eff) return null;
  return [n(p.first_name), n(p.last_name), dob, n(p.company), eff, bvpNormalizeState(p.issued_state) || ''].join('|');
}
function bvpMatchClients(fileRows, existing) {
  const used = new Set();
  const pairs = [];
  let left = fileRows.slice();
  const pass = (keyFn, unique, openOnly) => {
    const ex = new Map();
    existing.forEach(e => { if (used.has(e.id) || (openOnly && e.closed_reason === 'switched')) return; const k = keyFn(e); if (k) (ex.get(k) || ex.set(k, []).get(k)).push(e); });
    const fileCount = new Map();
    if (unique) left.forEach(r => { const k = keyFn(r); if (k) fileCount.set(k, (fileCount.get(k) || 0) + 1); });
    const rest = [];
    left.forEach(r => {
      const k = keyFn(r);
      const cands = k ? (ex.get(k) || []).filter(e => !used.has(e.id)) : [];
      const ok = cands.length && (!unique || (cands.length === 1 && fileCount.get(k) === 1));
      if (ok) { used.add(cands[0].id); pairs.push([r, cands[0]]); } else rest.push(r);
    });
    left = rest;
  };
  pass(bvpClientKey, false);
  pass(bvpClientKeyMonth, true);
  // A client who changed plans with the same carrier has two policies on file:
  // try the current one first, then the one it replaced.
  pass(bvpClientKeyLoose, true, true);
  pass(bvpClientKeyLoose, true);
  return { pairs, added: left, matchedIds: used };
}

// The changes a file row makes to an existing client (only columns the file
// actually has, never over an agent edit, never erasing a value with a blank).
function bvpMergeChanges(fileRow, existing, mappedKeys) {
  const edited = new Set(Array.isArray(existing.edited_fields) ? existing.edited_fields : []);
  const blank = v => v === null || v === undefined || v === '' || (typeof v === 'number' && isNaN(v));
  const changes = {};
  const same = (a, b) => (typeof a === 'number' || typeof b === 'number')
    ? Math.abs((Number(a) || 0) - (Number(b) || 0)) < 0.005
    : String(a ?? '') === String(b ?? '');
  // Worked-out columns (age, effective month, duration) follow their source
  // column: they're only updated when the birth date / effective date changes,
  // never counted as a change on their own.
  const DERIVED = { attained_age: 'dob', eff_month: 'eff_date', duration_yr: 'eff_date' };
  mappedKeys.forEach(key => {
    (BVP_UPLOAD_COLUMNS[key] || []).filter(col => !DERIVED[col]).forEach(col => {
      if (edited.has(_bvpGroupOf(col))) return;
      let v = fileRow[col];
      if ((col === 'curr_prem' || col === 'comm_prem') && !(Number(v) > 0)) return; // missing premium: keep what's on file
      if (col === 'issued_state' && !bvpNormalizeState(v)) return;                   // unreadable state: keep what's on file
      if (blank(v)) return;
      if (!same(v, existing[col])) changes[col] = v;
    });
  });
  Object.keys(DERIVED).forEach(col => { if (DERIVED[col] in changes && fileRow[col] != null) changes[col] = fileRow[col]; });
  // No plan column: the plan chosen for the whole file fills in clients who have none.
  if (!mappedKeys.includes('PlanType') && fileRow.plan_type && !existing.plan_type && !edited.has('plan_type')) {
    changes.plan_type = fileRow.plan_type;
  }
  // A new premium from the file gets checked again; the payment mode follows the premium.
  if (('curr_prem' in changes || 'comm_prem' in changes) && !edited.has('premium')) {
    changes.premium_mode = fileRow.premium_mode;
    changes.premium_checked = false;
  }
  // Problems the file had: keep one only where the client still has no value
  // for that field and the agent hasn't fixed it.
  const raw = { ...(existing.upload_issues || {}) };
  const fileIssues = fileRow.upload_issues || {};
  Object.keys(_BVP_ISSUE_GROUP).forEach(k => {
    if (edited.has(_BVP_ISSUE_GROUP[k])) { delete raw[k]; return; }
    if (k === 'premium_mode') {
      if ('premium_mode' in changes) { if (fileIssues[k] != null) raw[k] = fileIssues[k]; else delete raw[k]; }
      return;
    }
    const val = k in changes ? changes[k] : existing[k];
    const has = (k === 'curr_prem' || k === 'comm_prem') ? Number(val) > 0
      : k === 'issued_state' ? !!bvpNormalizeState(val) : !blank(val);
    if (has) delete raw[k];
    else if (fileIssues[k] != null) raw[k] = fileIssues[k];
  });
  const before = JSON.stringify(existing.upload_issues || null);
  const after = Object.keys(raw).length ? raw : null;
  if (JSON.stringify(after) !== before) changes.upload_issues = after;
  // The stored cohort follows the file when the agent hasn't set one.
  if (existing.priority_override == null && fileRow.calc_priority != null && fileRow.calc_priority !== existing.calc_priority) {
    changes.calc_priority = fileRow.calc_priority; changes.priority = fileRow.calc_priority;
  }
  return changes;
}

// Merges an upload into the agent's book. `fileRows` are policy rows as built
// by the Upload page; `mappedKeys` are the upload fields the file has a column
// for; `fileCarriers` are the carriers (internal names) the file covers.
// Returns { bookId, added, updated, unchanged, reactivated, missing, missingByCarrier, failed }.
async function bvpMergeBook(agentId, agentEmail, fileName, fileRows, mappedKeys, fileCarriers, onProgress = null, confirmPlan = null) {
  const now = new Date().toISOString();
  const out = { bookId: null, added: 0, updated: 0, unchanged: 0, reactivated: 0, missing: 0, missingByCarrier: {}, failed: 0, failedRows: [] };
  const who = r => [r.first_name, r.last_name].filter(Boolean).join(' ') || `row ${r.policy_idx || '?'}`;
  const say = m => { if (onProgress) onProgress(m); };

  // 1. The agent's book (created on the first upload).
  let book = await bvpGetActiveBook(agentId);
  if (!book) {
    const { data, error } = await bvp.from('books').insert({
      agent_id: agentId, agent_email: agentEmail || null, file_name: fileName, version_name: 'My book',
      is_active: true, policy_count: 0,
    }).select().single();
    if (error) throw new Error('Could not create your book: ' + error.message);
    book = data;
  }
  out.bookId = book.id;

  // 2. Everyone already in it (active and lapsed).
  say('Matching your clients…');
  const existing = await _bvpFetchAllRows(opts => bvp.from('policies').select('*', opts).eq('book_id', book.id));
  const { pairs, added, matchedIds } = bvpMatchClients(fileRows, existing);

  // Safety check before anything is saved: lots of "new" clients while a
  // similar number of same-carrier clients go unmatched usually means we
  // couldn't recognize the existing clients (e.g. different dates or names).
  const carriersInFile = new Set(fileCarriers || []);
  const wouldMiss = existing.filter(e => !matchedIds.has(e.id) && e.status !== 'lapsed' && carriersInFile.has(e.company)).length;
  if (confirmPlan && added.length >= 10 && wouldMiss >= added.length * 0.5) {
    const go = await confirmPlan({ added: added.length, matched: pairs.length, missing: wouldMiss });
    if (!go) { out.cancelled = true; return out; }
  }

  // 3. Matched clients: update what changed, mark them seen.
  say('Updating clients you already have…');
  const seenOnly = [];
  const jobs = [];
  pairs.forEach(([r, e]) => {
    const ch = bvpMergeChanges(r, e, mappedKeys);
    // A replaced policy (Record outcome → Switched) stays closed even while the old
    // carrier's file still lists it, so the client isn't counted twice.
    if (e.status === 'lapsed' && e.closed_reason !== 'switched') { ch.status = 'active'; ch.lapsed_at = null; if (e.closed_reason) ch.closed_reason = null; out.reactivated++; }
    if (Object.keys(ch).length) { ch.last_seen_at = now; ch.missing_from_upload_at = null; jobs.push({ id: e.id, ch }); out.updated++; }
    else { seenOnly.push(e.id); out.unchanged++; }
  });
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const j = jobs[next++];
      const { error } = await bvp.from('policies').update(j.ch).eq('id', j.id);
      if (error) { console.error('bvpMergeBook update', error); out.failed++; out.updated--; out.failedRows.push({ name: who({ ...existing.find(e => e.id === j.id), ...j.ch }), reason: error.message }); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, jobs.length) }, worker));
  for (let i = 0; i < seenOnly.length; i += 200) {
    const { error } = await bvp.from('policies').update({ last_seen_at: now, missing_from_upload_at: null }).in('id', seenOnly.slice(i, i + 200));
    if (error) console.error('bvpMergeBook seen', error);
  }

  // 4. New clients.
  say('Adding new clients…');
  let idx = existing.reduce((m, e) => Math.max(m, Number(e.policy_idx) || 0), 0);
  const rows = added.map(r => ({ ...r, policy_idx: ++idx, book_id: book.id, agent_id: agentId, status: 'active', last_seen_at: now }));
  for (let i = 0; i < rows.length; i += 100) {
    const chunk = rows.slice(i, i + 100);
    const { data, error } = await bvp.from('policies').insert(chunk).select('id');
    if (!error) { out.added += (data || []).length; continue; }
    // A batch is all or nothing: one row the database refuses stops the rest.
    // Save the rows one at a time, so only the refused ones are left out.
    console.error('bvpMergeBook insert (retrying one at a time)', error);
    for (const row of chunk) {
      const { error: e1 } = await bvp.from('policies').insert(row);
      if (e1) { out.failed++; out.failedRows.push({ name: who(row), reason: e1.message }); console.error('bvpMergeBook insert row', who(row), e1); }
      else out.added++;
    }
  }

  // 5. Same-carrier clients that weren't in the file.
  const carriers = new Set(fileCarriers || []);
  const missing = existing.filter(e => !matchedIds.has(e.id) && e.status !== 'lapsed' && carriers.has(e.company));
  for (let i = 0; i < missing.length; i += 200) {
    const { error } = await bvp.from('policies').update({ missing_from_upload_at: now }).in('id', missing.slice(i, i + 200).map(e => e.id));
    if (error) console.error('bvpMergeBook missing', error);
  }
  out.missing = missing.length;
  missing.forEach(e => { out.missingByCarrier[e.company] = (out.missingByCarrier[e.company] || 0) + 1; });

  // 6. Book totals.
  const activeCount = existing.filter(e => e.status !== 'lapsed').length + out.reactivated + out.added;
  await bvp.from('books').update({ policy_count: activeCount, uploaded_at: now, file_name: fileName, ...(agentEmail ? { agent_email: agentEmail } : {}) }).eq('id', book.id);
  return out;
}

// Removes every client (and every saved upload) for the agent. Leads aren't touched.
async function bvpRemoveAllClients(agentId) {
  const { error: e1 } = await bvp.from('policies').delete().eq('agent_id', agentId);
  if (e1) throw new Error(e1.message);
  const { error: e2 } = await bvp.from('books').delete().eq('agent_id', agentId);
  if (e2) throw new Error(e2.message);
}

// ── POLICYHOLDER CLASSIFICATION (cohort) ─────────────────────
// 1 = Save & Switch, 2 = Steady Book, 3 = Loyalty Watch.
// Business rules: Issue Age (rows) x Policy Duration Year 1..11 (columns).
// Worked out LIVE every time policies load, so a client moves cohorts as the
// policy ages. A manual override (priority_override) always wins.
// Verified against CF_Template_Prototype_3_5_HTMLChecks.xlsx; updated 2026-11-22
// (69/yr5, 70/yr4, 71/yr3, 72/yr2 moved from Steady Book to Save & Switch).
const BVP_PRIORITY_RULES = {
  64: [2,2,2,2,2,1,1,1,1,1,3],
  65: [2,2,2,2,2,1,1,1,1,1,3],
  66: [2,2,2,2,2,1,1,1,1,1,3],
  67: [2,2,2,2,2,1,1,1,1,1,3],
  68: [2,2,2,2,2,1,1,1,1,1,3],
  69: [2,2,2,2,1,1,1,1,3,3,3],
  70: [2,2,2,1,1,1,1,1,3,3,3],
  71: [2,2,1,1,1,1,1,3,3,3,3],
  72: [2,1,1,1,1,1,3,3,3,3,3],
  73: [2,1,1,1,1,3,3,3,3,3,3],
  74: [2,1,1,1,3,3,3,3,3,3,3],
  75: [2,1,1,3,3,3,3,3,3,3,3],
};
const BVP_PRIORITY_MIN_AGE = 64;  // issue age below this → Loyalty Watch
const BVP_PRIORITY_MAX_AGE = 75;  // issue age above this → Loyalty Watch
const BVP_PRIORITY_MAX_DUR = 11;  // duration year at/after this → Loyalty Watch
const BVP_PRIORITY_NO_DATA = 2;   // no DOB or effective date → Steady Book

// Whole years between two dates (date-only strings compared in UTC; asOf in local time).
function _bvpYearsBetween(fromStr, asOf) {
  const f = new Date(fromStr);
  if (isNaN(f.getTime())) return null;
  let y = asOf.getFullYear() - f.getUTCFullYear();
  if ((asOf.getMonth() * 100 + asOf.getDate()) < (f.getUTCMonth() * 100 + f.getUTCDate())) y--;
  return y;
}

function bvpIssueAge(dobStr, effDateStr) {
  if (!dobStr || !effDateStr) return null;
  const dob = new Date(dobStr), eff = new Date(effDateStr);
  if (isNaN(dob.getTime()) || isNaN(eff.getTime())) return null;
  let age = eff.getUTCFullYear() - dob.getUTCFullYear();
  if ((eff.getUTCMonth() * 100 + eff.getUTCDate()) < (dob.getUTCMonth() * 100 + dob.getUTCDate())) age--;
  return age;
}

function bvpAttainedAge(dobStr, asOf = new Date()) {
  return dobStr ? _bvpYearsBetween(dobStr, asOf) : null;
}

// Policy duration year (1 = first year). Not capped: the classification rule
// treats year 11+ as Loyalty Watch, and NPV timing works from eff_date itself.
function bvpDurationYr(effDateStr, asOf = new Date()) {
  if (!effDateStr) return null;
  const yrs = _bvpYearsBetween(effDateStr, asOf);
  if (yrs === null) return null;
  return Math.max(1, yrs + 1);
}

function bvpCalcPriority(dobStr, effDateStr, durYr, enrollmentType = null) {
  // Federal GI and Disabled enrollees are always Loyalty Watch (Josh, 2026-11-30).
  if (BVP_LOYALTY_ONLY_TYPES.includes(enrollmentType)) return 3;
  const iAge = bvpIssueAge(dobStr, effDateStr);
  if (iAge === null) return BVP_PRIORITY_NO_DATA;
  if (iAge < BVP_PRIORITY_MIN_AGE || iAge > BVP_PRIORITY_MAX_AGE) return 3;
  const dur = Math.max(1, Number(durYr) || 1);
  if (dur >= BVP_PRIORITY_MAX_DUR) return 3;
  const rules = BVP_PRIORITY_RULES[iAge];
  return rules ? rules[Math.min(dur - 1, 10)] : 3;
}

// Brings a stored policy row up to date: attained age, duration year and cohort
// as of today. Stored values are only a fallback when dates are missing.
function bvpApplyLiveFields(p, asOf = new Date()) {
  const age = bvpAttainedAge(p.dob, asOf);
  if (age !== null) p.attained_age = age;
  const dur = bvpDurationYr(p.eff_date, asOf);
  if (dur !== null) p.duration_yr = dur;
  if ((p.dob && p.eff_date) || BVP_LOYALTY_ONLY_TYPES.includes(p.enrollment_type)) {
    p.calc_priority = bvpCalcPriority(p.dob, p.eff_date, p.duration_yr, p.enrollment_type);
  }
  // Federal GI / Disabled: always Loyalty Watch, even over a manual override.
  p._loyaltyLocked = BVP_LOYALTY_ONLY_TYPES.includes(p.enrollment_type);
  p.priority = p._loyaltyLocked ? 3
    : p.priority_override != null ? Number(p.priority_override) : (p.calc_priority ?? p.priority);
  return p;
}

// ── DATA QUALITY (2026-11-30) ─────────────────────────────────
// Problems with a client's data, worked out live from what's on file.
//   fix   – the client can't be valued. They're left out of book value (their
//           values are $0) until the agent fixes them on the Clients page.
//   check – the client is valued, but something looks off and is flagged.
// Each item: { field, text }. `field` is the Clients-page field to fix.
const BVP_PREMIUM_MIN = 25;    // monthly Med Supp premium outside this range is flagged
const BVP_PREMIUM_MAX = 1000;
// Cheaper plans have a lower top (2026-12-22): an annual High-Deductible G premium
// ($540) or Plan N premium ($960) would otherwise pass as a monthly one.
// Keep in step with bvp_premium_cap() in migration 19.
const BVP_PREMIUM_CAPS = { 'HD F': 200, 'HD G': 200, 'K': 500, 'N': 600 };
function bvpPremiumCap(planType) { return BVP_PREMIUM_CAPS[bvpPlanCanon(planType)] || BVP_PREMIUM_MAX; }
// True when a monthly premium is too low or too high for the client's plan.
function bvpPremiumOdd(v, planType) {
  const n = Number(v);
  return n > 0 && (n < BVP_PREMIUM_MIN || n > bvpPremiumCap(planType));
}

function bvpClientIssues(p, today = new Date()) {
  const fix = [], check = [];
  const raw = (p.upload_issues && typeof p.upload_issues === 'object') ? p.upload_issues : {};
  const said = k => raw[k] != null && String(raw[k]).trim() !== '' ? ` (the file said "${String(raw[k]).trim()}")` : '';
  const todayStr = new Date(today.getTime() - today.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);

  if (!p.dob) fix.push({ field: 'dob', text: `Birth date is missing or couldn't be read${said('dob')}` });
  if (!p.eff_date) fix.push({ field: 'eff_date', text: `Effective date is missing or couldn't be read${said('eff_date')}` });
  if (p.dob && p.dob > todayStr) fix.push({ field: 'dob', text: 'Birth date is in the future' });
  else if (p.dob && bvpAttainedAge(p.dob, today) > 110) fix.push({ field: 'dob', text: `Birth date makes the client ${bvpAttainedAge(p.dob, today)}` });
  if (p.dob && p.eff_date && p.eff_date < p.dob) fix.push({ field: 'eff_date', text: 'Effective date is before the birth date' });
  if (!bvpNormalizeState(p.issued_state)) fix.push({ field: 'issued_state', text: `State is missing or isn't a US state${said('issued_state') || (p.issued_state ? ` ("${p.issued_state}")` : '')}` });
  if (!(Number(p.curr_prem) > 0)) fix.push({ field: 'curr_prem', text: `Current premium is missing${said('curr_prem')}` });
  if (!(Number(p.comm_prem) > 0)) fix.push({ field: 'comm_prem', text: `Commissionable premium is missing${said('comm_prem')}` });

  if (!p.premium_checked) {
    const odd = v => bvpPremiumOdd(v, p.plan_type);
    if (odd(p.curr_prem) || odd(p.comm_prem)) {
      check.push({ field: 'premium', text: `Premium looks unusual for a monthly ${bvpPlanCanon(p.plan_type) ? 'Plan ' + bvpPlanCanon(p.plan_type) : 'Med Supp'} premium ($${Number(odd(p.curr_prem) ? p.curr_prem : p.comm_prem).toFixed(2)}/mo). It may be quarterly or annual. Correct it, or confirm it's right.` });
    } else if (raw.premium_mode) {
      check.push({ field: 'premium', text: `Payment mode "${raw.premium_mode}" wasn't recognized, so the premium was read as ${(BVP_PREMIUM_MODES[p.premium_mode] || BVP_PREMIUM_MODES.monthly).label.toLowerCase()}. Check it, or confirm it's right.` });
    }
  }
  if (!bvpPlanCanon(p.plan_type)) check.push({ field: 'plan_type', text: p.plan_type ? `"${p.plan_type}" isn't a standard Medicare Supplement plan (A–N), so it's valued as Plan G` : 'Plan type is missing, so it\'s valued as Plan G' });
  if (raw.enrollment_type) check.push({ field: 'enrollment_type', text: `Enrollment type "${raw.enrollment_type}" wasn't recognized, so it's set to Open Enrollment` });
  if (p.eff_date) {
    const ahead = new Date(today); ahead.setMonth(ahead.getMonth() + 18);
    if (p.eff_date > ahead.toISOString().slice(0, 10)) check.push({ field: 'eff_date', text: 'Effective date is more than 18 months away' });
  }
  return { fix, check };
}

// Adds a "possible duplicate" check to clients that match another client in the
// same book (same name, birth date, carrier, effective date and state).
function bvpMarkDuplicates(policies) {
  const groups = new Map();
  policies.forEach(p => { if (p.status === 'lapsed') return; const k = bvpClientKey(p); if (k) (groups.get(k) || groups.set(k, []).get(k)).push(p); });
  groups.forEach(list => {
    if (list.length < 2) return;
    list.forEach(p => p._issues.check.push({ field: null,
      text: `Possible duplicate: ${list.length} clients have the same name, birth date, carrier, effective date and state (policy #${list.filter(o => o !== p).map(o => o.policy_idx).join(', #')})` }));
  });
}

// Live fields + data-quality flags for one row (also used after an edit).
function bvpPreparePolicy(p, asOf = new Date()) {
  bvpApplyLiveFields(p, asOf);
  p._lapsed = p.status === 'lapsed';
  // A lapsed client has nothing to fix or check: they're simply not counted.
  p._issues = p._lapsed ? { fix: [], check: [] } : bvpClientIssues(p, asOf);
  p._excluded = p._lapsed || p._issues.fix.length > 0;
  return p;
}

// ── POLICIES ─────────────────────────────────────────────────
// Pages through the whole book (a single request stops at 1,000 rows).
// Lapsed clients are left out (they aren't part of the book's value or
// outreach); the Clients page asks for them with { includeLapsed: true }.
async function bvpGetPolicies(bookId, opts = {}) {
  let data;
  try {
    data = await _bvpFetchAllRows(o => bvp.from('policies').select('*', o).eq('book_id', bookId)
      .order('priority').order('policy_idx'));
  } catch (error) { console.error('bvpGetPolicies:', error); return []; }
  if (!opts.includeLapsed) data = (data || []).filter(p => p.status !== 'lapsed');
  const now = new Date();
  const rows = (data || []).map(p => bvpPreparePolicy(p, now));
  bvpMarkDuplicates(rows);
  return rows.sort((a, b) => (a.priority || 9) - (b.priority || 9) || (a.policy_idx || 0) - (b.policy_idx || 0));
}

// ── COMMISSION RATES ──────────────────────────────────────────

// Returns commission rates from commission_rates table.
// Fetches system defaults (agent_id IS NULL) + agent overrides for the given agentId.
// Optionally scoped to specific states and/or carriers for performance.
// Speed (2026-11-23):
//  • Fetches the 1,000-row pages in parallel (the first page also returns the
//    row count) instead of one after another.
//  • Keeps the result in this browser tab's sessionStorage for 10 minutes, so
//    moving between pages doesn't download the same rates again. Saving or
//    resetting a rate (bvpSetCommissionRate / bvpResetCommissionRate) clears it.
//  • Returns fresh row objects every call: callers may change them freely.
const BVP_RATE_CACHE_PREFIX = 'bvpRates:v1:';
const BVP_RATE_CACHE_TTL_MS = 10 * 60 * 1000;
const BVP_RATES_CHANGED_KEY = 'bvp_rates_changed'; // when a rate was last changed in this browser

function bvpClearRateCache() {
  // Other open tabs keep their own copy: this tells them it's out of date.
  try { localStorage.setItem(BVP_RATES_CHANGED_KEY, String(Date.now())); } catch (e) { /* storage unavailable */ }
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith(BVP_RATE_CACHE_PREFIX)) sessionStorage.removeItem(k);
    }
  } catch (e) { /* storage unavailable — nothing cached */ }
}

function _bvpRateCacheGet(key) {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const c = JSON.parse(raw);
    const changed = Number(localStorage.getItem(BVP_RATES_CHANGED_KEY)) || 0;
    if (!c || c.t <= changed || Date.now() - c.t > BVP_RATE_CACHE_TTL_MS) { sessionStorage.removeItem(key); return null; }
    // Compact form: column list + one array per row.
    return c.rows.map(v => { const o = {}; c.cols.forEach((col, i) => { o[col] = v[i]; }); return o; });
  } catch (e) { return null; }
}

function _bvpRateCacheSet(key, rows) {
  try {
    const cols = [...new Set(rows.flatMap(r => Object.keys(r)))];
    const payload = JSON.stringify({ t: Date.now(), cols, rows: rows.map(r => cols.map(c => r[c] === undefined ? null : r[c])) });
    sessionStorage.setItem(key, payload);
  } catch (e) { /* too large or storage full — just don't cache */ }
}

// opts.exactStates: only rows IN `states` (Generic rows from other states are
//   left out). For pages that just display the book's states, like Commissions.
//   The default keeps Generic rows from every state, which the NPV fallback uses.
async function bvpGetCommissionRates(agentId, states = null, carriers = null, opts = {}) {
  const exactStates = !!(opts.exactStates && states && states.length);
  const PAGE = 1000;
  let incomplete = false;
  // makeQuery() must return a NEW query each call: a Supabase query object is
  // changed by .range(), so one object can't be shared by parallel requests.
  async function fetchAll(makeQuery) {
    const first = await makeQuery({ count: 'exact' }).range(0, PAGE - 1);
    if (first.error) { console.error('bvpGetCommissionRates fetchAll:', first.error); incomplete = true; return []; }
    let rows = first.data || [];
    const total = first.count;
    if (rows.length < PAGE) return rows;
    if (total == null) {
      // No count returned: fall back to one page at a time.
      for (let from = PAGE; ; from += PAGE) {
        const { data, error } = await makeQuery().range(from, from + PAGE - 1);
        if (error) { console.error('bvpGetCommissionRates fetchAll:', error); incomplete = true; break; }
        if (!data || !data.length) break;
        rows = rows.concat(data);
        if (data.length < PAGE) break;
      }
      return rows;
    }
    const starts = [];
    for (let from = PAGE; from < total; from += PAGE) starts.push(from);
    // A failed page is retried once. If it still fails, the result is marked
    // incomplete so it isn't cached (missing rows would otherwise sit in the
    // cache for 10 minutes and push policies onto fallback rates).
    const getPage = async from => {
      let pg = await makeQuery().range(from, from + PAGE - 1);
      if (pg.error) pg = await makeQuery().range(from, from + PAGE - 1);
      return pg;
    };
    const pages = await Promise.all(starts.map(getPage));
    for (const pg of pages) {
      if (pg.error) { console.error('bvpGetCommissionRates fetchAll:', pg.error); incomplete = true; continue; }
      rows = rows.concat(pg.data || []);
    }
    return rows;
  }

  await bvpLoadCarriers();
  const generic = bvpGenericCarrier();
  const genericOr = generic ? `,carrier.eq."${generic}"` : '';
  const withGeneric = list => generic ? [...list, generic] : list;

  const cacheKey = BVP_RATE_CACHE_PREFIX + JSON.stringify([
    agentId, generic || '', exactStates ? 'exact' : 'or',
    states && states.length ? [...states].sort() : null,
    carriers && carriers.length ? [...carriers].sort() : null,
  ]);
  const cached = _bvpRateCacheGet(cacheKey);
  if (cached) return cached;

  // Scope filters shared by both queries.
  // When scoping by state, we use an OR filter so that Generic carrier rows
  // (which provide universal fallback rates) are always included alongside
  // state-specific rows, regardless of which states are requested.
  const scope = q => {
    if (exactStates) q = q.in('issued_state', states);
    else if (states && states.length) q = q.or(`issued_state.in.(${states.join(',')})${genericOr}`);
    if (carriers && carriers.length) q = q.in('carrier', withGeneric(carriers));
    return q.order('carrier').order('issued_state').order('plan').order('enrollment_type').order('duration_yr');
  };

  // System defaults: agent_id IS NULL
  const defaultQ  = (opts) => scope(bvp.from('commission_rates').select('*', opts).is('agent_id', null));
  // Agent overrides: rows belonging to this agent
  const overrideQ = (opts) => scope(bvp.from('commission_rates').select('*', opts).eq('agent_id', agentId));

  const [defaults, overrides] = await Promise.all([fetchAll(defaultQ), fetchAll(overrideQ)]);
  // Order matters: overrides come after defaults so they win in rate lookups.
  const combined = [...defaults, ...overrides];

  if (combined.length === 0) {
    console.warn('bvpGetCommissionRates: no data returned — check RLS on commission_rates table');
  } else if (incomplete) {
    console.warn('bvpGetCommissionRates: some rate pages failed to load; not caching this result');
  } else {
    _bvpRateCacheSet(cacheKey, combined);
  }
  return combined;
}

// Groups rate rows by carrier + plan once, so lookups search a handful of rows
// instead of the whole table. Row order is kept (later rows = overrides win).
function bvpIndexRates(rows) {
  const byCarrierPlan = new Map();
  for (const r of rows) {
    const k = r.carrier + '\u0001' + r.plan;
    let list = byCarrierPlan.get(k);
    if (!list) byCarrierPlan.set(k, list = []);
    list.push(r);
  }
  return (carrier, plan) => byCarrierPlan.get(carrier + '\u0001' + plan) || [];
}

// Which enrollment types may stand in for each other when a schedule is missing.
// Open Enrollment and Underwritten pay the same in practice (Josh, 2026-11-30),
// so each falls back to the other. GI and Disabled schedules never stand in for
// them, and they never borrow Open Enrollment / Underwritten rates either.
function bvpRateTypeChain(enrollmentType) {
  if (enrollmentType === 'Underwritten')   return ['Underwritten', 'OpenEnrollment'];
  if (enrollmentType === 'OpenEnrollment') return ['OpenEnrollment', 'Underwritten'];
  return [enrollmentType];
}

// Finds the rate rows for one policy (fixed 2026-11-30, F-19 / F-04).
// Order: the carrier's own rows for the policy's state (preferred type, then
// its stand-in), then the Generic rows for that same state. Rows are never
// mixed across states or enrollment types, so one schedule can't overwrite another.
// The agent's own rates (2026-12-28): a rate changed on the Commissions page always
// counts, 0% included. Where the carrier has no default schedule of its own, the
// years the agent didn't change come from the schedule that would apply without them.
//   pool(carrier, plan) → rows (from bvpIndexRates)
//   opts.keepZero: return an all-0% schedule instead of moving on (GI types)
// Returns { rows, source: 'carrier' | 'generic' | 'none', type }.
function bvpFindRateRows(pool, generic, carrier, state, plan, enrollmentType, opts = {}) {
  const st = bvpNormalizeState(state);
  if (!st) return { rows: [], source: 'none', type: null };
  const types = bvpRateTypeChain(enrollmentType);
  const tries = [];
  if (carrier) tries.push([carrier, 'carrier']);
  if (generic && generic !== carrier) tries.push([generic, 'generic']);
  const rowsOf = (c, t) => pool(c, plan).filter(r => r.issued_state === st && r.enrollment_type === t);
  const usable = rows => rows.length > 0 && (opts.keepZero || rows.some(r => (parseFloat(r.rate) || 0) > 0));
  const isAgents = r => r.agent_id != null;
  for (const [c, source] of tries) {
    for (const t of types) {
      const rows = rowsOf(c, t);
      if (!rows.some(isAgents)) {
        if (usable(rows)) return { rows, source, type: t };
        continue;
      }
      if (!rows.every(isAgents)) return { rows, source, type: t };
      // Only the agent's own rates: fill in the years they didn't set.
      let base = [];
      for (const [bc] of tries) {
        for (const bt of types) {
          if (base.length || (bc === c && bt === t)) continue;
          const other = rowsOf(bc, bt);
          if (!other.every(isAgents) && usable(other)) base = other;
        }
      }
      const set = new Set(rows.map(r => r.duration_yr));
      return { rows: [...base.filter(r => !set.has(r.duration_yr)), ...rows], source, type: t };
    }
  }
  return { rows: [], source: 'none', type: null };
}

// Two-letter state code from whatever an upload file has ("tx", "TX ", "Texas",
// "Tex."). Returns null when it isn't a US state or DC.
const BVP_STATE_NAMES = {
  ALABAMA:'AL', ALASKA:'AK', ARIZONA:'AZ', ARKANSAS:'AR', CALIFORNIA:'CA', COLORADO:'CO', CONNECTICUT:'CT',
  DELAWARE:'DE', 'DISTRICT OF COLUMBIA':'DC', 'WASHINGTON DC':'DC', 'WASHINGTON D C':'DC', 'D C':'DC', FLORIDA:'FL', GEORGIA:'GA', HAWAII:'HI', IDAHO:'ID',
  ILLINOIS:'IL', INDIANA:'IN', IOWA:'IA', KANSAS:'KS', KENTUCKY:'KY', LOUISIANA:'LA', MAINE:'ME',
  MARYLAND:'MD', MASSACHUSETTS:'MA', MICHIGAN:'MI', MINNESOTA:'MN', MISSISSIPPI:'MS', MISSOURI:'MO',
  MONTANA:'MT', NEBRASKA:'NE', NEVADA:'NV', 'NEW HAMPSHIRE':'NH', 'NEW JERSEY':'NJ', 'NEW MEXICO':'NM',
  'NEW YORK':'NY', 'NORTH CAROLINA':'NC', 'NORTH DAKOTA':'ND', OHIO:'OH', OKLAHOMA:'OK', OREGON:'OR',
  PENNSYLVANIA:'PA', 'RHODE ISLAND':'RI', 'SOUTH CAROLINA':'SC', 'SOUTH DAKOTA':'SD', TENNESSEE:'TN',
  TEXAS:'TX', UTAH:'UT', VERMONT:'VT', VIRGINIA:'VA', WASHINGTON:'WA', 'WEST VIRGINIA':'WV',
  WISCONSIN:'WI', WYOMING:'WY',
};
function bvpNormalizeState(raw) {
  if (raw == null) return null;
  const s = String(raw).toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  if (s.length === 2 && BVP_ALL_STATES.includes(s)) return s;
  return BVP_STATE_NAMES[s] || null;
}

// Save an agent override rate into commission_rates
async function bvpSetCommissionRate(agentId, carrier, state, plan, enrollmentType, durationYr, rate) {
  const { error } = await bvp.from('commission_rates').upsert({
    agent_id:        agentId,
    carrier:         carrier,
    carrier_code:    0,
    issued_state:    state,
    gi_state:        false,
    plan:            plan,
    enrollment_type: enrollmentType,
    duration_yr:     durationYr,
    rate:            rate,
  }, { onConflict: 'carrier,issued_state,plan,enrollment_type,duration_yr,agent_id' });
  bvpClearRateCache();
  if (error) { console.error('bvpSetCommissionRate:', error); return false; }
  return true;
}

// Delete agent overrides — falls back to system defaults automatically.
// Pass durationYr=null to reset ALL durations for the carrier/state/plan/enrollmentType.
async function bvpResetCommissionRate(agentId, carrier, state, plan, enrollmentType, durationYr = null) {
  let q = bvp.from('commission_rates').delete()
    .eq('agent_id', agentId).eq('carrier', carrier).eq('issued_state', state)
    .eq('plan', plan).eq('enrollment_type', enrollmentType);
  if (durationYr !== null) q = q.eq('duration_yr', durationYr);
  const { error } = await q;
  bvpClearRateCache();
  if (error) { console.error('bvpResetCommissionRate:', error); return false; }
  return true;
}

// ── ASSUMPTIONS ───────────────────────────────────────────────
// extra: { retentionPct, uwBonus } (columns added by migration 20).
async function bvpSaveAssumptions(bookId, discountRate, savingsPct, extra = {}) {
  if (BVP_READ_ONLY) return; // viewing another agent's book
  const base = { discount_rate: discountRate, savings_pct: savingsPct };
  const more = {};
  if (extra.retentionPct != null) more.retention_pct = extra.retentionPct;
  if (extra.uwBonus != null) more.uw_bonus = extra.uwBonus;
  let { error } = await bvp.from('books').update({ ...base, ...more }).eq('id', bookId);
  if (error && Object.keys(more).length) {
    // Migration 20 not run yet: still save the two older settings.
    console.error('bvpSaveAssumptions: retention and UW bonus were not saved. Has migration 20 been run?', error);
    ({ error } = await bvp.from('books').update(base).eq('id', bookId));
  }
  if (error) console.error('bvpSaveAssumptions:', error);
}

// Client retention per year, 50-100 (Josh, 2026-12-29). 100 = nobody leaves, which is
// what every book used before this setting existed. Pass to bvpEnrichPolicies as
// { retentionPct: bvpRetentionPct(book) } so every page shows the same LTV.
function bvpRetentionPct(book) {
  const n = Number(book && book.retention_pct);
  return n >= 50 && n <= 100 ? n : 100;
}
// Average UW Bonus per underwritten policy, $0-$250. Shown on the Dashboard only, never part of LTV.
function bvpUwBonus(book) {
  const n = Number(book && book.uw_bonus);
  return n > 0 ? Math.min(n, 250) : 0;
}

// ── NPV CALCULATION (client-side) ────────────────────────────
// How commission is paid (Josh, 2026-11-18 — true for every carrier we support):
//   the FULL year's commission is paid on each policy anniversary, at the moment
//   the duration goes up. So the commission for the current policy year has
//   already been paid; the next payment is on the next anniversary.
// Payment k (k = 0 .. years-1) is paid on the (k+1)th anniversary after today,
//   at duration (current + 1 + k), discounted from TODAY to that date:
//   value = annual premium × rate(duration) × retention^(years from today) / (1 + r)^(years from today).
//   Retention compounds: at 90%, 90% of clients are left after 1 year, 81% after 2.
//   It applies the same way to a kept policy and a switched one.
// A Save & Switch / renewal takes effect on the NEXT anniversary and restarts at
//   duration 1 (same payment dates, duration 1, 2, 3 …).
// Premium units: comm_prem and curr_prem are MONTHLY (as uploaded); ren_prem is
//   stored ANNUAL (the Clients page annualizes it from its Renewal Premium Mode).
// Horizon: the `npv_years` setting (number of payments counted).

const BVP_MAX_DURATION = 40; // rate arrays cover durations 1..40; past the last loaded duration the last rate carries forward

function _bvpAnniversary(year, month0, day) {
  const last = new Date(year, month0 + 1, 0).getDate(); // Feb 29 → Feb 28 in non-leap years
  return new Date(year, month0, Math.min(day, last));
}

// Where a policy is today and when its next `years` commission payments happen.
// Returns { duration, firstPayDuration, nextAnniversary, payT[], payYear[], approximate }.
//   duration          – current policy year (1 = first year)
//   firstPayDuration  – duration paid on the next anniversary
//   payT[k]           – years from today to payment k
//   payYear[k]        – calendar year of payment k
//   approximate       – true when only the effective MONTH is known (day taken as the 1st)
function bvpPolicyTiming(p, years = 11, today = new Date()) {
  today = _bvpDay(today);
  const eff = _bvpParseDate(p.eff_date);
  let duration, firstPayDuration, next, approximate = false;

  if (eff && eff > today) {
    // Not in force yet: the first-year commission is paid on the effective date.
    duration = 1; firstPayDuration = 1; next = eff;
  } else if (eff) {
    let n = today.getFullYear() - eff.getFullYear();                       // anniversaries passed …
    if (_bvpAnniversary(eff.getFullYear() + n, eff.getMonth(), eff.getDate()) > today) n--; // … on or before today
    duration = n + 1;
    firstPayDuration = duration + 1;
    next = _bvpAnniversary(eff.getFullYear() + n + 1, eff.getMonth(), eff.getDate());
  } else {
    // Older rows with no eff_date: trust the stored duration, anniversary on the 1st of eff_month.
    approximate = true;
    duration = Number(p.duration_yr) || 1;
    firstPayDuration = duration + 1;
    const m = Number(p.eff_month);
    if (m >= 1 && m <= 12) {
      next = new Date(today.getFullYear(), m - 1, 1);
      if (next <= today) next = new Date(today.getFullYear() + 1, m - 1, 1);
    } else {
      next = _bvpAddDays(today, 365); // nothing known: assume a year out
    }
  }

  const t0 = _bvpDaysBetween(today, next) / 365;
  const payT = [], payYear = [];
  for (let k = 0; k < years; k++) { payT.push(t0 + k); payYear.push(next.getFullYear() + k); }
  return { duration, firstPayDuration, nextAnniversary: next, payT, payYear, approximate };
}

// Rate for a duration from a duration-indexed array (index 0 = duration 1).
function bvpRateAt(rates, duration) {
  if (!rates || !rates.length) return 0;
  return rates[Math.min(Math.max(duration, 1), rates.length) - 1] || 0;
}

// Present value of the payments in `timing`, starting at duration `startDuration`.
// annualPrem: the ANNUAL premium the commission % applies to.
function bvpCommissionNPV(annualPrem, rates, startDuration, timing, discountPct = 10, retentionPct = 100) {
  const r = discountPct / 100, keep = retentionPct / 100;
  let npv = 0;
  timing.payT.forEach((t, k) => {
    npv += annualPrem * bvpRateAt(rates, startDuration + k) * Math.pow(keep, t) / Math.pow(1 + r, t);
  });
  return npv;
}

// Current LTV: keep the policy; payments continue at the next durations.
function bvpCalcCurrentNPV(annualCommPrem, timing, commRates, discountPct = 10, retentionPct = 100) {
  return bvpCommissionNPV(annualCommPrem, commRates, timing.firstPayDuration, timing, discountPct, retentionPct);
}

// Renewal LTV: switch on the next anniversary; the new policy restarts at duration 1.
// annualRenPrem: the new policy's ANNUAL premium (agent-entered, or current × (1 − savings %)).
function bvpCalcRenewalNPV(annualRenPrem, timing, commRates, discountPct = 10, retentionPct = 100) {
  return bvpCommissionNPV(annualRenPrem, commRates, 1, timing, discountPct, retentionPct);
}

// Horizon (`npv_years`) per agent, cached for the page.
const _bvpNpvYearsCache = new Map();
async function bvpNpvYears(agentId) {
  if (_bvpNpvYearsCache.has(agentId)) return _bvpNpvYearsCache.get(agentId);
  let years = null;
  try {
    const s = await bvpGetSettingsFor(agentId);
    years = Math.round(Number(s && s.npv_years));
  } catch (e) {
    console.warn('bvpNpvYears: settings could not be loaded, using 11 years.', e.message || e);
  }
  if (!(years >= 1 && years <= 40)) years = 11;
  _bvpNpvYearsCache.set(agentId, years);
  return years;
}

// ── LIVE NPV ENRICHMENT ───────────────────────────────────────
// Calculates curr_npv and ren_npv live from current commission rates.
// Call this after loading policies — replaces stored NPV values with
// fresh calculations using the agent's current commission schedule.
// discountPct: discount rate % (pass the book's discount_rate)
// savingsPct:  avg policyholder savings on switch % (pass the book's savings_pct)
// opts.years:  horizon override (default: the agent's npv_years setting)
// opts.retentionPct: clients kept per year % (pass bvpRetentionPct(book); default 100)
// Also replaces duration_yr with the LIVE duration (stored value kept as _storedDurationYr).

async function bvpEnrichPolicies(agentId, policies, discountPct = 10, savingsPct = 10, opts = {}) {
  // Collect unique states + carriers from the book for a scoped fetch
  const states   = [...new Set(policies.map(p => bvpNormalizeState(p.issued_state)).filter(Boolean))];
  const carriers = [...new Set(policies.map(p => p.company).filter(Boolean))];

  // Whose share of the commission the main figures show (see bvpViewerShare).
  const share = opts.share || await bvpViewerShare(agentId);
  // LOA agents can't read commission rates (database rule) and see no $ figures.
  const loaSelf = share.loa === true;

  const years = opts.years || await bvpNpvYears(agentId);
  const retentionPct = opts.retentionPct || 100;

  const comms = loaSelf ? [] : await bvpGetCommissionRates(agentId, states, carriers);
  const generic = bvpGenericCarrier(); // carriers table is loaded by bvpGetCommissionRates
  const _rateMemo = new Map();
  const ratePool = bvpIndexRates(comms); // carrier+plan → rows (same order as comms)

  // Duration-indexed rate array (index 0 = duration 1) from commission_rates rows.
  // Past the last duration loaded, that duration's rate carries forward.
  function rateArray(rows) {
    const rates = Array(BVP_MAX_DURATION).fill(null);
    rows.forEach(r => {
      const i = (r.duration_yr || 1) - 1;
      if (i >= 0 && i < BVP_MAX_DURATION) rates[i] = parseFloat(r.rate) || 0;
    });
    let last = 0;
    for (let i = 0; i < BVP_MAX_DURATION; i++) { if (rates[i] == null) rates[i] = last; else last = rates[i]; }
    return rates;
  }
  const ZERO = Array(BVP_MAX_DURATION).fill(0);

  // Rate lookup: carrier + state + plan + enrollment_type → duration-indexed rate array.
  // See bvpFindRateRows: carrier's rows for the state, then Generic for the state;
  // Underwritten and Open Enrollment stand in for each other; nothing is blended.
  const _rateSource = new Map(); // memo key → 'carrier' | 'generic' | 'none'
  function getRates(carrier, state, plan, enrollmentType) {
    const memoKey = ['R', carrier, state, plan, enrollmentType].join('|');
    if (_rateMemo.has(memoKey)) return _rateMemo.get(memoKey);
    // GI / Disabled business keeps its own schedule, even when it's 0%.
    const hit = bvpFindRateRows(ratePool, generic, carrier, state, plan, enrollmentType,
      { keepZero: BVP_GI_TYPES.includes(enrollmentType) });
    const found = hit.rows.length ? rateArray(hit.rows) : ZERO;
    if (!hit.rows.length && !loaSelf) console.warn('bvpEnrichPolicies: no rates found for', carrier, state, plan, enrollmentType);
    _rateMemo.set(memoKey, found);
    _rateSource.set(memoKey, hit.source);
    return found;
  }
  const rateSourceOf = (carrier, state, plan, enrollmentType) =>
    _rateSource.get(['R', carrier, state, plan, enrollmentType].join('|')) || 'none';

  // State GI rules (loaded once per page; null if the table can't be read).
  const giRules = await bvpLoadStateGIRules().catch(() => null);

  // GI commission schedule: exact enrollment-type match only, and a 0% schedule
  // stays 0% (it must not fall back to open-enrollment rates). None → 0%.
  function getGIRates(carrier, state, plan) {
    const memoKey = ['G', carrier, state, plan].join('|');
    if (_rateMemo.has(memoKey)) return _rateMemo.get(memoKey);
    const hit = bvpFindRateRows(ratePool, generic, carrier, state, plan, 'StateGuaranteedIssue', { keepZero: true });
    const found = hit.rows.length ? rateArray(hit.rows) : ZERO;
    _rateMemo.set(memoKey, found);
    return found;
  }

  // Scales a rate schedule by a share: index 0 (policy year 1) gets the
  // first-year share, later years the renewal share. Gross = { fy: 1, rn: 1 }.
  const scaleRates = (rates, sh) => (sh.fy === 1 && sh.rn === 1) ? rates : rates.map((r, i) => r * (i === 0 ? sh.fy : sh.rn));
  const FY_ONLY = { fy: 1, rn: 0 }, RN_ONLY = { fy: 0, rn: 1 };

  const enriched = policies.map(p => {
    const carrier      = p.company      || generic;
    const state        = p.issued_state || null;
    const plan         = bvpNormalizePlan(p.plan_type);
    // How the client's CURRENT policy was written (Open Enrollment when not on file).
    const enrollType   = BVP_ENROLLMENT_TYPES.includes(p.enrollment_type) ? p.enrollment_type : 'OpenEnrollment';
    // A replacement policy is assumed to be UNDERWRITTEN (Josh, 2026-11-02): carriers pay more
    // for underwritten business than GI, and the agent's goal is to get the client approved.
    const renEnrollType = 'Underwritten';

    // Premiums on file are monthly.
    const annualCurrPrem = (Number(p.curr_prem) || 0) * 12;
    const annualCommPrem = (Number(p.comm_prem) || 0) * 12;
    // Agent-entered renewal premium is stored annual; otherwise current × (1 − savings %).
    const agentRen       = !!(p.ren_carrier && p.ren_prem != null);
    const renAnnualPrem  = agentRen ? Number(p.ren_prem) || 0 : annualCurrPrem * (1 - savingsPct / 100);
    const renCarrier     = agentRen ? p.ren_carrier : carrier;

    const timing = bvpPolicyTiming(p, years);
    const live   = { ...p, duration_yr: timing.duration };

    // State GI rights (evaluated once; the values below are per share).
    const gi = giRules ? bvpEvaluateGI(live, giRules) : undefined;

    // All commission math for one share of the commission.
    // A client whose data needs fixing (bvpClientIssues 'fix') is left out of
    // book value: every value is $0 until the agent fixes it on the Clients page.
    const excluded = p._excluded === true;
    function run(sh) {
      if (excluded) {
        const z = timing.payT.map(() => 0);
        return { curr_npv: 0, ren_npv: 0, gi_ren_npv: (gi && gi.hasRight) ? 0 : null, payCurrRates: z, payRenRates: z, payGIRates: null };
      }
      const currSched = scaleRates(getRates(carrier, state, plan, enrollType), sh);
      const renSched  = scaleRates(getRates(renCarrier, state, plan, renEnrollType), sh);

      const curr_npv = bvpCalcCurrentNPV(annualCommPrem, timing, currSched, discountPct, retentionPct);
      const ren_npv  = bvpCalcRenewalNPV(renAnnualPrem, timing, renSched, discountPct, retentionPct);

      // What the same switch would be worth if written as GI.
      let gi_ren_npv = null, payGIRates = null;
      if (gi && gi.hasRight) {
        const giSched = scaleRates(getGIRates(renCarrier, state, plan), sh);
        gi_ren_npv = bvpCalcRenewalNPV(renAnnualPrem, timing, giSched, discountPct, retentionPct);
        payGIRates = timing.payT.map((_, k) => bvpRateAt(giSched, 1 + k));
      }

      // Rate paid on each payment date (payment k ↔ timing.payT[k] / payYear[k]).
      const payCurrRates = timing.payT.map((_, k) => bvpRateAt(currSched, timing.firstPayDuration + k));
      const payRenRates  = timing.payT.map((_, k) => bvpRateAt(renSched, 1 + k));
      return { curr_npv, ren_npv, gi_ren_npv, payCurrRates, payRenRates, payGIRates };
    }

    const v = run(share);                          // what this viewer sees
    const f = run(FY_ONLY), n = run(RN_ONLY);      // full commission, split into first-year / renewal parts
    const part = k => ({ fy: f[k] || 0, rn: n[k] || 0 });

    if (gi && gi.hasRight) {
      // What's lost if the switch is written as GI instead of underwritten. Zero where the
      // carrier's GI schedule matches its underwritten one (e.g. CA and NV in the base table).
      gi.commissionAtStake = Math.max(0, (v.ren_npv || 0) - (v.gi_ren_npv || 0));
      gi.sameCommission = bvpSplitValue(part('ren_npv'), { fy: 1, rn: 1 }) - bvpSplitValue(part('gi_ren_npv'), { fy: 1, rn: 1 }) < 1;
    }

    return { ...p,
      duration_yr: timing.duration,           // live; the uploaded value is kept below
      _storedDurationYr: p.duration_yr,
      _nextAnniversary: timing.nextAnniversary,
      _timingApprox: timing.approximate,
      curr_npv: v.curr_npv, ren_npv: v.ren_npv, gi, gi_ren_npv: v.gi_ren_npv,
      // Full (100%) commission split into first-year and renewal parts, so any
      // share can be worked out with bvpSplitValue (e.g. the agency's share).
      _parts: { curr: part('curr_npv'), ren: part('ren_npv'), gi: part('gi_ren_npv') },
      _share: share,
      _annualCurrPrem: annualCurrPrem,
      _annualCommPrem: annualCommPrem,
      // Where the rates came from: 'carrier', 'generic' (carrier has none for this
      // state) or 'none' (no rates at all, so the values are $0). Pages can flag these.
      _rateSource: { curr: rateSourceOf(carrier, state, plan, enrollType), ren: rateSourceOf(renCarrier, state, plan, renEnrollType) },
      _renAnnualPrem: agentRen ? renAnnualPrem : null, // agent-entered only; else the page applies its savings %
      // Payment schedule (index k = k-th future payment) for cash-flow views:
      _payT: timing.payT,
      _payYear: timing.payYear,
      _currRates: v.payCurrRates,
      _renRates: v.payRenRates,
      _giRates: v.payGIRates }; // the same switch written as GI (null without a GI right)
  });
  return enriched;
}

// ── SHARES OF THE COMMISSION ─────────────────────────────────
// A value split into first-year and renewal parts, times a share { fy, rn } (fractions).
function bvpSplitValue(parts, sh) {
  if (!parts || !sh) return 0;
  return (parts.fy || 0) * sh.fy + (parts.rn || 0) * sh.rn;
}

// The share the main figures show for agentId's book, from the viewer's side.
// With LOA only there are no splits: an LOA agent looking at their own book
// gets no $ figures ({ loa: true }); everyone else sees the full commission.
async function bvpViewerShare(agentId) {
  const full = { fy: 1, rn: 1, applied: false };
  const { data: { session } } = await bvp.auth.getSession();
  const me = session && session.user && session.user.id;
  if (!me || agentId !== me) return full;
  const setup = await bvpGetSetup();
  return bvpIsLOA(setup) ? { ...full, loa: true } : full;
}

// ── STATE GI RIGHTS ENGINE ─────────────────────────────────────
// Rebuilt 2026-11-02. Fully driven by the `state_gi_rules` table
// (claude/state_gi_rules_migration.sql): nothing about any state is
// hard-coded here. Add, edit or switch off a rule in Supabase and every page
// picks it up on the next load.
//
// For each policy, EVERY active rule for its issued state is evaluated (a
// state can have several, e.g. Maine). Each rule that applies becomes a
// "right" with its own window and status. The most pressing right is the
// primary one, and its fields sit at the top level of policy.gi (that's what
// the GI columns show); all of them are in policy.gi.rights.
//
// policy.gi = {
//   hasRight, reason (when none), state, ruleName, ruleCode, yearRound,
//   windowOpen, windowClose (Date), daysUntilOpen, status, underwriteBy,
//   daysUntilUnderwriteBy, planNote, scopeNote, requirements[], approximate,
//   rights[] (every applicable right, primary first), notApplicable[] ({ruleName, reason})
// }
// status: 'year_round' | 'open' | 'upcoming' | 'uw_passed'
//   upcoming  = window ahead; an underwritten app can still go in first
//   uw_passed = window ahead, but the underwrite-by date has gone by
//
// Underwrite By = the window opens minus BVP_GI_UNDERWRITE_LEAD_DAYS (30):
// the last day to submit an underwritten application before the GI window.
//
// Business rule (Josh, 2026-11-02): a replacement is assumed to be UNDERWRITTEN
// (ren_npv uses the Underwritten schedule). Carriers usually pay less, often 0%,
// on GI business, so the guidance always steers the agent to get the client
// through underwriting, with the GI right as the fallback. gi_ren_npv is the
// fallback value; gi.commissionAtStake = ren_npv − gi_ren_npv (0 where a state's
// GI and underwritten schedules match, e.g. CA/NV today).
// TODO (later): model states that REQUIRE equal commission for GI and
// underwritten enrollees as a rule-level flag, not just via the rate table.

const BVP_GI_UNDERWRITE_LEAD_DAYS = 30;
let _bvpGIRulesPromise = null;

// Active rules from state_gi_rules, grouped by state: { 'CA': [row, ...], ... }
async function bvpLoadStateGIRules(force = false) {
  if (_bvpGIRulesPromise && !force) return _bvpGIRulesPromise;
  _bvpGIRulesPromise = (async () => {
    const { data, error } = await bvp.from('state_gi_rules').select('*').eq('is_active', true);
    if (error) {
      console.error('bvpLoadStateGIRules: could not load state_gi_rules —', error);
      _bvpGIRulesPromise = null; // allow a retry
      return null;
    }
    const byState = {};
    (data || []).forEach(r => {
      const st = String(r.state || '').trim().toUpperCase();
      (byState[st] ||= []).push(r);
    });
    return byState;
  })();
  return _bvpGIRulesPromise;
}

// ── date helpers (local calendar days) ──
function _bvpDay(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
function _bvpAddDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function _bvpDaysBetween(a, b) { return Math.round((_bvpDay(b) - _bvpDay(a)) / 864e5); }
function _bvpParseDate(s) {
  if (!s) return null;
  if (s instanceof Date) return isNaN(s) ? null : _bvpDay(s);
  const m = String(s).match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
  const d = new Date(s);
  return isNaN(d) ? null : _bvpDay(d);
}
// Birthday (or other month/day) in a given year; Feb 29 → Feb 28 in other years.
function _bvpDateInYear(month0, day, year) {
  const last = new Date(year, month0 + 1, 0).getDate();
  return new Date(year, month0, Math.min(day, last));
}

// Plan letter as written on the policy (A–N), or null. "HD F"/"High deductible G" → F/G.
function bvpPlanLetter(planType) {
  if (!planType) return null;
  let s = String(planType).toUpperCase().replace(/PLAN/g, '').replace(/HIGH\s*DEDUCTIBLE|HD/g, '').replace(/[^A-Z]/g, '');
  return /^[A-N]$/.test(s) ? s : null;
}

// ── ONE wording for every page (2026-12-22) ──
// Market Intelligence, the Underwriting Assistant, the chat assistant, Clients,
// Outreach, Dashboard and Agency all describe a rule through the helpers below.
// Change the wording here, not on a page.
const BVP_GI_PLAN_LABELS = {
  same_plan: 'Same plan letter the client has now',
  equal_or_lesser: 'A plan with equal or lesser benefits',
  any_plan: 'Any plan',
  plan_a_only: 'Plan A only',
  crosswalk: "Plan switches allowed by the state's plan chart",
};
const BVP_GI_CARRIER_LABELS = {
  any_carrier: 'Any carrier',
  same_company: "Client's current company only",
  same_carrier_group: 'Current carrier or its affiliates',
  same_carrier_group_then_any_fallback: "Current carrier or an affiliate; any carrier if neither sells the client's plan",
};
const _BVP_GI_RULE_ORDER = { continuous: 0, birthday: 1, anniversary: 2, annual_month: 3, plan_conversion: 4 };

function bvpGIRuleTitle(r) {
  return (r.rule_name || r.rule_code || '') + (r.needs_review ? ' (unconfirmed)' : '');
}

// Every active, not-ended rule as one list (by state, then rule type), or null
// if the table couldn't be loaded. null is NOT the same as "no rules": pages
// must say so instead of showing a state as having no right.
async function bvpGetGIRuleList() {
  const byState = await bvpLoadStateGIRules();
  if (!byState) return null;
  const today = _bvpDay(new Date());
  return Object.keys(byState).sort().flatMap(st => byState[st]
    .filter(r => { const end = _bvpParseDate(r.rule_end_date); return !end || end >= today; })
    .map(r => ({ ...r, state: st }))
    .sort((a, b) => (_BVP_GI_RULE_ORDER[a.rule_code] ?? 9) - (_BVP_GI_RULE_ORDER[b.rule_code] ?? 9)));
}

// True when a rule means "no health questions, any time, any plan, any carrier,
// for anyone" (CT, MA, NY). In those states underwriting never applies.
function bvpGIIsYearRoundAnyPlan(r) {
  const start = _bvpParseDate(r.rule_effective_date);
  return r.window_anchor === 'year_round' && r.plan_eligibility === 'any_plan'
    && r.carrier_scope === 'any_carrier' && !r.requires_current_medsupp
    && (!start || start <= _bvpDay(new Date()));
}
function bvpGIYearRoundStates(list) {
  return [...new Set((list || []).filter(bvpGIIsYearRoundAnyPlan).map(r => r.state))];
}

function _bvpGICrosswalk(r) {
  let cw = r.plan_crosswalk;
  if (typeof cw === 'string') { try { cw = JSON.parse(cw); } catch (_) { cw = null; } }
  return cw && typeof cw === 'object' ? cw : null;
}

// Plain-text facts about a rule: [{ label, text }]. Pages escape and lay out.
function bvpGIRuleDetails(r) {
  const L = [], add = (label, text) => { if (text) L.push({ label, text: String(text) }); };
  const who = [];
  if (r.min_age != null && r.max_age != null) who.push(`ages ${r.min_age}–${r.max_age}`);
  else if (r.min_age != null) who.push(`age ${r.min_age}+`);
  else if (r.max_age != null) who.push(`age ${r.max_age} or younger`);
  if (r.requires_current_medsupp) who.push('must have a Medicare Supplement now');
  if (r.min_continuous_coverage_months) who.push(`current policy in force ${r.min_continuous_coverage_months}+ months`);
  if (r.max_coverage_gap_days) who.push(`no gap in coverage over ${r.max_coverage_gap_days} days`);
  add('Who qualifies', who.join('; '));
  if (+r.early_application_days > 0) add('Apply early', `up to ${+r.early_application_days} days before the window opens`);
  if (r.effective_not_before === 'first_of_next_month') add('Coverage starts', '1st of the month after the application is signed');
  else {
    const nb = { birthday: 'on or after the birthday', birthday_minus_30: 'no earlier than 30 days before the birthday' }[r.effective_not_before];
    const after = r.max_effective_days_after_app;
    add('Coverage can start', [nb, after && `up to ${after} days after the application is signed`].filter(Boolean).join(', '));
  }
  const cw = _bvpGICrosswalk(r);
  if (cw) {
    const groups = {};
    Object.entries(cw).forEach(([from, to]) => { const k = [].concat(to).join(', '); (groups[k] ||= []).push(from); });
    add('Plan chart', Object.entries(groups).map(([to, from]) => `${from.join(', ')} → ${to}`).join('; '));
  }
  const start = _bvpParseDate(r.rule_effective_date);
  if (start && start > _bvpDay(new Date())) add('Starts', bvpGIFmtDate(start));
  if (r.rule_end_date) add('Ends', bvpGIFmtDate(_bvpParseDate(r.rule_end_date)));
  add('Exclusions', r.exclusions);
  add('Documents', r.documentation_required);
  add('Note', r.notes);
  return L;
}

// The [start, end] window of `rule` for the anniversary/birthday falling in `year`.
// Returns { start, end, anchor, approximate } or null when the client's data can't place it.
function _bvpGIWindowForYear(rule, p, year) {
  const off = Number(rule.window_start_offset_days) || 0;
  const len = Math.max(1, Number(rule.window_length_days) || 1);
  let anchor, approximate = false, eventDay = null; // eventDay = the actual birthday/anniversary
  switch (rule.window_anchor) {
    case 'birthday': {
      const dob = _bvpParseDate(p.dob);
      if (!dob) return null;
      anchor = _bvpDateInYear(dob.getMonth(), dob.getDate(), year);
      break;
    }
    case 'birth_month_start': {
      const dob = _bvpParseDate(p.dob);
      if (!dob) return null;
      anchor = new Date(year, dob.getMonth(), 1);
      eventDay = _bvpDateInYear(dob.getMonth(), dob.getDate(), year);
      break;
    }
    case 'policy_anniversary': {
      // Only the effective MONTH is stored, so the 1st of that month stands in for the day.
      const m = Number(p.eff_month);
      if (!(m >= 1 && m <= 12)) return null;
      anchor = new Date(year, m - 1, 1);
      approximate = true;
      break;
    }
    case 'fixed_month': {
      const m = Number(rule.fixed_month);
      if (!(m >= 1 && m <= 12)) return null;
      anchor = new Date(year, m - 1, 1);
      break;
    }
    default:
      return null;
  }
  const start = _bvpAddDays(anchor, off);
  return { start, end: _bvpAddDays(start, len - 1), anchor, eventDay: eventDay || anchor, approximate };
}

// Months the current policy will have been in force on `date` (from duration year + effective month).
function _bvpMonthsInForce(p, date) {
  const dur = Number(p.duration_yr) || 1;
  const m = Number(p.eff_month);
  if (!(m >= 1 && m <= 12)) return (dur - 1) * 12;
  // Most recent anniversary on or before today starts policy year `dur`.
  const today = _bvpDay(new Date());
  let lastAnn = new Date(today.getFullYear(), m - 1, 1);
  if (lastAnn > today) lastAnn = new Date(today.getFullYear() - 1, m - 1, 1);
  const months = (date.getFullYear() - lastAnn.getFullYear()) * 12 + (date.getMonth() - lastAnn.getMonth());
  return (dur - 1) * 12 + months;
}

// Evaluates ONE rule for ONE policy. Returns { right } or { reason }.
function _bvpEvaluateGIRule(rule, p, today) {
  const name = bvpGIRuleTitle(rule);
  const letter = bvpPlanLetter(p.plan_type);
  const endDate = _bvpParseDate(rule.rule_end_date);
  if (endDate && endDate < today) return { reason: 'Rule has ended' };

  // Age limits (attained age today).
  const age = Number(p.attained_age);
  if (rule.min_age != null && age && age < rule.min_age) return { reason: `Only for ages ${rule.min_age}${rule.max_age != null ? '–' + rule.max_age : '+'}` };
  if (rule.max_age != null && age && age > rule.max_age) return { reason: `Only for ages ${rule.min_age != null ? rule.min_age + '–' : 'up to '}${rule.max_age}` };

  // Which plans the client can move to.
  const cw = _bvpGICrosswalk(rule);
  let planNote = BVP_GI_PLAN_LABELS[rule.plan_eligibility] || rule.plan_eligibility || '';
  if (rule.plan_eligibility === 'crosswalk') {
    if (!letter) return { reason: 'Plan letter not on file' };
    if (!cw || !cw[letter]) return { reason: `Plan ${letter} isn't covered by this rule` };
    planNote = `Plan ${letter} → ${cw[letter].join(', ')}`;
  } else if (rule.plan_eligibility === 'same_plan') {
    planNote = letter ? `Same plan (${letter})` : 'Same plan letter';
    if (cw && letter && cw[letter]) planNote += `, or ${cw[letter].join(', ')}`;
  } else if (rule.plan_eligibility === 'equal_or_lesser' && letter) {
    planNote = `Plan ${letter} or lesser benefits`;
  }
  // Plan conversions apply only to the older plan letters listed in the crosswalk;
  // with no crosswalk, to the 1990-only letters (E, H, I, J).
  if (rule.rule_code === 'plan_conversion') {
    const eligible = cw ? Object.keys(cw) : ['E', 'H', 'I', 'J'];
    if (!letter || !eligible.includes(letter)) return { reason: 'Only for older (pre-2010) plans' };
  }

  const requirements = [];
  if (rule.min_continuous_coverage_months) requirements.push(`Current policy in force ${rule.min_continuous_coverage_months}+ months`);
  if (rule.max_coverage_gap_days) requirements.push(`No coverage gap over ${rule.max_coverage_gap_days} days`);
  if (rule.early_application_days) requirements.push(`Apps accepted ${rule.early_application_days} days before the window`);
  if (rule.effective_not_before === 'first_of_next_month') requirements.push('Effective the 1st of the month after the app');
  else if (rule.effective_not_before === 'birthday') requirements.push('Not effective before the birthday');
  else if (rule.effective_not_before === 'birthday_minus_30') requirements.push('Not effective earlier than 30 days before the birthday');
  if (rule.max_effective_days_after_app) requirements.push(`Effective within ${rule.max_effective_days_after_app} days of the app`);
  if (rule.documentation_required) requirements.push(rule.documentation_required);

  const base = {
    state: rule.state, ruleName: name, ruleCode: rule.rule_code, rule,
    planNote, scopeNote: BVP_GI_CARRIER_LABELS[rule.carrier_scope] || rule.carrier_scope || '',
    requirements, exclusions: rule.exclusions || null, approximate: false,
    noUnderwriting: bvpGIIsYearRoundAnyPlan(rule),   // CT, MA, NY: health questions never apply
  };

  if (rule.window_anchor === 'year_round') {
    const starts = _bvpParseDate(rule.rule_effective_date);
    if (starts && starts > today) return { reason: `Starts ${bvpGIFmtDate(starts)}` };
    if (rule.min_continuous_coverage_months && _bvpMonthsInForce(p, today) < rule.min_continuous_coverage_months) {
      return { reason: `Needs ${rule.min_continuous_coverage_months} months in force` };
    }
    return { right: { ...base, hasRight: true, yearRound: true, status: 'year_round', windowOpen: null, windowClose: null,
      daysUntilOpen: 0, underwriteBy: null, daysUntilUnderwriteBy: null } };
  }

  // Dated window: the first window (this year or the next few) that hasn't closed yet,
  // that starts after the rule took effect, and where the coverage-length rule is met.
  const ruleStart = _bvpParseDate(rule.rule_effective_date);
  let lastReason = 'No upcoming window';
  for (let y = today.getFullYear() - 1; y <= today.getFullYear() + 3; y++) {
    const w = _bvpGIWindowForYear(rule, p, y);
    if (!w) {
      return { reason: rule.window_anchor === 'policy_anniversary' ? 'Effective month not on file' : 'Birth date not on file' };
    }
    if (w.end < today) continue;
    // A rule that started mid-year covers birthdays/anniversaries on or after its start date.
    if (ruleStart && w.eventDay < ruleStart) { lastReason = 'Before the rule takes effect'; continue; }
    if (rule.min_continuous_coverage_months && _bvpMonthsInForce(p, w.start) < rule.min_continuous_coverage_months) {
      lastReason = `Needs ${rule.min_continuous_coverage_months} months in force`; continue;
    }
    const open = w.start <= today;
    const underwriteBy = _bvpAddDays(w.start, -BVP_GI_UNDERWRITE_LEAD_DAYS);
    return { right: { ...base, hasRight: true, yearRound: false, approximate: w.approximate,
      windowOpen: w.start, windowClose: w.end,
      daysUntilOpen: open ? 0 : _bvpDaysBetween(today, w.start),
      status: open ? 'open' : (underwriteBy < today ? 'uw_passed' : 'upcoming'),
      underwriteBy, daysUntilUnderwriteBy: _bvpDaysBetween(today, underwriteBy) } };
  }
  return { reason: lastReason };
}

// All of a policy's GI rights. `rulesByState` comes from bvpLoadStateGIRules().
function bvpEvaluateGI(p, rulesByState, today = new Date()) {
  today = _bvpDay(today);
  const state = bvpNormalizeState(p.issued_state) || String(p.issued_state || '').trim().toUpperCase();
  const rules = (rulesByState && rulesByState[state]) || [];
  if (!rules.length) {
    return { hasRight: false, state, reason: state ? `No state GI rule for ${state}` : 'No state on file', rights: [], notApplicable: [] };
  }
  const rights = [], notApplicable = [];
  rules.forEach(r => {
    const res = _bvpEvaluateGIRule(r, p, today);
    if (res.right) rights.push(res.right);
    else notApplicable.push({ ruleName: bvpGIRuleTitle(r), reason: res.reason });
  });
  if (!rights.length) {
    return { hasRight: false, state, reason: notApplicable.map(n => `${n.ruleName}: ${n.reason}`).join('; '), rights, notApplicable };
  }
  // Most pressing first: a year-round right (switching is GI any time), then a
  // window open now, then the soonest window to open.
  const rank = r => r.yearRound ? -2 : r.status === 'open' ? -1 : r.daysUntilOpen;
  rights.sort((a, b) => rank(a) - rank(b));
  return { ...rights[0], rights, notApplicable };
}

// ── display helpers used by the pages ──
function bvpGIFmtDate(d) {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}
function bvpGIWindowLabel(gi) {
  if (!gi || !gi.hasRight) return '';
  if (gi.yearRound) return 'Year-round';
  const f = d => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const y = new Date(gi.windowClose).getFullYear() !== new Date().getFullYear() ? ` ${new Date(gi.windowClose).getFullYear()}` : '';
  return `${gi.approximate ? '~' : ''}${f(gi.windowOpen)} – ${f(gi.windowClose)}${y}`;
}
// Guidance for the agent. The goal is always an UNDERWRITTEN replacement
// (higher commission); the GI right is the fallback if the client can't pass.
function bvpGIStatusText(gi) {
  if (!gi || !gi.hasRight) return (gi && gi.reason) || 'No state GI right';
  const more = gi.rights && gi.rights.length > 1 ? ` (+${gi.rights.length - 1} more GI rule${gi.rights.length > 2 ? 's' : ''} in ${gi.state})` : '';
  const same = gi.sameCommission ? ' The carrier pays the same commission either way here, so no commission is at stake.' : '';
  const fallback = gi.sameCommission ? '' : ' A GI policy usually pays a lower commission, so use the GI right only if they can\'t pass underwriting.';
  if (gi.noUnderwriting) {
    return `${gi.ruleName}: this client can switch to any plan at any time with no health questions. There's no underwriting in this state, so there's no window to beat.${more}`;
  }
  if (gi.yearRound) {
    return `${gi.ruleName}: this client can switch without underwriting at any time. Aim for an underwritten application first.${fallback}${same}${more}`;
  }
  if (gi.status === 'open') {
    return `${gi.ruleName}: GI window is open now through ${bvpGIFmtDate(gi.windowClose)}. If they can pass, submit an underwritten application.${fallback}${same}${more}`;
  }
  if (gi.status === 'uw_passed') {
    return `${gi.ruleName}: GI window opens ${bvpGIFmtDate(gi.windowOpen)}, and the underwrite-by date (${bvpGIFmtDate(gi.underwriteBy)}) has passed. Get an underwritten application in as soon as possible.${fallback}${same}${more}`;
  }
  return `${gi.ruleName}: GI window opens ${bvpGIFmtDate(gi.windowOpen)} (in ${gi.daysUntilOpen} days). Submit an underwritten application by ${bvpGIFmtDate(gi.underwriteBy)}; the GI window is the fallback if they don't pass.${same}${more}`;
}

// When to start the conversation so an underwritten app can go in before
// Underwrite By: that date minus the outreach lead time (months).
function bvpGIContactDate(gi, leadMonths = 3) {
  if (!gi || !gi.underwriteBy) return null;
  const d = new Date(gi.underwriteBy);
  d.setMonth(d.getMonth() - (Number(leadMonths) || 0));
  return d;
}


// ── PRIORITY OVERRIDES ────────────────────────────────────────
// Saves a manual priority override for a single policy.
// Sets priority to the new value and records it was manually overridden.
async function bvpSetPriorityOverride(policyId, newPriority, agentEmail) {
  if (BVP_READ_ONLY) return false; // viewing another agent's book
  const { error } = await bvp.from('policies').update({
    priority:             newPriority,
    priority_override:    newPriority,
    priority_override_by: agentEmail || 'agent',
  }).eq('id', policyId);
  if (error) { console.error('bvpSetPriorityOverride:', error); return false; }
  return true;
}

// Clears a manual override, restoring the calculated priority.
async function bvpClearPriorityOverride(policyId, calculatedPriority) {
  if (BVP_READ_ONLY) return false; // viewing another agent's book
  const { error } = await bvp.from('policies').update({
    priority:             calculatedPriority,
    priority_override:    null,
    priority_override_by: null,
  }).eq('id', policyId);
  if (error) { console.error('bvpClearPriorityOverride:', error); return false; }
  return true;
}

// The same client across uploads (fixed 2026-11-30, F-03). Row numbers change
// between uploads, so a client is matched on details that don't: first and last
// name (when the file has them), date of birth, carrier, effective date and state.
// Two clients named Bob Smith differ by birth date. Returns null with no birth date.
function bvpClientKey(p) {
  const n = v => String(v || '').toLowerCase().replace(/[^a-z]/g, '');
  const first = n(p.first_name), last = n(p.last_name);
  const dob = p.dob ? String(p.dob).slice(0, 10) : '';
  if (!dob) return null; // DOB is required on upload; names are optional
  const eff = p.eff_date ? String(p.eff_date).slice(0, 10) : (p.eff_month ? 'm' + p.eff_month : '');
  const st = bvpNormalizeState(p.issued_state) || '';
  return [first, last, dob, n(p.company), eff, st].join('|');
}

// After uploading a new book, reapply the agent's manual cohort overrides from
// earlier books to the same clients (matched by bvpClientKey, newest book wins).
// A client is skipped, never guessed, when the key is missing or when it matches
// more than one client (in the new book, or with different overrides in one old book).
// Returns { applied, skipped }.
async function bvpReapplyPriorityOverrides(agentId, newBookId) {
  const result = { applied: 0, skipped: 0 };
  const cols = 'id, book_id, first_name, last_name, dob, company, eff_date, eff_month, issued_state, priority_override, priority_override_by';
  let overridden, newPolicies, books;
  try {
    [overridden, newPolicies, books] = await Promise.all([
      _bvpFetchAllRows(opts => bvp.from('policies').select(cols, opts)
        .eq('agent_id', agentId).not('priority_override', 'is', null).neq('book_id', newBookId)),
      // Every row of the new book (a book can be over 1,000 rows, so page through it).
      _bvpFetchAllRows(opts => bvp.from('policies').select(cols, opts).eq('book_id', newBookId)),
      bvpGetAllBooks(agentId),
    ]);
  } catch (e) { console.error('bvpReapplyPriorityOverrides fetch:', e); return result; }
  if (!overridden.length) return result;

  // Newest book first, so a client's most recent override wins.
  const bookRank = new Map((books || []).map((b, i) => [b.id, i])); // 0 = newest
  overridden.sort((a, b) => (bookRank.get(a.book_id) ?? 1e9) - (bookRank.get(b.book_id) ?? 1e9));
  const overrideMap = new Map();   // key → { ov, rank }
  const conflicted = new Set();    // keys with different overrides in the same (newest) book
  overridden.forEach(p => {
    const k = bvpClientKey(p);
    if (!k) return;
    const rank = bookRank.get(p.book_id) ?? 1e9;
    const ov = { priority_override: p.priority_override, priority_override_by: p.priority_override_by };
    const have = overrideMap.get(k);
    if (!have) { overrideMap.set(k, { ov, rank }); return; }
    if (have.rank === rank && Number(have.ov.priority_override) !== Number(ov.priority_override)) conflicted.add(k);
  });

  // Keys that appear more than once in the new book can't be told apart.
  const newCount = new Map();
  newPolicies.forEach(p => { const k = bvpClientKey(p); if (k) newCount.set(k, (newCount.get(k) || 0) + 1); });

  const groups = new Map();
  newPolicies.forEach(p => {
    const k = bvpClientKey(p);
    if (!k || !overrideMap.has(k)) return;
    if (conflicted.has(k) || newCount.get(k) > 1) { result.skipped += 1; return; }
    const { ov } = overrideMap.get(k);
    const g = JSON.stringify([ov.priority_override, ov.priority_override_by]);
    if (!groups.has(g)) groups.set(g, { ov, ids: [] });
    groups.get(g).ids.push(p.id);
  });

  // One update per (override, set-by) pair, chunked by id.
  const CHUNK = 200;
  const jobs = [];
  groups.forEach(({ ov, ids }) => {
    for (let i = 0; i < ids.length; i += CHUNK) {
      const chunk = ids.slice(i, i + CHUNK);
      jobs.push(bvp.from('policies').update({
        priority:             ov.priority_override,
        priority_override:    ov.priority_override,
        priority_override_by: ov.priority_override_by,
      }).in('id', chunk).then(({ error }) => {
        if (error) { console.error('bvpReapplyPriorityOverrides update:', error); return 0; }
        return chunk.length;
      }));
    }
  });
  result.applied = (await Promise.all(jobs)).reduce((a, b) => a + b, 0);
  console.log(`bvpReapplyPriorityOverrides: reapplied ${result.applied}, skipped ${result.skipped} (more than one client matched)`);
  return result;
}

// ── KNOWLEDGE BASE ────────────────────────────────────────────
// Fetches relevant knowledge documents for the AI agent.
// Optionally filter by state and/or carrier to narrow results.
// Returns up to `limit` most recent documents.

async function bvpGetKnowledge(options = {}) {
  const { state = null, carrier = null, category = null, limit = 10 } = options;

  let query = bvp
    .from('knowledge_documents')
    .select('id, title, category, state, carrier, effective_date, summary, file_name')
    .order('effective_date', { ascending: false, nullsFirst: false })
    .order('created_at', { ascending: false })
    .limit(limit);

  if (state)    query = query.or(`state.eq.${state},state.is.null`);
  if (carrier)  query = query.eq('carrier', carrier);
  if (category) query = query.eq('category', category);

  const { data, error } = await query;
  if (error) { console.error('bvpGetKnowledge:', error); return []; }
  return data || [];
}

// Fetches all knowledge docs relevant to an agent's book —
// matches states and carriers present in their policies.
async function bvpGetKnowledgeForBook(agentId) {
  const book = await bvpGetActiveBook(agentId);
  if (!book) return [];

  const policies = await bvpGetPolicies(book.id);

  // Collect unique states and carriers from the book
  const states   = [...new Set(policies.map(p => bvpNormalizeState(p.issued_state)).filter(Boolean))];
  const carriers = [...new Set(policies.map(p => p.company).filter(Boolean))];

  // Fetch knowledge docs — national docs (state IS NULL) always included
  let query = bvp
    .from('knowledge_documents')
    .select('id, title, category, state, carrier, effective_date, summary, file_name')
    .order('effective_date', { ascending: false, nullsFirst: false })
    .order('created_at', { ascending: false })
    .limit(20);

  // Filter: state matches agent's states OR is null (national)
  if (states.length > 0) {
    query = query.or(`state.in.(${states.join(',')}),state.is.null`);
  }

  const { data, error } = await query;
  if (error) { console.error('bvpGetKnowledgeForBook:', error); return []; }

  // Further filter by carrier relevance in JS (Supabase OR across two columns is tricky)
  return (data || []).filter(doc =>
    !doc.carrier || carriers.includes(doc.carrier)
  );
}

// ── LEADS / PROSPECTS ─────────────────────────────────────────────────
// Fully separate from `policies`/`books` — leads are agent-entered prospects
// that have not (yet) become a client. See bvp_leads_schema.sql.

const BVP_LEAD_STAGES = ['new', 'contacted', 'quoted', 'won', 'lost'];

const BVP_LEAD_STAGE_LABELS = {
  new:       'New',
  contacted: 'Contacted',
  quoted:    'Quoted',
  won:       'Won',
  lost:      'Lost',
};

const BVP_LEAD_SOURCES = [
  'Referral', 'Cold Call', 'Web Form', 'Event', 'Purchased List', 'Other',
];

// Fetches all leads for an agent, newest first.
async function bvpGetLeads(agentId) {
  const { data, error } = await bvp
    .from('leads')
    .select('*')
    .eq('agent_id', agentId)
    .order('created_at', { ascending: false });
  if (error) { console.error('bvpGetLeads:', error); return []; }
  return data || [];
}

// Fetches only open (non-terminal) leads — used by the Outreach page.
async function bvpGetOpenLeads(agentId) {
  const { data, error } = await bvp
    .from('leads')
    .select('*')
    .eq('agent_id', agentId)
    .not('stage', 'in', '(won,lost)')
    .order('next_follow_up', { ascending: true, nullsFirst: false });
  if (error) { console.error('bvpGetOpenLeads:', error); return []; }
  return data || [];
}

async function bvpGetLead(leadId) {
  const { data, error } = await bvp.from('leads').select('*').eq('id', leadId).maybeSingle();
  if (error) { console.error('bvpGetLead:', error); return null; }
  return data;
}

// Creates a new lead. `fields` may include any column from the leads table.
async function bvpCreateLead(agentId, agentEmail, fields) {
  const { data, error } = await bvp.from('leads').insert({
    agent_id:    agentId,
    agent_email: agentEmail || null,
    stage:       'new',
    ...fields,
  }).select().single();
  if (error) { console.error('bvpCreateLead:', error); return null; }
  return data;
}

// Updates arbitrary fields on a lead (e.g. contact info, notes, next_follow_up).
async function bvpUpdateLead(leadId, fields) {
  const { data, error } = await bvp.from('leads').update(fields).eq('id', leadId).select().single();
  if (error) { console.error('bvpUpdateLead:', error); return null; }
  return data;
}

async function bvpDeleteLead(leadId) {
  const { error } = await bvp.from('leads').delete().eq('id', leadId);
  if (error) { console.error('bvpDeleteLead:', error); return false; }
  return true;
}

// Moves a lead to a new pipeline stage, stamps last_contacted_at when moving
// out of "new", and logs the transition to lead_activity.
async function bvpAdvanceLeadStage(leadId, fromStage, toStage, agentEmail, note = null) {
  const updates = { stage: toStage };
  if (toStage !== 'new') updates.last_contacted_at = new Date().toISOString();
  if (toStage === 'won')  updates.converted_at = new Date().toISOString();

  const { data, error } = await bvp.from('leads').update(updates).eq('id', leadId).select().single();
  if (error) { console.error('bvpAdvanceLeadStage:', error); return null; }

  await bvpLogLeadActivity(leadId, agentEmail, 'stage_change', { fromStage, toStage, note });
  return data;
}

// Logs a touch (call/email/note) against a lead without changing its stage,
// and bumps last_contacted_at so staleness sorting on Outreach stays accurate.
async function bvpLogLeadContact(leadId, agentEmail, activityType, note = null) {
  await bvp.from('leads').update({ last_contacted_at: new Date().toISOString() }).eq('id', leadId);
  return bvpLogLeadActivity(leadId, agentEmail, activityType, { note });
}

async function bvpLogLeadActivity(leadId, agentEmail, activityType, { fromStage = null, toStage = null, note = null } = {}) {
  const { error } = await bvp.from('lead_activity').insert({
    lead_id:       leadId,
    agent_email:   agentEmail || null,
    activity_type: activityType,
    from_stage:    fromStage,
    to_stage:      toStage,
    note,
  });
  if (error) console.error('bvpLogLeadActivity:', error);
}

async function bvpGetLeadActivity(leadId) {
  const { data, error } = await bvp
    .from('lead_activity')
    .select('*')
    .eq('lead_id', leadId)
    .order('created_at', { ascending: false });
  if (error) { console.error('bvpGetLeadActivity:', error); return []; }
  return data || [];
}

// Days since the lead was last contacted (falls back to created_at for
// leads that have never been touched). Used to sort/flag stale leads.
function bvpLeadStaleDays(lead) {
  const ref = lead.last_contacted_at || lead.created_at;
  if (!ref) return null;
  return Math.floor((Date.now() - new Date(ref).getTime()) / 86400000);
}

// ── UW ASSISTANT ────────────────────────────────────────────────────
// Field-underwriting triage: agent picks a state + carrier(s), enters an
// applicant's profile/conditions/drugs, and gets a per-carrier Likely Accept /
// Needs Review / Likely Decline verdict. See claude/uw-assistant-schema.md
// for the full table design (uw_condition_list, uw_drug_list, uw_build_charts,
// uw_knockout_questions, uw_declinable_drugs — 5 tables; declinable conditions
// were merged into uw_knockout_questions, since a carrier's knockout question
// about a condition IS how that condition's decline decision is made).
// Every bvpGetUW* getter below is fail-soft (returns [] on any error, e.g.
// "relation does not exist") so the page keeps working even before the
// migration runs, or before Josh has loaded data into a given table.

// Carriers relevant to UW purposes come from the carriers table
// (include_in_uw = true, never the generic row) — see bvpUWCarriers().

// All 50 states + DC, matching the two-letter codes used in IssuedState.
const BVP_ALL_STATES = [
  'AL','AK','AZ','AR','CA','CO','CT','DE','FL','GA',
  'HI','ID','IL','IN','IA','KS','KY','LA','ME','MD',
  'MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ',
  'NM','NY','NC','ND','OH','OK','OR','PA','RI','SC',
  'SD','TN','TX','UT','VT','VA','WA','WV','WI','WY','DC',
];

// Small built-in taxonomy used only when the real uw_condition_list /
// uw_drug_list tables are empty (or don't exist yet), so the condition and
// medication typeahead pickers have something to search against from day one.
const BVP_UW_FALLBACK_CONDITIONS = [
  { name: 'Congestive Heart Failure',       aliases: ['CHF','heart failure'],                 category: 'cardiac' },
  { name: 'Coronary Artery Disease',        aliases: ['CAD'],                                  category: 'cardiac' },
  { name: 'Atrial Fibrillation',            aliases: ['afib','a-fib'],                         category: 'cardiac' },
  { name: 'Heart Attack',                   aliases: ['myocardial infarction','MI'],           category: 'cardiac' },
  { name: 'Pacemaker or Defibrillator',     aliases: ['ICD','pacemaker'],                      category: 'cardiac' },
  { name: 'Stroke or TIA',                  aliases: ['stroke','transient ischemic attack'],   category: 'neuro' },
  { name: "Parkinson's Disease",            aliases: ['parkinsons'],                           category: 'neuro' },
  { name: "Alzheimer's or Dementia",        aliases: ['alzheimers','dementia','memory loss'],  category: 'neuro' },
  { name: 'Multiple Sclerosis',             aliases: ['MS'],                                   category: 'neuro' },
  { name: 'COPD',                           aliases: ['chronic obstructive pulmonary disease'],category: 'respiratory' },
  { name: 'Emphysema',                      aliases: [],                                       category: 'respiratory' },
  { name: 'Home Oxygen Use',                aliases: ['oxygen','O2'],                          category: 'respiratory' },
  { name: 'Sleep Apnea',                    aliases: ['OSA','CPAP'],                            category: 'respiratory' },
  { name: 'Cancer — active treatment',      aliases: ['chemo','chemotherapy','radiation'],     category: 'cancer' },
  { name: 'Cancer — in remission',          aliases: ['cancer history','cancer survivor'],     category: 'cancer' },
  { name: 'Diabetes Type 1',                aliases: ['type 1 diabetes','T1D'],                category: 'metabolic' },
  { name: 'Diabetes Type 2',                aliases: ['type 2 diabetes','T2D'],                category: 'metabolic' },
  { name: 'Kidney Disease or Dialysis',     aliases: ['CKD','ESRD','renal failure','dialysis'],category: 'renal' },
  { name: 'Kidney Transplant',              aliases: ['organ transplant'],                     category: 'renal' },
  { name: 'Liver Disease or Cirrhosis',     aliases: ['cirrhosis','hepatitis'],                category: 'metabolic' },
  { name: 'Osteoporosis',                   aliases: [],                                       category: 'mobility' },
  { name: 'Rheumatoid Arthritis',           aliases: ['RA'],                                    category: 'mobility' },
  { name: 'Wheelchair or Walker Use',       aliases: ['mobility aid','wheelchair','walker'],   category: 'mobility' },
  { name: 'Depression',                     aliases: [],                                       category: 'mental_health' },
  { name: 'Anxiety',                        aliases: [],                                       category: 'mental_health' },
  { name: 'Bipolar Disorder',               aliases: ['bipolar'],                              category: 'mental_health' },
  { name: 'HIV/AIDS',                       aliases: ['HIV','AIDS'],                            category: 'metabolic' },
  { name: 'Morbid Obesity',                 aliases: ['obesity'],                              category: 'metabolic' },
];

const BVP_UW_FALLBACK_DRUGS = [
  { name: 'Eliquis',    generic_name: 'apixaban',                  aliases: [], common_conditions: ['Atrial Fibrillation'] },
  { name: 'Xarelto',    generic_name: 'rivaroxaban',               aliases: [], common_conditions: ['Atrial Fibrillation'] },
  { name: 'Warfarin',   generic_name: 'warfarin sodium',           aliases: ['coumadin'], common_conditions: ['Atrial Fibrillation'] },
  { name: 'Metformin',  generic_name: 'metformin',                 aliases: [], common_conditions: ['Diabetes Type 2'] },
  { name: 'Insulin',    generic_name: 'insulin',                   aliases: ['lantus','humalog','novolog'], common_conditions: ['Diabetes Type 1','Diabetes Type 2'] },
  { name: 'Lipitor',    generic_name: 'atorvastatin',              aliases: [], common_conditions: [] },
  { name: 'Lasix',      generic_name: 'furosemide',                aliases: [], common_conditions: ['Congestive Heart Failure'] },
  { name: 'Entresto',   generic_name: 'sacubitril-valsartan',      aliases: [], common_conditions: ['Congestive Heart Failure'] },
  { name: 'Spiriva',    generic_name: 'tiotropium',                aliases: [], common_conditions: ['COPD'] },
  { name: 'Symbicort',  generic_name: 'budesonide-formoterol',     aliases: [], common_conditions: ['COPD'] },
  { name: 'Humira',     generic_name: 'adalimumab',                aliases: [], common_conditions: ['Rheumatoid Arthritis'] },
  { name: 'Xtandi',     generic_name: 'enzalutamide',              aliases: [], common_conditions: ['Cancer — active treatment'] },
  { name: 'Prednisone', generic_name: 'prednisone',                aliases: [], common_conditions: [] },
  { name: 'Zoloft',     generic_name: 'sertraline',                aliases: [], common_conditions: ['Depression'] },
  { name: 'Aricept',    generic_name: 'donepezil',                 aliases: [], common_conditions: ["Alzheimer's or Dementia"] },
];

// Each getter below returns [] (never throws) so a missing table never
// breaks the page — bvpLoadUWData falls back to the built-in taxonomy above
// for the two master lists, and simply omits carrier-specific data until
// Josh populates it.
//
// Supabase/PostgREST caps any single request at the project's "Max Rows"
// setting (1000 by default), silently truncating anything past that — no
// error, just a short result. uw_drug_list alone has 5,600+ rows, so a
// plain .select('*') only ever returns the first ~1000 in sort order and
// quietly drops the rest (this is exactly why "Humalog" — and everything
// alphabetically after roughly the first 1000 rows — was missing from the
// medications picker). _bvpFetchAllRows pages through with .range() so
// every getter below returns the FULL table regardless of that limit.
const BVP_UW_PAGE_SIZE = 1000;

// Every page is also sorted by the row id after the table's own sort, so
// rows that tie on the sort column (thousands of knockout rows share the
// same question_order) come back in the same order on every page. Without
// that tie-breaker the database may order ties differently per request,
// and paging can silently skip some rows and repeat others.
// Pages are fetched in parallel (a few at a time) after the first page
// reports the total row count, and a failed page is retried once.
const BVP_UW_PAGE_CONCURRENCY = 6;

async function _bvpFetchPage(buildQuery, tie, from, withCount) {
  const opts = withCount ? { count: 'exact' } : undefined;
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    let q = buildQuery(opts);
    if (tie) q = q.order(tie, { ascending: true });
    const res = await q.range(from, from + BVP_UW_PAGE_SIZE - 1);
    if (!res.error) return res;
    lastErr = res.error;
    // Table has no such column: tell the caller to drop the tie-breaker.
    if (tie && /column|42703|does not exist/i.test((lastErr.message || '') + ' ' + (lastErr.code || ''))) {
      lastErr._noTie = true; break;
    }
  }
  throw lastErr;
}

async function _bvpFetchAllRows(buildQuery, tie = 'id') {
  let first;
  try {
    first = await _bvpFetchPage(buildQuery, tie, 0, true);
  } catch (e) {
    if (e && e._noTie) { tie = null; first = await _bvpFetchPage(buildQuery, null, 0, true); }
    else throw e;
  }
  let rows = first.data || [];
  if (rows.length < BVP_UW_PAGE_SIZE) return rows;
  const total = typeof first.count === 'number' ? first.count : null;
  if (total === null) {
    // No count returned: fall back to fetching one page after another.
    let from = BVP_UW_PAGE_SIZE;
    while (true) {
      const { data } = await _bvpFetchPage(buildQuery, tie, from, false);
      if (!data || !data.length) break;
      rows = rows.concat(data);
      if (data.length < BVP_UW_PAGE_SIZE) break;
      from += BVP_UW_PAGE_SIZE;
    }
    return rows;
  }
  const starts = [];
  for (let f = BVP_UW_PAGE_SIZE; f < total; f += BVP_UW_PAGE_SIZE) starts.push(f);
  const pages = new Array(starts.length);
  let next = 0;
  const worker = async () => {
    while (next < starts.length) {
      const i = next++;
      const { data } = await _bvpFetchPage(buildQuery, tie, starts[i], false);
      pages[i] = data || [];
    }
  };
  await Promise.all(Array.from({ length: Math.min(BVP_UW_PAGE_CONCURRENCY, starts.length) }, worker));
  pages.forEach(p => { rows = rows.concat(p); });
  return rows;
}

async function bvpGetUWConditionList() {
  try {
    return await _bvpFetchAllRows(opts => bvp.from('uw_condition_list').select('*', opts).order('name'));
  } catch (e) { console.warn('bvpGetUWConditionList:', e.message || e); return []; }
}

async function bvpGetUWDrugList() {
  try {
    return await _bvpFetchAllRows(opts => bvp.from('uw_drug_list').select('*', opts).order('name'));
  } catch (e) { console.warn('bvpGetUWDrugList:', e.message || e); return []; }
}

async function bvpGetUWBuildCharts(carriers = null) {
  try {
    return await _bvpFetchAllRows(opts => {
      let q = bvp.from('uw_build_charts').select('*', opts).order('id');
      if (carriers && carriers.length) q = q.in('carrier', carriers);
      return q;
    });
  } catch (e) { console.warn('bvpGetUWBuildCharts:', e.message || e); return []; }
}

// uw_knockout_questions holds BOTH carrier application knockout questions
// AND the per-condition decline decision (declinable conditions merged in
// here — per Josh, these were never really two separate things: a carrier's
// knockout question about a condition typically *is* the source of that
// condition's decline/case-by-case decision, often with a lookback period
// attached, e.g. "diagnosed or treated for CHF in the last 2 years?").
async function bvpGetUWKnockoutQuestions(carriers = null) {
  try {
    return await _bvpFetchAllRows(opts => {
      let q = bvp.from('uw_knockout_questions').select('*', opts).order('question_order');
      if (carriers && carriers.length) q = q.in('carrier', carriers);
      return q;
    });
  } catch (e) { console.warn('bvpGetUWKnockoutQuestions:', e.message || e); return []; }
}

async function bvpGetUWDeclinableDrugs(carriers = null) {
  try {
    return await _bvpFetchAllRows(opts => {
      let q = bvp.from('uw_declinable_drugs').select('*', opts).order('id');
      if (carriers && carriers.length) q = q.in('carrier', carriers);
      return q;
    });
  } catch (e) { console.warn('bvpGetUWDeclinableDrugs:', e.message || e); return []; }
}

// Loads everything the UW Assistant page needs in one call. `carriers`
// scopes the carrier-specific tables (build charts, knockouts, declinable
// drugs) to just the carriers the agent might check — omit it (or pass
// null) for every UW carrier in the carriers table. The condition master list falls back to the small
// built-in taxonomy above until real data exists; the drug master list
// does the same until Josh's own list is loaded.
// Logs a free-typed term the picker didn't recognize (uw_unrecognized_terms),
// so the condition list and aliases can be extended. Fire-and-forget.
async function bvpLogUnrecognizedTerm(term, kind = 'condition') {
  try {
    const { error } = await bvp.from('uw_unrecognized_terms').insert({ term: (term || '').trim().slice(0, 200), kind });
    if (error) console.warn('bvpLogUnrecognizedTerm:', error.message || error);
  } catch (e) { console.warn('bvpLogUnrecognizedTerm:', e.message || e); }
}

// "Counts as" links between conditions (uw_condition_links): a specific
// condition (e.g. SVT) that falls under a broader one a carrier asks about
// (e.g. Irregular Heartbeat). Fail-soft like the other getters.
async function bvpGetUWConditionLinks() {
  try {
    return await _bvpFetchAllRows(opts => bvp.from('uw_condition_links').select('*', opts).order('condition_name'));
  } catch (e) { console.warn('bvpGetUWConditionLinks:', e.message || e); return []; }
}

// What common medications are taken for (uw_drug_conditions): shared by all
// carriers. Lets a drug that isn't on a carrier's drug list still trigger the
// carrier's rule for the condition it treats. Fail-soft like the others.
async function bvpGetUWDrugConditions() {
  try {
    return await _bvpFetchAllRows(opts => bvp.from('uw_drug_conditions').select('*', opts).order('drug_name'));
  } catch (e) { console.warn('bvpGetUWDrugConditions:', e.message || e); return []; }
}

// One shared load per page: the UW page, its Check button and the chat
// all reuse the same in-flight request instead of starting their own.
// onLists(conditionList, drugList) fires as soon as the two small pick
// lists arrive, so the type-ahead boxes work before the large rule tables
// (40,000+ knockout rows) finish downloading.
let _bvpUWLoadJob = null;

function _bvpStartUWLoad(carriers) {
  const lists = Promise.all([bvpGetUWConditionList(), bvpGetUWDrugList()]).then(([c, d]) => ({
    conditionList: c.length ? c : BVP_UW_FALLBACK_CONDITIONS,
    drugList:      d.length ? d : BVP_UW_FALLBACK_DRUGS,
  }));
  const all = (async () => {
    if (!carriers) {
      await bvpLoadCarriers();
      carriers = bvpUWCarriers();
    }
    const [l, buildCharts, knockouts, declinableDrugs, conditionLinks, drugConditions] = await Promise.all([
      lists,
      bvpGetUWBuildCharts(carriers),
      bvpGetUWKnockoutQuestions(carriers),
      bvpGetUWDeclinableDrugs(carriers),
      bvpGetUWConditionLinks(),
      bvpGetUWDrugConditions(),
    ]);
    return {
      conditionList:   l.conditionList,
      drugList:        l.drugList,
      buildCharts:     buildCharts,
      knockouts:       knockouts,       // per-condition decline/case-by-case decisions + lookback live here now
      declinableDrugs: declinableDrugs,
      conditionLinks:  conditionLinks,
      drugConditions:  drugConditions,
    };
  })();
  return { lists, all };
}

function bvpLoadUWData(carriers = null, onLists = null) {
  let job;
  if (!carriers) {
    if (!_bvpUWLoadJob) {
      _bvpUWLoadJob = _bvpStartUWLoad(null);
      _bvpUWLoadJob.all.catch(() => { _bvpUWLoadJob = null; });
    }
    job = _bvpUWLoadJob;
  } else {
    job = _bvpStartUWLoad(carriers);
  }
  if (onLists) job.lists.then(l => onLists(l.conditionList, l.drugList));
  return job.all;
}

// Where a rule comes from, for the small print under a result. Rows taken
// from an underwriting guide (question_text mentions "guide" or "appendix"
// and isn't a question) read "Source: ..."; application questions read
// 'Application asks: "..."'.
function _bvpUwSourceText(qt) {
  const t = (qt || '').trim();
  if (!t) return '';
  if (/\b(guide|appendix)\b/i.test(t) && !t.endsWith('?')) {
    return ` Source: ${t.replace(/[.\s]+$/, '')}.`;
  }
  return ` Application asks: "${t}"`;
}

// Condition names that mean the same thing (uw_condition_links rows with
// link_type = 'same', e.g. "HIV/AIDS" = Humana's "Human Immunodeficiency
// Virus (HIV) infection") are treated as one name everywhere, in both
// directions. Built from the links at the start of each evaluation.
let _bvpUwCanon = new Map();
function _bvpUwSetSameNames(links) {
  const parent = new Map();
  const key = n => (n || '').trim().toLowerCase();
  const find = k => { while (parent.has(k) && parent.get(k) !== k) k = parent.get(k); return k; };
  (links || []).filter(l => l.link_type === 'same').forEach(l => {
    const a = key(l.condition_name), b = key(l.counts_as);
    if (!parent.has(a)) parent.set(a, a);
    if (!parent.has(b)) parent.set(b, b);
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  });
  _bvpUwCanon = new Map([...parent.keys()].map(k => [k, find(k)]));
}

function _bvpUwNamesMatch(a, b) {
  if (!a || !b) return false;
  const ka = a.trim().toLowerCase(), kb = b.trim().toLowerCase();
  if (ka === kb) return true;
  return (_bvpUwCanon.get(ka) || ka) === (_bvpUwCanon.get(kb) || kb);
}

// Normalizes a drug name for comparison: lowercase, punctuation/"&"/"and"
// treated as spaces ("Carbidopa & Levodopa" == "carbidopa-levodopa").
function _bvpUwNormDrug(s) {
  return (s || '').toLowerCase().replace(/&|\band\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
}

// Every name a drug goes by: itself, plus the generic name and aliases of any
// entry in the medications list with that name (cached per drug list).
let _bvpUwDrugIndex = null, _bvpUwDrugIndexSrc = null;
function _bvpUwDrugKeys(name, drugList) {
  if (_bvpUwDrugIndexSrc !== drugList) {
    _bvpUwDrugIndex = new Map();
    (drugList || []).forEach(d => {
      const keys = [d.name, d.generic_name, ...(d.aliases || [])].map(_bvpUwNormDrug).filter(Boolean);
      keys.forEach(k => {
        if (!_bvpUwDrugIndex.has(k)) _bvpUwDrugIndex.set(k, new Set());
        // a brand's own name and aliases point to its generic, not to sibling brands
      });
      const own = _bvpUwNormDrug(d.name);
      const set = _bvpUwDrugIndex.get(own) || new Set();
      keys.forEach(k => set.add(k));
      _bvpUwDrugIndex.set(own, set);
      (d.aliases || []).map(_bvpUwNormDrug).filter(Boolean).forEach(a => {
        const s = _bvpUwDrugIndex.get(a); keys.forEach(k => s.add(k));
      });
    });
    _bvpUwDrugIndexSrc = drugList;
  }
  const n = _bvpUwNormDrug(name);
  const keys = new Set([n]);
  (_bvpUwDrugIndex.get(n) || []).forEach(k => keys.add(k));
  return keys;
}

// True when a drug the agent picked is the same drug as one a carrier lists.
// Besides an exact name, brand or generic match, a carrier's listing covers
// the versions of that drug that start with its name: a carrier that lists
// "Spiriva" also catches "Spiriva HandiHaler" and "Spiriva Respimat", and
// "Tiotropium" catches "Tiotropium Bromide". Only whole words count, and
// only listings of 4+ letters, so "Spiriva" doesn't catch "Spirivax".
function _bvpUwDrugKeysMatch(pickedKeys, listedKeys) {
  for (const l of listedKeys) {
    if (pickedKeys.has(l)) return true;
    if (l.length < 4) continue;
    for (const p of pickedKeys) if (p.startsWith(l + ' ')) return true;
  }
  return false;
}

// Formats a lookback period onto a result message, e.g. " (within the last 2 years)".
function _bvpUwLookbackSuffix(lookbackYears) {
  if (lookbackYears === null || lookbackYears === undefined) return '';
  return ` (within the last ${lookbackYears} year${lookbackYears === 1 ? '' : 's'})`;
}

// Pure evaluation logic — no network calls, safe to run synchronously once
// `data` (from bvpLoadUWData) is in hand. Returns one result object per
// carrier: { carrier, status: 'accept'|'review'|'decline', reasons, flags, infos }.
// `reasons` are hard-decline drivers; `flags` are case-by-case / informational.
// Algorithm — see claude/uw-assistant-schema.md "Evaluation logic":
//   1. Build chart check (gender + height + weight)
//   2. Knockout-question / condition check — uw_knockout_questions now holds
//      BOTH the carrier's application question text AND the decline decision
//      + lookback period for each condition (these aren't separate concerns —
//      the knockout question IS how a carrier decides the condition).
//   3. Declinable drug check
// "Counts as" links followed in a chain: certain 'implies' links are followed
// step after step (Other Hepatitis -> Chronic Hepatitis -> Liver Disease), and a
// judgment 'may_count' link may end the chain. Returns link-like objects
// { counts_as, link_type, note } with link_type 'implies' only when every step
// was certain. 'same' links are handled by name matching, not here.
function _bvpUwLinkChain(cond, links) {
  const key = n => (n || '').trim().toLowerCase();
  const usable = (links || []).filter(l => l.link_type !== 'same');
  const out = [];
  const seen = new Set([key(cond)]);
  let frontier = [cond];
  while (frontier.length) {
    const next = [];
    frontier.forEach(c => usable.filter(l => _bvpUwNamesMatch(l.condition_name, c)).forEach(l => {
      if (l.link_type === 'implies') {
        if (seen.has(key(l.counts_as))) return;
        seen.add(key(l.counts_as));
        out.push({ counts_as: l.counts_as, link_type: 'implies', note: l.note });
        next.push(l.counts_as);
      } else {
        out.push({ counts_as: l.counts_as, link_type: 'may_count', note: l.note });
      }
    }));
    frontier = next;
  }
  // A target reached for certain doesn't also need a judgment entry
  const sure = new Set(out.filter(o => o.link_type === 'implies').map(o => key(o.counts_as)));
  const done = new Set();
  return out.filter(o => {
    if (o.link_type !== 'implies' && sure.has(key(o.counts_as))) return false;
    const k = o.link_type + '|' + key(o.counts_as);
    if (done.has(k)) return false;
    done.add(k); return true;
  });
}

// A carrier's strongest rule for one condition, the way the condition check
// finds it: the exact condition first (info rows don't count), then certain
// "implies" links, then judgment "may_count" links. Returns
// { r: knockout row, via: linked condition name or null, certain: bool } or null.
// certain = false for judgment links and for age-limited rules with no age.
function _bvpUwCondOutcome(carrier, cond, data, age) {
  const rank = { decline: 4, case_by_case: 3, flag: 2, accept_with_rating: 1 };
  const ko = data.knockouts || [];
  const usable = r => r.carrier === carrier && rank[r.decision] &&
    !(r.min_age != null && age != null && age < r.min_age);
  const sure = r => !(r.min_age != null && age == null);
  let hits = ko.filter(r => usable(r) && _bvpUwNamesMatch(r.condition_name, cond))
    .map(r => ({ r, via: null, certain: sure(r) }));
  if (!hits.length) {
    const links = _bvpUwLinkChain(cond, data.conditionLinks);
    links.filter(l => l.link_type === 'implies').forEach(l =>
      ko.filter(r => usable(r) && _bvpUwNamesMatch(r.condition_name, l.counts_as))
        .forEach(r => hits.push({ r, via: l.counts_as, certain: sure(r) })));
    if (!hits.length) {
      links.filter(l => l.link_type !== 'implies' && l.link_type !== 'same').forEach(l =>
        ko.filter(r => usable(r) && _bvpUwNamesMatch(r.condition_name, l.counts_as))
          .forEach(r => hits.push({ r, via: l.counts_as, certain: false })));
    }
  }
  if (!hits.length) return null;
  return hits.reduce((a, c) => {
    const d = rank[c.r.decision] - rank[a.r.decision];
    if (d) return d > 0 ? c : a;
    return (!a.certain && c.certain) ? c : a;
  });
}

// ── STATE-SPECIFIC UW RULES ────────────────────────────────────────
// uw_knockout_questions, uw_declinable_drugs and uw_build_charts each have an
// optional `state` column (two-letter code). A row with no state is a
// national rule. For each carrier and each table, separately:
//   - a state is selected AND the carrier has rows for that state
//       -> use only that state's rows (the state's application replaces the
//          national one; national rows for that carrier are ignored)
//   - otherwise -> use the carrier's national rows (state is empty)
// Carriers without state data loaded keep working on national rules, and the
// page keeps working before the `state` column exists (r.state is undefined).
function _bvpUwRowState(r) {
  const s = (r && r.state != null) ? String(r.state).trim().toUpperCase() : '';
  return s || null;
}

function _bvpUwScopeRowsToState(rows, state) {
  const st = state ? String(state).trim().toUpperCase() : null;
  const hasState = new Set(); // carriers with at least one row for the chosen state
  if (st) (rows || []).forEach(r => { if (_bvpUwRowState(r) === st) hasState.add(r.carrier); });
  return (rows || []).filter(r => {
    const rs = _bvpUwRowState(r);
    return hasState.has(r.carrier) ? rs === st : rs === null;
  });
}

// Returns a copy of `data` with the carrier-specific tables scoped to `state`,
// plus `stateRulesFor`: carrier -> list of tables using state-specific rows.
function bvpScopeUWDataToState(data, state) {
  const st = state ? String(state).trim().toUpperCase() : null;
  const tables = { knockouts: 'knockout questions', declinableDrugs: 'medication rules', buildCharts: 'build chart' };
  const stateRulesFor = {};
  const scoped = Object.assign({}, data);
  Object.keys(tables).forEach(key => {
    const rows = (data && data[key]) || [];
    scoped[key] = _bvpUwScopeRowsToState(rows, st);
    if (st) rows.forEach(r => {
      if (_bvpUwRowState(r) !== st) return;
      stateRulesFor[r.carrier] = stateRulesFor[r.carrier] || [];
      if (!stateRulesFor[r.carrier].includes(tables[key])) stateRulesFor[r.carrier].push(tables[key]);
    });
  });
  scoped.stateRulesFor = stateRulesFor;
  // Underwriting company named on the state's application (optional
  // `underwriter` column on uw_knockout_questions), per carrier.
  const stateUnderwriter = {};
  if (st) (scoped.knockouts || []).forEach(r => {
    if (_bvpUwRowState(r) === st && r.underwriter && !stateUnderwriter[r.carrier]) {
      stateUnderwriter[r.carrier] = String(r.underwriter).trim();
    }
  });
  scoped.stateUnderwriter = stateUnderwriter;
  // Application form number printed bottom-left on the state's PDF
  // (optional `form_number` column on uw_knockout_questions), per carrier.
  const stateFormNumber = {};
  if (st) (scoped.knockouts || []).forEach(r => {
    if (_bvpUwRowState(r) === st && r.form_number && !stateFormNumber[r.carrier]) {
      stateFormNumber[r.carrier] = String(r.form_number).trim();
    }
  });
  scoped.stateFormNumber = stateFormNumber;
  scoped.scopedState = st;
  return scoped;
}

// ── PRODUCT LINES (e.g. Humana Traditional / Achieve) ──────────────
// uw_knockout_questions has an optional `product` column. When a carrier has
// state rows for MORE THAN ONE product in the chosen state, each product is
// checked on its own (that product's state rows + nothing from the other
// product) and the carrier's result carries `products: [result per product]`.
// The carrier-level fields (status, reasons, ...) are the most favorable
// product's, so sorting and "best" badges still work. One product (or none)
// -> the normal single result, with `product` set to that product's name.
function bvpUWStateProducts(data, carrier, state) {
  const st = state ? String(state).trim().toUpperCase() : null;
  if (!st) return [];
  return [...new Set((data && data.knockouts || [])
    .filter(r => r.carrier === carrier && _bvpUwRowState(r) === st && r.product)
    .map(r => String(r.product).trim()))].sort();
}

function bvpEvaluateUWByProduct(profile, conditions, drugs, carriers, data) {
  const st = profile && profile.state ? String(profile.state).trim().toUpperCase() : null;
  const rank = { accept: 0, review: 1, decline: 2 };
  return (carriers || []).map(carrier => {
    const prods = bvpUWStateProducts(data, carrier, st);
    if (prods.length < 2) {
      const r = bvpEvaluateUW(profile, conditions, drugs, [carrier], data)[0];
      r.product = prods[0] || null;
      return r;
    }
    const parts = prods.map(p => {
      const d = Object.assign({}, data, {
        knockouts: (data.knockouts || []).filter(r => !(r.carrier === carrier && _bvpUwRowState(r) === st
          && r.product && String(r.product).trim() !== p)),
      });
      const r = bvpEvaluateUW(profile, conditions, drugs, [carrier], d)[0];
      r.product = p;
      return r;
    });
    const best = parts.reduce((a, c) => (rank[c.status] ?? 9) < (rank[a.status] ?? 9) ? c : a);
    return Object.assign({}, best, { product: null, products: parts });
  });
}

function bvpEvaluateUW(profile, conditions, drugs, carriers, data) {
  // Scope carrier rules to the applicant's state (national rules when none).
  data = bvpScopeUWDataToState(data, profile && profile.state);
  const { gender, heightIn, weightLb } = profile || {};
  const age = (profile && profile.age) ? +profile.age : null;
  conditions = conditions || [];
  _bvpUwSetSameNames(data && data.conditionLinks);
  drugs      = drugs || [];

  return (carriers || []).map(carrier => {
    const carrierLabel = bvpCarrierDisplay(carrier);
    const reasons = [];
    const flags   = [];
    const infos   = [];   // informational lines (e.g. rate class); don't change the status
    // Which sources produced findings, for the "Based on ..." line:
    //   app   — the carrier's application knockout questions (conditions)
    //   drug  — the carrier's declinable medication list (underwriting guide)
    //   build — the carrier's build chart (underwriting guide)
    const _cnt = () => reasons.length + flags.length + infos.length;
    //   guide — condition rows sourced from the carrier's underwriting guide
    //           (question_text names a guide, e.g. Humana's ineligible-conditions appendix)
    const basis = { app: false, drug: false, build: false, guide: false };
    const _isGuideRow = r => { const t = (r && r.question_text || '').trim();
      return /\b(guide|appendix)\b/i.test(t) && !t.endsWith('?'); };
    let _condApp = false, _condGuide = false;
    let _n0 = _cnt();

    // 1. Build check — only evaluated when we have a matching height/gender row.
    // Optional columns (default to the original behavior when absent):
    //   outside_decision    — 'decline' (default) or 'review' when the weight is
    //                         outside min/max (e.g. carrier has a Standard II/III class)
    //   max_weight_selected — lower max for applicants with tobacco use, diabetes,
    //                         or heart/vascular maintenance meds
    // The height-only part (below the chart's minimum height) runs even when
    // no weight is entered; the weight range check needs both.
    if (heightIn) {
      const carrierRows = (data.buildCharts || []).filter(r => r.carrier === carrier);
      const rows = carrierRows.filter(r => r.gender === gender && r.height_in === heightIn);
      if (rows.length > 0 && !weightLb) {
        // Height is on the chart but no weight entered: nothing to check yet.
      } else if (rows.length > 0) {
        const inRange = rows.filter(r => weightLb >= r.min_weight && weightLb <= r.max_weight);
        if (!inRange.length) {
          const reviewOnly = rows.every(r => r.outside_decision === 'review');
          if (reviewOnly) {
            flags.push({
              text: `Weight (${weightLb} lbs) is outside ${carrierLabel}'s Preferred/Standard build range for this height — may still qualify for a higher-rated class where available`,
              notes: `Acceptable range: ${rows[0].min_weight}–${rows[0].max_weight} lbs. Check the state's Outline of Coverage for Standard II/III availability.`,
            });
          } else {
            reasons.push({
              text: `Weight (${weightLb} lbs) falls outside ${carrierLabel}'s acceptable build range for this height`,
              notes: null,
            });
          }
        } else {
          // Rate class by weight (max_weight_preferred, e.g. Nassau's Preferred
          // vs Standard columns). Shown as info; doesn't change the status.
          // Multi-tier charts (rate_bands, e.g. Mutual of Omaha's Class I /
          // Standard / Class I / Class II columns) take priority.
          const banded = inRange.find(r => Array.isArray(r.rate_bands) && r.rate_bands.length);
          const band = banded && banded.rate_bands.find(b => weightLb >= b.min && weightLb <= b.max);
          const pr = banded ? null : inRange.find(r => r.max_weight_preferred != null);
          if (band) {
            const isStd = /standard|preferred/i.test(band.label);
            infos.push({
              text: `${band.label} Rate — weight (${weightLb} lbs) is in ${carrierLabel}'s ${band.label} range for this height${isStd ? '' : ' (rate adjustment)'}`,
              notes: (band.note ? band.note + ' ' : '') + banded.rate_bands.map(b => `${b.label} ${b.min}–${b.max}`).join(' · ') + ' lbs.',
            });
          }
          if (pr) {
            infos.push(weightLb <= pr.max_weight_preferred
              ? { text: `Preferred Rate — weight (${weightLb} lbs) is within ${carrierLabel}'s Preferred range for this height`,
                  notes: `Preferred up to ${pr.max_weight_preferred} lbs; Standard up to ${pr.max_weight} lbs.` }
              : { text: `Standard Rate — weight (${weightLb} lbs) is above ${carrierLabel}'s Preferred maximum for this height`,
                  notes: `Preferred up to ${pr.max_weight_preferred} lbs; Standard up to ${pr.max_weight} lbs.` });
          }
          const sel = inRange.find(r => r.max_weight_selected != null && weightLb > r.max_weight_selected);
          if (sel) {
            flags.push({
              text: `Weight (${weightLb} lbs) is above ${carrierLabel}'s ${sel.max_weight_selected}-lb limit for applicants with tobacco use, diabetes, or heart/vascular maintenance medications`,
              notes: 'If none of those apply, the build is within the Preferred/Standard range. If any apply, the applicant may only qualify for a higher-rated class where available.',
            });
          }
        }
      } else if (carrierRows.some(r => r.gender === gender)) {
        // Height is off the chart. Shorter than the shortest height listed is
        // treated as outside the build range (a decline for carriers whose
        // chart declines outside the range, e.g. Physicians Mutual's 4'10"
        // minimum). Taller than the chart, or a gap in it, still needs a call.
        const genderRows = carrierRows.filter(r => r.gender === gender);
        const shortest = Math.min(...genderRows.map(r => r.height_in));
        const fmt = h => `${Math.floor(h / 12)}'${h % 12}"`;
        if (heightIn < shortest) {
          const reviewOnly = genderRows.every(r => r.outside_decision === 'review');
          const item = {
            text: `Height (${fmt(heightIn)}) is below ${carrierLabel}'s minimum height of ${fmt(shortest)}`,
            notes: reviewOnly ? 'May still qualify for a higher-rated class where available.' : null,
          };
          (reviewOnly ? flags : reasons).push(item);
        } else {
          flags.push({
            text: `Height is not on ${carrierLabel}'s build chart — call ${carrierLabel} underwriting to confirm`,
            notes: null,
          });
        }
      }
    }

    if (_cnt() > _n0) basis.build = true;
    _n0 = _cnt();

    // 2. Knockout question / condition check — matched by condition_name.
    // A given condition can match multiple rows for the same carrier (e.g.
    // one row per distinct application question), so every match is surfaced.
    const linkTargets = c => _bvpUwLinkChain(c, data.conditionLinks);

    // Unrecognized conditions (free text not in the condition list) can never
    // pass silently: each one adds a Needs Review line for every carrier.
    const knownConds = new Set((data.conditionList || []).map(c => (c.name || '').trim().toLowerCase()));
    conditions.forEach(cond => {
      if (knownConds.size && !knownConds.has(cond.trim().toLowerCase())) {
        flags.push({
          text: `"${cond}" isn't a recognized condition — this result doesn't account for it`,
          notes: `Check ${carrierLabel}'s application or underwriting guide for this condition, or pick the closest condition from the list.`,
        });
      }
    });
    conditions.forEach(cond => {
      let matches = (data.knockouts || []).filter(r =>
        r.carrier === carrier && _bvpUwNamesMatch(r.condition_name, cond));
      // A carrier rule written for this exact condition wins over rules that match only
      // through a "same" name link (e.g. Iowa's "HIV infection" row = Needs Review must not
      // be overridden by its "HIV/AIDS" row for the AIDS question = Decline).
      const _exact = matches.filter(r => (r.condition_name || '').trim().toLowerCase() === cond.trim().toLowerCase());
      if (_exact.length) matches = _exact;

      // Informational rows (decision 'info'): "not a knockout by itself" notes, with
      // the row's notes explaining why. Shown as a green info line; they don't change
      // the status and don't count as a rule (links are still followed).
      matches.filter(m => m.decision === 'info').forEach(m => infos.push({
        text: `${cond} isn't a knockout by itself with ${carrierLabel}`,
        notes: m.notes || null,
      }));
      matches = matches.filter(m => m.decision !== 'info');

      // No rule for this exact condition: follow "counts as" links to the
      // broader conditions this carrier does ask about. A linked match is
      // always shown as Needs Review (agent confirms with the carrier).
      // "Implies" links (link_type = 'implies', e.g. 4+ BP meds -> 3+ BP meds)
      // are certain: the carrier's own rule applies with its real result.
      if (!matches.length) {
        const implied = [];
        linkTargets(cond).filter(l => l.link_type === 'implies').forEach(l => {
          (data.knockouts || []).forEach(r => {
            if (r.carrier === carrier && r.decision !== 'info' && _bvpUwNamesMatch(r.condition_name, l.counts_as)) {
              implied.push(Object.assign({}, r, { _via: l.counts_as }));
            }
          });
        });
        matches = implied;
      }

      if (!matches.length) {
        const rankL = { decline: 3, case_by_case: 2, accept_with_rating: 1 };
        const linked = [];
        linkTargets(cond).filter(l => l.link_type !== 'implies' && l.link_type !== 'same').forEach(l => {
          (data.knockouts || []).forEach(r => {
            if (r.carrier !== carrier || !_bvpUwNamesMatch(r.condition_name, l.counts_as) || !rankL[r.decision]) return;
            if (r.min_age != null && age != null && age < r.min_age) return;
            linked.push({ r, l });
          });
        });
        if (linked.length) {
          const best = linked.reduce((a, b) => (rankL[b.r.decision] > rankL[a.r.decision] ? b : a));
          const verb = { decline: 'declines', case_by_case: 'reviews', accept_with_rating: 'rates up' }[best.r.decision];
          const ageNote = best.r.min_age != null ? ` (applies at age ${best.r.min_age}+)` : '';
          const quoted = _bvpUwSourceText(best.r.question_text);
          flags.push({
            text: `${cond} may count as ${best.l.counts_as} with ${carrierLabel} — confirm with the carrier`,
            notes: `${carrierLabel} ${verb} ${best.l.counts_as}${_bvpUwLookbackSuffix(best.r.lookback_years)}${ageNote}. ${best.l.note ? best.l.note + ' ' : ''}${best.r.notes ? best.r.notes : ''}${quoted}`.trim(),
          });
        }
        return;
      }

      // Age-gated rules (min_age, e.g. Physicians Mutual asks some questions
      // only of applicants 69+ on the effective date). Skip them for younger
      // applicants; with no age entered, show them as review instead.
      const ageUnknown = [];
      matches = matches.filter(m => {
        if (m.min_age == null) return true;
        if (age == null) { ageUnknown.push(m); return false; }
        return age >= m.min_age;
      });

      // If any applicable rule declines, show only the decline(s) for this condition.
      if (matches.some(m => m.decision === 'decline')) {
        matches = matches.filter(m => m.decision === 'decline');
      } else if (ageUnknown.length) {
        const m = ageUnknown[0];
        const quoted = _bvpUwSourceText(m.question_text);
        flags.push({
          text: `${cond} declines with ${carrierLabel} if the applicant is ${m.min_age} or older on the effective date — enter the applicant's age to check`,
          notes: (m.notes || '') + quoted || null,
        });
      }

      // One line per rule: when the same condition matches several of the
      // carrier's rows with the same decision (e.g. Mutual of Omaha's "AIDS
      // Related Complex (ARC)" and "HIV/AIDS", linked as the same condition),
      // keep the row named exactly as entered and drop the others, and drop
      // rows that repeat the same application question.
      {
        const exact = m => m.condition_name.trim().toLowerCase() === cond.trim().toLowerCase();
        const kept = [];
        matches
          .slice()
          .sort((a, b) => (exact(b) ? 1 : 0) - (exact(a) ? 1 : 0))
          .forEach(m => {
            const dup = kept.some(k => k.decision === m.decision &&
              ((exact(k) && !exact(m)) || (k.question_text || '') === (m.question_text || '')));
            if (!dup) kept.push(m);
          });
        matches = kept;
      }

      matches.forEach(m => {
        if (_isGuideRow(m)) _condGuide = true; else _condApp = true;
        const lookback = _bvpUwLookbackSuffix(m.lookback_years);
        const quoted = _bvpUwSourceText(m.question_text);
        const via = m._via ? ` (meets its rule for ${m._via})`
          : (m.condition_name.trim().toLowerCase() !== cond.trim().toLowerCase() ? ` (listed as ${m.condition_name.trim()})` : '');
        if (m.decision === 'decline') {
          reasons.push({ text: `${cond} is a declinable condition for ${carrierLabel}${via}${lookback}`, notes: (m.notes || '') + quoted || null });
        } else if (m.decision === 'accept_with_rating') {
          flags.push({ text: `${cond} is accepted at a higher rate class with ${carrierLabel}${via}${lookback}, not declined`, notes: (m.notes || '') + quoted || null });
        } else if (m.decision === 'case_by_case') {
          flags.push({ text: `${cond} may require case-by-case review or a rating with ${carrierLabel}${via}${lookback}`, notes: (m.notes || '') + quoted || null });
        } else {
          // 'flag' — carrier has this on file as a knockout question but no fixed decision is known
          flags.push({ text: `${cond} appears on ${carrierLabel}'s application knockout questions${lookback}`, notes: (m.notes || '') + quoted || null });
        }
      });
    });

    if (_cnt() > _n0) {
      if (_condGuide) basis.guide = true;
      if (_condApp || !_condGuide) basis.app = true;
    }

    // Drug -> condition it's taken for -> this carrier's rule for that
    // condition. Pushes one line and returns true, or returns false.
    //   certain : the drug is taken for this condition -> carrier's real result
    //   one_of  : taken for one of the drug's one_of conditions (complete list)
    //             -> decline only if the carrier declines every one of them
    //   possible: may be taken for it (other uses exist) -> Needs Review
    // Skipped when an entered condition already hits the same rule.
    const enteredRows = new Set();
    conditions.forEach(c => {
      const o = _bvpUwCondOutcome(carrier, c, data, age);
      if (o) enteredRows.add(o.r);
    });
    const verbOf = { decline: 'declines', case_by_case: 'reviews case by case', flag: 'asks about', accept_with_rating: 'rates up' };
    const _bvpUwDrugByCondition = (drug, drugKeys) => {
      const maps = (data.drugConditions || []).filter(m =>
        _bvpUwDrugKeysMatch(drugKeys, _bvpUwDrugKeys(m.drug_name, data.drugList)));
      if (!maps.length) return false;
      const seen = new Set();
      const items = [];
      maps.forEach(m => {
        const key = (m.condition_name || '').trim().toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        items.push({ m, cond: m.condition_name, type: m.link_type || 'possible',
                     o: _bvpUwCondOutcome(carrier, m.condition_name, data, age) });
      });
      // Already covered by a condition the agent entered
      if (items.some(i => conditions.some(c => _bvpUwNamesMatch(c, i.cond)) || (i.o && enteredRows.has(i.o.r)))) return false;

      const srcNote = i => {
        const via = i.o.via ? `${i.cond} ${i.o.certain ? 'meets' : 'may count as'} ${carrierLabel}'s rule for ${i.o.via}. ` : '';
        return `${via}${i.o.r.notes ? i.o.r.notes : ''}${_bvpUwSourceText(i.o.r.question_text)}`.trim() || null;
      };
      const lb = i => _bvpUwLookbackSuffix(i.o.r.lookback_years);
      const rank = { decline: 4, case_by_case: 3, flag: 2, accept_with_rating: 1 };
      const worst = list => list.reduce((a, b) => {
        const d = rank[b.o.r.decision] - rank[a.o.r.decision];
        if (d) return d > 0 ? b : a;
        return (!a.o.certain && b.o.certain) ? b : a;
      });

      // 1. Certain
      const certain = items.filter(i => i.type === 'certain' && i.o);
      if (certain.length) {
        const i = worst(certain);
        const dec = i.o.r.decision;
        if (dec === 'decline' && i.o.certain) {
          reasons.push({ text: `${drug} is commonly taken for ${i.cond}, which ${carrierLabel} declines${lb(i)}`, notes: srcNote(i) });
        } else {
          const how = dec === 'decline' ? 'may decline' : verbOf[dec];
          flags.push({ text: `${drug} is commonly taken for ${i.cond}, which ${carrierLabel} ${how}${lb(i)} — confirm with the carrier`, notes: srcNote(i) });
        }
        return true;
      }
      // 2. One of a complete list
      const oneOf = items.filter(i => i.type === 'one_of');
      const oneOfHit = oneOf.filter(i => i.o);
      if (oneOfHit.length) {
        const names = oneOf.map(i => i.cond);
        const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}` : names[0];
        const allDecline = oneOf.every(i => i.o && i.o.r.decision === 'decline' && i.o.certain);
        const i = worst(oneOfHit);
        if (allDecline) {
          reasons.push({ text: `${drug} is commonly taken for ${list}, and ${carrierLabel} declines ${names.length > 2 ? 'all of them' : names.length === 2 ? 'both' : 'it'}${lb(i)}`, notes: srcNote(i) });
        } else {
          flags.push({ text: `${drug} is commonly taken for ${list} — ${carrierLabel} ${verbOf[i.o.r.decision]} ${i.cond}${lb(i)}; confirm why the applicant takes it`, notes: srcNote(i) });
        }
        return true;
      }
      // 3. Possible: the drug has other common uses, so we can't say why the
      // applicant takes it. Never changes the status: a green info line
      // tells the agent which of the carrier's rules to check.
      const possible = items.filter(i => i.type === 'possible' && i.o);
      if (possible.length) {
        const i = worst(possible);
        const rule = i.o.via || i.cond;
        infos.push({ text: `${drug} may be taken for ${i.cond} — ${carrierLabel} ${i.o.r.decision === 'case_by_case' ? `reviews ${rule} case by case` : `${verbOf[i.o.r.decision]} ${rule}`}${lb(i)}, so check whether that applies to the applicant`,
                     notes: `${i.o.r.notes ? i.o.r.notes : ''}${_bvpUwSourceText(i.o.r.question_text)}`.trim() || null });
        return true;
      }
      return false;
    };

    // 3. Declinable drug check
    let drugViaApp = false;
    const _checkDrug = drug => {
      // Match on brand OR generic: picking "Lantus" catches a carrier row for
      // "Insulin glargine", and picking a generic catches a row listed by brand.
      const drugKeys = _bvpUwDrugKeys(drug, data.drugList);
      const allMatches = (data.declinableDrugs || []).filter(r =>
        r.carrier === carrier &&
        _bvpUwDrugKeysMatch(drugKeys, _bvpUwDrugKeys(r.drug_name, data.drugList)));
      // Age-limited drug rows (min_age, e.g. Physicians Mutual's 69+ list):
      // skipped for younger applicants; with no age entered, shown as review.
      const drugAgeUnknown = allMatches.filter(m => m.min_age != null && age == null &&
        (!m.only_for_conditions || !m.only_for_conditions.length ||
         conditions.some(c => m.only_for_conditions.some(o => _bvpUwNamesMatch(o, c)))));
      const matches = allMatches.filter(m => m.min_age == null || (age != null && age >= m.min_age));
      if (drugAgeUnknown.length && !matches.some(m => m.decision === 'decline' && !(m.only_for_conditions && m.only_for_conditions.length))) {
        const m = drugAgeUnknown.find(x => x.decision === 'decline') || drugAgeUnknown[0];
        const forC = m.only_for_conditions && m.only_for_conditions.length ? ` when taken for ${m.only_for_conditions.join(', ')}` : '';
        flags.push({
          text: `${drug} ${m.decision === 'decline' ? 'declines' : 'needs review'} with ${carrierLabel}${forC} if the applicant is ${m.min_age} or older on the effective date — enter the applicant's age to check`,
          notes: m.notes || null,
        });
      }
      // A carrier often lists the same drug under both its brand and generic
      // name (e.g. Arava and Leflunomide), so several rows can match one drug.
      // Show one line per drug: the strongest decision wins, and the other
      // listed names are mentioned in the notes.
      // Condition-specific rows (only_for_conditions, e.g. Aetna's "Eliquis when
      // taken for AFib") apply only when the agent also entered one of those
      // conditions; otherwise the drug's ordinary uses don't trigger anything.
      const rank = { decline: 2, case_by_case: 1 };
      const relevant = matches.filter(m => {
        if (!rank[m.decision]) return false;
        const only = m.only_for_conditions;
        if (!only || !only.length) return true;
        m._matchedConds = conditions.filter(c => only.some(o => _bvpUwNamesMatch(o, c)));
        return m._matchedConds.length > 0;
      });
      if (!relevant.length) {
        // Condition-specific drug whose condition matches only through a
        // "counts as" link (e.g. Eliquis "for AFib" + entered SVT) -> review.
        const viaLink = matches.filter(m => rank[m.decision] && m.only_for_conditions && m.only_for_conditions.length)
          .map(m => {
            const hit = conditions.flatMap(c => linkTargets(c).map(l => ({ c, t: l.counts_as })))
              .find(x => m.only_for_conditions.some(o => _bvpUwNamesMatch(o, x.t)));
            return hit ? { m, hit } : null;
          }).filter(Boolean);
        if (viaLink.length) {
          const { m, hit } = viaLink[0];
          flags.push({
            text: `${drug} may need review with ${carrierLabel} — ${hit.c} may count as ${hit.t}, and ${drug} ${m.decision === 'decline' ? 'declines' : 'needs review'} when taken for ${hit.t}`,
            notes: m.notes || null,
          });
          return;
        }
        // Not on the carrier's drug list: check what the drug is taken for
        // (uw_drug_conditions) against the carrier's condition rules.
        if (_bvpUwDrugByCondition(drug, drugKeys)) { drugViaApp = true; return; }

        // The drug is on the carrier's list only for certain conditions, and
        // none of them were entered. Say so as an info line (no status change)
        // so the agent can add the condition if it applies.
        const condOnly = matches.filter(m => rank[m.decision] && m.only_for_conditions && m.only_for_conditions.length);
        if (condOnly.length) {
          const worst = condOnly.reduce((a, b) => (rank[b.decision] > rank[a.decision] ? b : a));
          const conds = [...new Set(condOnly.flatMap(m => m.only_for_conditions))];
          const verb = worst.decision === 'decline' ? 'declines' : 'needs review';
          infos.push({
            text: `${drug} ${verb} with ${carrierLabel} only when taken for ${conds.join(', ')} — none of those were entered`,
            notes: `If the applicant takes ${drug} for one of these, add the condition and run again. ${worst.notes || ''}`.trim(),
          });
        }
        return;
      }
      // Strongest decision wins; at equal strength, a drug the carrier actually
      // lists beats one added because of the condition it treats.
      const best = relevant.reduce((a, b) => {
        if (rank[b.decision] !== rank[a.decision]) return rank[b.decision] > rank[a.decision] ? b : a;
        return (a.implies_condition && !b.implies_condition) ? b : a;
      });
      const forText = best._matchedConds && best._matchedConds.length ? ` when taken for ${best._matchedConds.join(', ')}` : '';
      const lookback = _bvpUwLookbackSuffix(best.lookback_years);

      // Drug isn't on the carrier's drug list; it's here because the condition
      // it's taken for (implies_condition, e.g. high blood pressure) declines.
      if (best.implies_condition) {
        const ic = best.implies_condition;
        if (best.decision === 'decline') {
          reasons.push({ text: `${drug} is commonly taken for ${ic}, which ${carrierLabel} declines${lookback}`, notes: best.notes || null });
        } else {
          flags.push({ text: `${drug} may be taken for ${ic}, which ${carrierLabel} declines${lookback} — confirm why the applicant takes it`, notes: best.notes || null });
        }
        return;
      }

      const listedAs = [...new Set(relevant.filter(m => !m.implies_condition).map(m => m.drug_name))]
        .filter(n => _bvpUwNormDrug(n) !== _bvpUwNormDrug(drug));
      const notes = [best.notes, listedAs.length ? `Listed by ${carrierLabel} as ${listedAs.join(', ')}.` : null]
        .filter(Boolean).join(' ') || null;
      if (best.decision === 'decline') {
        reasons.push({ text: `${drug} is a declinable medication for ${carrierLabel}${forText}${lookback}`, notes });
      } else {
        flags.push({ text: `${drug} may require case-by-case review with ${carrierLabel}${forText}${lookback}`, notes });
      }
    };
    drugs.forEach(drug => {
      const n = _cnt();
      drugViaApp = false;
      _checkDrug(drug);
      if (_cnt() > n) { if (drugViaApp) basis.app = true; else basis.drug = true; }
    });

    let status = 'accept';
    if (reasons.length > 0) status = 'decline';
    else if (flags.length > 0) status = 'review';

    // Which rule set was used: the state's own rules, or national rules.
    const stateRules = (data.stateRulesFor || {})[carrier] || [];
    const ruleSource = stateRules.length ? 'state' : 'national';

    return { carrier, status, reasons, flags, infos, ruleSource, ruleState: data.scopedState || null, stateRules, basis,
             ruleUnderwriter: ruleSource === 'state' ? ((data.stateUnderwriter || {})[carrier] || null) : null,
             ruleFormNumber: ruleSource === 'state' ? ((data.stateFormNumber || {})[carrier] || null) : null };
  });
}

// ── DRAW THE MENU WITHOUT A BLINK ─────────────────────────────
// Contact Us, Admin, the Agency group and the name menu used to appear only
// after the sign-in check finished, a moment after the rest of the page, so
// they blinked on every page change. Now they're drawn while the page is still
// being read, from what this browser already knows (the saved sign-in and the
// last access answer). The real checks still run afterwards and correct
// anything out of date; the database still enforces who can do what.
const _BVP_NAV_ACCESS_KEY = 'bvp_nav_access';

function _bvpStoredSession() {
  try {
    const ref = new URL(BVP_URL).hostname.split('.')[0];
    const raw = localStorage.getItem(`sb-${ref}-auth-token`);
    const j = raw ? JSON.parse(raw) : null;
    const user = j && (j.user || (j.currentSession && j.currentSession.user));
    return user && user.id ? { user } : null;
  } catch (_) { return null; }
}

function _bvpRememberNavAccess(a) {
  try {
    const me = _bvpStoredSession();
    if (!me || !a || a.reason === 'unknown') return;
    localStorage.setItem(_BVP_NAV_ACCESS_KEY, JSON.stringify({
      uid: me.user.id, has_access: !!a.has_access, agency_id: a.agency_id || null, role: a.role || null }));
  } catch (_) {}
}

function _bvpRememberedNavAccess(uid) {
  try {
    const a = JSON.parse(localStorage.getItem(_BVP_NAV_ACCESS_KEY) || 'null');
    return a && a.uid === uid ? a : null;
  } catch (_) { return null; }
}

(function bvpEarlyNav() {
  const me = _bvpStoredSession();
  if (!me) return;                       // signed out: nothing to draw early
  if (bvpIsAdmin(me.user.email)) {
    document.documentElement.classList.add('bvp-admin');
    const st = document.createElement('style');
    st.textContent = 'html.bvp-admin #bvp-sidenav-admin{display:flex !important}';
    document.head.appendChild(st);
  }
  let navDone = false, menuDone = false;
  const tryDraw = () => {
    // Wait for the bottom section: by then the main menu above it is complete,
    // so the Agency group lands at the end of it, not the top.
    if (!navDone && document.querySelector('.bvp-sidenav-bottom')) {
      navDone = true;
      const a = _bvpRememberedNavAccess(me.user.id);
      bvpAddAccountNav(a && a.has_access ? a : {});
    }
    if (!menuDone && document.querySelector('header .bvp-signout[onclick*="bvpSignOut"], header .btn-signout[onclick*="bvpSignOut"]')) {
      menuDone = true;
      bvpInstallUserMenu(me);
    }
    return navDone && menuDone;
  };
  const obs = new MutationObserver(() => { if (tryDraw()) obs.disconnect(); });
  obs.observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener('DOMContentLoaded', () => { tryDraw(); obs.disconnect(); });
})();
