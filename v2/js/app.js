import * as api from "./api.js";
import * as store from "./store.js";
import { CATEGORIES, accuracy, agentStats, caseDuplicate, importChatFile, makeAudit, parseCsv, parseXlsx, today } from "./audit.js";
import { downloadBlob, makeWorkbook } from "./export.js";

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const DEFAULT_COMMENTS = [
  ["Warm Greetings", "Warm Greetings: CM did not provide the greeting at the start of the interaction."],
  ["Acknowledgment & Understanding", "Acknowledgment & Understanding: The agent did not acknowledge the customer's concern."],
  ["Effective Communication", "Effective Communication: Spelling or grammar issue found."],
  ["Attentive Interaction", "Attentive Interaction: The agent did not listen carefully to the customer's request."],
  ["Time/ Hold management", "Time/ Hold management: The agent did not manage the response or hold time appropriately."],
  ["Personalization", "Personalization: The response was not personalized to the customer's situation."],
  ["Emotional & Courteous Approach", "Emotional & Courteous Approach: The agent should use a more courteous and empathetic response."],
  ["Closing Courtesy", "Closing Courtesy: The agent did not provide an appropriate closing."]
].map(([category, text]) => ({ category, text }));
const DEFAULT_PREFS = { dailyTarget: 30, shiftStart: "09:00", shiftEnd: "18:00", autoNext: false, theme: "light", accent: "#28594f", autoBackup: false, pinned: [], recent: [] };
const state = {
  user: null, audits: [], activeUid: "", editUnlocked: false, page: "review", mobilePane: "casePane",
  prefs: { ...DEFAULT_PREFS }, comments: [], master: [], myAgents: [], hist: {}, events: [], users: [], syncBusy: false,
  backupHandle: null, backupPermission: "unknown", pendingUserMode: "add", saveTimers: new Map(), backupTimer: 0
};
const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const visibleAudits = () => state.user?.role === "Admin" ? state.audits : state.audits.filter(audit => audit.owner === state.user?.username);
const currentAudit = () => state.audits.find(audit => audit.uid === state.activeUid) || null;
const caseKey = value => String(value || "").replace(/[\s\u200b-\u200d\ufeff]+/g, "").toLowerCase();

function recordHistory(audit, persist = true) {
  const key = caseKey(audit.caseId);
  if (!key || audit.status !== "Submitted") return;
  const old = state.hist[key] || {};
  state.hist[key] = {
    id: audit.caseId, d: old.d || audit.evaluationDate || today(), g: audit.genexId || "",
    a: Number(audit.accuracyPct) || 0, t: old.t || audit.submittedAt || new Date().toISOString(), uid: audit.uid
  };
  if (persist) store.setMeta(`history:${state.user.username}`, state.hist);
}

function duplicateFor(audit) {
  const duplicate = caseDuplicate(audit, visibleAudits());
  if (duplicate) return duplicate;
  const entry = state.hist[caseKey(audit?.caseId)];
  if (entry && !(audit.status === "Submitted" && entry.uid === audit.uid)) return { caseId: entry.id, status: "History" };
  return null;
}

function getAgentStats() {
  const stats = agentStats(visibleAudits()), known = new Set(stats.map(item => item.name));
  state.myAgents.forEach(name => { if (!known.has(name)) stats.push({ name, chats: 0, submitted: 0, pending: 0, ceFails: 0, accuracy: 0 }); });
  return stats.sort((a, b) => a.name.localeCompare(b.name));
}

function toast(message, error = false) {
  const element = $("#toast");
  element.textContent = message;
  element.classList.toggle("error", error);
  element.classList.add("show");
  clearTimeout(element._timer);
  element._timer = setTimeout(() => element.classList.remove("show"), 3500);
}

function syncMessage(message, kind = "idle") {
  [$("#syncStatus"), $("#syncStatusMobile")].forEach(element => {
    element.textContent = message;
    element.dataset.state = kind;
  });
}

function showLogin(message = "") {
  $("#appView").hidden = true;
  $("#loginView").hidden = false;
  $("#loginStatus").textContent = message;
}

function showApp() {
  $("#loginView").hidden = true;
  $("#appView").hidden = false;
  $("#userName").textContent = state.user.username;
  $("#userRole").textContent = state.user.role;
  $("#userAvatar").textContent = state.user.username.slice(0, 1).toUpperCase();
  $$(".admin-only").forEach(element => { element.hidden = state.user.role !== "Admin"; });
  document.documentElement.dataset.theme = state.prefs.theme;
  document.documentElement.style.setProperty("--accent", state.prefs.accent);
  renderAll();
}

function visibleCases() {
  const term = $("#caseSearch").value.trim().toLowerCase();
  return visibleAudits().filter(audit => !term || [audit.caseId, audit.genexId, audit.msisdn].some(value => String(value || "").toLowerCase().includes(term)));
}

function renderCounts() {
  const audits = visibleAudits();
  const submitted = audits.filter(audit => audit.status === "Submitted").length;
  $("#caseCount").textContent = String(audits.length);
  $("#submittedCount").textContent = `${submitted} submitted`;
  $("#pendingCount").textContent = `${audits.length - submitted} pending`;
}

function renderList() {
  const items = visibleCases();
  if (!items.some(audit => audit.uid === state.activeUid)) state.activeUid = items[0]?.uid || "";
  $("#caseList").innerHTML = items.map(audit => `<button class="case-item${audit.uid === state.activeUid ? " active" : ""}" role="listitem" data-case-uid="${escapeHTML(audit.uid)}">
    <strong>${escapeHTML(audit.caseId || "Untitled case")}</strong>
    <small>${escapeHTML(audit.genexId || "Unassigned")} · ${escapeHTML(audit.evaluationDate || "")}</small>
    <span class="case-state">${audit.status === "Submitted" ? "Submitted" : "Pending"}${audit.ce === "Fail" ? " · CE fail" : ""}</span>
  </button>`).join("") || '<p class="empty-state">No cases yet. Load a chat file or create a case.</p>';
  renderCounts();
}

function renderChat(audit) {
  $("#chatTitle").textContent = audit ? audit.caseId || audit.genexId || "Conversation" : "Select a case";
  $("#chatMeta").innerHTML = audit ? [
    ["Case", audit.caseId], ["Agent", audit.genexId], ["MSISDN", audit.msisdn], ["Topic", audit.topic]
  ].filter(([, value]) => value).map(([label, value]) => `<span>${escapeHTML(label)}: ${escapeHTML(value)}</span>`).join("") : "";
  $("#receivedTime").textContent = audit?.submittedAt ? `Submitted ${new Date(audit.submittedAt).toLocaleString()}` : "";
  const lines = audit?.chat || [];
  $("#chatBody").innerHTML = lines.length ? lines.map(line => {
    const speaker = String(line.speaker || "Customer");
    const isAgent = /agent|cm|advisor/i.test(speaker);
    return `<article class="chat-line${isAgent ? " agent" : ""}"><small>${escapeHTML(speaker)}${line.time ? ` · ${escapeHTML(line.time)}` : ""}</small>${escapeHTML(line.text)}</article>`;
  }).join("") : '<p class="empty-state">No transcript loaded for this case.</p>';
}

function renderForm(audit = currentAudit()) {
  const locked = !audit || (audit.status === "Submitted" && !state.editUnlocked);
  $$("[data-field]").forEach(input => {
    const field = input.dataset.field;
    input.value = audit?.[field] || "";
    input.disabled = locked;
  });
  $("#qaComment").value = audit?.qaComment || "";
  $("#qaComment").disabled = locked;
  $$("[data-result]").forEach(button => {
    button.disabled = locked;
    button.setAttribute("aria-pressed", String(audit?.[button.dataset.result] === button.dataset.value));
  });
  $("#caseState").textContent = audit?.status || "Pending";
  $("#caseState").dataset.state = audit?.status || "Pending";
  $("#submitCase").disabled = !audit;
  $("#submitCase").textContent = audit?.status === "Submitted" && state.editUnlocked ? "Save changes" : "Submit case";
  $("#editCase").disabled = !audit || audit.status !== "Submitted" || state.editUnlocked;
  $("#saveDraft").disabled = !audit || locked;
  updateMetrics(audit);
}

function updateMetrics(audit = currentAudit()) {
  const demarkCount = audit ? Math.round((100 - (Number(audit.accuracyPct) || 0)) * 8 / 100) : 0;
  const score = Number(audit?.accuracyPct ?? 100).toFixed(1).replace(/\.0$/, "");
  $("#accuracyScore").textContent = `${score}%`;
  $("#demarkCount").textContent = `${demarkCount} demark${demarkCount === 1 ? "" : "s"}`;
  const duplicate = audit ? duplicateFor(audit) : null;
  $("#duplicateWarning").hidden = !duplicate;
  $("#duplicateWarning").textContent = duplicate ? `Possible duplicate: case ${duplicate.caseId || "(no ID)"} is already in this audit list (${duplicate.status}).` : "";
  $("#lastEdited").textContent = audit?.lastEditedBy ? `Last edited by ${audit.lastEditedBy}` : "";
  $("#quickCopy").disabled = !audit;
  $("#copyComment").disabled = !audit?.qaComment;
  $("#pinComment").disabled = !audit?.qaComment;
}

function renderReview() {
  renderAutocomplete();
  renderList();
  const audit = currentAudit();
  renderChat(audit);
  renderForm(audit);
  $$(".pane").forEach(pane => pane.classList.toggle("mobile-active", pane.id === state.mobilePane));
}

function renderAll() {
  if (!state.user) return;
  renderReview();
  if (state.page !== "review") renderPage(state.page);
}

function setPage(page) {
  state.page = page;
  $(".bottom-nav").hidden = page !== "review";
  $$(".nav-link").forEach(button => button.classList.toggle("active", button.dataset.page === page));
  $$("[data-page-view]").forEach(view => { view.hidden = view.dataset.pageView !== page; });
  const titles = { review: ["WORKSPACE", "Case review"], dashboard: ["OVERVIEW", "Dashboard"], agents: ["TEAM", "Agents"], history: ["RECORDS", "Audit history"], comments: ["LIBRARY", "Comment library"], master: ["DATA", "Master Report"], users: ["ADMIN", "User management"], settings: ["PREFERENCES", "Settings"] };
  $("#pageEyebrow").textContent = titles[page]?.[0] || "WORKSPACE";
  $("#pageTitle").textContent = titles[page]?.[1] || "Case review";
  renderPage(page);
}

async function renderPage(page) {
  if (page === "dashboard") renderDashboard();
  else if (page === "agents") renderAgents();
  else if (page === "history") await renderHistory();
  else if (page === "comments") renderComments();
  else if (page === "master") renderMaster();
  else if (page === "users") await renderUsers();
  else if (page === "settings") renderSettings();
}

function metric(title, value, detail = "") {
  return `<div class="metric-card"><span>${escapeHTML(title)}</span><strong>${escapeHTML(value)}</strong>${detail ? `<small class="muted">${escapeHTML(detail)}</small>` : ""}</div>`;
}

function renderDashboard() {
  const audits = visibleAudits(), submitted = audits.filter(audit => audit.status === "Submitted");
  const daily = submitted.filter(audit => (audit.submittedAt || "").slice(0, 10) === today()).length;
  const target = Math.max(1, Number(state.prefs.dailyTarget) || 1);
  const [sh, sm] = String(state.prefs.shiftStart || "09:00").split(":").map(Number);
  const [eh, em] = String(state.prefs.shiftEnd || "18:00").split(":").map(Number);
  const now = new Date(), start = new Date(); start.setHours(sh || 0, sm || 0, 0, 0);
  const end = new Date(); end.setHours(eh || 0, em || 0, 0, 0);
  const elapsedHours = Math.max(0.25, Math.min((now - start) / 3600000, Math.max((end - start) / 3600000, 0.25)));
  const pace = Math.round(daily / elapsedHours * Math.max((end - start) / 3600000, 0.25));
  const stats = getAgentStats();
  const rows = stats.map(agent => `<tr><td>${escapeHTML(agent.name)}</td><td>${agent.chats} <span class="muted">(CE fail: ${agent.ceFails})</span></td><td>${agent.submitted}</td><td>${agent.pending}</td><td>${agent.accuracy}%</td></tr>`).join("");
  const average = submitted.length ? Math.round(submitted.reduce((sum, item) => sum + item.accuracyPct, 0) / submitted.length * 10) / 10 : 0;
  $("#dashboardPage").innerHTML = `<div class="metric-grid">${metric("Total cases", audits.length)}${metric("Submitted", submitted.length)}${metric("Pending", audits.length - submitted.length)}${metric("Average accuracy", `${average}%`)}${metric("Today’s target", `${daily} / ${target}`)}${metric("Projected pace", `${pace} / day`)}${metric("Shift ends", state.prefs.shiftEnd || "—")}${metric("CE fail cases", submitted.filter(item => item.ce === "Fail").length)}</div><section class="section-card"><h2>Agent audit status</h2><div class="table-wrap"><table><thead><tr><th>Agent</th><th>Chats</th><th>Submitted</th><th>Pending</th><th>Accuracy</th></tr></thead><tbody>${rows || '<tr><td colspan="5">No audit data yet.</td></tr>'}</tbody></table></div></section>`;
}

function renderAgents() {
  const stats = getAgentStats();
  $("#agentsPage").innerHTML = `<div class="page-toolbar"><h2>Agent summary</h2><span class="muted">${stats.length} agents</span><button id="addAgent" class="primary">＋ Add agent</button></div><div class="table-wrap"><table><thead><tr><th>Agent</th><th>Chats</th><th>Submitted</th><th>Pending</th><th>CE fails</th><th>Accuracy</th></tr></thead><tbody>${stats.map(agent => `<tr><td>${escapeHTML(agent.name)}</td><td>${agent.chats} <span class="muted">(CE fail: ${agent.ceFails})</span></td><td>${agent.submitted}</td><td>${agent.pending}</td><td>${agent.ceFails}</td><td>${agent.accuracy}%</td></tr>`).join("") || '<tr><td colspan="6">No agents yet.</td></tr>'}</tbody></table></div>`;
}

async function renderHistory() {
  if (navigator.onLine && api.getToken()) {
    try { state.events = (await api.request("activity_list")).events; }
    catch (error) { syncMessage(`History unavailable: ${error.message}`, "error"); }
  }
  const rows = state.events.map(event => `<tr><td>${escapeHTML(new Date(event.timestamp).toLocaleString())}</td><td>${escapeHTML(event.actor)}</td><td>${escapeHTML(event.action.replaceAll("_", " "))}</td><td>${escapeHTML(event.details)}</td></tr>`).join("");
  $("#historyPage").innerHTML = `<div class="page-toolbar"><h2>Audit history</h2><span class="muted">Activity is recorded by the backend.</span></div><div class="table-wrap"><table><thead><tr><th>When</th><th>User</th><th>Action</th><th>Details</th></tr></thead><tbody>${rows || '<tr><td colspan="4">No activity yet. Connect to the backend to load history.</td></tr>'}</tbody></table></div>`;
}

function saveComments() {
  return store.setMeta(`comments:${state.user.username}`, state.comments);
}

function sortedComments() {
  const pinned = state.prefs.pinned || [], recent = state.prefs.recent || [];
  return [...state.comments].sort((a, b) => {
    const pinA = pinned.indexOf(a.text), pinB = pinned.indexOf(b.text);
    if (pinA >= 0 || pinB >= 0) return pinA < 0 ? 1 : pinB < 0 ? -1 : pinA - pinB;
    const recentA = recent.indexOf(a.text), recentB = recent.indexOf(b.text);
    return (recentA < 0 ? Infinity : recentA) - (recentB < 0 ? Infinity : recentB);
  });
}

function renderComments() {
  const pinned = state.prefs.pinned || [];
  const ordered = sortedComments();
  $("#commentsPage").innerHTML = `<div class="page-toolbar"><h2>Comment library</h2><button id="addComment" class="primary">＋ Add comment</button></div><section class="section-card"><h2>Pinned & recent</h2><div class="comment-list">${ordered.map((item, index) => `<article class="comment-row"><div><small class="muted">${escapeHTML(item.category || "Custom")}${pinned.includes(item.text) ? " · Pinned" : ""}</small><p>${escapeHTML(item.text)}</p></div><button class="secondary" data-insert-comment="${index}">Insert</button><button class="icon-button" data-copy-library="${index}" aria-label="Copy comment">⧉</button><button class="icon-button" data-pin-library="${index}" aria-label="Pin comment">${pinned.includes(item.text) ? "★" : "☆"}</button></article>`).join("") || '<p class="muted">No comments saved.</p>'}</div></section>`;
}

function renderMaster() {
  const rows = state.master.slice(0, 100);
  $("#masterPage").innerHTML = `<div class="page-toolbar"><h2>Master Report</h2><label class="file-button primary">Upload CSV / JSON / XLSX<input id="masterFile" type="file" accept=".csv,.json,.xlsx"></label></div><p class="muted">${state.master.length ? `${state.master.length} rows loaded` : "Upload a master report to keep its rows available in this browser."}</p><div class="table-wrap"><table><tbody>${rows.map((row, index) => `<tr><th>${index + 1}</th>${(Array.isArray(row) ? row : Object.values(row || {})).slice(0, 8).map(value => `<td>${escapeHTML(value)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}

async function renderUsers() {
  if (state.user.role !== "Admin") return setPage("review");
  if (navigator.onLine) {
    try { state.users = (await api.request("user_list")).users; await store.setMeta("users", state.users); }
    catch (error) { syncMessage(`Users unavailable: ${error.message}`, "error"); }
  } else state.users = await store.getMeta("users") || [];
  $("#usersPage").innerHTML = `<div class="page-toolbar"><h2>Users</h2><button id="addUser" class="primary">＋ Add user</button></div><div class="table-wrap"><table><thead><tr><th>Username</th><th>Role</th><th>Status</th><th>Created</th><th>Actions</th></tr></thead><tbody>${state.users.map(user => `<tr><td>${escapeHTML(user.username)}</td><td>${escapeHTML(user.role)}</td><td>${user.disabled ? "Disabled" : "Active"}</td><td>${escapeHTML(user.createdAt || "")}</td><td><button class="secondary" data-user-reset="${escapeHTML(user.username)}">Reset password</button> <button class="secondary" data-user-disable="${escapeHTML(user.username)}" data-disabled="${user.disabled}">${user.disabled ? "Enable" : "Disable"}</button></td></tr>`).join("") || '<tr><td colspan="5">Connect to the backend to manage users.</td></tr>'}</tbody></table></div>`;
}

function renderSettings() {
  const prefs = state.prefs;
  const permissionNotice = state.backupPermission === "prompt" || state.backupPermission === "denied"
    ? '<div class="sync-banner">Backup folder permission must be granted again. Select “Resume folder access” in the backup section.</div>' : "";
  $("#settingsPage").innerHTML = `<div class="page-toolbar"><h2>Settings</h2></div><div class="settings-grid">
    <section class="section-card"><h2>Targets & workflow</h2>
      <label>Daily target<input id="dailyTarget" type="number" min="1" max="500" value="${escapeHTML(prefs.dailyTarget)}"></label>
      <label>Shift starts<input id="shiftStart" type="time" value="${escapeHTML(prefs.shiftStart)}"></label>
      <label>Shift ends<input id="shiftEnd" type="time" value="${escapeHTML(prefs.shiftEnd)}"></label>
      <label><span><input id="autoNext" type="checkbox" ${prefs.autoNext ? "checked" : ""}> Auto-next after submit</span></label>
      <button id="savePrefs" class="primary">Save settings</button>
    </section>
    <section class="section-card"><h2>Appearance</h2>
      <label>Theme<select id="themeSetting"><option value="light" ${prefs.theme === "light" ? "selected" : ""}>Light</option><option value="dark" ${prefs.theme === "dark" ? "selected" : ""}>Dark</option></select></label>
      <label>Accent colour<input id="accentSetting" type="color" value="${escapeHTML(prefs.accent)}"></label>
      <button id="saveAppearance" class="primary">Apply appearance</button>
    </section>
    <section class="section-card"><h2>Automatic folder backup</h2>
      <p class="muted">${isMobile ? "Folder backup is unavailable on phones. Use Backup to download a JSON file." : "Choose a local folder for automatic JSON backups. Chrome / Edge may ask you to grant access again after restart."}</p>
      ${permissionNotice}
      <label><span><input id="autoBackup" type="checkbox" ${prefs.autoBackup && !isMobile ? "checked" : ""} ${isMobile ? "disabled" : ""}> Enable folder backup</span></label>
      <div class="form-actions"><button id="chooseBackupFolder" class="secondary" ${isMobile ? "disabled" : ""}>Choose folder</button><button id="resumeBackupFolder" class="secondary" ${!state.backupHandle || isMobile ? "disabled" : ""}>Resume folder access</button></div>
    </section>
    <section class="section-card"><h2>Keyboard shortcuts</h2><p><kbd>Alt</kbd> + <kbd>←</kbd>/<kbd>→</kbd> Previous/next case</p><p><kbd>Alt</kbd> + <kbd>1</kbd>–<kbd>6</kbd> CE, NonCE and RTC Pass/Fail</p><p><kbd>Alt</kbd> + <kbd>Enter</kbd> Submit · <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>C</kbd> Copy summary</p></section>
  </div>`;
}

function scheduleSave() {
  const targetUid = state.activeUid;
  clearTimeout(state.saveTimers.get(targetUid));
  state.saveTimers.set(targetUid, setTimeout(() => {
    state.saveTimers.delete(targetUid);
    saveCurrent(targetUid).catch(error => toast(error.message, true));
  }, 450));
}

async function saveCurrent(targetUid = state.activeUid) {
  const audit = state.audits.find(item => item.uid === targetUid);
  if (!audit || !state.user) return;
  audit.owner ||= state.user.username;
  audit.lastEditedBy = state.user.username;
  audit.accuracyPct = accuracy(audit.qaComment);
  audit.updatedAt = new Date().toISOString();
  await store.saveAudit(audit);
  await store.queueAudit(audit);
  renderCounts();
  updateMetrics(audit);
  if (state.prefs.autoBackup) scheduleFolderBackup();
  if (navigator.onLine) syncQueue();
}

async function syncQueue() {
  if (state.syncBusy || !state.user) return;
  if (!navigator.onLine) {
    const count = (await store.getQueuedAudits()).length;
    syncMessage(`Offline · ${count} change${count === 1 ? "" : "s"} queued`, "idle");
    return;
  }
  state.syncBusy = true;
  try {
    const queued = (await store.getQueuedAudits()).filter(item => item.queuedBy === state.user.username || item.audit.lastEditedBy === state.user.username);
    if (queued.length) syncMessage(`Syncing ${queued.length} change${queued.length === 1 ? "" : "s"}…`, "idle");
    for (const item of queued) {
      const result = await api.request("audit_upsert", { audit: item.audit });
      const cleared = await store.clearQueuedAudit(item.key, item.queuedAt);
      if (cleared) {
        await store.saveAudit(result.audit);
        const index = state.audits.findIndex(audit => audit.uid === item.uid);
        if (index >= 0) state.audits[index] = result.audit;
        else state.audits.push(result.audit);
      }
    }
    if (navigator.onLine) {
      const result = await api.request("audit_list");
      const pending = new Set((await store.getQueuedAudits()).filter(item => item.queuedBy === state.user.username || item.audit.lastEditedBy === state.user.username).map(item => item.uid));
      for (const audit of result.audits) {
        if (pending.has(audit.uid) || state.saveTimers.has(audit.uid)) continue;
        await store.saveAudit(audit);
        recordHistory(audit, false);
        const index = state.audits.findIndex(item => item.uid === audit.uid);
        if (index >= 0) state.audits[index] = audit; else state.audits.push(audit);
      }
      await store.setMeta(`history:${state.user.username}`, state.hist);
    }
    const remaining = await store.getQueuedAudits();
    syncMessage(remaining.length ? `${remaining.length} change${remaining.length === 1 ? "" : "s"} queued` : `Synced · ${new Date().toLocaleTimeString()}`, remaining.length ? "idle" : "synced");
    renderList();
    updateMetrics();
    if (remaining.some(item => item.queuedBy === state.user.username || item.audit.lastEditedBy === state.user.username)) setTimeout(syncQueue, 0);
  } catch (error) {
    syncMessage(`${error.message} · changes remain queued`, "error");
    if (/session expired|account is disabled/i.test(error.message)) {
      api.clearToken();
      state.user = null;
      showLogin(error.message);
    }
  } finally {
    state.syncBusy = false;
  }
}

async function loadAccount(user) {
  state.user = user;
  const cachedPrefs = await store.getMeta(`prefs:${user.username}`);
  state.prefs = { ...DEFAULT_PREFS, ...(cachedPrefs || {}) };
  state.prefs.pinned = Array.isArray(state.prefs.pinned) ? state.prefs.pinned : [];
  state.prefs.recent = Array.isArray(state.prefs.recent) ? state.prefs.recent : [];
  state.comments = (await store.getMeta(`comments:${user.username}`) || DEFAULT_COMMENTS.slice()).map(item => typeof item === "string" ? { category: item.split(":")[0], text: item } : item);
  state.master = await store.getMeta(`master:${user.username}`) || [];
  const agents = await store.getMeta(`agents:${user.username}`) || [];
  state.myAgents = Array.isArray(agents) ? agents : [];
  const history = await store.getMeta(`history:${user.username}`) || {};
  state.hist = history && !Array.isArray(history) ? history : {};
  await store.setMeta("lastUser", { username: user.username, role: user.role });
  const cached = await store.getAll("audits");
  state.audits = cached;
  visibleAudits().forEach(audit => recordHistory(audit, false));
  await store.setMeta(`history:${user.username}`, state.hist);
  showApp();
  if (navigator.onLine) {
    try {
      const pending = new Set((await store.getQueuedAudits()).filter(item => item.queuedBy === user.username || item.audit.lastEditedBy === user.username).map(item => item.uid));
      const result = await api.request("audit_list");
      for (const audit of result.audits) {
        if (pending.has(audit.uid)) continue;
        await store.saveAudit(audit);
        recordHistory(audit, false);
        const index = state.audits.findIndex(item => item.uid === audit.uid);
        if (index >= 0) state.audits[index] = audit; else state.audits.push(audit);
      }
      await store.setMeta(`history:${user.username}`, state.hist);
      syncQueue();
    } catch (error) {
      syncMessage(`Offline data · ${error.message}`, "error");
    }
  } else {
    syncMessage("Offline · local audits available", "idle");
  }
  state.backupHandle = await store.getMeta("backupHandle");
  await checkBackupPermission();
  renderAll();
}

async function checkBackupPermission() {
  if (!state.backupHandle || isMobile) return;
  try { state.backupPermission = await state.backupHandle.queryPermission({ mode: "readwrite" }); }
  catch { state.backupPermission = "prompt"; }
  if (state.prefs.autoBackup && state.backupPermission !== "granted") {
    state.backupPermission = state.backupPermission === "denied" ? "denied" : "prompt";
  }
}

function editField(input) {
  const audit = currentAudit();
  if (!audit || (audit.status === "Submitted" && !state.editUnlocked)) return;
  const key = input.dataset.field;
  audit[key] = input.value;
  if (key === "qaComment") audit.accuracyPct = accuracy(input.value);
  updateMetrics(audit);
  scheduleSave();
}

function addCase(source = {}) {
  const audit = makeAudit(source, state.user.username);
  audit.owner = state.user.username;
  state.audits.unshift(audit);
  state.activeUid = audit.uid;
  state.editUnlocked = true;
  saveCurrent().catch(error => toast(error.message, true));
  setPage("review");
  renderAll();
}

function findNextPending() {
  const audits = visibleAudits();
  const currentIndex = audits.findIndex(audit => audit.uid === state.activeUid);
  for (let offset = 1; offset <= audits.length; offset++) {
    const candidate = audits[(currentIndex + offset + audits.length) % audits.length];
    if (candidate?.status !== "Submitted") {
      state.activeUid = candidate.uid;
      state.editUnlocked = false;
      renderReview();
      return;
    }
  }
  toast("All cases are submitted.");
}

async function submitCase() {
  const audit = currentAudit();
  if (!audit) return;
  if (audit.status === "Submitted" && !state.editUnlocked) return;
  if (!audit.caseId && !audit.genexId) return toast("Add a Case ID or Genex ID first.", true);
  if (![audit.ce, audit.nonCe, audit.rtc].every(value => value === "Pass" || value === "Fail")) return toast("Choose Pass or Fail for CE, NonCE and RTC.", true);
  const duplicate = duplicateFor(audit);
  if (duplicate && !confirm(`Possible duplicate: case ${duplicate.caseId || ""} already exists. Submit anyway?`)) return;
  if (audit.status !== "Submitted") audit.submittedAt = new Date().toISOString();
  audit.status = "Submitted";
  recordHistory(audit);
  state.editUnlocked = false;
  await saveCurrent();
  toast(audit.lastEditedBy === state.user.username ? "Case submitted and queued for sync." : "Case saved.");
  if (state.prefs.autoNext) findNextPending();
  renderAll();
}

async function importFile(file) {
  try {
    const imported = await importChatFile(file, state.user.username);
    const existing = new Set(visibleAudits().map(audit => String(audit.caseId || "").trim().toLowerCase()).filter(Boolean));
    const duplicates = imported.filter(audit => audit.caseId && existing.has(audit.caseId.trim().toLowerCase())).length;
    if (duplicates && !confirm(`${duplicates} imported case(s) have IDs already in this deck. Add them anyway?`)) return;
    imported.forEach(audit => { audit.owner = state.user.username; state.audits.unshift(audit); recordHistory(audit); });
    for (const audit of imported) {
      audit.lastEditedBy = state.user.username;
      await store.saveAudit(audit);
      await store.queueAudit(audit);
    }
    state.activeUid = imported[0]?.uid || state.activeUid;
    setPage("review");
    renderAll();
    toast(`Loaded ${imported.length} case${imported.length === 1 ? "" : "s"}.`);
    if (navigator.onLine) syncQueue();
  } catch (error) {
    toast(`Could not load file: ${error.message}`, true);
  }
}

function setResult(field, value) {
  const audit = currentAudit();
  if (!audit || (audit.status === "Submitted" && !state.editUnlocked)) return;
  audit[field] = value;
  renderForm(audit);
  scheduleSave();
}

async function copyText(value) {
  if (!value) return toast("Nothing to copy.", true);
  try {
    await navigator.clipboard.writeText(value);
    toast("Copied to clipboard.");
  } catch {
    toast("Clipboard permission was not granted.", true);
  }
}

function summaryText(audit) {
  return [`Case ID: ${audit.caseId}`, `Genex ID: ${audit.genexId}`, `MSISDN: ${audit.msisdn}`, `Topic: ${audit.topic}`, `Sub topic: ${audit.subTopic}`].filter(line => !line.endsWith(": ")).join("\n");
}

function insertComment(text) {
  const audit = currentAudit();
  if (!audit) return toast("Select a case first.", true);
  if (audit.status === "Submitted" && !state.editUnlocked) return toast("Click Edit submitted before changing this case.", true);
  audit.qaComment = [audit.qaComment, text].filter(Boolean).join(audit.qaComment ? "\n" : "");
  const item = state.comments.find(comment => comment.text === text);
  if (item) item.category = item.category || text.split(":")[0];
  state.prefs.recent = [text, ...(state.prefs.recent || []).filter(value => value !== text)].slice(0, 12);
  $("#qaComment").value = audit.qaComment;
  audit.accuracyPct = accuracy(audit.qaComment);
  scheduleSave();
  store.setMeta(`prefs:${state.user.username}`, state.prefs);
  setPage("review");
  renderAll();
}

function renderMasterPageRefresh() {
  renderMaster();
}

function backupData() {
  return {
    v: 8, app: "QA Audit Desk", at: new Date().toISOString(), cases: visibleAudits(),
    hist: state.hist, events: state.events, master: { rows: state.master }, myAgents: state.myAgents,
    lib: state.comments, prefs: { auto: state.prefs.autoNext, dTarget: state.prefs.dailyTarget, shiftStart: state.prefs.shiftStart, shiftEnd: state.prefs.shiftEnd },
    theme: state.prefs.theme
  };
}

function downloadBackup() {
  const json = JSON.stringify(backupData(), null, 2);
  downloadBlob(new Blob([json], { type: "application/json" }), `QA_backup_${today()}.json`);
  toast("JSON backup downloaded.");
}

async function restoreBackup(file) {
  try {
    const data = JSON.parse(await file.text());
    if (!data || !Array.isArray(data.cases)) throw new Error("This JSON does not contain a cases array.");
    if (!confirm(`Restore ${data.cases.length} cases from backup? Existing cases will be kept and matching uids replaced.`)) return;
    const restored = data.cases.map(item => {
      const audit = makeAudit(item, state.user.username);
      audit.owner = state.user.username;
      audit.lastEditedBy = state.user.username;
      return audit;
    });
    const byUid = new Map(state.audits.map(audit => [audit.uid, audit]));
    restored.forEach(audit => byUid.set(audit.uid, audit));
    state.audits = [...byUid.values()];
    for (const audit of restored) {
      await store.saveAudit(audit);
      await store.queueAudit(audit);
    }
    if (Array.isArray(data.lib)) state.comments = data.lib.map(item => {
      if (typeof item === "string") return { category: item.split(":")[0], text: item };
      return { category: item.category || item.c || "", text: item.text || item.t || "" };
    }).filter(item => item.text);
    if (data.master) state.master = Array.isArray(data.master) ? data.master : data.master.rows || [];
    if (data.prefs) state.prefs = { ...state.prefs, dailyTarget: Number(data.prefs.dTarget) || state.prefs.dailyTarget, autoNext: !!data.prefs.auto, shiftStart: data.prefs.shiftStart || state.prefs.shiftStart, shiftEnd: data.prefs.shiftEnd || state.prefs.shiftEnd };
    if (data.hist && !Array.isArray(data.hist)) state.hist = { ...state.hist, ...data.hist };
    if (Array.isArray(data.events)) state.events = data.events;
    if (Array.isArray(data.myAgents)) state.myAgents = [...new Set(data.myAgents.filter(name => typeof name === "string" && name.trim()).map(name => name.trim()))];
    restored.forEach(recordHistory);
    await store.setMeta(`comments:${state.user.username}`, state.comments);
    await store.setMeta(`master:${state.user.username}`, state.master);
    await store.setMeta(`history:${state.user.username}`, state.hist);
    await store.setMeta(`agents:${state.user.username}`, state.myAgents);
    await store.setMeta(`prefs:${state.user.username}`, state.prefs);
    state.activeUid = restored[0]?.uid || state.activeUid;
    renderAll();
    toast(`Restored ${restored.length} cases. Changes are queued for sync.`);
    if (navigator.onLine) syncQueue();
  } catch (error) {
    toast(`Restore failed: ${error.message}`, true);
  } finally {
    $("#restoreFile").value = "";
  }
}

async function selectBackupFolder() {
  if (isMobile || typeof window.showDirectoryPicker !== "function") return toast("Folder backup is not supported on this device. Download a JSON backup instead.", true);
  try {
    state.backupHandle = await window.showDirectoryPicker({ mode: "readwrite" });
    await store.setMeta("backupHandle", state.backupHandle);
    state.backupPermission = "granted";
    await writeFolderBackup();
    renderSettings();
  } catch (error) {
    if (error.name !== "AbortError") toast(`Could not access backup folder: ${error.message}`, true);
  }
}

async function resumeBackupFolder() {
  if (!state.backupHandle) return selectBackupFolder();
  try {
    state.backupPermission = await state.backupHandle.requestPermission({ mode: "readwrite" });
    if (state.backupPermission !== "granted") throw new Error("Folder access was not granted.");
    await writeFolderBackup();
    renderSettings();
    toast("Backup folder access restored.");
  } catch (error) {
    state.backupPermission = "denied";
    renderSettings();
    toast(error.message, true);
  }
}

async function writeFolderBackup() {
  if (!state.backupHandle || state.backupPermission !== "granted") return;
  try {
    const handle = await state.backupHandle.getFileHandle(`QA_backup_${today()}.json`, { create: true });
    const writer = await handle.createWritable();
    await writer.write(JSON.stringify(backupData(), null, 2));
    await writer.close();
    toast("Automatic folder backup saved.");
  } catch (error) {
    state.backupPermission = "prompt";
    toast(`Folder backup failed: ${error.message}`, true);
  }
}

function scheduleFolderBackup() {
  if (!state.prefs.autoBackup || isMobile || state.backupPermission !== "granted") return;
  clearTimeout(state.backupTimer);
  state.backupTimer = setTimeout(() => writeFolderBackup(), 1500);
}

function addComment() {
  const category = prompt(`Category (${CATEGORIES.join(", ")}):`, CATEGORIES[0]);
  if (category === null) return;
  const text = prompt("Comment text (include the category prefix, e.g. Warm Greetings: …):");
  if (text === null || !text.trim()) return;
  state.comments.unshift({ category: category.trim(), text: text.trim() });
  saveComments().then(() => { renderComments(); toast("Comment added."); });
}

function openUserDialog(mode, username = "") {
  state.pendingUserMode = mode;
  $("#userDialogTitle").textContent = mode === "reset" ? `Reset password for ${username}` : "Add user";
  $("#userDialogName").value = username;
  $("#userDialogName").readOnly = mode === "reset";
  $("#userRoleLabel").hidden = mode === "reset";
  $("#userDialogPassword").value = "";
  $("#userDialog").showModal();
}

async function saveUserDialog(event) {
  event.preventDefault();
  if (event.submitter?.value === "cancel") return $("#userDialog").close();
  const username = $("#userDialogName").value.trim();
  const password = $("#userDialogPassword").value;
  const role = $("#userDialogRole").value;
  $("#userDialogPassword").value = "";
  try {
    if (state.pendingUserMode === "reset") await api.request("user_reset", { username, password });
    else await api.request("user_add", { username, password, role });
    $("#userDialog").close();
    toast(state.pendingUserMode === "reset" ? "Password reset; existing sessions were revoked." : "User created.");
    if (state.pendingUserMode === "reset" && username.toLowerCase() === state.user.username.toLowerCase()) {
      api.clearToken();
      state.user = null;
      return showLogin("Your password was reset. Sign in again.");
    }
    await renderUsers();
  } catch (error) {
    toast(error.message, true);
  }
}

async function handleUserAction(event) {
  const reset = event.target.closest("[data-user-reset]");
  const disable = event.target.closest("[data-user-disable]");
  if (reset) openUserDialog("reset", reset.dataset.userReset);
  if (disable) {
    const username = disable.dataset.userDisable, disabled = disable.dataset.disabled !== "true";
    if (!confirm(`${disabled ? "Disable" : "Enable"} ${username}?`)) return;
    try {
      await api.request("user_disable", { username, disabled });
      toast(`User ${disabled ? "disabled" : "enabled"}.`);
      if (disabled && username.toLowerCase() === state.user.username.toLowerCase()) {
        api.clearToken();
        state.user = null;
        return showLogin("Your account was disabled.");
      }
      await renderUsers();
    } catch (error) { toast(error.message, true); }
  }
}

async function handleBootstrap(event) {
  event.preventDefault();
  if (event.submitter?.value === "cancel") return $("#bootstrapDialog").close();
  const values = { bootstrapKey: $("#bootstrapKey").value, username: $("#bootstrapUser").value.trim(), password: $("#bootstrapPass").value };
  $("#bootstrapPass").value = "";
  $("#bootstrapKey").value = "";
  try {
    const result = await api.request("bootstrap", values, "");
    $("#bootstrapDialog").close();
    $("#loginUser").value = result.user.username;
    toast("Administrator created. Sign in with the new account.");
  } catch (error) {
    $("#loginStatus").textContent = error.message;
  }
}

function renderAutocomplete() {
  const agents = [...new Set([...visibleAudits().map(audit => audit.genexId), ...state.myAgents].filter(Boolean))].sort();
  $("#agentOptions").innerHTML = agents.map(agent => `<option value="${escapeHTML(agent)}"></option>`).join("");
}

function setMobilePane(id) {
  state.mobilePane = id;
  $$(".pane").forEach(pane => pane.classList.toggle("mobile-active", pane.id === id));
  $$(".bottom-nav button").forEach(button => button.classList.toggle("active", button.dataset.mobilePane === id));
}

async function handleLogin(event) {
  event.preventDefault();
  const username = $("#loginUser").value.trim(), password = $("#loginPass").value;
  $("#loginPass").value = "";
  $("#loginStatus").textContent = "Signing in…";
  try {
    const result = await api.request("login", { username, password }, "");
    api.setToken(result.token);
    await store.setMeta("lastUser", result.user);
    await loadAccount(result.user);
  } catch (error) {
    $("#loginStatus").textContent = error.message;
  }
}

async function restoreSession() {
  const token = api.getToken();
  if (!token) return showLogin();
  try {
    const result = await api.request("session_me");
    await loadAccount(result.user);
  } catch (error) {
    const cachedUser = await store.getMeta("lastUser");
    const networkFailure = /backend unavailable|not JSON|failed to fetch/i.test(error.message);
    if ((!navigator.onLine || networkFailure) && cachedUser) {
      await loadAccount(cachedUser);
      syncMessage("Offline · local work will sync when connected", "idle");
      return;
    }
    if (/session expired|disabled|sign in again/i.test(error.message)) api.clearToken();
    showLogin(error.message);
  }
}

function bindEvents() {
  $("#apiUrl").value = api.getEndpoint();
  $("#saveApiUrl").addEventListener("click", () => {
    const value = $("#apiUrl").value.trim();
    if (!api.validEndpoint(value)) return $("#loginStatus").textContent = "Enter the full Apps Script Web App URL ending in /exec.";
    api.setEndpoint(value);
    $("#loginStatus").textContent = "Backend URL saved on this browser.";
  });
  $("#loginForm").addEventListener("submit", handleLogin);
  $("#bootstrapOpen").addEventListener("click", () => $("#bootstrapDialog").showModal());
  $("#bootstrapForm").addEventListener("submit", handleBootstrap);
  $("#userForm").addEventListener("submit", saveUserDialog);
  $("#signOut").addEventListener("click", async () => {
    for (const [targetUid, timer] of state.saveTimers) {
      clearTimeout(timer);
      state.saveTimers.delete(targetUid);
      await saveCurrent(targetUid);
    }
    try { await api.request("logout"); }
    catch (error) { syncMessage(`Signed out locally; server session expires automatically. ${error.message}`, "error"); }
    api.clearToken(); state.user = null; state.audits = []; state.activeUid = ""; showLogin("Signed out. Offline changes remain queued on this device.");
  });
  $$(".nav-link").forEach(button => button.addEventListener("click", () => setPage(button.dataset.page)));
  $$(".bottom-nav button").forEach(button => button.addEventListener("click", () => setMobilePane(button.dataset.mobilePane)));
  $("#caseList").addEventListener("click", event => {
    const button = event.target.closest("[data-case-uid]");
    if (!button) return;
    state.activeUid = button.dataset.caseUid; state.editUnlocked = false; renderReview();
  });
  $("#caseSearch").addEventListener("input", renderReview);
  $("#newCase").addEventListener("click", () => addCase());
  $("#addChatFile").addEventListener("click", () => $("#chatFile").click());
  $("#chatFile").addEventListener("change", event => { if (event.target.files[0]) importFile(event.target.files[0]); event.target.value = ""; });
  $$("[data-field]").forEach(input => input.addEventListener("input", () => editField(input)));
  $("#qaComment").addEventListener("input", () => {
    const audit = currentAudit();
    if (!audit || (audit.status === "Submitted" && !state.editUnlocked)) return;
    audit.qaComment = $("#qaComment").value; audit.accuracyPct = accuracy(audit.qaComment); updateMetrics(audit); scheduleSave();
  });
  $$(".results-grid").forEach(group => group.addEventListener("click", event => {
    const button = event.target.closest("[data-result]");
    if (button) setResult(button.dataset.result, button.dataset.value);
  }));
  $("#submitCase").addEventListener("click", () => submitCase().catch(error => toast(error.message, true)));
  $("#editCase").addEventListener("click", () => { state.editUnlocked = true; renderForm(); $("#qaComment").focus(); });
  $("#saveDraft").addEventListener("click", () => saveCurrent().then(() => toast("Draft saved and queued for sync.")).catch(error => toast(error.message, true)));
  $("#quickCopy").addEventListener("click", () => copyText(summaryText(currentAudit() || {})));
  $("#copyComment").addEventListener("click", () => copyText(currentAudit()?.qaComment || ""));
  $("#pinComment").addEventListener("click", () => {
    const text = currentAudit()?.qaComment;
    if (!text) return;
    state.prefs.pinned = state.prefs.pinned.includes(text) ? state.prefs.pinned.filter(item => item !== text) : [text, ...state.prefs.pinned];
    store.setMeta(`prefs:${state.user.username}`, state.prefs);
    toast(state.prefs.pinned.includes(text) ? "Comment pinned." : "Comment unpinned.");
  });
  $("#commentPicker").addEventListener("click", () => setPage("comments"));
  $("#commentsPage").addEventListener("click", event => {
    const insert = event.target.closest("[data-insert-comment]");
    const copy = event.target.closest("[data-copy-library]");
    const pin = event.target.closest("[data-pin-library]");
    const list = sortedComments();
    if (insert) insertComment(list[Number(insert.dataset.insertComment)].text);
    if (copy) copyText(list[Number(copy.dataset.copyLibrary)].text);
    if (pin) {
      const text = list[Number(pin.dataset.pinLibrary)].text;
      state.prefs.pinned = state.prefs.pinned.includes(text) ? state.prefs.pinned.filter(item => item !== text) : [text, ...state.prefs.pinned];
      store.setMeta(`prefs:${state.user.username}`, state.prefs).then(renderComments);
    }
    if (event.target.closest("#addComment")) addComment();
  });
  $("#historyForCase").addEventListener("click", () => setPage("history"));
  $("#exportExcel").addEventListener("click", () => {
    const audits = visibleAudits();
    downloadBlob(makeWorkbook(audits), `QA_Audit_Report_${today()}.xlsx`);
    toast("Excel report exported.");
  });
  $("#backupButton").addEventListener("click", downloadBackup);
  $("#restoreButton").addEventListener("click", () => $("#restoreFile").click());
  $("#restoreFile").addEventListener("change", event => { if (event.target.files[0]) restoreBackup(event.target.files[0]); });
  $("#usersPage").addEventListener("click", event => {
    if (event.target.closest("#addUser")) openUserDialog("add");
    handleUserAction(event);
  });
  $("#agentsPage").addEventListener("click", async event => {
    if (!event.target.closest("#addAgent")) return;
    const name = prompt("Agent / Genex ID:");
    if (!name || !name.trim()) return;
    const normalized = name.trim();
    if (!state.myAgents.includes(normalized)) state.myAgents.push(normalized);
    await store.setMeta(`agents:${state.user.username}`, state.myAgents);
    renderAgents(); renderAutocomplete(); toast("Agent added.");
  });
  $("#masterPage").addEventListener("change", async event => {
    if (event.target.id !== "masterFile" || !event.target.files[0]) return;
    try {
      const file = event.target.files[0];
      if (file.name.toLowerCase().endsWith(".json")) {
        const parsed = JSON.parse(await file.text());
        state.master = parsed.rows || parsed;
      } else if (file.name.toLowerCase().endsWith(".xlsx")) {
        state.master = await parseXlsx(await file.arrayBuffer());
      } else state.master = parseCsv(await file.text());
      await store.setMeta(`master:${state.user.username}`, state.master);
      renderMasterPageRefresh();
      toast(`Master report loaded (${state.master.length} rows).`);
    } catch (error) { toast(`Master report failed: ${error.message}`, true); }
  });
  $("#settingsPage").addEventListener("click", async event => {
    if (event.target.closest("#savePrefs")) {
      state.prefs.dailyTarget = Math.max(1, Number($("#dailyTarget").value) || DEFAULT_PREFS.dailyTarget);
      state.prefs.shiftStart = $("#shiftStart").value || DEFAULT_PREFS.shiftStart;
      state.prefs.shiftEnd = $("#shiftEnd").value || DEFAULT_PREFS.shiftEnd;
      state.prefs.autoNext = $("#autoNext").checked;
      await store.setMeta(`prefs:${state.user.username}`, state.prefs);
      renderSettings(); toast("Workflow settings saved.");
    }
    if (event.target.closest("#saveAppearance")) {
      state.prefs.theme = $("#themeSetting").value;
      state.prefs.accent = $("#accentSetting").value;
      document.documentElement.dataset.theme = state.prefs.theme;
      document.documentElement.style.setProperty("--accent", state.prefs.accent);
      await store.setMeta(`prefs:${state.user.username}`, state.prefs);
      toast("Appearance updated.");
    }
    if (event.target.closest("#chooseBackupFolder")) await selectBackupFolder();
    if (event.target.closest("#resumeBackupFolder")) await resumeBackupFolder();
  });
  $("#settingsPage").addEventListener("change", async event => {
    if (event.target.id === "autoBackup") {
      state.prefs.autoBackup = event.target.checked && !isMobile;
      await store.setMeta(`prefs:${state.user.username}`, state.prefs);
      if (state.prefs.autoBackup && !state.backupHandle) {
        await selectBackupFolder();
        if (!state.backupHandle) {
          state.prefs.autoBackup = false;
          await store.setMeta(`prefs:${state.user.username}`, state.prefs);
        }
      }
      renderSettings();
    }
  });
  document.addEventListener("keydown", handleShortcuts);
  window.addEventListener("online", () => syncQueue());
  window.addEventListener("offline", () => syncQueue());
  setInterval(() => { if (state.user) syncQueue(); }, 120000);
}

function handleShortcuts(event) {
  if (!state.user) return;
  if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "c") {
    event.preventDefault(); copyText(summaryText(currentAudit() || {})); return;
  }
  if (!event.altKey) return;
  if (event.key.toLowerCase() === "c") { event.preventDefault(); copyText(summaryText(currentAudit() || {})); return; }
  if (event.key === "ArrowRight") { event.preventDefault(); findNextPending(); }
  else if (event.key === "ArrowLeft") {
    event.preventDefault();
    const audits = visibleAudits(), index = audits.findIndex(audit => audit.uid === state.activeUid);
    if (audits.length) { state.activeUid = audits[(index - 1 + audits.length) % audits.length].uid; state.editUnlocked = false; renderReview(); }
  } else if (event.key === "Enter") { event.preventDefault(); submitCase().catch(error => toast(error.message, true)); }
  else if (/^[1-6]$/.test(event.key)) {
    event.preventDefault();
    const n = Number(event.key) - 1, fields = ["ce", "ce", "nonCe", "nonCe", "rtc", "rtc"];
    setResult(fields[n], n % 2 === 0 ? "Pass" : "Fail");
  }
}

async function registerPwa() {
  if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
    try { await navigator.serviceWorker.register("./sw.js", { scope: "./" }); }
    catch (error) { console.error("Service worker registration failed", error); }
  }
}

async function initialize() {
  bindEvents();
  renderAutocomplete();
  await registerPwa();
  await restoreSession();
  window.addEventListener("storage", event => {
    if (event.key === "qa-audit-session-token" && !event.newValue) showLogin("Signed out in another tab.");
  });
}

initialize().catch(error => {
  showLogin(`Startup failed: ${error.message}`);
});
