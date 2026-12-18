/**
 * Geek Byte 겨울 워크숍 전용 시트. 기존 방문록 Code.js와 별개인 프로젝트에 배포.
 * @OnlyCurrentDoc
 */
const MEALS = ["lunch", "dinner"];
const LABEL = {
  enter: "입장",
  exit: "퇴장",
  leave: "외출",
  back: "복귀",
  lunch: "점심 수령",
  dinner: "저녁 수령",
};
const NEXT = {
  enter: "입장 중",
  back: "입장 중",
  exit: "퇴장",
  leave: "외출 중",
};
const ALLOW = {
  미입장: ["enter"],
  퇴장: ["enter"],
  "입장 중": ["leave", "exit"],
  "외출 중": ["back", "exit"],
};
const SHEET = "출석부",
  LOG = "서명 기록";
const CHUNK = 44000,
  PARTS = 16;
const props = () => PropertiesService.getScriptProperties();
const fail = (error) => ({ ok: false, error });

function heading(sheet, labels, widths) {
  sheet
    .getRange(1, 1, 1, labels.length)
    .setValues([labels])
    .setBackground("#20365e")
    .setFontColor("#ffffff")
    .setFontWeight("bold");
  sheet.setFrozenRows(1);
  widths.forEach((n, i) => sheet.setColumnWidth(i + 1, n));
}

function setupWorkshop() {
  const p = props();
  if (p.getProperty("WORKSHOP_READY")) return;
  const book = SpreadsheetApp.getActiveSpreadsheet();
  const list = book.getSheetByName(SHEET) || book.getSheets()[0];
  if (
    list.getLastRow() < 2 ||
    list.getRange(1, 1).getValues()[0][0] !== "참가 ID"
  )
    throw Error("명단 확인");
  list.setName(SHEET);
  heading(
    list,
    [
      "참가 ID",
      "이름",
      "구분",
      "소속·직책",
      "점심 신청",
      "저녁 신청",
      "출입 상태",
      "최근 출입 (한국 시간)",
      "점심 수령",
      "저녁 수령",
    ],
    [85, 100, 145, 210, 90, 90, 105, 175, 170, 170],
  );
  const log = book.getSheetByName(LOG) || book.insertSheet(LOG);
  heading(
    log,
    [
      "한국 시간",
      "이름",
      "구분",
      "내용",
      "서명",
      "참가 ID",
      "요청 ID",
      "동작",
      "시각(ms)",
      "서명 PNG",
    ],
    [170, 110, 155, 120, 90],
  );
  log.hideColumns(6, 4 + PARTS);
  for (const key of ["KIOSK_PASSWORD", "ADMIN_PASSWORD"]) {
    if (!p.getProperty(key))
      p.setProperty(key, Utilities.getUuid().replace(/-/g, "").slice(0, 18));
  }
  const data = readBook();
  summary(data);
  SpreadsheetApp.flush();
  p.setProperty("WORKSHOP_READY", "1");
}

function doGet() {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    setupWorkshop();
    return ContentService.createTextOutput(
      "Geek Byte 워크숍 출석부 · 연결 준비 완료",
    );
  } finally {
    lock.releaseLock();
  }
}

function doPost(e) {
  let result;
  try {
    const raw = e.postData.contents;
    result =
      raw.length > CHUNK * PARTS + 4096
        ? fail("large")
        : handle(JSON.parse(raw));
  } catch {
    result = fail("error");
  }
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(
    ContentService.MimeType.JSON,
  );
}

function digest(s) {
  return Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    s,
    Utilities.Charset.UTF_8,
  )
    .map((b) => ((b + 256) % 256).toString(16).padStart(2, "0"))
    .join("");
}

// 토큰 원문은 회신 때만 사용. 비밀번호가 바뀌면 기존 세션도 무효화한다.
function authorize(req, admin) {
  const p = props(),
    cache = CacheService.getScriptCache();
  const password = p.getProperty(admin ? "ADMIN_PASSWORD" : "KIOSK_PASSWORD");
  if (!password || (admin && password === p.getProperty("KIOSK_PASSWORD")))
    return fail("setup");
  const key = admin ? "ADMIN_SESSIONS" : "KIOSK_SESSIONS";
  const sessions = JSON.parse(p.getProperty(key) || "[]").filter(
    (s) => s.until > Date.now(),
  );
  const fingerprint = (token) => digest(JSON.stringify([key, password, token]));
  if (req.op === "login") {
    const attempts = key + "_attempts";
    const n = Number(cache.get(attempts) || 0);
    if (n >= 8) return fail("limited");
    if (
      typeof req.password !== "string" ||
      req.password.length > 256 ||
      digest(req.password) !== digest(password)
    ) {
      cache.put(attempts, String(n + 1), 60);
      return fail("password");
    }
    cache.remove(attempts);
    const token = digest(Utilities.getUuid() + Utilities.getUuid());
    sessions.push({
      id: fingerprint(token),
      until: Date.now() + (admin ? 30 * 60 : 24 * 60) * 60000,
    });
    p.setProperty(key, JSON.stringify(sessions.slice(-32)));
    return { ok: true, token };
  }
  if (typeof req.token !== "string" || !/^[a-f0-9]{64}$/.test(req.token))
    return fail("expired");
  const id = fingerprint(req.token);
  if (!sessions.some((s) => s.id === id)) return fail("expired");
  if (req.op === "logout")
    p.setProperty(key, JSON.stringify(sessions.filter((s) => s.id !== id)));
  return { ok: true };
}

function handle(req) {
  if (!req || req.v !== 2 || !["kiosk", "admin"].includes(req.role))
    return fail("invalid");
  const admin = req.role === "admin";
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return fail("busy");
  try {
    if (!props().getProperty("WORKSHOP_READY")) return fail("setup");
    const auth = authorize(req, admin);
    if (!auth.ok || req.op === "logout") return auth;
    if (!admin && !["login", "read", "sign", "undo"].includes(req.op))
      return fail("denied");
    const cache = CacheService.getScriptCache(),
      key = "kiosk-v2";
    if (req.op === "read" && !admin) {
      const cached = cache.get(key);
      if (cached) return JSON.parse(cached);
    }
    const data = readBook();
    if (req.op === "signature") {
      const event = data.events.find((e) => e.key === req.key);
      if (!event) return fail("missing");
      return { ok: true, png: original(data.log, event.row) };
    }
    if (
      !["read", "login", "configure", "sign", "undo", "delete"].includes(req.op)
    )
      return fail("invalid");
    if (req.op === "delete" || req.op === "undo") {
      cache.remove(key);
      const error = removeSignature(data, req, admin);
      if (error) return { ...fail(error), ...snapshot(data, admin) };
      const updated = readBook();
      summary(updated);
      SpreadsheetApp.flush();
      return { ok: true, ...snapshot(updated, admin) };
    }
    if (req.op === "configure" || req.op === "sign") {
      cache.remove(key);
      const error = req.op === "sign" ? sign(data, req) : configure(data, req);
      if (error) return { ...fail(error), ...snapshot(data, admin) };
      summary(data);
      SpreadsheetApp.flush();
    }
    const view = snapshot(data, admin);
    if (!admin) cache.put(key, JSON.stringify({ ok: true, ...view }), 12);
    return { ...auth, ...view };
  } finally {
    lock.releaseLock();
  }
}

function snapshot(data, admin) {
  const { people, open, events } = data;
  return admin ? { people, open, events } : { people, open };
}

function readBook() {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  const list = book.getSheetByName(SHEET),
    log = book.getSheetByName(LOG);
  const people = list
    .getRange(2, 1, list.getLastRow() - 1, 6)
    .getValues()
    .map(([id, name, roles, org, lunch, dinner]) => ({
      id,
      name,
      roles: roles.split("·").map((r) => r.trim()),
      org,
      status: "미입장",
      last: 0,
      received: { lunch: 0, dinner: 0 },
      applied: { lunch: lunch === "신청", dinner: dinner === "신청" },
    }));
  const byId = new Map(people.map((p) => [p.id, p]));
  if (
    byId.size !== people.length ||
    people.some((p) => !/^P\d+$/.test(p.id) || !p.name)
  )
    throw Error("명단 확인");
  const events =
    log.getLastRow() < 2
      ? []
      : log
          .getRange(2, 6, log.getLastRow() - 1, 4)
          .getValues()
          .map(([id, key, action, at], i) => ({
            id,
            key,
            action,
            at,
            row: i + 2,
          }));
  events.sort((a, b) => a.at - b.at || a.row - b.row);
  for (const e of events) apply(byId.get(e.id), e);
  const open = {
    lunch: props().getProperty("lunch") === "on",
    dinner: props().getProperty("dinner") === "on",
  };
  return { list, log, people, events, open };
}

function apply(person, event) {
  if (MEALS.includes(event.action)) person.received[event.action] = event.at;
  else {
    person.status = NEXT[event.action];
    person.last = event.at;
  }
}

function stamp(ms) {
  return ms
    ? new Date(ms + 32400000).toISOString().slice(0, 19).replace("T", " ")
    : "";
}

function summary({ list, people }) {
  list
    .getRange(2, 7, people.length, 4)
    .setValues(
      people.map((p) => [
        p.status,
        stamp(p.last),
        stamp(p.received.lunch),
        stamp(p.received.dinner),
      ]),
    );
}

function configure({ list, open, people }, req) {
  const { meal, value, id } = req;
  if (!MEALS.includes(meal) || typeof value !== "boolean") return "invalid";
  if (id === undefined) {
    props().setProperty(meal, value ? "on" : "off");
    open[meal] = value;
  } else {
    const index = people.findIndex((p) => p.id === id);
    if (index < 0) return "invalid";
    if (people[index].received[meal]) return "received";
    list
      .getRange(index + 2, meal === "lunch" ? 5 : 6)
      .setValues([[value ? "신청" : ""]]);
    people[index].applied[meal] = value;
  }
}

function sign({ log, people, events, open }, req) {
  const { id, key, action, png } = req;
  const p = people.find((person) => person.id === id);
  if (!p || typeof key !== "string" || !/^[a-f0-9]{32}$/.test(key))
    return "invalid";
  if (CacheService.getScriptCache().get("removed:" + key)) return "missing";
  const prior = events.find((e) => e.key === key);
  if (prior)
    return prior.id === id && prior.action === action ? null : "invalid";
  if (MEALS.includes(action)) {
    if (p.received[action]) return "received";
    if (!p.applied[action]) return "unregistered";
    if (!open[action]) return "closed";
  } else if (!ALLOW[p.status].includes(action) || req.last !== p.last)
    return "stale";
  if (
    typeof png !== "string" ||
    png.length > CHUNK * PARTS ||
    png.length < 110 ||
    !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+=*$/.test(png)
  )
    return "signature";
  const at = Date.now(),
    row = log.getLastRow() + 1;
  const values = [
    stamp(at),
    "'" + p.name,
    "'" + p.roles.join(" · "),
    LABEL[action],
    "있음",
    id,
    "'" + key,
    action,
    at,
  ];
  for (let i = 0; i < png.length; i += CHUNK)
    values.push("'" + png.slice(i, i + CHUNK));
  if (row > log.getMaxRows()) log.insertRowsAfter(log.getMaxRows(), 100);
  // 한 행에 동작과 서명을 함께 쓰고 성공한 뒤에만 수령 상태를 알린다.
  log.getRange(row, 1, 1, values.length).setValues([values]);
  SpreadsheetApp.flush();
  CacheService.getScriptCache().put("undo:" + key, digest(req.token), 60);
  preview(log, row, key, png);
  const event = { id, key, action, at, row };
  events.push(event);
  apply(p, event);
}

function original(log, row) {
  return log.getRange(row, 10, 1, PARTS).getValues()[0].join("");
}

// 원본을 보존한 후 시트 안에 미리보기를 넣는다. 외부 이미지 주소나 공유 링크는 사용하지 않는다.
function preview(log, row, key, png) {
  let image;
  try {
    const bytes = Utilities.base64Decode(png.split(",")[1]);
    const blob = Utilities.newBlob(bytes, "image/png", "signature.png");
    log.setColumnWidth(5, 182);
    log.setRowHeight(row, 80);
    image = log.insertImage(blob, 5, row, 6, 6);
    image.setAltTextTitle("GB:" + key);
    const w = image.getInherentWidth(),
      h = image.getInherentHeight();
    const scale = Math.min(170 / w, 68 / h);
    image.setWidth(Math.max(1, Math.round(w * scale)));
    image.setHeight(Math.max(1, Math.round(h * scale)));
    log.getRange(row, 5).clearContent();
    SpreadsheetApp.flush();
  } catch {
    if (image) image.remove();
    log.getRange(row, 5).setValues([["PNG 저장됨"]]);
  }
}

// 기존 버전에서 저장한 서명도 최초 배포 후 시트에서 볼 수 있도록 변환한다.
function refreshPreviews() {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const { log, events } = readBook();
    const existing = new Set(
      log.getImages().map((img) => img.getAltTextTitle()),
    );
    for (const event of events) {
      if (!existing.has("GB:" + event.key))
        preview(log, event.row, event.key, original(log, event.row));
    }
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
}

function removeSignature({ log, events }, req, admin) {
  const cache = CacheService.getScriptCache();
  const event = events.find((e) => e.key === req.key);
  if (!event) return "missing";
  if (
    !admin &&
    (Date.now() - event.at > 60000 ||
      cache.get("undo:" + event.key) !== digest(req.token))
  )
    return "undoExpired";
  if (
    admin &&
    (req.id !== event.id || req.at !== event.at || req.action !== event.action)
  )
    return "stale";
  if (!MEALS.includes(event.action)) {
    let status = "미입장";
    for (const other of events) {
      if (
        other.id !== event.id ||
        other === event ||
        MEALS.includes(other.action)
      )
        continue;
      if (!ALLOW[status].includes(other.action)) return "dependent";
      status = NEXT[other.action];
    }
  }
  // 행 번호는 요청에서 받지 않고 잠금 안에서 조회한 키로 결정한다.
  for (const image of log.getImages()) {
    if (image.getAltTextTitle() === "GB:" + event.key) image.remove();
  }
  log.deleteRow(event.row);
  SpreadsheetApp.flush();
  cache.remove("undo:" + event.key);
  cache.put("removed:" + event.key, "1", 21600);
}
