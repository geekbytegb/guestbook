import assert from "node:assert/strict";
import { test } from "node:test";
import {
  afterFailure,
  FORGIVE_MS,
  formatWait,
  freshGuard,
  LOCK_STEPS_MS,
  lockMs,
  lockSecondsLeft,
  MAX_FAILURES,
  parseGuard,
} from "../src/pinGuard.ts";

const T0 = 1_800_000_000_000;
const SECOND = 1000;
const MINUTE = 60 * SECOND;

/** now 부터 count 번 연달아 틀린다. */
function fail(guard, count, now) {
  let next = guard;
  for (let index = 0; index < count; index += 1) {
    next = afterFailure(next, now);
  }
  return next;
}

test("네 번까지는 잠기지 않고, 다섯 번째에 30초 잠긴다", () => {
  let guard = fail(freshGuard(), MAX_FAILURES - 1, T0);
  assert.equal(guard.failures, 4);
  assert.equal(lockSecondsLeft(guard, T0), 0);

  guard = afterFailure(guard, T0);
  assert.equal(guard.failures, 0);
  assert.equal(guard.level, 1);
  assert.equal(lockSecondsLeft(guard, T0), 30);
  assert.equal(lockSecondsLeft(guard, T0 + 29_001), 1);
  assert.equal(lockSecondsLeft(guard, T0 + 30_000), 0);
});

test("계속 틀리면 잠그는 시간이 30초 → 1분 → 2분 → 5분 → 10분으로 늘고, 10분에서 멈춘다", () => {
  assert.deepEqual(
    [...LOCK_STEPS_MS],
    [30_000, 60_000, 120_000, 300_000, 600_000],
  );
  let guard = freshGuard();
  let now = T0;
  const locks = [];
  for (let round = 0; round < 7; round += 1) {
    guard = fail(guard, MAX_FAILURES, now);
    locks.push(guard.lockedUntil - now);
    now = guard.lockedUntil; // 잠금이 풀리자마자 다시 시도
  }
  assert.deepEqual(
    locks,
    [30_000, 60_000, 120_000, 300_000, 600_000, 600_000, 600_000],
  );
  assert.equal(lockMs(999), 600_000);
  assert.equal(lockMs(-1), 30_000);
});

test("한 시간 동안 틀린 적이 없으면 처음 상태로 돌아간다", () => {
  const locked = fail(freshGuard(), MAX_FAILURES * 3, T0);
  assert.equal(locked.level, 3);

  // 59분 뒤: 아직 이어진다.
  const soon = afterFailure(locked, T0 + 59 * MINUTE);
  assert.equal(soon.level, 3);
  assert.equal(soon.failures, 1);

  // 한 시간 뒤: 처음부터 다시 센다.
  const later = afterFailure(locked, T0 + FORGIVE_MS);
  assert.equal(later.level, 0);
  assert.equal(later.failures, 1);
  assert.deepEqual(parseGuard(locked, T0 + FORGIVE_MS), freshGuard());
});

test("parseGuard 는 저장된 상태를 그대로 읽는다 (새로고침해도 잠금이 풀리지 않는다)", () => {
  const locked = fail(freshGuard(), MAX_FAILURES * 2 + 3, T0);
  const stored = JSON.parse(JSON.stringify(locked));
  assert.deepEqual(parseGuard(stored, T0 + SECOND), locked);
  assert.equal(
    lockSecondsLeft(parseGuard(stored, T0 + SECOND), T0 + SECOND),
    59,
  );
});

test("parseGuard 는 깨진 값과 예전 버전의 값을 안전하게 읽는다", () => {
  for (const broken of [
    null,
    "문자열",
    {},
    { failures: -1, lockedUntil: 0 },
    { failures: MAX_FAILURES, lockedUntil: 0 },
    { failures: 1.5, lockedUntil: 0 },
    { failures: 0, lockedUntil: "내일" },
    { failures: 0, lockedUntil: 0, level: -1 },
    { failures: 0, lockedUntil: 0, level: "많이" },
    { failures: 0, lockedUntil: 0, lastFailureAt: Number.NaN },
  ]) {
    assert.deepEqual(parseGuard(broken, T0), freshGuard());
  }
  // 예전 버전: level · lastFailureAt 이 없다. (잠금 기록이 없으므로 처음 상태로 본다.)
  assert.deepEqual(
    parseGuard({ failures: 3, lockedUntil: 0 }, T0),
    freshGuard(),
  );
});

test("기기 시계를 건드려도 잠금이 정해진 길이보다 길어지지 않는다", () => {
  // 시계를 한참 앞으로 돌린 상태에서 잠겼다가, 시계를 되돌렸다.
  const future = T0 + 365 * 24 * 60 * MINUTE;
  const locked = fail(freshGuard(), MAX_FAILURES, future);
  const read = parseGuard(JSON.parse(JSON.stringify(locked)), T0);
  assert.equal(lockSecondsLeft(read, T0), 30);
  // 잠금 횟수가 없는데 잠금 시각만 적혀 있으면 믿지 않는다.
  const forged = parseGuard(
    { failures: 0, level: 0, lockedUntil: future, lastFailureAt: T0 },
    T0,
  );
  assert.equal(lockSecondsLeft(forged, T0), 0);
});

test("6자리 PIN 을 쉬지 않고 넣어 봐도 절반을 훑는 데 1년이 넘게 걸린다", () => {
  let guard = freshGuard();
  let now = T0;
  let tried = 0;
  // 잠금이 풀리는 즉시 다시 다섯 번씩 넣어 본다.
  while (now - T0 < 24 * 60 * MINUTE) {
    guard = fail(guard, MAX_FAILURES, now);
    tried += MAX_FAILURES;
    now = guard.lockedUntil;
  }
  const perDay = tried;
  assert.ok(perDay <= 750, `하루에 ${perDay}번`);
  assert.ok(500_000 / perDay > 365, `${Math.round(500_000 / perDay)}일`);
});

test("formatWait", () => {
  assert.equal(formatWait(25), "25초");
  assert.equal(formatWait(60), "1분");
  assert.equal(formatWait(250), "4분 10초");
  assert.equal(formatWait(600), "10분");
});
