import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cleanLine,
  cleanMessage,
  countInside,
  countOnDay,
  createEntry,
  findByName,
  isInside,
  isValidDrawing,
  LIMITS,
  nameKey,
  normalizeDraft,
  parseBackup,
  planImport,
  readTimes,
  serializeBackup,
  stayMs,
  validateDraft,
  withCheckout,
} from "../src/entries.ts";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const T0 = 1_800_000_000_000;

function entry(overrides = {}) {
  return {
    id: "a1",
    createdAt: T0,
    checkedOutAt: null,
    updatedAt: T0,
    name: "홍길동",
    affiliation: "Geek Byte",
    message: "안녕하세요",
    drawing: null,
    ...overrides,
  };
}

test("cleanLine 은 공백·줄바꿈을 정리하고 길이를 제한한다", () => {
  assert.equal(cleanLine("  홍\n길동 \t ", 30), "홍 길동");
  assert.equal(cleanLine("가나다라마", 3), "가나다");
  assert.equal(cleanLine("a\u0000b\u0007c", 30), "abc");
});

test("cleanLine 은 이모지를 반으로 자르지 않는다", () => {
  assert.equal(cleanLine("😀😀😀", 2), "😀😀");
});

test("cleanLine 은 풀어 쓴 한글(조합형)을 완성형으로 맞춘다", () => {
  const decomposed = "홍길동".normalize("NFD");
  assert.notEqual(decomposed, "홍길동");
  assert.equal(cleanLine(decomposed, 30), "홍길동");
});

test("cleanMessage 는 줄바꿈을 유지하되 과한 빈 줄을 줄인다", () => {
  assert.equal(
    cleanMessage("첫 줄  \r\n\r\n\r\n\r\n둘째 줄\t끝\u0000 ", 200),
    "첫 줄\n\n둘째 줄 끝",
  );
  assert.equal(cleanMessage("가".repeat(300), LIMITS.message).length, 200);
});

test("isValidDrawing 은 PNG data URL 만 허용한다", () => {
  assert.equal(isValidDrawing(PNG), true);
  assert.equal(isValidDrawing("data:image/svg+xml;base64,AAAA"), false);
  assert.equal(isValidDrawing("data:image/png;base64,<script>"), false);
  assert.equal(isValidDrawing("javascript:alert(1)"), false);
  assert.equal(isValidDrawing(null), false);
  assert.equal(
    isValidDrawing(`data:image/png;base64,${"A".repeat(2_000_001)}`),
    false,
  );
});

test("normalizeDraft · validateDraft: 이름은 필수다", () => {
  const blank = normalizeDraft({
    name: "   ",
    affiliation: " 학교 ",
    message: "",
    drawing: "bad",
  });
  assert.deepEqual(blank, {
    name: "",
    affiliation: "학교",
    message: "",
    drawing: null,
  });
  assert.equal(validateDraft(blank), "이름을 입력해 주세요.");
  assert.equal(validateDraft({ ...blank, name: "홍길동" }), null);
});

test("createEntry 는 정리된 값과 id·입장 시각을 담고, 퇴장 시각은 비워 둔다", () => {
  const created = createEntry(
    { name: " 홍길동 ", affiliation: "", message: " 반가워요 ", drawing: PNG },
    123,
    "fixed-id",
  );
  assert.deepEqual(created, {
    id: "fixed-id",
    createdAt: 123,
    checkedOutAt: null,
    updatedAt: 123,
    name: "홍길동",
    affiliation: "",
    message: "반가워요",
    drawing: PNG,
  });
  assert.match(createEntry(created).id, /^[\w-]{1,64}$/);
});

test("countOnDay 는 해당 날짜(현지 시각)의 기록만 센다", () => {
  const day = new Date(2026, 11, 13, 15, 0, 0);
  const entries = [
    entry({ id: "1", createdAt: new Date(2026, 11, 13, 0, 0, 0).getTime() }),
    entry({ id: "2", createdAt: new Date(2026, 11, 13, 23, 59, 59).getTime() }),
    entry({ id: "3", createdAt: new Date(2026, 11, 12, 23, 59, 59).getTime() }),
    entry({ id: "4", createdAt: new Date(2026, 11, 14, 0, 0, 0).getTime() }),
  ];
  assert.equal(countOnDay(entries, day), 2);
});

// ---------------------------------------------------------------- 입장·퇴장

test("withCheckout 은 퇴장 시각을 적고, null 이면 퇴장을 취소한다", () => {
  const inside = entry({ createdAt: 1000, updatedAt: 1000 });
  assert.equal(isInside(inside), true);

  const out = withCheckout(inside, 5000, 5000);
  assert.equal(out.checkedOutAt, 5000);
  assert.equal(isInside(out), false);
  assert.equal(inside.checkedOutAt, null); // 원래 기록은 바꾸지 않는다

  assert.equal(isInside(withCheckout(out, null, 6000)), true);
});

test("withCheckout 은 퇴장이 입장보다 앞서지 않게 한다", () => {
  const inside = entry({ createdAt: 1000, updatedAt: 1000 });
  const out = withCheckout(inside, 400, 400);
  assert.equal(out.checkedOutAt, 1000);
});

test("withCheckout 은 기기 시계가 느려도 수정 시각을 반드시 키운다", () => {
  // 다른 태블릿과 기록을 주고받을 때 "나중에 바꾼 쪽이 더 새롭다"가 지켜져야 한다.
  const inside = entry({ createdAt: 1000, updatedAt: 1000 });
  const out = withCheckout(inside, 400, 400);
  assert.equal(out.updatedAt, 1001);
  const undone = withCheckout(out, null, 300);
  assert.equal(undone.updatedAt, 1002);
});

test("withCheckout 은 퇴장할 때도 취소할 때도 수정 시각을 남긴다", () => {
  const inside = entry({ createdAt: 1000, updatedAt: 1000 });
  const out = withCheckout(inside, 5000, 5000);
  assert.equal(out.updatedAt, 5000);
  // 관리자가 나중에 퇴장을 취소하면 퇴장 시각은 지워지지만 바뀐 시각은 남는다.
  const undone = withCheckout(out, null, 7000);
  assert.equal(undone.checkedOutAt, null);
  assert.equal(undone.updatedAt, 7000);
});

test("stayMs 는 퇴장했으면 머문 시간, 아니면 지금까지의 시간이다", () => {
  const inside = entry({ createdAt: 1000 });
  assert.equal(stayMs(inside, 4000), 3000);
  assert.equal(stayMs(withCheckout(inside, 2500, 2500), 9999), 1500);
  assert.equal(stayMs(inside, 500), 0);
});

test("countInside 는 아직 퇴장하지 않은 기록만 센다", () => {
  const entries = [
    entry({ id: "1" }),
    entry({ id: "2", checkedOutAt: T0 + 100_000 }),
    entry({ id: "3" }),
  ];
  assert.equal(countInside(entries), 2);
  assert.equal(countInside([]), 0);
});

test("nameKey 는 띄어쓰기·대소문자·한글 저장 방식 차이를 무시한다", () => {
  assert.equal(nameKey(" 홍 길동 "), nameKey("홍길동"));
  assert.equal(nameKey("Jane  DOE"), nameKey("jane doe"));
  assert.equal(nameKey("홍길동".normalize("NFD")), nameKey("홍길동"));
  assert.notEqual(nameKey("홍길동"), nameKey("홍길순"));
  assert.equal(nameKey("   "), "");
});

test("findByName 은 이름이 완전히 같은 기록만 찾는다", () => {
  const entries = [
    entry({ id: "1", name: "홍길동" }),
    entry({ id: "2", name: "홍길동", affiliation: "다른 학교" }),
    entry({ id: "3", name: "홍길" }),
    entry({ id: "4", name: "홍길동전" }),
    entry({ id: "5", name: "Jane Doe" }),
  ];
  assert.deepEqual(
    findByName(entries, " 홍 길동").map((item) => item.id),
    ["1", "2"],
  );
  assert.deepEqual(
    findByName(entries, "janedoe").map((item) => item.id),
    ["5"],
  );
  // 일부만 입력해서는 다른 사람의 기록이 나오지 않는다.
  assert.deepEqual(findByName(entries, "홍"), []);
  assert.deepEqual(findByName(entries, ""), []);
  assert.deepEqual(findByName(entries, "   "), []);
});

test("readTimes 는 예전 기록(칸이 없음)과 잘못된 값을 안전하게 읽는다", () => {
  // 퇴장 기능이 생기기 전의 기록: 입장 중, 수정 시각은 입장 시각
  assert.deepEqual(readTimes({ createdAt: 1000 }), {
    checkedOutAt: null,
    updatedAt: 1000,
  });
  // 수정 시각이 없는 퇴장 기록: 퇴장 시각을 수정 시각으로 본다
  assert.deepEqual(readTimes({ createdAt: 1000, checkedOutAt: 3000 }), {
    checkedOutAt: 3000,
    updatedAt: 3000,
  });
  // 값이 모두 있으면 그대로
  assert.deepEqual(
    readTimes({ createdAt: 1000, checkedOutAt: null, updatedAt: 4000 }),
    { checkedOutAt: null, updatedAt: 4000 },
  );
  // 글자·입장보다 앞선 시각·무한대는 버린다
  assert.deepEqual(
    readTimes({ createdAt: 1000, checkedOutAt: "15:30", updatedAt: 5 }),
    { checkedOutAt: null, updatedAt: 1000 },
  );
  assert.deepEqual(
    readTimes({ createdAt: 1000, checkedOutAt: 5, updatedAt: Infinity }),
    { checkedOutAt: null, updatedAt: 1000 },
  );
});

// ---------------------------------------------------------------- 백업

test("백업은 저장했다가 그대로 다시 읽을 수 있다 (퇴장 시각 포함)", () => {
  const entries = [
    entry(),
    entry({ id: "b2", drawing: PNG, message: "" }),
    entry({ id: "c3", checkedOutAt: T0 + 360_000, updatedAt: T0 + 360_000 }),
  ];
  const text = serializeBackup(entries, "워크숍", new Date(0));
  assert.deepEqual(parseBackup(text), { entries, skipped: 0 });
});

test("parseBackup 은 퇴장 시각이 없는 예전 백업을 입장 중으로 읽는다", () => {
  const legacy = entry({ id: "old" });
  delete legacy.checkedOutAt;
  delete legacy.updatedAt;
  const text = JSON.stringify({
    app: "geekbyte-guestbook",
    version: 1,
    entries: [
      legacy,
      entry({ id: "bad-type", checkedOutAt: "15:30" }),
      entry({ id: "before-in", checkedOutAt: 5 }),
    ],
  });
  const { entries, skipped } = parseBackup(text);
  assert.equal(skipped, 0);
  assert.deepEqual(
    entries.map((item) => [item.id, item.checkedOutAt, item.updatedAt]),
    [
      ["old", null, T0],
      ["bad-type", null, T0],
      ["before-in", null, T0],
    ],
  );
});

test("parseBackup 은 잘못된 기록·중복 기록을 건너뛴다", () => {
  const text = JSON.stringify({
    app: "geekbyte-guestbook",
    version: 1,
    entries: [
      entry(),
      entry(), // 중복 id
      entry({ id: "no-name", name: "  " }),
      entry({ id: "bad id!" }),
      entry({ id: "bad-time", createdAt: "어제" }),
      entry({ id: "bad-drawing", drawing: "https://example.com/x.png" }),
      "문자열",
      null,
      entry({ id: "ok-2", name: " 김철수 ", affiliation: 42 }),
    ],
  });
  const { entries, skipped } = parseBackup(text);
  assert.deepEqual(
    entries.map((item) => item.id),
    ["a1", "ok-2"],
  );
  assert.equal(entries[1].name, "김철수");
  assert.equal(entries[1].affiliation, "");
  assert.equal(skipped, 7);
});

test("parseBackup 은 방문록 백업이 아닌 파일을 거부한다", () => {
  assert.throws(() => parseBackup("{ 깨진 json"), /JSON 형식/);
  assert.throws(() => parseBackup("[]"), /백업 파일이 아닙니다/);
  assert.throws(() => parseBackup("null"), /백업 파일이 아닙니다/);
  assert.throws(
    () => parseBackup(JSON.stringify({ app: "other", entries: [] })),
    /백업 파일이 아닙니다/,
  );
  assert.throws(
    () =>
      parseBackup(
        JSON.stringify({ app: "geekbyte-guestbook", version: 2, entries: [] }),
      ),
    /지원하지 않는 백업 버전/,
  );
});

test("planImport 는 없는 기록만 추가하고, 지금 바뀐 것으로 적는다", () => {
  const NOW = T0 + 900_000;
  const existing = [entry({ id: "x" })];
  const incoming = [entry({ id: "x" }), entry({ id: "y" })];
  const plan = planImport(existing, incoming, NOW);
  // 불러온 기록은 이 기기의 백업에 아직 없으므로 "백업 안 된 기록"으로 세어져야 한다.
  assert.deepEqual(plan.toSave, [entry({ id: "y", updatedAt: NOW })]);
  assert.equal(plan.added, 1);
  assert.equal(plan.updated, 0);
});

test("planImport 는 비어 있던 퇴장 시각만 채우고 내용은 덮어쓰지 않는다", () => {
  const NOW = T0 + 900_000;
  const existing = [
    entry({ id: "in", message: "이 기기의 내용" }),
    entry({ id: "out", checkedOutAt: T0 + 100_000 }),
  ];
  const incoming = [
    // 다른 기기에서 퇴장 처리된 같은 기록
    entry({ id: "in", message: "백업의 내용", checkedOutAt: T0 + 200_000 }),
    // 이 기기에서 이미 퇴장한 기록은 백업의 시각으로 바꾸지 않는다
    entry({ id: "out", checkedOutAt: T0 + 300_000 }),
  ];
  const plan = planImport(existing, incoming, NOW);
  assert.equal(plan.added, 0);
  assert.equal(plan.updated, 1);
  assert.deepEqual(plan.toSave, [
    entry({
      id: "in",
      message: "이 기기의 내용",
      checkedOutAt: T0 + 200_000,
      updatedAt: NOW,
    }),
  ]);
});

test("planImport 는 이 기기의 퇴장 기록을 입장 중으로 되돌리지 않는다", () => {
  const existing = [entry({ id: "out", checkedOutAt: T0 + 100_000 })];
  const plan = planImport(existing, [entry({ id: "out" })], T0 + 900_000);
  assert.deepEqual(plan, { toSave: [], added: 0, updated: 0 });
});
