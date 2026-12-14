// 서버에 올리는 기록의 암호화(src/sync/crypto.ts) 테스트.
// 앱은 브라우저의 Web Crypto 를 쓰고, 여기서는 Node 의 별도 구현(node:crypto)으로 같은 결과가 나오는지 견준다.
// (스스로 잠그고 스스로 푸는 것만 확인하면, 실제로 AES-256-GCM 인지 알 수 없다.)

import assert from "node:assert/strict";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
} from "node:crypto";
import { test } from "node:test";
import { codeSecret, encodeBase32, generateCode } from "../src/sync/code.ts";
import {
  BOOK_ID_LENGTH,
  bookIdOf,
  deriveBookId,
  openBook,
} from "../src/sync/crypto.ts";
import { parseSealed, sealedText } from "../src/sync/remote.ts";

const CODE = generateCode(() => Uint8Array.from({ length: 32 }, (_, i) => i));
const OTHER = generateCode(() => new Uint8Array(32));
const T0 = 1_800_000_000_000;
const SALT = "geekbyte-guestbook";

/** 문서에 적힌 방식대로 Node 의 구현으로 열쇠를 만든다. */
function expectedKeys(code) {
  const secret = codeSecret(code);
  const accessToken = encodeBase32(
    new Uint8Array(hkdfSync("sha256", secret, SALT, "v1 access token", 20)),
  );
  return {
    accessToken,
    bookId: createHash("sha256").update(accessToken).digest("hex").slice(0, 32),
    key: Buffer.from(hkdfSync("sha256", secret, SALT, "v1 record key", 32)),
  };
}

function aad(kind, bookId, id, version) {
  return Buffer.from(`geekbyte-guestbook|1|${kind}|${bookId}|${id}|${version}`);
}

function entry(overrides = {}) {
  return {
    id: "v1",
    name: "홍길동",
    affiliation: "Geek Byte",
    message: "반가워요",
    hasDrawing: false,
    createdAt: T0,
    checkedOutAt: null,
    updatedAt: T0,
    ...overrides,
  };
}

test("접근 토큰은 연결 키에서 HKDF-SHA-256 으로, 방문록 ID 는 그 토큰의 SHA-256 으로 계산한다", async () => {
  const book = await openBook(CODE);
  const expected = expectedKeys(CODE);
  assert.equal(book.accessToken, expected.accessToken);
  assert.equal(book.bookId, expected.bookId);
  assert.equal(await deriveBookId(CODE), book.bookId);
  assert.equal(await bookIdOf(book.accessToken), book.bookId);
  // 형식이 바뀌면 이미 연결한 태블릿들이 서로를 찾지 못한다. 값을 고정해 둔다.
  assert.equal(book.accessToken, "TF6TPH5KP9ZY3KXV1BC4PWFN57JNJB5J");
  assert.equal(book.bookId, "af4f6b60d9f7769c42da91020a197cc0");
  assert.equal(await deriveBookId(OTHER), "8e9e1e51ed111318375982a9b22d71c3");
  // firestore.rules 가 받는 모양
  assert.match(book.accessToken, /^[0-9A-HJKMNP-TV-Z]{32}$/);
  assert.match(book.bookId, /^[0-9a-f]{32}$/);
  assert.equal(BOOK_ID_LENGTH, 32);
});

test("방문록 ID · 접근 토큰에는 연결 키의 글자가 그대로 들어가지 않는다", async () => {
  for (let round = 0; round < 20; round += 1) {
    const code = generateCode();
    const { bookId, accessToken } = await openBook(code);
    assert.equal(code.includes(accessToken.slice(0, 12)), false);
    assert.equal(accessToken.includes(code.slice(0, 12)), false);
    assert.equal(code.toLowerCase().includes(bookId.slice(0, 12)), false);
    // 방문록 ID 는 접근 토큰과도 글자가 겹치지 않는다. (ID 를 보고 토큰을 알 수 없다.)
    assert.equal(
      accessToken.toLowerCase().includes(bookId.slice(0, 12)),
      false,
    );
  }
});

test("연결 키가 다르면 접근 토큰도 방문록 ID 도 다르다", async () => {
  const seen = new Set();
  for (let round = 0; round < 50; round += 1) {
    const { bookId, accessToken } = await openBook(generateCode());
    seen.add(bookId);
    seen.add(accessToken);
  }
  assert.equal(seen.size, 100);
});

test("봉인한 값은 AES-256-GCM 암호문이다: Node 구현으로 같은 열쇠를 만들어 풀 수 있다", async () => {
  const book = await openBook(CODE);
  const { bookId, key } = expectedKeys(CODE);
  assert.equal(key.length, 32); // 256비트
  const sealed = Buffer.from(
    await book.seal("entry", "v1", T0, "이름: 홍길동"),
  );

  assert.equal(sealed[0], 1);
  const iv = sealed.subarray(1, 13);
  const body = sealed.subarray(13, sealed.length - 16);
  const tag = sealed.subarray(sealed.length - 16);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(aad("entry", bookId, "v1", T0));
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(body), decipher.final()]);
  assert.equal(plain.toString("utf8"), "이름: 홍길동");
});

test("Node 구현으로 같은 방식으로 잠근 값을 앱이 푼다", async () => {
  const book = await openBook(CODE);
  const { bookId, key } = expectedKeys(CODE);
  const iv = Buffer.alloc(12, 9);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad("drawing", bookId, "v9", 0));
  const body = Buffer.concat([cipher.update("손글씨"), cipher.final()]);
  const sealed = Buffer.concat([Buffer.of(1), iv, body, cipher.getAuthTag()]);
  assert.equal(await book.open("drawing", "v9", 0, sealed), "손글씨");
});

test("암호문에는 이름·한마디가 보이지 않고, 같은 글도 매번 다르게 잠긴다", async () => {
  const book = await openBook(CODE);
  const text = sealedText(entry());
  const first = Buffer.from(await book.seal("entry", "v1", T0, text, 1024));
  const second = Buffer.from(await book.seal("entry", "v1", T0, text, 1024));
  for (const word of ["홍길동", "Geek Byte", "반가워요", "name"]) {
    assert.equal(first.includes(Buffer.from(word)), false, word);
  }
  // IV 가 매번 새로 정해진다.
  assert.notDeepEqual(first.subarray(1, 13), second.subarray(1, 13));
  assert.notDeepEqual(first.subarray(13), second.subarray(13));
  assert.equal(
    (await book.open("entry", "v1", T0, first)).trimEnd(),
    (await book.open("entry", "v1", T0, second)).trimEnd(),
  );
});

test("길이를 채워, 짧은 기록과 긴 기록의 암호문 크기가 같다", async () => {
  const book = await openBook(CODE);
  const short = sealedText(entry({ name: "김", message: "" }));
  const long = sealedText(
    entry({
      name: "가".repeat(30),
      affiliation: "나".repeat(40),
      message: "다".repeat(200),
    }),
  );
  const a = await book.seal("entry", "a", T0, short, 1024);
  const b = await book.seal("entry", "b", T0, long, 1024);
  assert.equal(a.length, 1 + 12 + 1024 + 16);
  assert.equal(b.length, a.length);
  // 채우지 않으면(손글씨) 원래 길이 그대로다.
  const raw = await book.seal("drawing", "a", 0, "abc");
  assert.equal(raw.length, 1 + 12 + 3 + 16);
  // 가장 긴 입력(이모지 200자)도 서버 규칙의 한도(8KiB) 안이다.
  const widest = sealedText(
    entry({
      name: "😀".repeat(30),
      affiliation: "😀".repeat(40),
      message: '"'.repeat(200),
    }),
  );
  const c = await book.seal("entry", "c", T0, widest, 1024);
  assert.ok(c.length <= 8192, `${c.length}바이트`);
});

test("봉인한 기록을 풀면 같은 기록이 된다 (채운 공백은 무시된다)", async () => {
  const book = await openBook(CODE);
  const original = entry({
    name: "홍 길동",
    message: '줄바꿈\n과 "따옴표" 와 😀',
    checkedOutAt: T0 + 60_000,
    updatedAt: T0 + 60_000,
    hasDrawing: true,
  });
  const sealed = await book.seal(
    "entry",
    original.id,
    original.updatedAt,
    sealedText(original),
    1024,
  );
  const text = await book.open(
    "entry",
    original.id,
    original.updatedAt,
    sealed,
  );
  assert.deepEqual(
    parseSealed(original.id, text, original.updatedAt, true),
    original,
  );
});

test("연결 키가 다르면 풀 수 없다", async () => {
  const mine = await openBook(CODE);
  const theirs = await openBook(OTHER);
  const sealed = await mine.seal("entry", "v1", T0, "비밀");
  assert.equal(await theirs.open("entry", "v1", T0, sealed), null);
  assert.equal(await mine.open("entry", "v1", T0, sealed), "비밀");
  assert.notEqual(mine.bookId, theirs.bookId);
});

test("한 비트만 바뀌어도 풀리지 않는다 (내용을 몰래 고칠 수 없다)", async () => {
  const book = await openBook(CODE);
  const sealed = await book.seal("entry", "v1", T0, "원래 내용");
  for (let index = 0; index < sealed.length; index += 1) {
    const changed = Uint8Array.from(sealed);
    changed[index] ^= 1;
    assert.equal(
      await book.open("entry", "v1", T0, changed),
      null,
      `${index}번째 바이트`,
    );
  }
  assert.equal(await book.open("entry", "v1", T0, sealed.slice(0, -1)), null);
  assert.equal(await book.open("entry", "v1", T0, new Uint8Array(0)), null);
  assert.equal(await book.open("entry", "v1", T0, new Uint8Array(28)), null);
});

test("암호문을 다른 자리에 옮겨 놓으면 풀리지 않는다", async () => {
  const book = await openBook(CODE);
  const sealed = await book.seal("entry", "v1", T0, "홍길동의 기록");
  // 다른 사람의 기록 자리에
  assert.equal(await book.open("entry", "v2", T0, sealed), null);
  // 예전 암호문을 새 수정 시각으로 (퇴장을 되돌리려는 바꿔치기)
  assert.equal(await book.open("entry", "v1", T0 + 1, sealed), null);
  // 기록을 손글씨 자리에
  assert.equal(await book.open("drawing", "v1", T0, sealed), null);
  assert.equal(await book.open("entry", "v1", T0, sealed), "홍길동의 기록");
});

test("parseSealed 는 풀린 글이 기록 모양이 아니면 버린다", () => {
  assert.equal(parseSealed("v1", "기록이 아님", T0, false), null);
  assert.equal(parseSealed("v1", "null", T0, false), null);
  assert.equal(parseSealed("v1", '{"name":""}', T0, false), null);
  assert.equal(
    parseSealed("v1", JSON.stringify({ name: "홍길동" }), T0, false),
    null, // 입장 시각이 없다
  );
  // 암호문 밖의 값(수정 시각·손글씨 유무)이 안쪽 값보다 우선한다.
  const parsed = parseSealed(
    "v1",
    JSON.stringify({
      name: "홍길동",
      createdAt: T0,
      updatedAt: 1,
      hasDrawing: false,
    }),
    T0 + 5,
    true,
  );
  assert.equal(parsed.updatedAt, T0 + 5);
  assert.equal(parsed.hasDrawing, true);
});
