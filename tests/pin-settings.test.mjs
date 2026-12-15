import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash, pbkdf2Sync } from "node:crypto";
import {
  createPinRecord,
  isLegacyPin,
  isValidPin,
  isWeakPin,
  PIN_ITERATIONS,
  PIN_LENGTH,
  pinLength,
  verifyPin,
} from "../src/pin.ts";
import { DEFAULT_SETTINGS, sanitizeSettings } from "../src/settings.ts";

const SYNC_CODE = "000G40R40M30E209185GR38E1W8124GK2GAHC5RR34D1P70X3RFT5WF7";
const SYNC_CODE_TYPED =
  "000g-40r4-0m30-e209-185g-r38e-1w81\n24gk-2gah-c5rr-34d1-p70x-3rft-5wf7";

/** 예전 버전(4자리, SHA-256 한 번)이 저장하던 모양의 PIN 기록. */
function legacyRecord(pin) {
  const salt = "00112233445566778899aabbccddeeff";
  return {
    salt,
    hash: createHash("sha256").update(`${salt}:${pin}`).digest("hex"),
  };
}

test("isValidPin 은 숫자 6자리만 허용한다", () => {
  assert.equal(PIN_LENGTH, 6);
  assert.equal(isValidPin("042017"), true);
  assert.equal(isValidPin("0420"), false);
  assert.equal(isValidPin("0420171"), false);
  assert.equal(isValidPin("12a456"), false);
  assert.equal(isValidPin(""), false);
  // 예전 PIN 을 확인할 때는 4자리를 받는다.
  assert.equal(isValidPin("0420", 4), true);
  assert.equal(isValidPin("042017", 4), false);
});

test("isWeakPin 은 누구나 먼저 눌러 보는 PIN 을 가려낸다", () => {
  for (const weak of ["000000", "777777", "123456", "654321", "890123"]) {
    assert.equal(isWeakPin(weak), true, weak);
  }
  for (const fine of ["042017", "112233", "135791", "908172", "121212"]) {
    assert.equal(isWeakPin(fine), false, fine);
  }
});

test("PIN 은 평문으로 저장되지 않고, 맞는 PIN 만 통과한다", async () => {
  const record = await createPinRecord("042017");
  assert.equal(JSON.stringify(record).includes("042017"), false);
  assert.equal(await verifyPin("042017", record), true);
  assert.equal(await verifyPin("042018", record), false);
  assert.equal(await verifyPin("0420", record), false);
  assert.equal(await verifyPin("", record), false);
});

test("PIN 은 PBKDF2-SHA-256 30만 번으로 저장된다 (Node 구현과 같은 값)", async () => {
  const record = await createPinRecord("042017");
  assert.equal(record.iterations, 300_000);
  assert.equal(PIN_ITERATIONS, 300_000);
  assert.match(record.salt, /^[0-9a-f]{32}$/);
  const expected = pbkdf2Sync(
    "042017",
    Buffer.from(record.salt, "hex"),
    record.iterations,
    32,
    "sha256",
  ).toString("hex");
  assert.equal(record.hash, expected);
  assert.equal(isLegacyPin(record), false);
  assert.equal(pinLength(record), 6);
});

test("같은 PIN 이라도 salt 가 달라 매번 다른 값이 저장된다", async () => {
  const first = await createPinRecord("112233");
  const second = await createPinRecord("112233");
  assert.notEqual(first.salt, second.salt);
  assert.notEqual(first.hash, second.hash);
});

test("createPinRecord 는 잘못된 PIN 을 거부한다", async () => {
  await assert.rejects(() => createPinRecord("12"));
  // 새 PIN 은 4자리로 만들 수 없다.
  await assert.rejects(() => createPinRecord("0420"));
});

test("예전 버전에서 정한 4자리 PIN 도 열 수 있고, 예전 PIN 으로 구분된다", async () => {
  const record = legacyRecord("0420");
  assert.equal(isLegacyPin(record), true);
  assert.equal(pinLength(record), 4);
  assert.equal(await verifyPin("0420", record), true);
  assert.equal(await verifyPin("0421", record), false);
  assert.equal(await verifyPin("042000", record), false);
  // 설정을 다시 읽어도 예전 PIN 이 사라지지 않는다. (사라지면 누구나 새 PIN 을 정할 수 있다.)
  assert.deepEqual(sanitizeSettings({ pin: record }).pin, record);
});

test("sanitizeSettings 는 형식이 맞지 않는 PIN 기록을 버린다", async () => {
  const record = await createPinRecord("042017");
  assert.deepEqual(sanitizeSettings({ pin: record }).pin, record);
  for (const broken of [
    { ...record, iterations: 1 },
    { ...record, iterations: 99_999_999 },
    { ...record, iterations: "300000" },
    { ...record, iterations: 300_000.5 },
    { ...record, salt: "xyz" },
    { ...record, salt: `${record.salt}a` }, // 홀수 글자
    { ...record, hash: 7 },
    { salt: record.salt },
  ]) {
    assert.equal(sanitizeSettings({ pin: broken }).pin, null);
  }
});

test("sanitizeSettings 는 깨진 값 대신 기본값을 쓴다", () => {
  assert.deepEqual(sanitizeSettings(null), DEFAULT_SETTINGS);
  assert.deepEqual(sanitizeSettings("문자열"), DEFAULT_SETTINGS);
  assert.deepEqual(
    sanitizeSettings({ title: "   ", showWall: "yes", pin: { salt: 1 } }),
    DEFAULT_SETTINGS,
  );
});

test("sanitizeSettings 는 올바른 값을 유지한다", async () => {
  const pin = await createPinRecord("042017");
  assert.deepEqual(
    sanitizeSettings({
      title: "  겨울 워크숍 ",
      subtitle: "",
      showWall: false,
      maskNames: false,
      showAffiliation: false,
      sound: false,
      pin,
      lastBackupAt: 1_800_000_000_000,
      // 사람이 적은 모양(소문자·줄표)으로 저장돼 있어도 정리해 읽는다.
      syncCode: SYNC_CODE_TYPED,
    }),
    {
      title: "겨울 워크숍",
      subtitle: "",
      showWall: false,
      maskNames: false,
      showAffiliation: false,
      sound: false,
      pin,
      lastBackupAt: 1_800_000_000_000,
      syncCode: SYNC_CODE,
    },
  );
});

test("sanitizeSettings 는 잘못된 연결 키를 버린다", () => {
  assert.equal(sanitizeSettings({ syncCode: "1234" }).syncCode, null);
  assert.equal(sanitizeSettings({ syncCode: 42 }).syncCode, null);
  assert.equal(sanitizeSettings({}).syncCode, null);
  // 한 글자가 틀린 키 (오타 확인값이 맞지 않는다)
  assert.equal(
    sanitizeSettings({ syncCode: `Z${SYNC_CODE.slice(1)}` }).syncCode,
    null,
  );
  // 예전 형식(20글자)
  assert.equal(
    sanitizeSettings({ syncCode: "ABCDEFGHJKMNPQRSTVWX" }).syncCode,
    null,
  );
});

test("가리기 설정은 값이 없거나 깨졌으면 가리는 쪽이 기본이다", () => {
  // 이전 버전에서 저장한 설정(새 항목 없음)을 열어도 이름이 그대로 드러나지 않아야 한다.
  const legacy = sanitizeSettings({ title: "워크숍", showWall: true });
  assert.equal(legacy.maskNames, true);
  assert.equal(legacy.lastBackupAt, null);

  const broken = sanitizeSettings({ maskNames: "no", lastBackupAt: "어제" });
  assert.equal(broken.maskNames, true);
  assert.equal(broken.lastBackupAt, null);
  assert.equal(sanitizeSettings({ lastBackupAt: -5 }).lastBackupAt, null);
});
