// 백업 파일 암호(src/backupLock.ts) 테스트.
// 앱은 브라우저의 Web Crypto 를 쓰고, 여기서는 Node 의 별도 구현(node:crypto)으로도 풀리는지 견준다.

import assert from "node:assert/strict";
import { createDecipheriv, pbkdf2Sync } from "node:crypto";
import { test } from "node:test";
import {
  lockBackup,
  MIN_PASSWORD_LENGTH,
  passwordProblem,
  readLockedBackup,
  unlockBackup,
} from "../src/backupLock.ts";
import { createEntry, parseBackup, serializeBackup } from "../src/entries.ts";

const T0 = 1_800_000_000_000;
const PASSWORD = "겨울 워크숍 2026!";
/** 테스트가 느려지지 않게, 받아들이는 가장 작은 반복 횟수를 쓴다. */
const FAST = 100_000;

function backup() {
  const entries = [
    createEntry(
      {
        name: "홍길동",
        affiliation: "Geek Byte",
        message: "반가워요 😀",
        drawing: "data:image/png;base64,iVBORw0KGgo=",
      },
      T0,
      "v1",
    ),
    createEntry(
      { name: "김민준", affiliation: "", message: "", drawing: null },
      T0 + 1,
      "v2",
    ),
  ];
  return serializeBackup(entries, "2026 워크숍", new Date(T0));
}

test("암호를 건 백업은 같은 암호로 풀면 원래 내용 그대로다", async () => {
  const plain = backup();
  const file = await lockBackup(plain, PASSWORD, FAST);
  const locked = readLockedBackup(file);
  assert.notEqual(locked, null);
  assert.equal(await unlockBackup(locked, PASSWORD), plain);
  assert.equal(
    parseBackup(await unlockBackup(locked, PASSWORD)).entries.length,
    2,
  );
});

test("암호를 건 파일에는 이름·한마디·손글씨가 보이지 않는다", async () => {
  const file = await lockBackup(backup(), PASSWORD, FAST);
  const raw = Buffer.concat([
    Buffer.from(file),
    Buffer.from(JSON.parse(file).data, "base64"),
  ]);
  for (const word of [
    "홍길동",
    "김민준",
    "Geek Byte",
    "반가워요",
    "iVBORw0K",
  ]) {
    assert.equal(raw.includes(Buffer.from(word)), false, word);
  }
  assert.equal(file.includes(PASSWORD), false);
  // 암호 없는 백업으로 잘못 읽히지 않는다.
  assert.throws(() => parseBackup(file), /방문록 백업 파일이 아닙니다/);
});

test("기본 설정은 PBKDF2-SHA-256 60만 번 + AES-256-GCM 이고, Node 구현으로도 풀린다", async () => {
  const plain = backup();
  const file = JSON.parse(await lockBackup(plain, PASSWORD));
  assert.equal(file.app, "geekbyte-guestbook");
  assert.equal(file.locked, 1);
  assert.equal(file.kdf, "PBKDF2-SHA-256");
  assert.equal(file.cipher, "AES-256-GCM");
  assert.equal(file.iterations, 600_000);

  const salt = Buffer.from(file.salt, "base64");
  const iv = Buffer.from(file.iv, "base64");
  const data = Buffer.from(file.data, "base64");
  assert.equal(salt.length, 16);
  assert.equal(iv.length, 12);
  const key = pbkdf2Sync(PASSWORD, salt, file.iterations, 32, "sha256");
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(
    Buffer.from(
      "geekbyte-guestbook|locked|1|PBKDF2-SHA-256|600000|AES-256-GCM",
    ),
  );
  decipher.setAuthTag(data.subarray(data.length - 16));
  const opened = Buffer.concat([
    decipher.update(data.subarray(0, data.length - 16)),
    decipher.final(),
  ]);
  assert.equal(opened.toString("utf8"), plain);
});

test("같은 내용·같은 암호라도 파일마다 salt 와 IV 가 달라 결과가 다르다", async () => {
  const first = JSON.parse(await lockBackup(backup(), PASSWORD, FAST));
  const second = JSON.parse(await lockBackup(backup(), PASSWORD, FAST));
  assert.notEqual(first.salt, second.salt);
  assert.notEqual(first.iv, second.iv);
  assert.notEqual(first.data, second.data);
});

test("암호가 틀리면 열리지 않는다", async () => {
  const locked = readLockedBackup(await lockBackup(backup(), PASSWORD, FAST));
  for (const wrong of ["", "겨울 워크숍 2026", `${PASSWORD} `, "password"]) {
    await assert.rejects(
      () => unlockBackup(locked, wrong),
      /암호가 맞지 않거나 파일이 손상되었습니다/,
    );
  }
});

test("파일 내용이 바뀌면 열리지 않는다", async () => {
  const file = JSON.parse(await lockBackup(backup(), PASSWORD, FAST));
  const flip = (base64, index) => {
    const bytes = Buffer.from(base64, "base64");
    bytes[index] ^= 1;
    return bytes.toString("base64");
  };
  const changed = [
    { ...file, data: flip(file.data, 0) },
    { ...file, data: flip(file.data, 40) },
    { ...file, iv: flip(file.iv, 0) },
    { ...file, salt: flip(file.salt, 0) },
    // 반복 횟수를 고쳐 적어도 같은 열쇠가 나오지 않는다.
    { ...file, iterations: file.iterations + 1 },
  ];
  for (const item of changed) {
    const locked = readLockedBackup(JSON.stringify(item));
    await assert.rejects(() => unlockBackup(locked, PASSWORD));
  }
});

test("한글 암호는 자모를 풀어 입력해도 같은 암호로 본다", async () => {
  const locked = readLockedBackup(
    await lockBackup(backup(), "비밀번호열두글자이상", FAST),
  );
  const decomposed = "비밀번호열두글자이상".normalize("NFD");
  assert.notEqual(decomposed, "비밀번호열두글자이상");
  assert.equal(
    parseBackup(await unlockBackup(locked, decomposed)).entries.length,
    2,
  );
});

test("짧은 암호로는 잠그지 않는다", async () => {
  assert.equal(MIN_PASSWORD_LENGTH, 10);
  await assert.rejects(() => lockBackup(backup(), "abc123456"), /10자 이상/);
  await assert.rejects(() => lockBackup(backup(), "1234567890123"), /14자리/);
  await assert.rejects(() => lockBackup(backup(), "aaaaaaaaaaaa"), /같은 글자/);
});

test("passwordProblem 은 약한 암호의 이유를 알려 주고, 괜찮은 암호는 통과시킨다", () => {
  assert.match(passwordProblem(""), /10자 이상/);
  assert.match(passwordProblem("짧은암호"), /10자 이상/);
  assert.match(passwordProblem("0000000000"), /같은 글자/);
  assert.match(passwordProblem("0123456789"), /14자리/);
  assert.match(passwordProblem("2026121420261"), /14자리/);
  // 이모지는 한 글자로 센다. (코드 단위로 세면 10자를 넘기는 것처럼 보인다.)
  assert.match(passwordProblem("😀😀😀😀😀😀"), /10자 이상/);
  for (const fine of [
    "겨울 워크숍 2026!",
    "비밀번호열두글자이상",
    "correct horse battery",
    "20261214202612", // 숫자만이지만 14자리
    "gb-2026-ws",
  ]) {
    assert.equal(passwordProblem(fine), null, fine);
  }
});

test("readLockedBackup 은 암호 없는 백업·다른 파일을 null 로 돌려준다", () => {
  assert.equal(readLockedBackup(backup()), null);
  assert.equal(readLockedBackup("JSON 이 아님"), null);
  assert.equal(readLockedBackup("null"), null);
  assert.equal(readLockedBackup('{"app":"other","locked":1}'), null);
});

test("readLockedBackup 은 열 수 없는 형식의 암호 백업을 거부한다", async () => {
  const file = JSON.parse(await lockBackup(backup(), PASSWORD, FAST));
  const bad = [
    { ...file, locked: 2 },
    { ...file, kdf: "MD5" },
    { ...file, cipher: "AES-128-CBC" },
    { ...file, iterations: 1 }, // 너무 적다
    { ...file, iterations: 100_000_000 }, // 태블릿을 멈춰 세울 만큼 많다
    { ...file, iterations: "600000" },
    { ...file, salt: "짧음" },
    { ...file, iv: "AAAA" },
    { ...file, data: "" },
    { ...file, data: 7 },
  ];
  for (const item of bad) {
    assert.throws(
      () => readLockedBackup(JSON.stringify(item)),
      /열 수 없는 암호 백업/,
      JSON.stringify(item).slice(0, 80),
    );
  }
});
