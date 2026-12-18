// apps-script/Code.js 를 구글 밖에서 돌리기 위한 가짜 구글 서비스.
// 스크립트가 쓰는 만큼만 흉내 낸다. 실제 시트와 같다고 가정한 동작은 아래와 같다.
// - 셀에 적는 글이 ' 로 시작하면 그 표시는 떼고 글자 그대로 적는다.
// - = 로 시작하는 글은 수식이 된다. (그런 일이 있으면 formulas 에 적어 테스트가 알아챈다.)
// - 서식이 "일반 텍스트(@)"가 아닌 칸에 숫자처럼 생긴 글을 적으면 숫자로 바뀐다.
// - 시트 크기를 벗어난 범위를 고르면 오류가 난다.

import { createHash, randomUUID } from "node:crypto";
import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const SCRIPT = new URL("../../apps-script/Code.js", import.meta.url);

const isDate = (value) =>
  Object.prototype.toString.call(value) === "[object Date]";

class FakeRange {
  constructor(sheet, row, column, rows, columns) {
    if (
      row < 1 ||
      column < 1 ||
      rows < 1 ||
      columns < 1 ||
      row + rows - 1 > sheet.maxRows ||
      column + columns - 1 > sheet.maxColumns
    ) {
      throw new Error("범위가 시트 크기를 벗어났습니다.");
    }
    Object.assign(this, { sheet, row, column, rows, columns });
  }

  each(visit) {
    for (let r = 0; r < this.rows; r += 1) {
      for (let c = 0; c < this.columns; c += 1) {
        visit(this.row + r, this.column + c, r, c);
      }
    }
  }

  getValues() {
    const values = Array.from({ length: this.rows }, () => []);
    this.each((row, column, r, c) => {
      values[r][c] = this.sheet.cell(row, column);
    });
    return values;
  }

  setValues(values) {
    if (
      values.length !== this.rows ||
      values.some((row) => row.length !== this.columns)
    ) {
      throw new Error("값의 행·열 수가 범위와 다릅니다.");
    }
    this.each((row, column, r, c) => {
      this.sheet.enter(row, column, values[r][c]);
    });
    return this;
  }

  clearContent() {
    this.each((row, column) => this.sheet.cells.delete(`${row},${column}`));
    return this;
  }

  setNumberFormat(format) {
    this.each((row, column) =>
      this.sheet.formats.set(`${row},${column}`, format),
    );
    return this;
  }

  setFontWeight() {
    return this;
  }
  setBackground() {
    return this;
  }
  setFontColor() {
    return this;
  }
  setVerticalAlignment() {
    return this;
  }
  setWrap() {
    return this;
  }
}

export class FakeSheet {
  images = [];
  getImages() {
    return [...this.images];
  }
  setRowHeight() {}
  insertImage(blob, column, row) {
    const image = {
      blob,
      column,
      row,
      setAltTextTitle(title) {
        this.title = title;
      },
      getAltTextTitle() {
        return this.title;
      },
      getInherentWidth() {
        return 800;
      },
      getInherentHeight() {
        return 220;
      },
      setWidth(w) {
        this.width = w;
      },
      setHeight(h) {
        this.height = h;
      },
      remove: () => {
        this.images = this.images.filter((i) => i !== image);
      },
    };
    this.images.push(image);
    return image;
  }
  deleteRow(row) {
    const cells = new Map();
    for (const [key, value] of this.cells) {
      const [r, c] = key.split(",").map(Number);
      if (r !== row) cells.set((r > row ? r - 1 : r) + "," + c, value);
    }
    this.cells = cells;
    for (const image of this.images) if (image.row > row) image.row--;
  }
  cells = new Map();
  formats = new Map();
  maxRows = 1000;
  maxColumns = 26;
  frozenRows = 0;
  hidden = false;
  hiddenColumns = new Set();
  protections = [];

  constructor(book, name) {
    this.book = book;
    this.name = name;
  }

  cell(row, column) {
    return this.cells.get(`${row},${column}`) ?? "";
  }

  enter(row, column, value) {
    const key = `${row},${column}`;
    let stored = value;
    if (typeof value === "string") {
      if (value.startsWith("'")) stored = value.slice(1);
      else if (value.startsWith("=")) {
        this.book.formulas.push({ sheet: this.name, row, column, value });
        stored = "#수식";
      } else if (
        this.formats.get(key) !== "@" &&
        /^\s*-?\d+(\.\d+)?\s*$/.test(value)
      ) {
        stored = Number(value);
      }
    } else if (isDate(value)) {
      stored = new Date(value.getTime());
    }
    if (stored === "") this.cells.delete(key);
    else this.cells.set(key, stored);
  }

  /** 테스트에서 사람이 셀을 고친 것처럼 값을 바꾼다. */
  type(row, column, value) {
    this.enter(row, column, value);
  }

  getName() {
    return this.name;
  }
  setName(name) {
    this.name = name;
    return this;
  }
  getLastRow() {
    let last = 0;
    for (const key of this.cells.keys()) {
      last = Math.max(last, Number(key.split(",")[0]));
    }
    return last;
  }
  getMaxRows() {
    return this.maxRows;
  }
  getMaxColumns() {
    return this.maxColumns;
  }
  insertRowsAfter(row, count) {
    if (row !== this.maxRows) throw new Error("맨 아래에만 넣을 수 있습니다.");
    this.maxRows += count;
    return this;
  }
  insertColumnsAfter(column, count) {
    this.maxColumns += count;
    return this;
  }
  getRange(row, column, rows = 1, columns = 1) {
    return new FakeRange(this, row, column, rows, columns);
  }
  setFrozenRows(rows) {
    this.frozenRows = rows;
  }
  setColumnWidth() {
    return this;
  }
  hideColumns(column, count = 1) {
    for (let at = 0; at < count; at += 1) this.hiddenColumns.add(column + at);
  }
  hideSheet() {
    this.hidden = true;
    return this;
  }
  protect() {
    const protection = {
      description: "",
      warningOnly: false,
      setDescription(text) {
        this.description = text;
        return this;
      },
      setWarningOnly(flag) {
        this.warningOnly = flag;
        return this;
      },
    };
    this.protections.push(protection);
    return protection;
  }
  getProtections() {
    return this.protections;
  }

  /** 테스트용: 1행(제목) 아래의 내용을 행 배열로 돌려준다. */
  rows(columns = this.maxColumns) {
    const last = this.getLastRow();
    return last < 2 ? [] : this.getRange(2, 1, last - 1, columns).getValues();
  }
}

export class FakeBook {
  sheets = [];
  /** 수식으로 들어간 값. 방문자가 쓴 글이 여기에 들어오면 안 된다. */
  formulas = [];

  constructor(names = ["시트1"]) {
    for (const name of names) this.sheets.push(new FakeSheet(this, name));
  }
  getSheetByName(name) {
    return this.sheets.find((sheet) => sheet.name === name) ?? null;
  }
  getSheets() {
    return [...this.sheets];
  }
  insertSheet(name, index = this.sheets.length) {
    const sheet = new FakeSheet(this, name);
    this.sheets.splice(index, 0, sheet);
    return sheet;
  }
  removeSheet(name) {
    this.sheets = this.sheets.filter((sheet) => sheet.name !== name);
  }
  getSpreadsheetTimeZone() {
    return "Asia/Seoul";
  }
}

/**
 * 스크립트를 가짜 구글 서비스 위에 올린다.
 * script: 스크립트의 함수들(doPost, createConnectionKey, …)
 * call(request): 태블릿이 보낸 것처럼 요청하고 대답(JSON)을 읽는다.
 * issueKey(): 시트 메뉴의 "연결 키 만들기"를 실행하고, 창에 뜬 연결 키를 돌려준다.
 */
export function loadScript(book = new FakeBook(), source = SCRIPT) {
  const properties = new Map();
  /** 스크립트가 잠깐 기억해 두는 값. 실제로는 시간이 지나면 사라진다. 테스트에서는 clear() 로 시간이 지난 것을 흉내 낸다. */
  const cache = new Map();
  /** 스크립트가 시트를 연 횟수. */
  const stats = { opens: 0 };
  const ui = {
    /** 확인 창에서 누를 버튼. 비어 있으면 "확인". */
    answers: [],
    alerts: [],
    dialogs: [],
    menu: [],
    ButtonSet: { OK_CANCEL: "OK_CANCEL" },
    Button: { OK: "OK", CANCEL: "CANCEL" },
    alert(...args) {
      ui.alerts.push(args.filter((arg) => typeof arg === "string").join("\n"));
      return ui.answers.shift() ?? ui.Button.OK;
    },
    showModalDialog(output, title) {
      ui.dialogs.push({ title, html: output.html });
    },
    createMenu(title) {
      const menu = {
        addItem(label, handler) {
          ui.menu.push({ title, label, handler });
          return menu;
        },
        addSeparator: () => menu,
        addToUi() {},
      };
      return menu;
    },
  };
  const lock = {
    /** true 면 다른 요청이 표를 쓰는 중인 것처럼 차례를 얻지 못한다. */
    held: false,
    tryLock: () => !lock.held,
    waitLock() {
      if (lock.held) throw new Error("차례를 얻지 못했습니다.");
    },
    releaseLock() {},
  };
  const context = vm.createContext({
    console: { error() {}, log() {} },
    SpreadsheetApp: {
      getActiveSpreadsheet() {
        stats.opens += 1;
        return book;
      },
      getUi: () => ui,
      flush() {},
      ProtectionType: { SHEET: "SHEET" },
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (key) => properties.get(key) ?? null,
        setProperty: (key, value) => void properties.set(key, String(value)),
        deleteProperty: (key) => void properties.delete(key),
      }),
    },
    LockService: { getScriptLock: () => lock },
    CacheService: {
      getScriptCache: () => ({
        get: (key) => cache.get(key) ?? null,
        put: (key, value) => void cache.set(key, String(value)),
        remove: (key) => void cache.delete(key),
      }),
    },
    ContentService: {
      MimeType: { JSON: "JSON" },
      createTextOutput(text) {
        return {
          mime: "TEXT",
          setMimeType(mime) {
            this.mime = mime;
            return this;
          },
          getContent: () => text,
        };
      },
    },
    HtmlService: {
      createHtmlOutput(html) {
        const output = {
          html,
          setWidth: () => output,
          setHeight: () => output,
        };
        return output;
      },
    },
    Utilities: {
      base64Decode: (text) => Buffer.from(text, "base64"),
      newBlob: (bytes, type, name) => ({ bytes, type, name }),
      DigestAlgorithm: { SHA_256: "SHA_256" },
      Charset: { UTF_8: "UTF_8" },
      // 실제 서비스처럼 -128..127 의 바이트 배열을 돌려준다.
      computeDigest: (_algorithm, text) =>
        [...createHash("sha256").update(text, "utf8").digest()].map((byte) =>
          byte > 127 ? byte - 256 : byte,
        ),
      getUuid: () => randomUUID(),
    },
  });
  vm.runInContext(readFileSync(source, "utf8"), context, {
    filename: "Code.js",
  });

  const post = (text) =>
    JSON.parse(context.doPost({ postData: { contents: text } }).getContent());
  return {
    script: context,
    book,
    ui,
    lock,
    properties,
    cache,
    stats,
    post,
    call: (request) => post(JSON.stringify(request)),
    issueKey() {
      context.createConnectionKey();
      const dialog = ui.dialogs[ui.dialogs.length - 1];
      const shown = /<pre[^>]*>([^<]+)<\/pre>/.exec(dialog.html)[1];
      return shown.replace(/[\s-]/g, "");
    },
  };
}
