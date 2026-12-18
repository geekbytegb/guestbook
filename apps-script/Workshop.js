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
  "외출 중": ["back"],
};
const SHEET = "출석부",
  LOG = "서명 기록";
const CHUNK = 44000,
  PARTS = 16;
const TEST_END = Date.parse("2026-12-20T09:00:00+09:00");
const DEFAULT_HOURS = { start: "11:00", end: "20:00" };
const MEDIA_NOTICE =
  "워크숍 현장에서 사진과 영상을 촬영합니다. 행사 기록과 홍보를 위해 Geek Byte와 숏버스 스테이션의 공식 SNS 등 공개 채널에 얼굴이나 목소리가 담긴 사진·영상이 게시될 수 있습니다.\n\n동의하지 않으면 키오스크 입장이 잠시 보류됩니다. 입장 방법이나 동의 철회는 현장 운영진에게 문의해 주세요.";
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
  let id;
  if (req.op !== "login") {
    if (typeof req.token !== "string" || !/^[a-f0-9]{64}$/.test(req.token))
      return fail("expired");
    id = fingerprint(req.token);
    if (!sessions.some((s) => s.id === id)) return fail("expired");
    if (req.op !== "logout" && req.op !== "lock") return { ok: true };
    if (req.op !== (admin ? "logout" : "lock")) return fail("denied");
  }
  // 키오스크 잠금도 로그인과 같은 비밀번호 및 시도 횟수 제한을 적용한다.
  if (req.op === "login" || req.op === "lock") {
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
  }
  if (req.op === "login") {
    const token = digest(Utilities.getUuid() + Utilities.getUuid());
    sessions.push({
      id: fingerprint(token),
      until: Date.now() + (admin ? 30 * 60 : 24 * 60) * 60000,
    });
    p.setProperty(key, JSON.stringify(sessions.slice(-32)));
    return { ok: true, token };
  }
  p.setProperty(key, JSON.stringify(sessions.filter((s) => s.id !== id)));
  return { ok: true };
}

// 한국 시간, 화면에 표시하는 분 단위로 양쪽 10분을 포함한다.
function reasonLabel(action, schedule, now) {
  if (action === "leave") return "외출";
  if (!schedule || !["enter", "exit"].includes(action)) return "";
  const target = action === "enter" ? schedule.start : schedule.end;
  const gap =
    Math.floor(now / 60000) -
    Date.parse("2026-12-20T" + target + ":00+09:00") / 60000;
  if (Math.abs(gap) <= 10) return "";
  return (gap < 0 ? "이른 " : "늦은 ") + LABEL[action];
}

function ticketCode(req) {
  return digest(
    JSON.stringify([
      "reason",
      req.token,
      req.key,
      req.id,
      req.action,
      req.last,
      req.testing,
    ]),
  ).slice(0, 32);
}
function ticket(code) {
  const raw = CacheService.getScriptCache().get("qr:" + code);
  const item = raw && JSON.parse(raw);
  return item && item.until > Date.now() ? item : null;
}
function phone(req) {
  if (typeof req.code !== "string" || !/^[a-f0-9]{32}$/.test(req.code))
    return fail("qrExpired");
  const item = ticket(req.code);
  if (!item) return fail("qrExpired");
  if (item.reason) return fail("qrUsed");
  if (req.op === "checkReason") return { ok: true, label: item.label };
  const reason =
    typeof req.reason === "string"
      ? req.reason.replace(/\s+/g, " ").trim()
      : "";
  if (
    !reason ||
    reason.length > 150 ||
    Array.from(reason).some(
      (c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127,
    )
  )
    return fail("blank");
  // 사유는 최종 서명까지 임시 보관한다. 휴대폰에는 출석부를 반환하지 않는다.
  CacheService.getScriptCache().put(
    "qr:" + req.code,
    JSON.stringify({ ...item, reason, until: Date.now() + 180000 }),
    180,
  );
  return { ok: true };
}
function prepare(req, data) {
  const code = ticketCode(req);
  const cache = CacheService.getScriptCache();
  if (req.op === "cancelReason") {
    cache.remove("qr:" + code);
    return { ok: true };
  }
  let item = ticket(code);
  if (req.op === "prepare") {
    const person = data.people.find((p) => p.id === req.id);
    if (person?.status === "외출 중" && req.action === "exit")
      return fail("returnFirst");
    if (
      !person ||
      !ALLOW[person.status].includes(req.action) ||
      person.last !== req.last ||
      typeof req.key !== "string" ||
      !/^[a-f0-9]{32}$/.test(req.key)
    )
      return fail("stale");
    const label = reasonLabel(req.action, data.schedule, Date.now());
    if (!label) return { ok: true, ready: true };
    if (!item) {
      item = { label, until: Date.now() + 180000 };
      cache.put("qr:" + code, JSON.stringify(item), 180);
    }
  }
  if (!item) return fail("qrExpired");
  return {
    ok: true,
    code,
    label: item.label,
    ready: !!item.reason,
    seconds: Math.ceil((item.until - Date.now()) / 1000),
  };
}

function handle(req) {
  if (!req || req.v !== 2) return fail("invalid");
  const admin = req.role === "admin";
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return fail("busy");
  try {
    if (!props().getProperty("WORKSHOP_READY")) return fail("setup");
    if (["reason", "checkReason"].includes(req.op)) return phone(req);
    if (!["kiosk", "admin"].includes(req.role)) return fail("invalid");
    const auth = authorize(req, admin);
    if (!auth.ok || req.op === "logout" || req.op === "lock") return auth;
    if (!admin && ["reasonStatus", "cancelReason"].includes(req.op))
      return prepare(req);
    if (
      !admin &&
      !["login", "read", "sign", "undo", "prepare"].includes(req.op)
    )
      return fail("denied");
    const cache = CacheService.getScriptCache(),
      key = "kiosk-v5-" + (Date.now() < TEST_END);
    if (req.op === "read" && !admin) {
      const cached = cache.get(key);
      if (cached) return JSON.parse(cached);
    }
    const data = readBook();
    if (!data.testing && !props().getProperty("LIVE_SUMMARY_READY")) {
      summary(data);
      SpreadsheetApp.flush();
      props().setProperty("LIVE_SUMMARY_READY", "1");
    }
    if (req.op === "prepare") return prepare(req, data);
    if (req.op === "signature") {
      const event = data.events.find((e) => e.key === req.key);
      if (!event) return fail("missing");
      return { ok: true, png: original(data.log, event.row) };
    }
    if (
      ![
        "read",
        "login",
        "configure",
        "sign",
        "undo",
        "delete",
        "clearTests",
      ].includes(req.op)
    )
      return fail("invalid");
    if (["delete", "undo", "clearTests"].includes(req.op)) {
      cache.remove(key);
      const error =
        req.op === "clearTests"
          ? clearTests(data, req)
          : removeSignature(data, req, admin);
      if (error) return { ...fail(error), ...snapshot(data, admin) };
      const updated = readBook();
      summary(updated);
      SpreadsheetApp.flush();
      cacheKiosk(cache, key, updated);
      return { ok: true, ...snapshot(updated, admin) };
    }
    if (req.op === "configure" || req.op === "sign") {
      cache.remove(key);
      const error = req.op === "sign" ? sign(data, req) : configure(data, req);
      if (error) return { ...fail(error), ...snapshot(data, admin) };
      if (req.op === "sign") summary(data);
      SpreadsheetApp.flush();
    }
    if (!admin || req.op === "configure") cacheKiosk(cache, key, data);
    const view = snapshot(data, admin);
    return { ...auth, ...view };
  } finally {
    lock.releaseLock();
  }
}

function cacheKiosk(cache, key, data) {
  // 관리자 변경 요청이 끝나기 전에 두 기기가 읽는 공개 범위의 상태만 갱신한다.
  cache.put(key, JSON.stringify({ ok: true, ...snapshot(data, false) }), 12);
}

function snapshot(data, admin) {
  const { people, open, phases, events, schedule, log } = data;
  const view = { people, open, phases, schedule, testing: data.testing };
  if (!admin) return { ...view, mediaNotice: MEDIA_NOTICE };
  if (events.length) {
    const columns = log.getMaxColumns() >= 28 ? 3 : 1;
    const details = log.getRange(2, 26, events.length, columns).getValues();
    for (const e of events) {
      const [reason, consent, notice] = details[e.row - 2];
      e.reason = reason;
      if (e.action === "enter" && consent === "동의" && notice)
        e.mediaNotice = notice;
    }
  }
  return { ...view, events };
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
            test: at < TEST_END,
            row: i + 2,
          }));
  events.sort((a, b) => a.at - b.at || a.row - b.row);
  const testing = Date.now() < TEST_END;
  for (const e of events) if (e.test === testing) apply(byId.get(e.id), e);
  const phases = {},
    open = {};
  for (const meal of MEALS) {
    const saved = props().getProperty(meal);
    // 구 버전의 off와 미설정은 배식 전으로 해석한다.
    phases[meal] =
      saved === "on" ? "serving" : saved === "ended" ? "ended" : "before";
    open[meal] = phases[meal] === "serving";
  }
  const schedule =
    JSON.parse(props().getProperty("WORKSHOP_HOURS") || "null") ||
    DEFAULT_HOURS;
  return { list, log, people, events, open, phases, schedule, testing };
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

function configure(data, req) {
  const { list, open, people } = data;
  if (req.schedule !== undefined) {
    const { start, end } = req.schedule || {};
    const valid = (s) =>
      typeof s === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
    if (!valid(start) || !valid(end) || start >= end) return "hours";
    data.schedule = { start, end };
    props().setProperty("WORKSHOP_HOURS", JSON.stringify(data.schedule));
    return;
  }
  const { meal, value, id } = req;
  if (!MEALS.includes(meal)) return "invalid";
  if (id === undefined) {
    const phase =
      req.phase === undefined && typeof value === "boolean"
        ? value
          ? "serving"
          : "ended"
        : req.phase;
    if (!["before", "serving", "ended"].includes(phase)) return "invalid";
    props().setProperty(meal, phase === "serving" ? "on" : phase);
    data.phases[meal] = phase;
    open[meal] = phase === "serving";
  } else {
    if (typeof value !== "boolean" || req.phase !== undefined) return "invalid";
    const index = people.findIndex((p) => p.id === id);
    if (index < 0) return "invalid";
    if (people[index].received[meal]) return "received";
    list
      .getRange(index + 2, meal === "lunch" ? 5 : 6)
      .setValues([[value ? "신청" : ""]]);
    people[index].applied[meal] = value;
  }
}

function sign({ log, people, events, open, schedule, testing }, req) {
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
    if (p.status === "외출 중") return "returnFirst";
  } else if (p.status === "외출 중" && action === "exit") return "returnFirst";
  else if (!ALLOW[p.status].includes(action) || req.last !== p.last)
    return "stale";
  if (
    action === "enter" &&
    (req.mediaConsent !== true || req.mediaNotice !== MEDIA_NOTICE)
  )
    return "consent";
  if (
    typeof png !== "string" ||
    png.length > CHUNK * PARTS ||
    png.length < 110 ||
    !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+=*$/.test(png)
  )
    return "signature";
  const at = Date.now(),
    row = log.getLastRow() + 1;
  if (
    at < TEST_END !== testing ||
    (req.testing !== undefined && req.testing !== testing)
  )
    return "stale";
  const code = ticketCode(req);
  const item = ticket(code);
  if (reasonLabel(action, schedule, at) && !item?.reason) return "qrRequired";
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
  if (item?.reason || action === "enter") {
    if (!log.getRange(1, 26).getValues()[0][0]) {
      log
        .getRange(1, 26)
        .setValues([["사유"]])
        .setBackground("#20365e")
        .setFontColor("#ffffff")
        .setFontWeight("bold");
      log.setColumnWidth(26, 320);
    }
    while (values.length < 25) values.push("");
    values.push(item?.reason ? "'" + item.reason : "");
  }
  if (action === "enter") {
    // AA·AB는 서명과 같은 행에 기록한다. 예전 입장에는 동의를 소급하지 않는다.
    const width = log.getMaxColumns();
    if (width < 28) log.insertColumnsAfter(width, 28 - width);
    const header = log.getRange(1, 27, 1, 2);
    const labels = ["촬영·SNS 게시", "입장 시 동의 문구"];
    const existing = header.getValues()[0];
    if (existing.some((s, i) => s && s !== labels[i])) return "setup";
    if (existing.some((s) => !s)) {
      header
        .setValues([labels])
        .setBackground("#20365e")
        .setFontColor("#ffffff")
        .setFontWeight("bold");
      log.setColumnWidth(27, 145);
      log.setColumnWidth(28, 420);
    }
    values.push("동의", MEDIA_NOTICE);
  }
  if (row > log.getMaxRows()) log.insertRowsAfter(log.getMaxRows(), 100);
  // 한 행에 동작과 서명을 함께 쓰고 성공한 뒤에만 수령 상태를 알린다.
  log.getRange(row, 1, 1, values.length).setValues([values]);
  SpreadsheetApp.flush();
  if (item) CacheService.getScriptCache().remove("qr:" + code);
  CacheService.getScriptCache().put("undo:" + key, digest(req.token), 60);
  preview(log, row, key, png);
  const event = { id, key, action, at, row, test: testing };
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

function clearTests({ log, events }, req) {
  const tests = events.filter((e) => e.test);
  if (
    !tests.length ||
    JSON.stringify(req.keys) !== JSON.stringify(tests.map((e) => e.key))
  )
    return "changed";
  const titles = new Set(tests.map((e) => "GB:" + e.key));
  for (const image of log.getImages())
    if (titles.has(image.getAltTextTitle())) image.remove();
  const cache = CacheService.getScriptCache();
  for (const e of tests.sort((a, b) => b.row - a.row)) {
    log.deleteRow(e.row);
    cache.remove("undo:" + e.key);
    cache.put("removed:" + e.key, "1", 21600);
  }
  SpreadsheetApp.flush();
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
    let previous;
    for (const other of events) {
      if (other.id !== event.id || other.test !== event.test) continue;
      if (MEALS.includes(other.action)) {
        // 복귀 삭제로 식사 수령 시점이 외출 중으로 바뀌는 경우만 차단한다.
        if (status === "외출 중" && previous === "back") return "dependent";
        continue;
      }
      // 예전 버전의 외출 직후 퇴장은 보존하되, 복귀 삭제로 그 순서를 만들 수는 없다.
      if (other !== event) {
        const legacy = previous === "leave" && other.action === "exit";
        if (!legacy && !ALLOW[status].includes(other.action))
          return "dependent";
        status = NEXT[other.action];
      }
      previous = other.action;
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
