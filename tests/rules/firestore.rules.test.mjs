// Firestore 에뮬레이터가 필요한 테스트. `npm run test:rules:emulator` 로 실행한다.
// 1부: 보안 규칙이 연결 키 없이는(방문록 ID 를 알아도) 아무것도 내주지 않고, 암호문이 아닌 것은 받지 않는지
// 2부: 실제 Firebase 통로(src/sync/firestore.ts)로 두 태블릿이 암호화된 기록을 주고받는지

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from "@firebase/rules-unit-testing";
import {
  Bytes,
  collection,
  collectionGroup,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  setDoc,
  setLogLevel,
  updateDoc,
} from "firebase/firestore";
import { createEntry, withCheckout } from "../../src/entries.ts";
import { generateCode } from "../../src/sync/code.ts";
import { openBook } from "../../src/sync/crypto.ts";
import { SyncEngine } from "../../src/sync/engine.ts";
import { createFirestoreTransport } from "../../src/sync/firestore.ts";
import { MemoryStore } from "../support/fake-sync.mjs";

/** 접근 토큰의 방문록 ID. 규칙과 같은 계산을 앱 코드와 별개로(Node 구현으로) 한다. */
function bookOf(token) {
  return createHash("sha256").update(token).digest("hex").slice(0, 32);
}

// 접근 토큰(연결 키에서 계산되는 값)과 그 방문록 ID.
const TOKEN = "ABCDEFGHJKMNPQRSTVWX0123456789AB";
const BOOK = bookOf(TOKEN);
const CLOSED_TOKEN = "C".repeat(32);
const CLOSED = bookOf(CLOSED_TOKEN);
const UNKNOWN_TOKEN = "Z".repeat(32);
const UNKNOWN = bookOf(UNKNOWN_TOKEN);
/** 다른 방문록의(또는 지어낸) 토큰. */
const WRONG_TOKEN = "0".repeat(32);
const PNG = "data:image/png;base64,iVBORw0KGgo=";
const T0 = 1_800_000_000_000;

let environment;

/** 암호문처럼 생긴 값. (규칙은 내용을 볼 수 없고 크기와 모양만 본다.) */
function sealed(size = 1053, fill = 1) {
  return Bytes.fromUint8Array(new Uint8Array(size).fill(fill));
}

function entryData(overrides = {}) {
  return { c: sealed(), updatedAt: T0, hasDrawing: false, ...overrides };
}

/** 로그인하지 않은 태블릿 한 대. */
function device() {
  return environment.unauthenticatedContext().firestore();
}

/** 기록이 놓이는 경로. */
function rootOf(book = BOOK, token = TOKEN) {
  return `guestbooks/${book}/access/${token}`;
}

function entriesOf(db, book = BOOK, token = TOKEN) {
  return collection(db, rootOf(book, token), "entries");
}

function drawingsOf(db, book = BOOK, token = TOKEN) {
  return collection(db, rootOf(book, token), "drawings");
}

/** 콘솔에서 하듯, 규칙을 거치지 않고 문서를 넣는다. */
async function seed(path, data) {
  await environment.withSecurityRulesDisabled((context) =>
    setDoc(doc(context.firestore(), path), data),
  );
}

/** 콘솔에서 보듯, 규칙을 거치지 않고 서버에 저장된 그대로 읽는다. */
async function peek(path) {
  let data;
  await environment.withSecurityRulesDisabled(async (context) => {
    data = (await getDoc(doc(context.firestore(), path))).data();
  });
  return data;
}

// 규칙이 거절하는 것을 확인하는 테스트라, Firebase 가 거절마다 남기는 경고는 끈다.
setLogLevel("silent");

before(async () => {
  environment = await initializeTestEnvironment({
    projectId: "demo-guestbook",
    firestore: { rules: readFileSync("firestore.rules", "utf8") },
  });
});

after(async () => {
  await environment?.cleanup();
});

beforeEach(async () => {
  await environment.clearFirestore();
  await seed(`guestbooks/${BOOK}`, { open: true });
  await seed(`guestbooks/${CLOSED}`, { open: false });
});

// ---------------------------------------------------------------- 1부: 규칙

test("방문록 등록 문서는 앱에서 읽거나 만들거나 찾아볼 수 없다", async () => {
  const db = device();
  await assertFails(getDoc(doc(db, "guestbooks", BOOK)));
  await assertFails(getDocs(collection(db, "guestbooks")));
  await assertFails(setDoc(doc(db, "guestbooks", UNKNOWN), { open: true }));
  await assertFails(updateDoc(doc(db, "guestbooks", CLOSED), { open: true }));
  await assertFails(deleteDoc(doc(db, "guestbooks", BOOK)));
});

test("열린 방문록에는 맞는 접근 토큰으로 암호문을 올리고 읽을 수 있다", async () => {
  const db = device();
  const entries = entriesOf(db);
  await assertSucceeds(setDoc(doc(entries, "v1"), entryData()));
  await assertSucceeds(getDoc(doc(entries, "v1")));
  const all = await assertSucceeds(getDocs(entries));
  assert.equal(all.size, 1);
});

test("방문록 ID 만 알고 접근 토큰을 모르면 읽을 수도, 쓸 수도, 지울 수도 없다", async () => {
  const db = device();
  await setDoc(doc(entriesOf(db), "v1"), entryData({ hasDrawing: true }));
  await setDoc(doc(drawingsOf(db), "v1"), { c: sealed() });

  const guesses = [
    WRONG_TOKEN, // 지어낸 토큰
    CLOSED_TOKEN, // 다른 방문록의 토큰
    BOOK, // 방문록 ID 를 토큰 자리에
    TOKEN.toLowerCase(), // 글자표가 다르다
    TOKEN.slice(0, 31), // 한 글자 모자란다
    `${TOKEN}0`,
  ];
  for (const token of guesses) {
    const entries = entriesOf(db, BOOK, token);
    const drawings = drawingsOf(db, BOOK, token);
    await assertFails(getDocs(entries));
    await assertFails(getDoc(doc(entries, "v1")));
    await assertFails(setDoc(doc(entries, "v2"), entryData()));
    await assertFails(
      updateDoc(doc(entries, "v1"), { c: sealed(), updatedAt: T0 + 1 }),
    );
    await assertFails(deleteDoc(doc(entries, "v1")));
    await assertFails(getDoc(doc(drawings, "v1")));
    await assertFails(setDoc(doc(drawings, "v2"), { c: sealed() }));
    await assertFails(deleteDoc(doc(drawings, "v1")));
  }

  // 토큰 없이 방문록 바로 아래에 쓰던 예전 자리도 닫혀 있다.
  const legacy = collection(db, "guestbooks", BOOK, "entries");
  await assertFails(getDocs(legacy));
  await assertFails(setDoc(doc(legacy, "v1"), entryData()));
  await assertFails(deleteDoc(doc(legacy, "v1")));

  // 기록은 그대로 남아 있다.
  assert.notEqual(await peek(`${rootOf()}/entries/v1`), undefined);
  assert.notEqual(await peek(`${rootOf()}/drawings/v1`), undefined);
});

test("방문록 아래를 훑어 접근 토큰을 찾아볼 수 없다", async () => {
  const db = device();
  await setDoc(doc(entriesOf(db), "v1"), entryData());
  await assertFails(getDocs(collection(db, "guestbooks", BOOK, "access")));
  await assertFails(getDoc(doc(db, "guestbooks", BOOK, "access", TOKEN)));
  await assertFails(
    setDoc(doc(db, "guestbooks", BOOK, "access", TOKEN), { open: true }),
  );
});

test("맞는 토큰이라도 등록되지 않았거나 닫힌 방문록은 읽고 쓸 수 없다", async () => {
  const db = device();
  for (const [book, token] of [
    [UNKNOWN, UNKNOWN_TOKEN],
    [CLOSED, CLOSED_TOKEN],
  ]) {
    const entries = entriesOf(db, book, token);
    await assertFails(getDocs(entries));
    await assertFails(getDoc(doc(entries, "v1")));
    await assertFails(setDoc(doc(entries, "v1"), entryData()));
    await assertFails(deleteDoc(doc(entries, "v1")));
    await assertFails(
      setDoc(doc(drawingsOf(db, book, token), "v1"), { c: sealed() }),
    );
  }
});

test("형식이 다른 ID 는 콘솔에 등록해도 열리지 않는다 (짧고 쉬운 이름 방지)", async () => {
  await seed("guestbooks/workshop", { open: true });
  await seed(`guestbooks/${BOOK.toUpperCase()}`, { open: true }); // 대문자
  const db = device();
  await assertFails(getDocs(entriesOf(db, "workshop", TOKEN)));
  await assertFails(getDocs(entriesOf(db, "workshop", "workshop")));
  await assertFails(getDocs(entriesOf(db, BOOK.toUpperCase(), TOKEN)));
});

test("연결 키를 몰라도 모든 방문록을 한꺼번에 훑는 조회는 막혀 있다", async () => {
  const db = device();
  await assertFails(getDocs(collectionGroup(db, "entries")));
  await assertFails(getDocs(collectionGroup(db, "drawings")));
  await assertFails(getDocs(collectionGroup(db, "access")));
});

test("암호문이 아닌 기록은 올릴 수 없다 (이름·한마디를 그대로 적은 문서 포함)", async () => {
  const entries = entriesOf(device());
  const bad = [
    // 암호화하지 않은 예전 모양
    {
      name: "홍길동",
      affiliation: "",
      message: "",
      hasDrawing: false,
      createdAt: T0,
      checkedOutAt: null,
      updatedAt: T0,
    },
    entryData({ name: "홍길동" }), // 암호문 옆에 평문 칸
    entryData({ c: "암호문이 아닌 글" }),
    entryData({ c: sealed(28) }), // IV 와 인증 태그가 들어갈 수 없는 길이
    entryData({ c: sealed(8193) }),
    entryData({ c: null }),
    entryData({ updatedAt: "어제" }),
    entryData({ updatedAt: 0 }),
    entryData({ updatedAt: 1.5 }),
    entryData({ hasDrawing: "yes" }),
  ];
  for (const data of bad) {
    await assertFails(setDoc(doc(entries, "v1"), data));
  }
  // 빠진 칸이 있는 기록
  for (const key of ["c", "updatedAt", "hasDrawing"]) {
    const missing = entryData();
    delete missing[key];
    await assertFails(setDoc(doc(entries, "v1"), missing));
  }
  await assertFails(setDoc(doc(entries, "bad id!"), entryData()));
  await assertFails(setDoc(doc(entries, "a".repeat(65)), entryData()));
  // 가장 짧은 암호문(빈 글)과 가장 긴 암호문은 받는다.
  await assertSucceeds(
    setDoc(doc(entries, "min"), entryData({ c: sealed(29) })),
  );
  await assertSucceeds(
    setDoc(doc(entries, "max"), entryData({ c: sealed(8192) })),
  );
});

test("수정은 암호문과 수정 시각만, 수정 시각이 커질 때만 할 수 있다", async () => {
  const ref = doc(entriesOf(device()), "v1");
  await setDoc(ref, entryData());

  // 퇴장
  await assertSucceeds(
    updateDoc(ref, { c: sealed(1053, 2), updatedAt: T0 + 5000 }),
  );
  // 뒤늦게 도착한 예전 변경(수정 시각이 같거나 작다)은 덮어쓰지 못한다.
  await assertFails(
    updateDoc(ref, { c: sealed(1053, 3), updatedAt: T0 + 5000 }),
  );
  await assertFails(
    updateDoc(ref, { c: sealed(1053, 3), updatedAt: T0 + 1000 }),
  );
  // 수정 시각은 그대로 두고 암호문만 바꿀 수도 없다.
  await assertFails(updateDoc(ref, { c: sealed(1053, 3) }));
  // 퇴장 취소
  await assertSucceeds(
    updateDoc(ref, { c: sealed(1053, 4), updatedAt: T0 + 6000 }),
  );
  // 손글씨 유무는 고칠 수 없고, 다른 칸을 붙일 수도 없다.
  await assertFails(updateDoc(ref, { hasDrawing: true, updatedAt: T0 + 7000 }));
  await assertFails(updateDoc(ref, { name: "홍길동", updatedAt: T0 + 7000 }));
  await assertFails(updateDoc(ref, { c: "평문", updatedAt: T0 + 7000 }));
  // 통째로 다시 쓰는 것도 같은 규칙을 받는다.
  await assertFails(
    setDoc(ref, entryData({ hasDrawing: true, updatedAt: T0 + 7000 })),
  );
  await assertSucceeds(setDoc(ref, entryData({ updatedAt: T0 + 7000 })));
});

test("없는 기록은 수정할 수 없다 (다른 태블릿에서 지워진 경우)", async () => {
  const ref = doc(entriesOf(device()), "gone");
  await assertFails(updateDoc(ref, { c: sealed(), updatedAt: T0 + 1 }));
});

test("기록과 손글씨를 지울 수 있다", async () => {
  const db = device();
  const entry = doc(entriesOf(db), "v1");
  const drawing = doc(drawingsOf(db), "v1");
  await setDoc(entry, entryData({ hasDrawing: true }));
  await setDoc(drawing, { c: sealed() });
  await assertSucceeds(deleteDoc(entry));
  await assertSucceeds(deleteDoc(drawing));
});

test("손글씨는 암호문만, 한 번만 올릴 수 있고 목록으로는 볼 수 없다", async () => {
  const drawings = drawingsOf(device());
  await assertSucceeds(setDoc(doc(drawings, "v1"), { c: sealed() }));
  await assertSucceeds(getDoc(doc(drawings, "v1")));
  await assertFails(getDocs(drawings));
  // 덮어쓰기
  await assertFails(setDoc(doc(drawings, "v1"), { c: sealed(1053, 2) }));
  // 암호화하지 않은 그림
  await assertFails(setDoc(doc(drawings, "v2"), { data: PNG }));
  await assertFails(setDoc(doc(drawings, "v2"), { c: PNG }));
  await assertFails(setDoc(doc(drawings, "v2"), { c: sealed(), data: PNG }));
  await assertFails(setDoc(doc(drawings, "v2"), { c: sealed(28) }));
  await assertFails(setDoc(doc(drawings, "v2"), {}));
  await assertFails(setDoc(doc(drawings, "bad id!"), { c: sealed() }));
});

test("앱이 올리는 가장 큰 손글씨(90만 자)는 받고, 100만 바이트를 넘으면 거절한다", async () => {
  const drawings = drawingsOf(device());
  // 90만 자 + 형식 1 + IV 12 + 인증 태그 16
  await assertSucceeds(
    setDoc(doc(drawings, "big"), { c: sealed(900_000 + 29) }),
  );
  await assertFails(setDoc(doc(drawings, "huge"), { c: sealed(1_000_001) }));
});

// ---------------------------------------------------------------- 2부: 실제 통로

/** 실제 Firebase 통로에 연결된 태블릿 한 대. cipher 는 그 태블릿이 가진 연결 키로 만든 암호 도구. */
function tablet(cipher, store = new MemoryStore()) {
  const item = { store, status: null, engine: null };
  item.engine = new SyncEngine(
    store,
    createFirestoreTransport(device(), cipher),
    {
      onEntriesChanged: () => {},
      onStatus: (status) => {
        item.status = status;
      },
    },
  );
  item.engine.start();
  return item;
}

/** 앱에서 새 연결 키를 만들고, 그 방문록을 콘솔에 등록한 상황. */
async function newBook({ registered = true } = {}) {
  const code = generateCode();
  const cipher = await openBook(code);
  if (registered) await seed(`guestbooks/${cipher.bookId}`, { open: true });
  return { code, cipher, root: rootOf(cipher.bookId, cipher.accessToken) };
}

/** 조건이 될 때까지 기다린다. */
async function until(check, label) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`기다리던 일이 일어나지 않았습니다: ${label}`);
}

function visitor(id, name, extra = {}) {
  return createEntry(
    { name, affiliation: "", message: "", drawing: null, ...extra },
    T0,
    id,
  );
}

function online(...tablets) {
  return until(
    () => tablets.every((item) => item.status?.state === "online"),
    "태블릿이 연결됨",
  );
}

test("실제 통로: 앱이 계산한 방문록 ID 를 서버 규칙이 그대로 받아들인다", async () => {
  // 앱(Web Crypto)과 서버 규칙(hashing.sha256)의 계산이 한 글자라도 다르면 아무 태블릿도 연결되지 않는다.
  for (let round = 0; round < 5; round += 1) {
    const { cipher } = await newBook();
    assert.equal(cipher.bookId, bookOf(cipher.accessToken));
    const gate = tablet(cipher);
    await online(gate);
    await gate.engine.stop();
  }
});

test("실제 통로: 입구에서 입장 → 출구에 보임 → 출구에서 퇴장 → 입구에 반영 → 삭제 전파", async () => {
  const { code, cipher, root } = await newBook();
  const gate = tablet(cipher);
  // 출구 태블릿은 같은 연결 키를 따로 입력해 연결한다.
  const exit = tablet(await openBook(code));
  await online(gate, exit);

  await gate.engine.save([
    visitor("v1", "홍길동", { drawing: PNG, message: "반가워요" }),
  ]);
  await until(
    () => exit.store.entries.get("v1")?.drawing === PNG,
    "출구 태블릿에 입장 기록과 손글씨가 도착",
  );
  assert.equal(exit.store.entries.get("v1").name, "홍길동");
  assert.equal(exit.store.entries.get("v1").message, "반가워요");

  const mine = exit.store.entries.get("v1");
  await exit.engine.save([withCheckout(mine, T0 + 60_000, T0 + 60_000)]);
  await until(
    () => gate.store.entries.get("v1")?.checkedOutAt === T0 + 60_000,
    "입구 태블릿에 퇴장이 반영",
  );
  // 퇴장을 받아도 입구 태블릿의 손글씨는 그대로다.
  assert.equal(gate.store.entries.get("v1").drawing, PNG);
  await until(
    () => gate.status.pending === 0 && exit.status.pending === 0,
    "보낼 변경이 남지 않음",
  );
  assert.equal(gate.status.rejected + exit.status.rejected, 0);
  assert.equal(gate.status.unreadable + exit.status.unreadable, 0);

  await gate.engine.remove(["v1"]);
  await until(() => !exit.store.entries.has("v1"), "출구 태블릿에서도 삭제");
  await until(() => gate.status.pending === 0, "삭제가 서버에 반영");
  // 서버에도 기록과 손글씨가 남지 않는다.
  assert.equal(await peek(`${root}/entries/v1`), undefined);
  assert.equal(await peek(`${root}/drawings/v1`), undefined);

  await Promise.all([gate.engine.stop(), exit.engine.stop()]);
});

test("실제 통로: 서버에 저장된 문서에는 이름·소속·한마디·시각·손글씨가 보이지 않는다", async () => {
  const { code, cipher, root } = await newBook();
  const gate = tablet(cipher);
  await online(gate);
  await gate.engine.save([
    visitor("v1", "홍길동", {
      affiliation: "Geek Byte",
      message: "반가워요",
      drawing: PNG,
    }),
  ]);
  await until(() => gate.status.pending === 0, "기록이 올라감");

  const entry = await peek(`${root}/entries/v1`);
  const drawing = await peek(`${root}/drawings/v1`);
  // 암호문 말고는 서버 규칙에 필요한 두 값만 있다.
  assert.deepEqual(Object.keys(entry).sort(), ["c", "hasDrawing", "updatedAt"]);
  assert.deepEqual(Object.keys(drawing), ["c"]);
  assert.equal(entry.updatedAt, T0);
  assert.equal(entry.hasDrawing, true);

  const stored = Buffer.concat([
    Buffer.from(entry.c.toUint8Array()),
    Buffer.from(drawing.c.toUint8Array()),
  ]);
  for (const secret of [
    "홍길동",
    "Geek Byte",
    "반가워요",
    "iVBORw0KGgo",
    "data:image",
    String(T0),
  ]) {
    for (const encoding of ["utf8", "utf16le"]) {
      assert.equal(
        stored.includes(Buffer.from(secret, encoding)),
        false,
        `서버 문서에 "${secret}" 이(가) 보입니다`,
      );
    }
  }
  // 기록의 암호문은 길이를 채워, 이름·한마디가 얼마나 긴지도 드러나지 않는다.
  assert.equal(entry.c.toUint8Array().length, 1 + 12 + 1024 + 16);
  // 연결 키는 서버 어디에도 없다. 경로에는 연결 키에서 계산한 값(방문록 ID · 접근 토큰)만 쓰인다.
  assert.equal(root.includes(code.slice(0, 12)), false);
  assert.equal(root.toUpperCase().includes(code.slice(0, 12)), false);

  await gate.engine.stop();
});

test("실제 통로: 방문록 ID 만 아는 기기는 '거절'되고, 기록을 받지도 지우지도 못한다", async () => {
  const { cipher, root } = await newBook();
  const gate = tablet(cipher);
  await online(gate);
  await gate.engine.save([visitor("v1", "홍길동", { drawing: PNG })]);
  await until(() => gate.status.pending === 0, "기록이 올라감");

  // 화면이나 콘솔에서 방문록 ID 를 본 사람이 다른 연결 키로 그 방문록에 붙어 보려 한다.
  const other = await openBook(generateCode());
  const store = new MemoryStore();
  await store.apply({ putEntries: [visitor("fake", "가짜 기록")] });
  const snoop = tablet({ ...other, bookId: cipher.bookId }, store);
  await until(() => snoop.status?.state === "denied", "거절 상태");
  assert.deepEqual([...store.entries.keys()], ["fake"]);
  await snoop.engine.remove(["v1"]);
  await snoop.engine.tick();
  await new Promise((resolve) => setTimeout(resolve, 300));

  // 서버의 기록은 그대로이고, 가짜 기록은 올라가지 않았다.
  assert.notEqual(await peek(`${root}/entries/v1`), undefined);
  assert.notEqual(await peek(`${root}/drawings/v1`), undefined);
  assert.equal(await peek(`${root}/entries/fake`), undefined);
  assert.equal(gate.store.entries.has("v1"), true);

  await Promise.all([gate.engine.stop(), snoop.engine.stop()]);
});

test("실제 통로: 암호문을 손에 넣어도(접근 토큰까지 알아도) 연결 키가 없으면 풀지 못한다", async () => {
  const { cipher } = await newBook();
  const gate = tablet(cipher);
  await online(gate);
  await gate.engine.save([visitor("v1", "홍길동", { drawing: PNG })]);
  await until(() => gate.status.pending === 0, "기록이 올라감");

  // 서버를 들여다볼 수 있어 경로(방문록 ID · 접근 토큰)는 알지만 연결 키는 모르는 기기.
  const other = await openBook(generateCode());
  const snoop = tablet({
    bookId: cipher.bookId,
    accessToken: cipher.accessToken,
    seal: other.seal,
    open: other.open,
  });
  await online(snoop);
  assert.equal(snoop.store.entries.size, 0);
  assert.equal(snoop.status.unreadable, 1);

  await Promise.all([gate.engine.stop(), snoop.engine.stop()]);
});

test("실제 통로: 누군가 서버의 암호문을 고쳐 써도 태블릿의 기록은 바뀌거나 지워지지 않는다", async () => {
  const { code, cipher, root } = await newBook();
  const gate = tablet(cipher);
  const exit = tablet(await openBook(code));
  await online(gate, exit);
  await gate.engine.save([visitor("v1", "홍길동", { message: "원래 한마디" })]);
  await until(() => exit.store.entries.has("v1"), "출구에 도착");
  await until(() => gate.status.pending === 0, "기록이 올라감");

  // 서버를 직접 고칠 수 있는 사람이 연결 키 없이 암호문을 바꿔 쓴다.
  await seed(`${root}/entries/v1`, entryData({ updatedAt: T0 + 1 }));
  await until(
    () => gate.status.unreadable === 1 && exit.status.unreadable === 1,
    "두 태블릿이 풀 수 없는 기록을 알아챔",
  );
  for (const item of [gate, exit]) {
    assert.equal(item.store.entries.get("v1").message, "원래 한마디");
    assert.equal(item.store.entries.get("v1").updatedAt, T0);
  }

  // 예전 암호문을 새 수정 시각으로 되돌려 놓아도(되감기) 받아들이지 않는다.
  const original = await cipher.seal("entry", "v1", T0, "{}", 1024);
  await seed(
    `${root}/entries/v1`,
    entryData({ c: Bytes.fromUint8Array(original), updatedAt: T0 + 2 }),
  );
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(gate.status.unreadable, 1);
  assert.equal(gate.store.entries.get("v1").message, "원래 한마디");

  await Promise.all([gate.engine.stop(), exit.engine.stop()]);
});

test("실제 통로: 등록되지 않은 방문록이면 '거절' 상태가 되고 기록을 보내거나 지우지 않는다", async () => {
  const { cipher, root } = await newBook({ registered: false });
  const store = new MemoryStore();
  await store.apply({ putEntries: [visitor("mine", "홍길동")] });
  const lonely = tablet(cipher, store);
  await until(() => lonely.status?.state === "denied", "거절 상태");
  assert.equal(store.entries.has("mine"), true);
  assert.equal(lonely.status.rejected, 0);
  assert.equal(await peek(`${root}/entries/mine`), undefined);

  // 관리자가 콘솔에서 방문록을 등록하면 다음 점검 때 이어지고 기록이 올라간다.
  await seed(`guestbooks/${cipher.bookId}`, { open: true });
  await lonely.engine.tick();
  await online(lonely);
  await until(() => lonely.status.pending === 0, "기록이 올라감");
  const uploaded = await peek(`${root}/entries/mine`);
  const text = await cipher.open(
    "entry",
    "mine",
    T0,
    uploaded.c.toUint8Array(),
  );
  assert.equal(text.includes("홍길동"), true);
  await lonely.engine.stop();
});

test("실제 통로: 콘솔에서 방문록을 닫으면 연결 키를 가진 태블릿도 더는 읽고 쓰지 못한다", async () => {
  const { cipher, root } = await newBook();
  const gate = tablet(cipher);
  await online(gate);
  await gate.engine.save([visitor("v1", "홍길동")]);
  await until(() => gate.status.pending === 0, "기록이 올라감");

  await seed(`guestbooks/${cipher.bookId}`, { open: false });
  await gate.engine.save([visitor("v2", "김민준")]);
  await until(
    () => gate.status.rejected === 1 || gate.status.state === "denied",
    "닫힌 뒤의 기록은 거절됨",
  );
  assert.equal(await peek(`${root}/entries/v2`), undefined);
  // 태블릿의 기록은 그대로 남는다.
  assert.equal(gate.store.entries.has("v1"), true);
  assert.equal(gate.store.entries.has("v2"), true);
  await gate.engine.stop();
});

test("실제 통로: 지운 직후 백업에서 다시 불러온 기록은 서버와 다른 태블릿에 되살아난다", async () => {
  const { code, cipher, root } = await newBook();
  const gate = tablet(cipher);
  const exit = tablet(await openBook(code));
  await online(gate, exit);
  const original = visitor("v1", "홍길동", { drawing: PNG });
  await gate.engine.save([original]);
  await until(
    () => exit.store.entries.get("v1")?.drawing === PNG,
    "출구에 도착",
  );
  await until(() => gate.status.pending === 0, "기록이 올라감");

  // 지우는 요청이 서버에 닿기도 전에 같은 기록을 다시 들인다.
  await gate.engine.remove(["v1"]);
  await gate.engine.save([{ ...original, updatedAt: T0 + 1000 }]);

  await until(
    async () => (await peek(`${root}/entries/v1`))?.updatedAt === T0 + 1000,
    "서버에 다시 올라감",
  );
  await until(
    () => exit.store.entries.get("v1")?.updatedAt === T0 + 1000,
    "출구 태블릿에 다시 도착",
  );
  await until(
    () => exit.store.entries.get("v1")?.drawing === PNG,
    "손글씨도 다시 도착",
  );
  await until(() => gate.status.pending === 0, "보낼 변경이 남지 않음");
  assert.equal(gate.store.entries.get("v1").drawing, PNG);
  assert.equal(gate.status.rejected, 0);
  assert.notEqual(await peek(`${root}/drawings/v1`), undefined);

  await Promise.all([gate.engine.stop(), exit.engine.stop()]);
});

test("실제 통로: 이미 서버에서 지워진 기록의 퇴장은 되살아나지 않는다", async () => {
  const { code, cipher, root } = await newBook();
  const gate = tablet(cipher);
  const exit = tablet(await openBook(code));
  await online(gate, exit);
  await gate.engine.save([visitor("v1", "홍길동")]);
  await until(() => exit.store.entries.has("v1"), "출구에 도착");

  // 관리자가 콘솔에서 직접 기록을 지웠다.
  await environment.withSecurityRulesDisabled((context) =>
    deleteDoc(doc(context.firestore(), `${root}/entries/v1`)),
  );
  await until(
    () => !gate.store.entries.has("v1") && !exit.store.entries.has("v1"),
    "두 태블릿에서 삭제",
  );
  await Promise.all([gate.engine.stop(), exit.engine.stop()]);
});
