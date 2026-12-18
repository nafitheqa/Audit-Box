export const CATEGORIES = [
  "Warm Greetings",
  "Acknowledgment & Understanding",
  "Effective Communication",
  "Attentive Interaction",
  "Time/ Hold management",
  "Personalization",
  "Emotional & Courteous Approach",
  "Closing Courtesy"
];

export function uid() {
  return crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function today() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function makeAudit(source = {}, owner = "") {
  const resultValue = value => /^pass$/i.test(String(value || "")) ? "Pass" : /^fail$/i.test(String(value || "")) ? "Fail" : "";
  const audit = {
    uid: source.uid || uid(),
    owner: source.owner || owner,
    caseId: source.caseId || source.case || "",
    genexId: source.genexId || source.genex || "",
    msisdn: source.msisdn || "",
    topic: source.topic || "",
    subTopic: source.subTopic || source.sub || "",
    ce: resultValue(source.ce),
    nonCe: resultValue(source.nonCe || source.nce),
    rtc: resultValue(source.rtc),
    qaComment: source.qaComment || source.qa || "",
    evaluationDate: String(source.evaluationDate || source.edate || today()).slice(0, 10),
    accuracyPct: Number.isFinite(Number(source.accuracyPct)) ? Number(source.accuracyPct) : accuracy(source.qaComment || source.qa || ""),
    status: String(source.status || "").toLowerCase() === "submitted" ? "Submitted" : "Pending",
    chat: normalizeChat(source.chat || source.transcript || ""),
    submittedAt: source.submittedAt || source.sat || "",
    createdAt: source.createdAt || "",
    updatedAt: source.updatedAt || "",
    lastEditedBy: source.lastEditedBy || ""
  };
  audit.accuracyPct = accuracy(audit.qaComment);
  return audit;
}

export function demarks(comment) {
  const lines = String(comment || "").split(/\r?\n/);
  return CATEGORIES.filter(category => lines.some(line => {
    const label = line.split(":")[0].trim().toLowerCase();
    return label === category.toLowerCase();
  })).length;
}

export function accuracy(comment) {
  return Math.max(0, Math.round((8 - demarks(comment)) * 10000 / 8) / 100);
}

export function normalizeChat(chat) {
  if (Array.isArray(chat)) return chat.map(item => {
    if (typeof item === "string") return { speaker: "Customer", text: item, time: "" };
    return { speaker: item.speaker || item.role || item.sender || "Customer", text: item.text || item.message || item.body || "", time: item.time || item.timestamp || "" };
  });
  if (chat && typeof chat === "object") return normalizeChat(chat.messages || chat.transcript || []);
  const text = String(chat || "").trim();
  if (!text) return [];
  return text.split(/\r?\n/).filter(Boolean).map(line => {
    const match = line.match(/^\s*(customer|agent|cm|user)\s*[:\-]\s*(.*)$/i);
    return { speaker: match ? match[1] : "Customer", text: match ? match[2] : line, time: "" };
  });
}

export function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  const source = String(text).replace(/^\uFEFF/, "");
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (char === '"' && quoted && source[i + 1] === '"') { cell += '"'; i++; }
    else if (char === '"') quoted = !quoted;
    else if (char === "," && !quoted) { row.push(cell); cell = ""; }
    else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && source[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += char;
  }
  row.push(cell);
  if (row.some(value => value !== "") || !rows.length) rows.push(row);
  return rows;
}

function headerKey(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

const HEADER_ALIASES = {
  caseId: ["caseid", "case", "ticketid", "id"],
  genexId: ["genexid", "genex", "agentid", "agent", "agentname"],
  msisdn: ["msisdn", "customerphone", "phonenumber", "mobile"],
  topic: ["topic", "category"],
  subTopic: ["subtopic", "subcategory", "sub"],
  ce: ["ce", "criticalerror"],
  nonCe: ["nonce", "noncriticalerror", "nce"],
  rtc: ["rtc", "righttopiccategory"],
  qaComment: ["qacomment", "qa", "comment"],
  evaluationDate: ["evaluationdate", "auditdate", "date", "edate"],
  status: ["auditstatus", "status"],
  chat: ["chat", "transcript", "conversation", "messages"],
  submittedAt: ["submittedat", "sat"]
};

function rowToAudit(row, headers, owner) {
  const values = {};
  const keys = headers.map(headerKey);
  for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
    const index = keys.findIndex(key => aliases.includes(key));
    if (index >= 0) values[field] = row[index] || "";
  }
  if (/^\d+(?:\.\d+)?$/.test(String(values.evaluationDate || ""))) {
    values.evaluationDate = new Date((Number(values.evaluationDate) - 25569) * 86400000).toISOString().slice(0, 10);
  }
  values.chat ||= row.map((value, index) => `${headers[index] || `Column ${index + 1}`}: ${value}`).join("\n");
  if (values.status.toLowerCase() === "submitted") values.status = "Submitted";
  return makeAudit(values, owner);
}

async function unzipXlsx(buffer) {
  const bytes = new Uint8Array(buffer), view = new DataView(buffer);
  let end = -1;
  for (let index = bytes.length - 22; index >= Math.max(0, bytes.length - 65557); index--) {
    if (view.getUint32(index, true) === 0x06054b50) { end = index; break; }
  }
  if (end < 0) throw new Error("This XLSX file has an invalid ZIP directory.");
  const count = view.getUint16(end + 10, true), directoryOffset = view.getUint32(end + 16, true), files = new Map();
  let position = directoryOffset;
  for (let index = 0; index < count; index++) {
    if (view.getUint32(position, true) !== 0x02014b50) throw new Error("This XLSX file has a damaged directory entry.");
    const method = view.getUint16(position + 10, true), size = view.getUint32(position + 20, true);
    const nameSize = view.getUint16(position + 28, true), extraSize = view.getUint16(position + 30, true), commentSize = view.getUint16(position + 32, true);
    const localOffset = view.getUint32(position + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(position + 46, position + 46 + nameSize));
    const localNameSize = view.getUint16(localOffset + 26, true), localExtraSize = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameSize + localExtraSize;
    const packed = bytes.slice(dataStart, dataStart + size);
    let content;
    if (method === 0) content = packed;
    else if (method === 8 && "DecompressionStream" in window) {
      const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      content = new Uint8Array(await new Response(stream).arrayBuffer());
    } else throw new Error("This browser cannot read compressed XLSX files.");
    files.set(name, new TextDecoder().decode(content));
    position += 46 + nameSize + extraSize + commentSize;
  }
  return files;
}

function columnIndex(reference) {
  const letters = String(reference).match(/^[A-Z]+/i)?.[0] || "A";
  return [...letters.toUpperCase()].reduce((number, char) => number * 26 + char.charCodeAt(0) - 64, 0) - 1;
}

export async function parseXlsx(buffer) {
  const files = await unzipXlsx(buffer);
  let sheetPath = "xl/worksheets/sheet1.xml";
  const workbookXml = files.get("xl/workbook.xml"), relationsXml = files.get("xl/_rels/workbook.xml.rels");
  if (workbookXml && relationsXml) {
    const workbook = new DOMParser().parseFromString(workbookXml, "application/xml");
    const relations = new DOMParser().parseFromString(relationsXml, "application/xml");
    const firstSheet = workbook.getElementsByTagNameNS("*", "sheet")[0];
    const relationId = firstSheet?.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id");
    const relation = [...relations.getElementsByTagNameNS("*", "Relationship")].find(item => item.getAttribute("Id") === relationId);
    if (relation) {
      const target = relation.getAttribute("Target").replace(/^\/+/, "");
      sheetPath = target.startsWith("xl/") ? target : `xl/${target.replace(/^(\.\.\/)+/, "")}`;
    }
  }
  const sheetXml = files.get(sheetPath);
  if (!sheetXml) throw new Error("The workbook has no first worksheet.");
  const parser = new DOMParser();
  const sheet = parser.parseFromString(sheetXml, "application/xml");
  if (sheet.querySelector("parsererror")) throw new Error("The first worksheet XML is invalid.");
  const sharedXml = files.get("xl/sharedStrings.xml");
  const sharedDoc = sharedXml ? parser.parseFromString(sharedXml, "application/xml") : null;
  const shared = sharedDoc ? [...sharedDoc.getElementsByTagNameNS("*", "si")].map(item => item.textContent || "") : [];
  return [...sheet.getElementsByTagNameNS("*", "row")].map(row => {
    const values = [];
    for (const cell of row.getElementsByTagNameNS("*", "c")) {
      const index = columnIndex(cell.getAttribute("r"));
      const type = cell.getAttribute("t"), value = cell.getElementsByTagNameNS("*", "v")[0]?.textContent || "";
      values[index] = type === "s" ? shared[Number(value)] || "" : type === "inlineStr" ? cell.textContent || "" : value;
    }
    return Array.from({ length: values.length }, (_, index) => values[index] ?? "");
  }).filter(row => row.some(value => String(value).trim()));
}

export async function importChatFile(file, owner) {
  const text = await file.text();
  if (file.name.toLowerCase().endsWith(".json")) {
    const parsed = JSON.parse(text);
    const items = Array.isArray(parsed) ? parsed : parsed.cases || parsed.rows || [parsed];
    return items.map(item => makeAudit(item, owner));
  }
  if (file.name.toLowerCase().endsWith(".xlsx")) {
    const rows = await parseXlsx(await file.arrayBuffer());
    if (rows.length < 2) throw new Error("The workbook must include a header row and at least one case.");
    return rows.slice(1).map(row => rowToAudit(row, rows[0], owner));
  }
  if (file.name.toLowerCase().endsWith(".csv")) {
    const rows = parseCsv(text).filter(row => row.some(value => value.trim()));
    if (rows.length < 2) throw new Error("The CSV must include a header row and at least one case.");
    return rows.slice(1).map(row => rowToAudit(row, rows[0], owner));
  }
  if (!text.trim()) throw new Error("This chat file is empty.");
  return [makeAudit({ chat: text, caseId: file.name.replace(/\.[^.]+$/, "") }, owner)];
}

export function caseDuplicate(candidate, audits) {
  const key = String(candidate.caseId || "").trim().toLowerCase();
  if (!key) return null;
  return audits.find(item => item.uid !== candidate.uid && String(item.caseId || "").trim().toLowerCase() === key) || null;
}

export function agentStats(audits) {
  const groups = new Map();
  for (const audit of audits) {
    const name = audit.genexId.trim() || "Unassigned";
    const group = groups.get(name) || { name, chats: 0, submitted: 0, pending: 0, ceFails: 0, accuracyTotal: 0 };
    group.chats++;
    if (audit.status === "Submitted") group.submitted++; else group.pending++;
    if (audit.status === "Submitted" && audit.ce === "Fail") group.ceFails++;
    group.accuracyTotal += Number(audit.accuracyPct) || 0;
    groups.set(name, group);
  }
  return [...groups.values()].map(group => ({ ...group, accuracy: group.chats ? Math.round(group.accuracyTotal / group.chats * 10) / 10 : 0 })).sort((a, b) => a.name.localeCompare(b.name));
}
