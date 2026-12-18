const SHEETS = {
  Users: ["username", "role", "salt", "passwordHash", "disabled", "createdAt", "updatedAt", "resetRequired"],
  Audits: ["uid", "user", "createdAt", "updatedAt", "lastEditedBy", "caseId", "genexId", "msisdn", "topic", "subTopic", "ce", "nonCe", "rtc", "qaComment", "evaluationDate", "accuracyPct", "status", "submittedAt", "chatJson"],
  ActivityLog: ["timestamp", "actor", "role", "action", "uid", "details"]
};
const SESSION_TTL_SECONDS = 8 * 60 * 60;

function doPost(event) {
  try {
    const body = JSON.parse(event && event.postData && event.postData.contents || "{}");
    const result = dispatch_(body);
    return json_({ ok: true, ...result });
  } catch (error) {
    return json_({ ok: false, error: error && error.message || "Request failed." });
  }
}

function doGet() {
  return json_({ ok: true, service: "QA Audit Desk API" });
}

function setupWorkbook() {
  ensureSheets_();
}

function dispatch_(body) {
  switch (String(body.action || "")) {
    case "bootstrap": return bootstrap_(body);
    case "login": return login_(body);
    case "logout": return logout_(body.token);
    case "session_me": return { user: publicUser_(requireSession_(body.token)) };
    case "audit_list": return { audits: listAudits_(requireSession_(body.token)) };
    case "audit_upsert": return { audit: upsertAudit_(requireSession_(body.token), body.audit) };
    case "activity_list": return { events: listActivity_(requireSession_(body.token)) };
    case "user_list": return { users: listUsers_(requireAdmin_(body.token)) };
    case "user_add": return { user: addUser_(requireAdmin_(body.token), body) };
    case "user_disable": return { user: disableUser_(requireAdmin_(body.token), body.username, body.disabled !== false) };
    case "user_reset": return { user: resetUser_(requireAdmin_(body.token), body.username, body.password) };
    default: throw new Error("Unknown request.");
  }
}

function json_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

function spreadsheet_() {
  const id = PropertiesService.getScriptProperties().getProperty("SPREADSHEET_ID");
  const spreadsheet = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
  if (!spreadsheet) throw new Error("Bind this script to the audit spreadsheet or set SPREADSHEET_ID in Script Properties.");
  return spreadsheet;
}

function ensureSheets_() {
  const spreadsheet = spreadsheet_();
  Object.keys(SHEETS).forEach(name => {
    let sheet = spreadsheet.getSheetByName(name);
    if (!sheet) sheet = spreadsheet.insertSheet(name);
    const headers = SHEETS[name];
    if (sheet.getLastRow() === 0) sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    else {
      const current = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), headers.length)).getValues()[0];
      if (headers.some((header, index) => current[index] !== header)) throw new Error(`Unexpected columns in the ${name} sheet.`);
    }
  });
  return spreadsheet;
}

function sheet_(name) {
  const spreadsheet = ensureSheets_();
  return spreadsheet.getSheetByName(name);
}

function rows_(name) {
  const sheet = sheet_(name);
  if (sheet.getLastRow() < 2) return [];
  return sheet.getRange(2, 1, sheet.getLastRow() - 1, SHEETS[name].length).getValues();
}

function records_(name) {
  const headers = SHEETS[name];
  return rows_(name).map((values, index) => {
    const record = {};
    headers.forEach((header, column) => { record[header] = values[column]; });
    record._row = index + 2;
    return record;
  });
}

function username_(value) {
  const username = String(value || "").trim();
  if (!/^[A-Za-z0-9._-]{3,40}$/.test(username)) throw new Error("Username must be 3–40 letters, numbers, dots, underscores or hyphens.");
  return username;
}

function userByName_(username) {
  const normalized = String(username || "").toLowerCase();
  return records_("Users").find(user => String(user.username).toLowerCase() === normalized) || null;
}

function publicUser_(user) {
  return { username: user.username, role: user.role, resetRequired: user.resetRequired === true || user.resetRequired === "TRUE" };
}

function digest_(text) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(text), Utilities.Charset.UTF_8)
    .map(byte => (byte + 256).toString(16).slice(-2)).join("");
}

function sheetText_(value) {
  const text = String(value == null ? "" : value);
  return /^[\s\uFEFF]*[=+\-@]/.test(text) ? `'${text}` : text;
}

function readSheetText_(value) {
  return typeof value === "string" && /^'[\s\uFEFF]*[=+\-@]/.test(value) ? value.slice(1) : value;
}

function newSalt_() {
  return `${Utilities.getUuid()}-${Utilities.getUuid()}`;
}

function hashPassword_(password, salt) {
  return digest_(`${salt}|${password}`);
}

function validatePassword_(password) {
  const value = String(password || "");
  if (value.length < 12 || value.length > 200) throw new Error("Password must be between 12 and 200 characters.");
  return value;
}

function createUser_(username, role, password, resetRequired) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    return appendUser_(username, role, password, resetRequired);
  } finally {
    lock.releaseLock();
  }
}

function appendUser_(username, role, password, resetRequired) {
  const normalized = username_(username);
  if (userByName_(normalized)) throw new Error("That username already exists.");
  if (role !== "Admin" && role !== "QA") throw new Error("Role must be Admin or QA.");
  const secret = validatePassword_(password);
  const now = new Date().toISOString();
  const salt = newSalt_();
  const sheet = sheet_("Users");
  sheet.appendRow([normalized, role, salt, hashPassword_(secret, salt), false, now, now, !!resetRequired]);
  return { username: normalized, role, disabled: false, createdAt: now, updatedAt: now, resetRequired: !!resetRequired };
}

function bootstrap_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
  const properties = PropertiesService.getScriptProperties();
  const key = properties.getProperty("BOOTSTRAP_KEY");
  if (!key || !body.bootstrapKey || !constantEquals_(String(body.bootstrapKey), key)) throw new Error("Invalid bootstrap key.");
  if (records_("Users").length) throw new Error("Bootstrap is closed because a user already exists.");
  const user = appendUser_(body.username, "Admin", body.password, false);
  properties.deleteProperty("BOOTSTRAP_KEY");
  logActivity_(user.username, "Admin", "bootstrap", "", "First administrator created");
  return { user };
  } finally {
    lock.releaseLock();
  }
}

function constantEquals_(left, right) {
  if (left.length !== right.length) return false;
  let mismatch = 0;
  for (let i = 0; i < left.length; i++) mismatch |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return mismatch === 0;
}

function login_(body) {
  const username = String(body.username || "").trim();
  const throttle = CacheService.getScriptCache();
  const throttleKey = `login_${digest_(username.toLowerCase()).slice(0, 32)}`;
  if (Number(throttle.get(throttleKey) || 0) >= 8) throw new Error("Too many login attempts. Try again in a few minutes.");
  const user = userByName_(username);
  const valid = user && user.disabled !== true && user.disabled !== "TRUE" &&
    constantEquals_(hashPassword_(String(body.password || ""), String(user.salt)), String(user.passwordHash));
  if (!valid) {
    throttle.put(throttleKey, String(Number(throttle.get(throttleKey) || 0) + 1), 300);
    throw new Error("Invalid username or password.");
  }
  throttle.remove(throttleKey);
  const token = `${Utilities.getUuid()}${Utilities.getUuid()}`.replace(/-/g, "");
  const expiresAt = Date.now() + SESSION_TTL_SECONDS * 1000;
  const sessionKey = `session_${digest_(token)}`;
  PropertiesService.getScriptProperties().setProperty(sessionKey, JSON.stringify({ username: user.username, userUpdatedAt: user.updatedAt, expiresAt }));
  cleanupSessions_();
  logActivity_(user.username, user.role, "login", "", "Signed in");
  return { token, expiresAt, user: publicUser_(user) };
}

function cleanupSessions_() {
  const properties = PropertiesService.getScriptProperties();
  const all = properties.getProperties();
  Object.keys(all).filter(key => key.indexOf("session_") === 0).forEach(key => {
    try {
      if (JSON.parse(all[key]).expiresAt < Date.now()) properties.deleteProperty(key);
    } catch (error) {
      properties.deleteProperty(key);
    }
  });
}

function requireSession_(token) {
  if (!token || String(token).length < 32) throw new Error("Session expired. Sign in again.");
  const properties = PropertiesService.getScriptProperties();
  const key = `session_${digest_(token)}`;
  let session;
  try { session = JSON.parse(properties.getProperty(key) || "null"); } catch (error) { session = null; }
  if (!session || session.expiresAt < Date.now()) {
    properties.deleteProperty(key);
    throw new Error("Session expired. Sign in again.");
  }
  const user = userByName_(session.username);
  if (!user || user.disabled === true || user.disabled === "TRUE") {
    properties.deleteProperty(key);
    throw new Error("This account is disabled.");
  }
  if (session.userUpdatedAt !== user.updatedAt) {
    properties.deleteProperty(key);
    throw new Error("Session expired. Sign in again.");
  }
  return { username: user.username, role: user.role, expiresAt: session.expiresAt };
}

function requireAdmin_(token) {
  const user = requireSession_(token);
  if (user.role !== "Admin") throw new Error("Administrator access is required.");
  return user;
}

function logout_(token) {
  if (token) PropertiesService.getScriptProperties().deleteProperty(`session_${digest_(token)}`);
  return { loggedOut: true };
}

function auditObject_(record) {
  let chat = [];
  try { chat = JSON.parse(record.chatJson || "[]"); } catch (error) { chat = []; }
  return {
    uid: record.uid, owner: record.user, createdAt: record.createdAt, updatedAt: record.updatedAt,
    lastEditedBy: record.lastEditedBy, caseId: readSheetText_(record.caseId), genexId: readSheetText_(record.genexId), msisdn: readSheetText_(record.msisdn),
    topic: readSheetText_(record.topic), subTopic: readSheetText_(record.subTopic), ce: record.ce, nonCe: record.nonCe, rtc: record.rtc,
    qaComment: readSheetText_(record.qaComment), evaluationDate: readSheetText_(record.evaluationDate), accuracyPct: Number(record.accuracyPct) || 0,
    status: record.status, submittedAt: record.submittedAt, chat
  };
}

function listAudits_(user) {
  return records_("Audits").filter(row => user.role === "Admin" || row.user === user.username).map(auditObject_);
}

function upsertAudit_(user, audit) {
  if (!audit || typeof audit !== "object") throw new Error("Audit data is required.");
  const uid = String(audit.uid || "").trim();
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(uid)) throw new Error("Invalid case uid.");
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
  const sheet = sheet_("Audits"), rows = records_("Audits");
  const existing = rows.find(row => row.uid === uid);
  if (existing && user.role !== "Admin" && existing.user !== user.username) throw new Error("You can only edit your own audits.");
  const owner = existing ? existing.user : user.username;
  const now = new Date().toISOString();
  const submittedAt = audit.status === "Submitted" ? (existing && existing.submittedAt || audit.submittedAt || now) : "";
  const chatJson = JSON.stringify(Array.isArray(audit.chat) ? audit.chat : []);
  if (chatJson.length > 45000) throw new Error("Chat transcript is too large to sync. Trim it and retry.");
  const record = [
    uid, owner, existing ? existing.createdAt : now, now, user.username,
    sheetText_(String(audit.caseId || "").slice(0, 300)), sheetText_(String(audit.genexId || "").slice(0, 300)),
    sheetText_(String(audit.msisdn || "").slice(0, 100)), sheetText_(String(audit.topic || "").slice(0, 300)),
    sheetText_(String(audit.subTopic || "").slice(0, 300)), ["Pass", "Fail"].includes(audit.ce) ? audit.ce : "",
    ["Pass", "Fail"].includes(audit.nonCe) ? audit.nonCe : "", ["Pass", "Fail"].includes(audit.rtc) ? audit.rtc : "",
    sheetText_(String(audit.qaComment || "").slice(0, 30000)), sheetText_(String(audit.evaluationDate || "").slice(0, 20)),
    Math.max(0, Math.min(100, Number(audit.accuracyPct) || 0)),
    audit.status === "Submitted" ? "Submitted" : "Pending", submittedAt, chatJson
  ];
  if (existing) sheet.getRange(existing._row, 1, 1, record.length).setValues([record]);
  else sheet.appendRow(record);
  logActivity_(user.username, user.role, existing ? "audit_update" : "audit_create", uid, `Saved case ${record[5] || uid}`);
  return auditObject_(records_("Audits").find(row => row.uid === uid));
  } finally {
    lock.releaseLock();
  }
}

function listUsers_(user) {
  return records_("Users").map(row => ({
    username: row.username, role: row.role, disabled: row.disabled === true || row.disabled === "TRUE",
    createdAt: row.createdAt, updatedAt: row.updatedAt,
    resetRequired: row.resetRequired === true || row.resetRequired === "TRUE"
  }));
}

function addUser_(actor, body) {
  const user = createUser_(body.username, body.role || "QA", body.password, false);
  logActivity_(actor.username, actor.role, "user_add", "", `Added ${user.role} ${user.username}`);
  return user;
}

function updateUser_(username, updater) {
  const user = userByName_(username);
  if (!user) throw new Error("User not found.");
  updater(user);
  user.updatedAt = new Date().toISOString();
  const values = SHEETS.Users.map(header => user[header]);
  sheet_("Users").getRange(user._row, 1, 1, values.length).setValues([values]);
  return user;
}

function disableUser_(actor, username, disabled) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
  const normalized = username_(username);
  const target = userByName_(normalized);
  if (!target) throw new Error("User not found.");
  if (disabled && target.role === "Admin" && !target.disabled && records_("Users").filter(user => user.role === "Admin" && user.disabled !== true && user.disabled !== "TRUE").length < 2) {
    throw new Error("The last active administrator cannot be disabled.");
  }
  const result = updateUser_(normalized, user => { user.disabled = !!disabled; });
  logActivity_(actor.username, actor.role, disabled ? "user_disable" : "user_enable", "", `${disabled ? "Disabled" : "Enabled"} ${normalized}`);
  return { username: result.username, role: result.role, disabled: !!disabled, updatedAt: result.updatedAt };
  } finally {
    lock.releaseLock();
  }
}

function resetUser_(actor, username, password) {
  const normalized = username_(username);
  const secret = validatePassword_(password);
  const result = updateUser_(normalized, user => {
    user.salt = newSalt_();
    user.passwordHash = hashPassword_(secret, user.salt);
    user.resetRequired = true;
  });
  revokeSessions_(normalized);
  logActivity_(actor.username, actor.role, "user_reset", "", `Reset password for ${normalized}`);
  return { username: result.username, role: result.role, updatedAt: result.updatedAt };
}

function revokeSessions_(username) {
  const properties = PropertiesService.getScriptProperties();
  const all = properties.getProperties();
  Object.keys(all).filter(key => key.indexOf("session_") === 0).forEach(key => {
    try {
      if (JSON.parse(all[key]).username.toLowerCase() === username.toLowerCase()) properties.deleteProperty(key);
    } catch (error) {
      properties.deleteProperty(key);
    }
  });
}

function listActivity_(user) {
  return records_("ActivityLog").filter(row => user.role === "Admin" || row.actor === user.username)
    .slice(-500).reverse().map(row => ({
      timestamp: row.timestamp, actor: row.actor, role: row.role, action: row.action, uid: row.uid, details: row.details
    }));
}

function logActivity_(actor, role, action, uid, details) {
  sheet_("ActivityLog").appendRow([new Date().toISOString(), actor, role, action, uid || "", sheetText_(String(details || "").slice(0, 500))]);
}
