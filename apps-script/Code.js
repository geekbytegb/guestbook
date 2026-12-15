/**
 * Geek Byte 방문록 — 구글 시트를 방문 기록 저장소로 쓰는 스크립트.
 *
 * 시트의 "확장 프로그램 → Apps Script"에 이 파일 내용을 그대로 붙여 넣고 웹 앱으로 배포한다.
 * (순서는 README 의 "시트 준비"에 있다.)
 *
 * 태블릿은 웹 앱 주소로 변경(입장·퇴장·삭제)을 보내고 표의 최신 내용을 받아 간다.
 * 주소는 누구나 부를 수 있으므로, 요청마다 연결 키에서 계산한 토큰이 맞는지 먼저 확인한다.
 * 이 스크립트에는 연결 키도 토큰도 남기지 않고, 토큰의 해시만 저장한다.
 *
 * 이 스크립트는 붙어 있는 시트 하나만 읽고 쓴다.
 * @OnlyCurrentDoc
 */

const APP = "geekbyte-guestbook";
/** 태블릿과 주고받는 형식의 번호. src/sync/sheet.ts 와 같아야 한다. */
const PROTOCOL = 1;
const TABLE = "방문록";
const DRAWINGS = "손글씨";
const KEY_PROPERTY = "GUESTBOOK_KEY_HASH";
/**
 * 마지막으로 확인한 표의 판 번호를 이 시간(초) 동안 기억해 두고, 그동안은 표를 다시 열지 않고 답한다.
 * 태블릿이 보낸 변경은 바로 반영되고, 사람이 시트에서 직접 고친 것은 길게는 이 시간만큼 늦게 전해진다.
 */
const REV_CACHE = "GUESTBOOK_REV";
const REV_SECONDS = 20;

/** 사람이 보는 열(1–9)과, 태블릿이 읽는 열(10–11). 태블릿은 "원본" 열만 믿는다. */
const HEADERS = [
  "번호",
  "이름",
  "소속",
  "입장",
  "퇴장",
  "머문 시간(분)",
  "상태",
  "한마디",
  "손글씨",
  "기록 ID",
  "원본",
];
const ID_COLUMN = 10;
const WIDTHS = [50, 120, 160, 150, 150, 100, 80, 360, 70];

/** src/entries.ts 의 LIMITS, src/sync/remote.ts 의 MAX_REMOTE_DRAWING 과 같아야 한다. */
const LIMITS = {
  name: 30,
  affiliation: 40,
  message: 200,
  drawing: 900000,
  /** 요청 하나에 담을 수 있는 변경 수 · 내려받을 손글씨 수 · 본문 글자 수. */
  ops: 50,
  want: 4,
  body: 8000000,
  /** 표에 담는 기록 수. */
  rows: 5000,
};
/** 셀 하나에는 5만 글자까지만 들어간다. 손글씨는 이 길이로 잘라 여러 행에 나눠 적는다. */
const CHUNK = 45000;
const ID = /^[\w-]{1,64}$/;
const DRAWING_PREFIX = "data:image/png;base64,";

// ---------------------------------------------------------------- 태블릿 요청

function doGet() {
  return ContentService.createTextOutput(
    "Geek Byte 방문록의 연결 주소입니다. 태블릿 앱이 쓰는 주소이고, 여기서는 아무것도 볼 수 없습니다.",
  );
}

function doPost(e) {
  const text = e && e.postData ? e.postData.contents : "";
  return ContentService.createTextOutput(
    JSON.stringify(handle(text)),
  ).setMimeType(ContentService.MimeType.JSON);
}

function fail(error) {
  return { ok: false, error: error };
}

function handle(text) {
  let request;
  try {
    if (typeof text !== "string" || !text || text.length > LIMITS.body) {
      return fail("bad-request");
    }
    request = JSON.parse(text);
  } catch (error) {
    return fail("bad-request");
  }
  if (!isObject(request) || request.v !== PROTOCOL) return fail("bad-request");

  // 토큰이 맞지 않으면 시트를 열어 보지도, 차례를 기다리지도 않는다.
  if (!isAllowed(request.token)) return fail("denied");

  // 요청의 대부분은 보낼 것 없이 "바뀐 것 있나요?" 하고 묻는 것이다. 태블릿이 가진 판이
  // 조금 전에 확인한 판과 같으면 표를 열지 않고 바로 답한다. (표를 여는 데만 1초쯤 걸리고, 차례도 기다려야 한다.)
  const cache = CacheService.getScriptCache();
  const known = isIdlePoll(request) ? cache.get(REV_CACHE) : null;
  if (known && known === request.have) {
    return { ok: true, rev: known, results: [] };
  }

  // 태블릿 여러 대가 동시에 보내도 한 번에 하나씩만 표를 읽고 쓴다.
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return fail("busy");
  try {
    const answer = sync(request);
    if (answer.ok) cache.put(REV_CACHE, answer.rev, REV_SECONDS);
    return answer;
  } catch (error) {
    console.error(error);
    // 쓰다 만 표가 "그대로"라고 답하지 않게, 기억해 둔 판을 버린다.
    cache.remove(REV_CACHE);
    return fail("error");
  } finally {
    SpreadsheetApp.flush();
    lock.releaseLock();
  }
}

/** 보낼 변경도 받을 손글씨도 없이, 가진 판이 그대로인지만 묻는 요청인지. */
function isIdlePoll(request) {
  const empty = function (list) {
    return list === undefined || (Array.isArray(list) && list.length === 0);
  };
  return (
    typeof request.have === "string" &&
    empty(request.ops) &&
    empty(request.want)
  );
}

function isAllowed(token) {
  const stored =
    PropertiesService.getScriptProperties().getProperty(KEY_PROPERTY);
  return (
    Boolean(stored) &&
    typeof token === "string" &&
    /^[0-9a-f]{64}$/.test(token) &&
    storedHash(token) === stored
  );
}

function sync(request) {
  const ops = Array.isArray(request.ops) ? request.ops : [];
  const want = Array.isArray(request.want) ? request.want : [];
  if (ops.length > LIMITS.ops || want.length > LIMITS.want) {
    return fail("bad-request");
  }
  const book = SpreadsheetApp.getActiveSpreadsheet();
  const table = book.getSheetByName(TABLE);
  const drawingSheet = book.getSheetByName(DRAWINGS);
  // 표가 없어졌을 때 "기록이 0건"이라고 대답하면 태블릿들이 자기 기록을 지운다. 거절한다.
  if (!table || !drawingSheet) return fail("denied");

  const state = {
    items: readTable(table),
    drawingRows:
      ops.length + want.length > 0 ? readDrawingRows(drawingSheet) : new Map(),
    newDrawings: new Map(),
    droppedDrawings: new Set(),
    changed: false,
  };
  const results = ops.map(function (op) {
    return applyOp(state, op);
  });
  if (state.changed) {
    writeDrawings(drawingSheet, state);
    writeTable(table, state.items);
  }

  const answer = { ok: true, rev: revisionOf(state.items), results: results };
  if (request.have !== answer.rev) {
    answer.entries = [];
    answer.unreadable = [];
    ordered(state.items).forEach(function (item) {
      if (item.entry) answer.entries.push(item.entry);
      else answer.unreadable.push(item.id);
    });
  }
  if (want.length > 0) {
    // 방금 바뀐 손글씨 자리를 다시 읽는다.
    const rows = state.changed
      ? readDrawingRows(drawingSheet)
      : state.drawingRows;
    answer.drawings = {};
    want.forEach(function (id) {
      if (typeof id !== "string" || !ID.test(id)) return;
      answer.drawings[id] = readDrawing(drawingSheet, rows.get(id));
    });
  }
  return answer;
}

/**
 * 변경 하나를 반영하고 결과를 돌려준다.
 * ok: 반영했거나 이미 반영되어 있다. missing: 고치려는 기록이 표에 없다. denied: 형식이 맞지 않는다.
 */
function applyOp(state, op) {
  if (!isObject(op)) return "denied";
  if (op.op === "remove") {
    if (typeof op.id !== "string" || !ID.test(op.id)) return "denied";
    if (state.items.delete(op.id)) state.changed = true;
    if (state.drawingRows.has(op.id) || state.newDrawings.has(op.id)) {
      state.droppedDrawings.add(op.id);
      state.newDrawings.delete(op.id);
      state.changed = true;
    }
    return "ok";
  }
  if (op.op !== "create" && op.op !== "update") return "denied";

  const entry = checkEntry(op.entry);
  if (!entry) return "denied";
  const current = state.items.get(entry.id);
  const hadDrawing =
    (state.drawingRows.has(entry.id) && !state.droppedDrawings.has(entry.id)) ||
    state.newDrawings.has(entry.id);

  let drawing = null;
  if (op.op === "create") {
    drawing = op.drawing === undefined ? null : op.drawing;
    if (drawing !== null && !isDrawing(drawing)) return "denied";
    if (!current && state.items.size >= LIMITS.rows) return "denied";
  } else if (!current) {
    // 다른 태블릿에서 지운 기록이다. 다시 만들지 않는다. (삭제가 이긴다.)
    return "missing";
  }

  // 같은 변경을 다시 보냈거나(대답을 못 받고 재시도), 표에 더 새로운 내용이 있다. 그대로 둔다.
  if (current && current.entry && current.entry.updatedAt >= entry.updatedAt) {
    return "ok";
  }
  if (drawing !== null && !hadDrawing) state.newDrawings.set(entry.id, drawing);
  // 손글씨는 입장할 때 한 번만 올라온다. 그 뒤의 변경(퇴장)은 손글씨 유무를 바꾸지 못한다.
  entry.hasDrawing = hadDrawing || drawing !== null;
  state.items.set(entry.id, { id: entry.id, entry: entry, raw: "" });
  state.changed = true;
  return "ok";
}

// ---------------------------------------------------------------- 값 검사

function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTime(value) {
  return (
    typeof value === "number" &&
    isFinite(value) &&
    value > 0 &&
    value <= 8.64e15
  );
}

/** 글자 수(이모지도 한 글자)가 max 이하이고 제어 문자가 없는 글. multiline 이면 줄바꿈은 허용한다. */
function isText(value, max, multiline) {
  if (typeof value !== "string" || value.length > max * 2) return false;
  if (Array.from(value).length > max) return false;
  for (let at = 0; at < value.length; at += 1) {
    const code = value.charCodeAt(at);
    if (code === 127 || (code < 32 && !(multiline && code === 10))) {
      return false;
    }
  }
  return true;
}

function isDrawing(value) {
  return (
    typeof value === "string" &&
    value.length <= LIMITS.drawing &&
    value.indexOf(DRAWING_PREFIX) === 0 &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(value.slice(DRAWING_PREFIX.length))
  );
}

/** 태블릿이 보낸(또는 표에 적혀 있던) 기록을 검사해, 아는 항목만 담아 돌려준다. 맞지 않으면 null. */
function checkEntry(raw) {
  if (!isObject(raw)) return null;
  if (typeof raw.id !== "string" || !ID.test(raw.id)) return null;
  if (!isText(raw.name, LIMITS.name, false) || !raw.name.trim()) return null;
  if (!isText(raw.affiliation, LIMITS.affiliation, false)) return null;
  if (!isText(raw.message, LIMITS.message, true)) return null;
  if (!isTime(raw.createdAt)) return null;
  if (!isTime(raw.updatedAt) || raw.updatedAt < raw.createdAt) return null;
  const out = raw.checkedOutAt;
  if (out !== null && !(isTime(out) && out >= raw.createdAt)) return null;
  if (typeof raw.hasDrawing !== "boolean") return null;
  return {
    id: raw.id,
    name: raw.name,
    affiliation: raw.affiliation,
    message: raw.message,
    hasDrawing: raw.hasDrawing,
    createdAt: raw.createdAt,
    checkedOutAt: out,
    updatedAt: raw.updatedAt,
  };
}

// ---------------------------------------------------------------- 표 읽고 쓰기

/** "원본" 열에 적는 글. (기록 ID 는 바로 앞 열에 있다.) */
function dataOf(entry) {
  return JSON.stringify({
    name: entry.name,
    affiliation: entry.affiliation,
    message: entry.message,
    hasDrawing: entry.hasDrawing,
    createdAt: entry.createdAt,
    checkedOutAt: entry.checkedOutAt,
    updatedAt: entry.updatedAt,
  });
}

/**
 * 표의 기록을 읽는다: 기록 ID → { id, entry, raw }.
 * "원본" 열을 읽을 수 없는 행은 entry 가 null 이다. 지워진 것으로 보지 않고 그대로 남겨 둔다.
 */
function readTable(table) {
  const items = new Map();
  const last = table.getLastRow();
  if (last < 2) return items;
  table
    .getRange(2, ID_COLUMN, last - 1, 2)
    .getValues()
    .forEach(function (row) {
      const id = String(row[0]);
      if (!ID.test(id) || items.has(id)) return;
      const raw = String(row[1]);
      let entry = null;
      try {
        const data = JSON.parse(raw);
        if (isObject(data)) {
          data.id = id;
          entry = checkEntry(data);
        }
      } catch (error) {
        entry = null;
      }
      items.set(id, { id: id, entry: entry, raw: raw });
    });
  return items;
}

/** 입장한 순서대로. 읽을 수 없는 행은 맨 아래로. */
function ordered(items) {
  return Array.from(items.values()).sort(function (a, b) {
    if (!a.entry || !b.entry) return a.entry ? -1 : b.entry ? 1 : 0;
    return (
      a.entry.createdAt - b.entry.createdAt ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    );
  });
}

/**
 * 셀에 적을 글. 방문자가 쓴 글이 수식으로 실행되거나(=, +, -, @) 숫자·날짜로 바뀌지 않게,
 * 그런 글 앞에는 "글자로 다루라"는 표시(')를 붙인다. 시트에는 표시 없이 글만 보인다.
 */
function cellText(value) {
  return /^[=+\-@']/.test(value) ||
    /^\s*[\d.]/.test(value) ||
    /^\s*(true|false)\s*$/i.test(value)
    ? "'" + value
    : value;
}

function rowOf(item, index) {
  const entry = item.entry;
  if (!entry) {
    const blank = ["(읽을 수 없는 기록)", "", "", "", "", "", "", ""];
    return [index + 1].concat(blank, [item.id, cellText(item.raw)]);
  }
  const out = entry.checkedOutAt;
  return [
    index + 1,
    cellText(entry.name),
    cellText(entry.affiliation),
    new Date(entry.createdAt),
    out === null ? "" : new Date(out),
    out === null ? "" : Math.round((out - entry.createdAt) / 60000),
    out === null ? "입장 중" : "퇴장",
    cellText(entry.message),
    entry.hasDrawing ? "있음" : "",
    entry.id,
    dataOf(entry),
  ];
}

function ensureRows(sheet, rows) {
  const max = sheet.getMaxRows();
  if (max < rows) sheet.insertRowsAfter(max, rows - max);
}

/** 표 전체를 입장 순서대로 다시 적는다. 새 내용을 먼저 적고, 남은 아래쪽 행을 비운다. */
function writeTable(table, items) {
  const values = ordered(items).map(rowOf);
  const last = table.getLastRow();
  if (values.length > 0) {
    ensureRows(table, values.length + 1);
    table.getRange(2, 1, values.length, HEADERS.length).setValues(values);
  }
  const extra = last - 1 - values.length;
  if (extra > 0) {
    table.getRange(2 + values.length, 1, extra, HEADERS.length).clearContent();
  }
}

/** 표의 내용이 바뀌면 달라지는 짧은 값. 태블릿이 가진 값과 같으면 목록을 다시 보내지 않는다. */
function revisionOf(items) {
  const text = ordered(items)
    .map(function (item) {
      return item.id + "\t" + (item.entry ? dataOf(item.entry) : item.raw);
    })
    .join("\n");
  return sha256(APP + "/rev/v1:" + text).slice(0, 24);
}

// ---------------------------------------------------------------- 손글씨

/** 이어진 행 번호를 { start, count } 묶음으로 만든다. */
function runsOf(rows) {
  const runs = [];
  rows
    .slice()
    .sort(function (a, b) {
      return a - b;
    })
    .forEach(function (row) {
      const run = runs[runs.length - 1];
      if (run && run.start + run.count === row) run.count += 1;
      else runs.push({ start: row, count: 1 });
    });
  return runs;
}

/** 손글씨 시트에서 기록마다 조각이 적힌 행 번호를 찾는다: 기록 ID → [행, …] (조각 순서대로) */
function readDrawingRows(sheet) {
  const rows = new Map();
  const last = sheet.getLastRow();
  if (last < 2) return rows;
  sheet
    .getRange(2, 1, last - 1, 1)
    .getValues()
    .forEach(function (row, index) {
      const id = String(row[0]);
      if (!ID.test(id)) return;
      if (!rows.has(id)) rows.set(id, []);
      rows.get(id).push(index + 2);
    });
  return rows;
}

function readDrawing(sheet, rows) {
  if (!rows || rows.length === 0) return null;
  let text = "";
  runsOf(rows).forEach(function (run) {
    sheet
      .getRange(run.start, 3, run.count, 1)
      .getValues()
      .forEach(function (row) {
        // 조각 앞의 "~" 는 적을 때 붙인 것이다. (writeDrawings)
        text += String(row[0]).slice(1);
      });
  });
  return isDrawing(text) ? text : null;
}

function writeDrawings(sheet, state) {
  const dropped = [];
  state.droppedDrawings.forEach(function (id) {
    dropped.push.apply(dropped, state.drawingRows.get(id) || []);
  });
  runsOf(dropped).forEach(function (run) {
    sheet.getRange(run.start, 1, run.count, 3).clearContent();
  });

  const values = [];
  state.newDrawings.forEach(function (drawing, id) {
    for (let at = 0, part = 1; at < drawing.length; at += CHUNK, part += 1) {
      // 조각이 +, / 같은 글자로 시작해도 수식이나 숫자로 읽히지 않게 "~" 를 앞에 붙인다.
      values.push([id, part, "~" + drawing.slice(at, at + CHUNK)]);
    }
  });
  if (values.length === 0) return;
  const first = Math.max(sheet.getLastRow(), 1) + 1;
  ensureRows(sheet, first + values.length - 1);
  sheet.getRange(first, 1, values.length, 3).setValues(values);
}

// ---------------------------------------------------------------- 시트 메뉴

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu("방문록")
    .addItem("연결 키 만들기", "createConnectionKey")
    .addItem("모든 태블릿 연결 끊기", "revokeConnectionKey")
    .addSeparator()
    .addItem("표 다시 정리", "rebuildTable")
    .addToUi();
}

/**
 * 표와 손글씨 시트를 만들고 모양을 잡는다. 이미 있으면 내용은 건드리지 않는다.
 * 표를 새로 만들었으면 true 를 돌려준다.
 */
function prepareSheets(book) {
  let table = book.getSheetByName(TABLE);
  const created = !table;
  if (!table) {
    const sheets = book.getSheets();
    // 새로 만든 파일의 빈 "시트1"은 따로 두지 않고 그대로 쓴다.
    table =
      sheets.length === 1 && sheets[0].getLastRow() === 0
        ? sheets[0].setName(TABLE)
        : book.insertSheet(TABLE, 0);
    // 새 표는 비어 있다. 예전 표에 연결돼 있던 태블릿이 이 빈 표를 보면 "기록이 모두 지워졌다"고
    // 여겨 자기 기록을 지운다. 그러지 못하게 예전 연결 키를 버린다. 새 키로 연결한 태블릿은
    // 가진 기록을 지우지 않고 새 표에 다시 올린다.
    PropertiesService.getScriptProperties().deleteProperty(KEY_PROPERTY);
    CacheService.getScriptCache().remove(REV_CACHE);
  }
  ensureRows(table, 2);
  const columns = table.getMaxColumns();
  if (columns < HEADERS.length) {
    table.insertColumnsAfter(columns, HEADERS.length - columns);
  }
  table
    .getRange(1, 1, 1, HEADERS.length)
    .setValues([HEADERS])
    .setFontWeight("bold")
    .setBackground("#1f2937")
    .setFontColor("#ffffff")
    .setVerticalAlignment("middle");
  table.setFrozenRows(1);
  WIDTHS.forEach(function (width, index) {
    table.setColumnWidth(index + 1, width);
  });
  const rows = table.getMaxRows() - 1;
  // 이름·소속·한마디·기록 ID·원본: 적힌 글자 그대로 둔다. (숫자나 날짜로 바꾸지 않는다.)
  table.getRange(2, 2, rows, 2).setNumberFormat("@");
  table.getRange(2, 8, rows, 1).setNumberFormat("@").setWrap(true);
  table.getRange(2, ID_COLUMN, rows, 2).setNumberFormat("@");
  table.getRange(2, 4, rows, 2).setNumberFormat("yyyy-mm-dd hh:mm:ss");
  table.getRange(2, 1, rows, HEADERS.length).setVerticalAlignment("top");
  table.hideColumns(ID_COLUMN, 2);
  if (table.getProtections(SpreadsheetApp.ProtectionType.SHEET).length === 0) {
    table
      .protect()
      .setDescription(
        "태블릿이 쓰는 표입니다. 여기서 고친 내용은 태블릿에 전해지지 않고, 행을 지우면 모든 태블릿에서 지워집니다.",
      )
      .setWarningOnly(true);
  }

  let drawings = book.getSheetByName(DRAWINGS);
  if (!drawings) drawings = book.insertSheet(DRAWINGS);
  drawings.getRange(1, 1, 1, 3).setValues([["기록 ID", "조각", "내용"]]);
  drawings.getRange(2, 1, drawings.getMaxRows() - 1, 1).setNumberFormat("@");
  drawings.getRange(2, 3, drawings.getMaxRows() - 1, 1).setNumberFormat("@");
  drawings.hideSheet();
  return created;
}

function createConnectionKey() {
  const ui = SpreadsheetApp.getUi();
  const properties = PropertiesService.getScriptProperties();
  if (properties.getProperty(KEY_PROPERTY)) {
    const answer = ui.alert(
      "연결 키를 새로 만들까요?",
      "지금 연결된 태블릿은 모두 끊기고, 새 키를 다시 넣어야 합니다. 표의 기록은 그대로 남습니다.",
      ui.ButtonSet.OK_CANCEL,
    );
    if (answer !== ui.Button.OK) return;
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  let code;
  try {
    prepareSheets(SpreadsheetApp.getActiveSpreadsheet());
    code = newCode();
    properties.setProperty(KEY_PROPERTY, storedHash(tokenOf(code)));
  } finally {
    lock.releaseLock();
  }
  const html =
    '<div style="font:14px/1.6 Arial,sans-serif;color:#111">' +
    "<p>태블릿의 <b>관리자 → 시트 연결</b>에 아래 56글자를 넣어 주세요. 줄표와 띄어쓰기는 빼도 됩니다.</p>" +
    '<pre style="font:600 17px/1.9 Consolas,Menlo,monospace;background:#f3f4f6;padding:12px 14px;border-radius:6px;margin:0">' +
    codeLines(code).join("\n") +
    "</pre>" +
    "<p>이 창을 닫으면 <b>다시 볼 수 없습니다.</b> 시트에는 키를 남기지 않습니다. 태블릿을 더 연결할 때는 이미 연결한 태블릿의 관리자 화면에서 ‘키 보기’로 확인하세요.</p>" +
    "<p>이 키를 아는 사람은 방문 기록을 모두 읽고 지울 수 있습니다. 사진으로 찍거나 메신저에 올리지 마세요.</p>" +
    "</div>";
  ui.showModalDialog(
    HtmlService.createHtmlOutput(html).setWidth(600).setHeight(360),
    "태블릿 연결 키",
  );
}

function revokeConnectionKey() {
  const ui = SpreadsheetApp.getUi();
  const answer = ui.alert(
    "모든 태블릿의 연결을 끊을까요?",
    "지금 쓰는 연결 키로는 더 읽거나 쓸 수 없게 됩니다. 표의 기록과 태블릿 안의 기록은 그대로 남습니다.",
    ui.ButtonSet.OK_CANCEL,
  );
  if (answer !== ui.Button.OK) return;
  PropertiesService.getScriptProperties().deleteProperty(KEY_PROPERTY);
  ui.alert("연결을 끊었습니다. 다시 쓰려면 ‘연결 키 만들기’를 실행하세요.");
}

/** 열 너비·서식이 흐트러졌거나 보이는 칸을 손으로 고쳤을 때, "원본" 열을 기준으로 표를 다시 적는다. */
function rebuildTable() {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  let created;
  let count;
  try {
    created = prepareSheets(book);
    const table = book.getSheetByName(TABLE);
    const items = readTable(table);
    writeTable(table, items);
    CacheService.getScriptCache().remove(REV_CACHE);
    count = items.size;
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  SpreadsheetApp.getUi().alert(
    created
      ? "표가 없어서 새로 만들었습니다. 예전 연결 키는 더 쓸 수 없습니다. ‘연결 키 만들기’로 새 키를 받아 태블릿에 넣으면, 태블릿에 남아 있는 기록이 이 표에 다시 올라옵니다."
      : "표를 다시 정리했습니다. 기록 " +
          count +
          "건 · 시간대 " +
          book.getSpreadsheetTimeZone(),
  );
}

// ---------------------------------------------------------------- 연결 키

function sha256Bytes(text) {
  return Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    text,
    Utilities.Charset.UTF_8,
  ).map(function (byte) {
    return byte & 255;
  });
}

function sha256(text) {
  return sha256Bytes(text)
    .map(function (byte) {
      return (byte + 256).toString(16).slice(1);
    })
    .join("");
}

/** 태블릿이 요청마다 보내는 값. src/sync/token.ts 와 같은 계산이어야 한다. */
function tokenOf(code) {
  return sha256(APP + "/sheet-token/v1:" + code);
}

/** 스크립트에 저장해 두는 값. 이것으로는 토큰도 연결 키도 되찾을 수 없다. */
function storedHash(token) {
  return sha256(APP + "/sheet-store/v1:" + token);
}

/** 헷갈리는 글자(I, L, O, U)를 뺀 32글자. src/sync/code.ts 와 같아야 한다. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function encodeBase32(bytes) {
  let text = "";
  let buffer = 0;
  let bits = 0;
  bytes.forEach(function (byte) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      text += ALPHABET[(buffer >> bits) & 31];
    }
    buffer &= (1 << bits) - 1;
  });
  if (bits > 0) text += ALPHABET[(buffer << (5 - bits)) & 31];
  return text;
}

/** 오타 확인용 값(CRC-24). 보안을 위한 것이 아니라 옮겨 적다 틀린 글자를 알아채기 위한 것이다. */
function crc24(bytes) {
  let crc = 0xb704ce;
  bytes.forEach(function (byte) {
    crc ^= byte << 16;
    for (let bit = 0; bit < 8; bit += 1) {
      crc <<= 1;
      if (crc & 0x1000000) crc ^= 0x1864cfb;
    }
  });
  return crc & 0xffffff;
}

/** 새 연결 키: 무작위 256비트 + 오타 확인 24비트를 56글자로 적는다. */
function newCode() {
  // 무작위 UUID 하나에 난수 122비트가 들어 있다. 넷을 이어 해시해 256비트를 얻는다.
  const seed = [1, 2, 3, 4].map(function () {
    return Utilities.getUuid();
  });
  const secret = sha256Bytes(APP + "/new-code/v1:" + seed.join("|"));
  const check = crc24(secret);
  return encodeBase32(
    secret.concat([check >> 16, (check >> 8) & 255, check & 255]),
  );
}

/** 네 글자씩 끊어 두 줄로: ABCD-EFGH-… (태블릿 화면과 같은 모양) */
function codeLines(code) {
  const groups = code.match(/.{1,4}/g) || [];
  const lines = [];
  for (let start = 0; start < groups.length; start += 7) {
    lines.push(groups.slice(start, start + 7).join("-"));
  }
  return lines;
}
