import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";
import { SUPABASE_URL, SUPABASE_KEY, STAFF_EMAIL_DOMAIN } from "./config.js";

const sb = createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: true, autoRefreshToken: true } });

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const niceDate = (ts) => new Date(ts).toLocaleDateString("en-PH", { timeZone: "Asia/Manila", month: "short", day: "numeric", year: "numeric" });

function toast(msg, bad = false) {
  const t = $("#toast");
  t.textContent = msg; t.className = "toast show" + (bad ? " bad" : "");
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.className = "toast"), 3500);
}
function show(id) { $$(".screen, .view").forEach((s) => s.classList.add("hidden")); $(id).classList.remove("hidden"); }

// Easy-to-read temporary password: no 0/O or 1/l/I mix-ups.
function genPassword() {
  const chars = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  const a = crypto.getRandomValues(new Uint32Array(12));
  const s = [...a].map((n) => chars[n % chars.length]).join("");
  return s.slice(0, 4) + "-" + s.slice(4, 8) + "-" + s.slice(8);
}

const S = { me: null, staff: [], branches: [] };

/* ---------- sign in (same accounts and 2-step as the other sites) ---------- */
async function boot() {
  show("#screen-loading");
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return showLogin();
  await afterPassword();
}
function showLogin() { $("#who").classList.add("hidden"); $("#login-err").textContent = ""; show("#screen-login"); $("#login-eid").focus(); }

$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = e.submitter; btn.disabled = true; $("#login-err").textContent = "";
  const { error } = await sb.auth.signInWithPassword({ email: $("#login-eid").value.trim().toLowerCase() + STAFF_EMAIL_DOMAIN, password: $("#login-pw").value });
  btn.disabled = false;
  if (error) { $("#login-err").textContent = /invalid/i.test(error.message) ? "Wrong Employee ID or password." : error.message; return; }
  $("#login-pw").value = "";
  await afterPassword();
});

let factorId = null;
async function afterPassword() {
  const { data: aal, error } = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
  if (error) return showLogin();
  if (aal.currentLevel === "aal2") return afterMfa();
  const { data: f } = await sb.auth.mfa.listFactors();
  const verified = (f?.totp || []).find((x) => x.status === "verified");
  $("#mfa-err").textContent = ""; $("#mfa-code").value = "";
  if (verified) { factorId = verified.id; $("#mfa-enroll").classList.add("hidden"); }
  else {
    for (const x of f?.all || []) if (x.status !== "verified") await sb.auth.mfa.unenroll({ factorId: x.id });
    const { data: en, error: ee } = await sb.auth.mfa.enroll({ factorType: "totp", friendlyName: "Authenticator " + Date.now() });
    if (ee) $("#mfa-err").textContent = ee.message;
    else { factorId = en.id; $("#mfa-qr").src = en.totp.qr_code; $("#mfa-secret").textContent = en.totp.secret; $("#mfa-enroll").classList.remove("hidden"); }
  }
  show("#screen-mfa"); $("#mfa-code").focus();
}
$("#mfa-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = e.submitter; btn.disabled = true; $("#mfa-err").textContent = "";
  const { error } = await sb.auth.mfa.challengeAndVerify({ factorId, code: $("#mfa-code").value.trim() });
  btn.disabled = false;
  if (error) { $("#mfa-err").textContent = /invalid|expired/i.test(error.message) ? "That code didn't work. Try the newest one." : error.message; return; }
  await afterMfa();
});

async function afterMfa() {
  const { data: { user } } = await sb.auth.getUser();
  const { data: me } = await sb.from("staff").select("*").eq("user_id", user.id).maybeSingle();
  if (!me || !me.active || me.role !== "admin") { show("#screen-denied"); return; }
  S.me = me;
  if (me.must_change_password) { $("#pw-err").textContent = ""; show("#screen-pw"); return; }
  await startApp();
}
$("#pw-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const a = $("#pw-1").value, b = $("#pw-2").value;
  if (a.length < 10) return ($("#pw-err").textContent = "Use at least 10 characters.");
  if (a !== b) return ($("#pw-err").textContent = "The two passwords don't match.");
  const btn = e.submitter; btn.disabled = true;
  const { error } = await sb.auth.updateUser({ password: a });
  btn.disabled = false;
  if (error) { $("#pw-err").textContent = error.message; return; }
  await sb.rpc("staff_password_changed");
  $("#pw-1").value = $("#pw-2").value = "";
  toast("Password saved.");
  await startApp();
});

async function logout() { await sb.auth.signOut(); S.me = null; showLogin(); }
$("#logout").addEventListener("click", logout);
$$(".js-logout").forEach((b) => b.addEventListener("click", logout));

/* ---------- app ---------- */
async function startApp() {
  $("#who-name").textContent = (S.me.full_name || S.me.employee_id) + " · Admin";
  $("#who").classList.remove("hidden");
  const { data: br } = await sb.from("branches").select("name,sort").order("sort");
  S.branches = (br || []).map((b) => b.name);
  const opts = S.branches.map((b) => `<option>${esc(b)}</option>`).join("");
  $("#n-branch").innerHTML = opts;
  $("#edit-branch").innerHTML = opts;
  $("#f-branch").innerHTML = `<option value="">All branches</option><option value="__admin">Admins</option>` + opts;
  $("#n-pw").value = genPassword();
  show("#view-app");
  await loadStaff();
}

async function loadStaff() {
  $("#list").innerHTML = '<div class="empty">Loading…</div>';
  const { data, error } = await sb.from("staff").select("*").order("role").order("branch").order("full_name");
  if (error) { $("#list").innerHTML = `<div class="empty">${esc(error.message)}</div>`; return; }
  S.staff = data;
  render();
}
function render() {
  const q = $("#f-q").value.trim().toLowerCase(), b = $("#f-branch").value, act = $("#f-active").value;
  const rows = S.staff.filter((s) =>
    (!q || (s.full_name + " " + s.employee_id).toLowerCase().includes(q)) &&
    (!b || (b === "__admin" ? s.role === "admin" : s.branch === b)) &&
    (!act || String(+s.active) === act));
  $("#list").innerHTML = rows.length ? `<table><thead><tr><th>Name</th><th>Employee ID</th><th>Role</th><th>Branch</th><th>Status</th><th>Created</th><th></th></tr></thead><tbody>
    ${rows.map((s) => {
      const self = s.user_id === S.me.user_id;
      return `<tr>
        <td>${esc(s.full_name || "—")}${self ? ' <span class="badge">You</span>' : ""}</td>
        <td><code>${esc(s.employee_id)}</code></td>
        <td>${s.role === "admin" ? '<span class="badge">Admin</span>' : "Staff"}</td>
        <td>${esc(s.branch || "All branches")}</td>
        <td>${!s.active ? '<span class="badge bad">Inactive</span>' : s.must_change_password ? '<span class="badge warn">Not signed in yet</span>' : '<span class="badge ok">Active</span>'}</td>
        <td>${niceDate(s.created_at)}</td>
        <td><button class="link" data-edit="${esc(s.employee_id)}">Edit</button>${self ? "" : `<button class="link" data-reset="${esc(s.employee_id)}">Reset password</button>
          <button class="link ${s.active ? "bad" : ""}" data-active="${esc(s.employee_id)}" data-to="${!s.active}">${s.active ? "Deactivate" : "Reactivate"}</button>`}</td>
      </tr>`;
    }).join("")}</tbody></table>` : '<div class="empty">No accounts match.</div>';
}
["#f-q", "#f-branch", "#f-active"].forEach((id) => $(id).addEventListener("input", render));

async function manage(body) {
  const { data: { session } } = await sb.auth.getSession();
  const res = await fetch(`${SUPABASE_URL}/functions/v1/manage-staff`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: SUPABASE_KEY, Authorization: `Bearer ${session?.access_token}` },
    body: JSON.stringify(body),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || out.error) throw new Error(out.error || `Request failed (${res.status})`);
  return out;
}

/* create */
$("#n-role").addEventListener("change", () => $("#n-branch-wrap").classList.toggle("hidden", $("#n-role").value === "admin"));
$("#n-gen").addEventListener("click", () => ($("#n-pw").value = genPassword()));
$("#new-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("#n-err").textContent = ""; $("#n-done").classList.add("hidden");
  const body = {
    action: "create",
    employee_id: $("#n-eid").value.trim().toUpperCase(),
    full_name: $("#n-name").value.trim(),
    role: $("#n-role").value,
    branch: $("#n-role").value === "staff" ? $("#n-branch").value : null,
    password: $("#n-pw").value,
  };
  const btn = e.submitter; btn.disabled = true;
  try {
    await manage(body);
    $("#n-done").innerHTML = `<p><b>Account created for ${esc(body.full_name)}.</b> Give them:</p>
      <p>Employee ID: <code>${esc(body.employee_id)}</code></p>
      <p>Temporary password: <code>${esc(body.password)}</code></p>
      <p class="small muted">They'll need an authenticator app on their phone for the first sign-in.</p>`;
    $("#n-done").classList.remove("hidden");
    $("#n-eid").value = $("#n-name").value = ""; $("#n-pw").value = genPassword();
    toast("Account created.");
    loadStaff();
  } catch (err) { $("#n-err").textContent = err.message; }
  btn.disabled = false;
});

/* edit + reset + activate */
let resetFor = null, editFor = null;
$("#edit-role").addEventListener("change", () => $("#edit-branch-wrap").classList.toggle("hidden", $("#edit-role").value === "admin"));
$("#edit-dlg").addEventListener("close", async () => {
  if ($("#edit-dlg").returnValue !== "ok" || !editFor) return;
  const who = editFor; editFor = null;
  const role = $("#edit-role").value;
  const { error } = await sb.rpc("admin_update_staff", {
    p_employee_id: who.employee_id, p_full_name: $("#edit-name").value.trim(),
    p_role: role, p_branch: role === "staff" ? $("#edit-branch").value : null,
  });
  if (error) return toast(error.message, true);
  toast("Account updated.");
  if (who.user_id === S.me.user_id) { S.me.full_name = $("#edit-name").value.trim(); $("#who-name").textContent = (S.me.full_name || S.me.employee_id) + " · Admin"; }
  loadStaff();
});
$("#reset-gen").addEventListener("click", () => ($("#reset-pw").value = genPassword()));
$("#list").addEventListener("click", async (e) => {
  const t = e.target;
  if (t.dataset.edit) {
    editFor = S.staff.find((s) => s.employee_id === t.dataset.edit);
    const self = editFor.user_id === S.me.user_id;
    $("#edit-eid").textContent = editFor.employee_id;
    $("#edit-name").value = editFor.full_name || "";
    $("#edit-role").value = editFor.role;
    $("#edit-role").disabled = self;
    $("#edit-branch").value = editFor.branch || S.branches[0];
    $("#edit-branch-wrap").classList.toggle("hidden", editFor.role === "admin");
    $("#edit-dlg").showModal();
  }
  if (t.dataset.reset) {
    resetFor = S.staff.find((s) => s.employee_id === t.dataset.reset);
    $("#reset-who").textContent = `${resetFor.full_name || ""} (${resetFor.employee_id})`;
    $("#reset-pw").value = genPassword();
    $("#reset-dlg").showModal();
  }
  if (t.dataset.active) {
    const s = S.staff.find((x) => x.employee_id === t.dataset.active);
    const to = t.dataset.to === "true";
    if (!to && !confirm(`Deactivate ${s.full_name || s.employee_id}? They won't be able to sign in until reactivated.`)) return;
    try { await manage({ action: "set_active", employee_id: s.employee_id, active: to }); toast(to ? "Account reactivated." : "Account deactivated."); loadStaff(); }
    catch (err) { toast(err.message, true); }
  }
});
$("#reset-dlg").addEventListener("close", async () => {
  if ($("#reset-dlg").returnValue !== "ok" || !resetFor) return;
  const pw = $("#reset-pw").value, who = resetFor;
  resetFor = null;
  try {
    await manage({ action: "reset", employee_id: who.employee_id, password: pw });
    alert(`Password reset for ${who.full_name || who.employee_id}.\n\nEmployee ID: ${who.employee_id}\nTemporary password: ${pw}\n\nThey'll set a new password and scan a new QR code at their next sign-in.`);
    loadStaff();
  } catch (err) { toast(err.message, true); }
});

sb.auth.onAuthStateChange((ev) => { if (ev === "SIGNED_OUT") showLogin(); });
boot().catch((e) => { console.error(e); showLogin(); });
