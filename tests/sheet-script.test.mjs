import assert from "node:assert/strict";
import { test } from "node:test";
import { createEntry, withCheckout } from "../src/entries.ts";
import { inspectCode } from "../src/sync/code.ts";
import { toRemote } from "../src/sync/remote.ts";
import { sheetToken } from "../src/sync/token.ts";
import { FakeBook, loadScript } from "./support/fake-google.mjs";

// 시트에 붙이는 스크립트(apps-script/Code.js)를 가짜 구글 서비스 위에서 돌려 확인한다.
// 실제 구글 시트에서 돌린 것은 아니다. (가짜가 가정한 동작은 tests/support/fake-google.mjs 맨 위에 적혀 있다.)

const T0 = 1_800_000_000_000;
const PNG = "data:image/png;base64,";

function visitor(id, name, extra = {}) {
  const entry = createEntry(
    {
      name,
      affiliation: extra.affiliation ?? "",
      message: extra.message ?? "",
      drawing: null,
    },
    extra.at ?? T0,
    id,
  );
  return toRemote(entry, extra.hasDrawing ?? false);
}

/** 연결 키를 받은 시트와, 그 키로 요청하는 함수. */
async function connected(book) {
  const sheet = loadScript(book);
  const code = sheet.issueKey();
  const token = await sheetToken(code);
  const send = (ops = [], more = {}) =>
    sheet.call({ v: 1, token, have: null, ops, want: [], ...more });
  return {
    ...sheet,
    code,
    token,
    send,
    table: sheet.book.getSheetByName("방문록"),
  };
}

test("연결 키 만들기: 표를 준비하고, 태블릿이 받아들이는 56글자 키를 보여 준다", async () => {
  const sheet = loadScript();
  const code = sheet.issueKey();

  assert.equal(inspectCode(code).code, code);
  assert.equal(sheet.ui.dialogs.length, 1);

  // 비어 있던 "시트1"을 그대로 표로 쓴다.
  assert.deepEqual(
    sheet.book.getSheets().map((item) => item.getName()),
    ["방문록", "손글씨"],
  );
  const table = sheet.book.getSheetByName("방문록");
  assert.deepEqual(table.getRange(1, 1, 1, 11).getValues()[0], [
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
  ]);
  assert.equal(table.frozenRows, 1);
  assert.deepEqual([...table.hiddenColumns], [10, 11]);
  assert.equal(table.protections[0].warningOnly, true);
  assert.equal(sheet.book.getSheetByName("손글씨").hidden, true);

  // 스크립트에는 키도 토큰도 남지 않는다.
  const stored = [...sheet.properties.values()].join(" ");
  assert.equal(sheet.properties.size, 1);
  assert.ok(!stored.includes(code));
  assert.ok(!stored.includes(await sheetToken(code)));
});

test("이미 내용이 있는 시트는 건드리지 않고 표를 새 시트로 만든다", () => {
  const book = new FakeBook(["예산"]);
  book.getSheetByName("예산").type(1, 1, "항목");
  loadScript(book).issueKey();
  assert.deepEqual(
    book.getSheets().map((item) => item.getName()),
    ["방문록", "예산", "손글씨"],
  );
  assert.equal(book.getSheetByName("예산").cell(1, 1), "항목");
});

test("토큰이 맞지 않으면 아무것도 읽거나 쓸 수 없다", async () => {
  const sheet = await connected();
  assert.equal(
    sheet.send([{ op: "create", entry: visitor("a", "김하나"), drawing: null }])
      .ok,
    true,
  );

  const attempts = [
    { v: 1, have: null, ops: [], want: [] },
    { v: 1, token: "", have: null },
    { v: 1, token: "0".repeat(64), have: null },
    { v: 1, token: sheet.token.toUpperCase(), have: null },
    { v: 1, token: sheet.code, have: null },
    { v: 1, token: [sheet.token], have: null },
    { v: 1, token: await sheetToken(loadScript().issueKey()), have: null },
  ];
  for (const request of attempts) {
    assert.deepEqual(sheet.call(request), { ok: false, error: "denied" });
  }
  // 거절하는 대답에는 기록이 한 글자도 실리지 않는다.
  assert.ok(!JSON.stringify(sheet.call(attempts[2])).includes("김하나"));
  assert.ok(!sheet.script.doGet().getContent().includes("김하나"));
});

test("형식이 맞지 않는 요청은 받지 않는다", async () => {
  const sheet = await connected();
  const bad = { ok: false, error: "bad-request" };
  assert.deepEqual(sheet.post(""), bad);
  assert.deepEqual(sheet.post("{"), bad);
  assert.deepEqual(sheet.post("[]"), bad);
  assert.deepEqual(sheet.post("null"), bad);
  assert.deepEqual(sheet.call({ v: 2, token: sheet.token }), bad);
  assert.deepEqual(sheet.post(" ".repeat(8_000_001)), bad);
  const many = Array.from({ length: 51 }, (_, index) => ({
    op: "remove",
    id: `x${index}`,
  }));
  assert.deepEqual(sheet.send(many), bad);
  assert.deepEqual(sheet.send([], { want: ["a", "b", "c", "d", "e"] }), bad);
});

test("키를 만들기 전이거나 연결을 끊은 뒤에는 누구도 들어올 수 없다", async () => {
  const fresh = loadScript();
  assert.deepEqual(fresh.call({ v: 1, token: "0".repeat(64) }), {
    ok: false,
    error: "denied",
  });

  const sheet = await connected();
  sheet.script.revokeConnectionKey();
  assert.equal(sheet.send().error, "denied");
});

test("연결 키를 새로 만들면 예전 키는 더 쓸 수 없다. 취소하면 그대로다", async () => {
  const sheet = await connected();
  sheet.send([{ op: "create", entry: visitor("a", "김하나"), drawing: null }]);

  sheet.ui.answers.push("CANCEL");
  sheet.script.createConnectionKey();
  assert.equal(sheet.send().ok, true);

  const next = await sheetToken(sheet.issueKey());
  assert.equal(sheet.send().error, "denied");
  const answer = sheet.call({ v: 1, token: next, have: null });
  // 표의 기록은 그대로 남는다.
  assert.deepEqual(
    answer.entries.map((entry) => entry.name),
    ["김하나"],
  );
});

test("입장·퇴장이 사람이 읽는 표로 적힌다 (입장한 순서대로)", async () => {
  const sheet = await connected();
  const late = visitor("b", "이둘", { at: T0 + 60_000, affiliation: "개발팀" });
  const early = visitor("a", "김하나", {
    at: T0,
    message: "반갑습니다\n또 올게요",
  });
  const answer = sheet.send([
    { op: "create", entry: late, drawing: null },
    { op: "create", entry: early, drawing: null },
  ]);
  assert.deepEqual(answer.results, ["ok", "ok"]);
  assert.deepEqual(answer.entries, [early, late]);

  const left = toRemote(
    withCheckout(
      { ...early, drawing: null },
      T0 + 25 * 60_000,
      T0 + 25 * 60_000,
    ),
    false,
  );
  assert.deepEqual(sheet.send([{ op: "update", entry: left }]).results, ["ok"]);

  const rows = sheet.table.rows(9);
  assert.deepEqual(rows[0], [
    1,
    "김하나",
    "",
    new Date(T0),
    new Date(T0 + 25 * 60_000),
    25,
    "퇴장",
    "반갑습니다\n또 올게요",
    "",
  ]);
  assert.deepEqual(rows[1], [
    2,
    "이둘",
    "개발팀",
    new Date(T0 + 60_000),
    "",
    "",
    "입장 중",
    "",
    "",
  ]);
  assert.equal(sheet.table.cell(2, 10), "a");
});

test("방문자가 쓴 글은 수식으로 실행되지 않고, 숫자·날짜로 바뀌지도 않는다", async () => {
  const sheet = await connected();
  const texts = [
    '=IMPORTXML(A1&B1,"//a")',
    "+82 10-0000-0000",
    "-1+1",
    "@SUM(A1:A9)",
    "'=1+1",
    "007",
    "3.14",
    "TRUE",
  ];
  const ops = texts.map((text, index) => ({
    op: "create",
    entry: visitor(`f${index}`, text, {
      at: T0 + index,
      affiliation: text,
      message: text,
    }),
    drawing: null,
  }));
  const answer = sheet.send(ops);
  assert.ok(answer.results.every((result) => result === "ok"));

  assert.deepEqual(sheet.book.formulas, []);
  sheet.table.rows(9).forEach((row, index) => {
    assert.deepEqual(
      [row[1], row[2], row[7]],
      [texts[index], texts[index], texts[index]],
    );
  });
  // 태블릿이 받는 내용도 적은 그대로다.
  assert.deepEqual(
    answer.entries.map((entry) => entry.name),
    texts,
  );
});

test("형식이 맞지 않는 기록은 표에 넣지 않는다", async () => {
  const sheet = await connected();
  const ok = visitor("ok", "정상");
  const cases = [
    { ...ok, id: "../etc" },
    { ...ok, id: "" },
    { ...ok, name: "" },
    { ...ok, name: "   " },
    { ...ok, name: "가".repeat(31) },
    { ...ok, name: "줄\n바꿈" },
    { ...ok, affiliation: "나".repeat(41) },
    { ...ok, message: "다".repeat(201) },
    { ...ok, message: "제어\u0007문자" },
    { ...ok, message: 12 },
    { ...ok, createdAt: 0 },
    { ...ok, createdAt: "오늘" },
    { ...ok, createdAt: Infinity },
    { ...ok, updatedAt: ok.createdAt - 1 },
    { ...ok, checkedOutAt: ok.createdAt - 1 },
    { ...ok, hasDrawing: "yes" },
    null,
    "기록",
  ];
  const ops = cases.map((entry) => ({ op: "create", entry, drawing: null }));
  ops.push({ op: "create", entry: ok, drawing: "data:text/html;base64,AAAA" });
  ops.push({ op: "create", entry: ok, drawing: `${PNG}<script>` });
  ops.push({ op: "create", entry: ok, drawing: PNG + "A".repeat(900_000) });
  ops.push({ op: "remove", id: "a b" });
  ops.push({ op: "drop-table" });
  ops.push(null);
  const answer = sheet.send(ops);
  assert.ok(
    answer.results.every((result) => result === "denied"),
    answer.results.join(),
  );
  assert.deepEqual(answer.entries, []);
  assert.deepEqual(sheet.table.rows(), []);

  // 이모지는 한 글자로 센다. (태블릿의 글자 수 제한과 같다.)
  const emoji = visitor("e", "😀".repeat(30));
  assert.deepEqual(
    sheet.send([{ op: "create", entry: emoji, drawing: null }]).results,
    ["ok"],
  );
});

test("같은 변경을 다시 보내도 한 번만 반영되고, 늦게 온 예전 변경은 새 내용을 덮지 못한다", async () => {
  const sheet = await connected();
  const entry = visitor("a", "김하나");
  const create = { op: "create", entry, drawing: null };
  assert.deepEqual(sheet.send([create, create]).results, ["ok", "ok"]);
  assert.deepEqual(sheet.send([create]).results, ["ok"]);
  assert.equal(sheet.table.rows().length, 1);

  const out = toRemote(
    withCheckout({ ...entry, drawing: null }, T0 + 5000, T0 + 5000),
    false,
  );
  const undo = toRemote(
    withCheckout({ ...out, drawing: null }, null, T0 + 9000),
    false,
  );
  sheet.send([{ op: "update", entry: undo }]);
  // 퇴장(먼저 한 변경)이 퇴장 취소(나중 변경)보다 늦게 도착했다.
  const answer = sheet.send([{ op: "update", entry: out }, create]);
  assert.deepEqual(answer.results, ["ok", "ok"]);
  assert.deepEqual(answer.entries, [undo]);
});

test("다른 태블릿이 지운 기록은 고쳐 써도 되살아나지 않는다", async () => {
  const sheet = await connected();
  const entry = visitor("a", "김하나");
  sheet.send([{ op: "create", entry, drawing: null }]);
  assert.deepEqual(
    sheet.send([
      { op: "remove", id: "a" },
      { op: "remove", id: "a" },
    ]).results,
    ["ok", "ok"],
  );

  const out = toRemote(
    withCheckout({ ...entry, drawing: null }, T0 + 5000, T0 + 5000),
    false,
  );
  const answer = sheet.send([{ op: "update", entry: out }]);
  assert.deepEqual(answer.results, ["missing"]);
  assert.deepEqual(answer.entries, []);
  assert.deepEqual(sheet.table.rows(), []);
});

test("손글씨는 셀 크기에 맞게 나눠 적고, 그대로 되돌려 준다", async () => {
  const sheet = await connected();
  const drawings = sheet.book.getSheetByName("손글씨");
  const big = PNG + "+/Ab".repeat(30_000);
  const small = `${PNG}iVBORw0KGgo=`;
  sheet.send([
    {
      op: "create",
      entry: visitor("a", "김하나", { hasDrawing: true }),
      drawing: big,
    },
    {
      op: "create",
      entry: visitor("b", "이둘", { at: T0 + 1, hasDrawing: true }),
      drawing: small,
    },
  ]);

  const stored = drawings.rows(3);
  assert.deepEqual(
    stored.map((row) => [row[0], row[1]]),
    [
      ["a", 1],
      ["a", 2],
      ["a", 3],
      ["b", 1],
    ],
  );
  assert.ok(stored.every((row) => row[2].length <= 50_000));
  assert.deepEqual(sheet.book.formulas, []);
  assert.equal(sheet.table.cell(2, 9), "있음");

  const answer = sheet.send([], { want: ["a", "b", "no-such-id", "../x"] });
  assert.deepEqual(answer.drawings, { a: big, b: small, "no-such-id": null });

  // 퇴장해도 손글씨는 그대로다. 손글씨를 다시 올려도 처음 것이 남는다.
  const entry = visitor("a", "김하나", { hasDrawing: true });
  const out = toRemote(
    withCheckout({ ...entry, drawing: null }, T0 + 5000, T0 + 5000),
    false,
  );
  const updated = sheet.send([{ op: "update", entry: out }], { want: ["a"] });
  assert.equal(updated.entries[0].hasDrawing, true);
  assert.equal(updated.drawings.a, big);

  // 기록을 지우면 손글씨도 지워진다. 같은 요청에서 다시 만들면 새 손글씨만 남는다.
  const again = sheet.send(
    [
      { op: "remove", id: "a" },
      { op: "remove", id: "b" },
      {
        op: "create",
        entry: visitor("b", "이둘", { at: T0 + 1, hasDrawing: true }),
        drawing: `${PNG}AAAA`,
      },
    ],
    { want: ["a", "b"] },
  );
  assert.deepEqual(again.drawings, { a: null, b: `${PNG}AAAA` });
  assert.deepEqual(
    drawings
      .rows(3)
      .filter((row) => row[0] !== "")
      .map((row) => row[0]),
    ["b"],
  );
});

test("표가 그대로면 목록을 다시 보내지 않고, 시트에서 손으로 지운 행은 지워진 것으로 알린다", async () => {
  const sheet = await connected();
  const first = sheet.send([
    { op: "create", entry: visitor("a", "김하나"), drawing: null },
    {
      op: "create",
      entry: visitor("b", "이둘", { at: T0 + 1 }),
      drawing: null,
    },
  ]);
  // 방금 확인한 판을 가진 태블릿에는 표를 열지 않고, 차례도 기다리지 않고 답한다.
  const opens = sheet.stats.opens;
  sheet.lock.held = true;
  const same = sheet.send([], { have: first.rev });
  sheet.lock.held = false;
  assert.deepEqual(same, { ok: true, rev: first.rev, results: [] });
  assert.equal(sheet.stats.opens, opens);
  // 다른 판을 가진 태블릿에는 표를 열어 목록을 보낸다.
  assert.equal(sheet.send([], { have: "old" }).entries.length, 2);
  assert.equal(sheet.stats.opens, opens + 1);

  // 사람이 시트에서 첫 행을 지웠다. 기억해 둔 시간(20초)이 지나기 전에는 그대로라고 답하고,
  sheet.table.getRange(2, 1, 1, 11).clearContent();
  assert.equal(sheet.send([], { have: first.rev }).entries, undefined);
  // 지나면 표를 다시 읽어 알아챈다.
  sheet.cache.clear();
  const after = sheet.send([], { have: first.rev });
  assert.notEqual(after.rev, first.rev);
  assert.deepEqual(
    after.entries.map((entry) => entry.id),
    ["b"],
  );

  // 보이는 칸만 고친 것은 태블릿에 전해지지 않고, 다음 변경 때 원본대로 되돌아간다.
  sheet.table.type(3, 2, "'누군가 고친 이름");
  sheet.cache.clear();
  assert.equal(sheet.send([], { have: after.rev }).entries, undefined);
  sheet.send([
    {
      op: "create",
      entry: visitor("c", "박셋", { at: T0 + 2 }),
      drawing: null,
    },
  ]);
  assert.deepEqual(
    sheet.table.rows(2).map((row) => row[1]),
    ["이둘", "박셋"],
  );
});

test("원본 칸이 망가진 행은 지워진 것으로 치지 않고, 읽을 수 없다고 알린다", async () => {
  const sheet = await connected();
  const entry = visitor("a", "김하나");
  sheet.send([
    { op: "create", entry, drawing: null },
    {
      op: "create",
      entry: visitor("b", "이둘", { at: T0 + 1 }),
      drawing: null,
    },
  ]);
  sheet.table.type(2, 11, "=망가뜨림(");

  const answer = sheet.send();
  assert.deepEqual(
    answer.entries.map((item) => item.id),
    ["b"],
  );
  assert.deepEqual(answer.unreadable, ["a"]);

  // 다른 변경으로 표를 다시 적어도 그 행은 남는다.
  sheet.send([
    {
      op: "create",
      entry: visitor("c", "박셋", { at: T0 + 2 }),
      drawing: null,
    },
  ]);
  assert.deepEqual(sheet.send().unreadable, ["a"]);

  // 태블릿이 가진 내용을 다시 보내면 고쳐진다.
  const out = toRemote(
    withCheckout({ ...entry, drawing: null }, T0 + 5000, T0 + 5000),
    false,
  );
  const fixed = sheet.send([{ op: "update", entry: out }]);
  assert.deepEqual(fixed.unreadable, []);
  assert.deepEqual(fixed.entries[0], out);
});

test("표 시트가 없어지면 '기록 0건'이라고 답하지 않고 거절한다", async () => {
  const sheet = await connected();
  sheet.send([{ op: "create", entry: visitor("a", "김하나"), drawing: null }]);
  sheet.book.removeSheet("방문록");
  assert.deepEqual(sheet.send(), { ok: false, error: "denied" });
});

test("다른 요청이 표를 쓰는 중이면 잠시 뒤 다시 오라고 답한다", async () => {
  const sheet = await connected();
  sheet.lock.held = true;
  assert.deepEqual(sheet.send(), { ok: false, error: "busy" });
  sheet.lock.held = false;
  assert.equal(sheet.send().ok, true);
});

test("'표 다시 정리'는 원본을 기준으로 보이는 칸을 되돌린다", async () => {
  const sheet = await connected();
  sheet.send([{ op: "create", entry: visitor("a", "김하나"), drawing: null }]);
  sheet.table.type(2, 2, "'엉뚱한 이름");
  sheet.table.type(1, 2, "'제목을 지움");
  sheet.script.rebuildTable();
  assert.equal(sheet.table.cell(1, 2), "이름");
  assert.equal(sheet.table.cell(2, 2), "김하나");
  assert.match(sheet.ui.alerts.at(-1), /기록 1건 · 시간대 Asia\/Seoul/);
});

test("표는 5000건까지만 받는다", async () => {
  const sheet = await connected();
  for (let batch = 0; batch < 100; batch += 1) {
    const ops = Array.from({ length: 50 }, (_, index) => ({
      op: "create",
      entry: visitor(`v${batch}-${index}`, "방문자", {
        at: T0 + batch * 50 + index,
      }),
      drawing: null,
    }));
    assert.ok(
      sheet.send(ops, { have: "x" }).results.every((result) => result === "ok"),
    );
  }
  const extra = sheet.send([
    { op: "create", entry: visitor("one-more", "방문자"), drawing: null },
  ]);
  assert.deepEqual(extra.results, ["denied"]);
  assert.equal(extra.entries.length, 5000);
  assert.equal(sheet.table.rows(1).length, 5000);
});
