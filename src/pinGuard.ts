// 관리자 PIN 을 여러 번 틀렸을 때의 잠금.
// 다섯 번 틀릴 때마다 잠그고, 계속 틀리면 잠그는 시간을 늘린다. (숫자를 하나씩 넣어 보는 것을 막는다.)
// 6자리 PIN 을 10분에 다섯 번씩 넣어 보면 절반을 훑는 데만 1년 넘게 걸린다.

/** 이만큼 틀리면 잠근다. */
export const MAX_FAILURES = 5;
/** 잠그는 시간. 잠길 때마다 다음 칸으로 넘어가고, 마지막 칸에서 더 늘지 않는다. */
export const LOCK_STEPS_MS = [
  30_000,
  60_000,
  2 * 60_000,
  5 * 60_000,
  10 * 60_000,
] as const;
/** 마지막으로 틀린 뒤 이만큼 지나면 잠그는 시간을 처음으로 되돌린다. (장난으로 잠긴 것이 다음 날까지 가지 않게) */
export const FORGIVE_MS = 60 * 60_000;

export interface PinGuard {
  /** 마지막 잠금(또는 성공) 뒤로 틀린 횟수. */
  failures: number;
  /** 지금까지 잠긴 횟수. 잠그는 시간을 정한다. */
  level: number;
  /** 이 시각까지 잠겨 있다. (epoch ms) */
  lockedUntil: number;
  /** 마지막으로 틀린 시각. (epoch ms) */
  lastFailureAt: number;
}

export function freshGuard(): PinGuard {
  return { failures: 0, level: 0, lockedUntil: 0, lastFailureAt: 0 };
}

/** level 번째(0부터) 잠금의 길이. */
export function lockMs(level: number): number {
  const index = Math.min(Math.max(0, level), LOCK_STEPS_MS.length - 1);
  return LOCK_STEPS_MS[index] ?? LOCK_STEPS_MS[0];
}

function isCount(value: unknown, max: number): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= max
  );
}

function isTime(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** 저장해 둔 잠금 상태를 읽는다. 깨졌으면 처음 상태로 본다. */
export function parseGuard(raw: unknown, now: number): PinGuard {
  if (typeof raw !== "object" || raw === null) return freshGuard();
  const data = raw as Record<string, unknown>;
  // 예전 버전이 저장한 값에는 level · lastFailureAt 이 없다.
  const level = data.level ?? 0;
  const lastFailureAt = data.lastFailureAt ?? 0;
  if (
    !isCount(data.failures, MAX_FAILURES - 1) ||
    !isCount(level, 1_000_000) ||
    !isTime(data.lockedUntil) ||
    !isTime(lastFailureAt)
  ) {
    return freshGuard();
  }
  // 기기 시계를 앞으로 돌렸다가 되돌려도, 잠금이 정해진 길이보다 길어지지 않게 한다.
  const longest = level > 0 ? lockMs(level - 1) : 0;
  const guard: PinGuard = {
    failures: data.failures,
    level,
    lockedUntil: Math.min(data.lockedUntil, now + longest),
    lastFailureAt: Math.min(lastFailureAt, now),
  };
  return forgive(guard, now);
}

/** 오랫동안 틀린 적이 없으면 처음 상태로 되돌린다. */
export function forgive(guard: PinGuard, now: number): PinGuard {
  const quiet = now - guard.lastFailureAt >= FORGIVE_MS;
  return quiet && now >= guard.lockedUntil ? freshGuard() : guard;
}

/** PIN 을 한 번 틀렸을 때의 다음 상태. */
export function afterFailure(guard: PinGuard, now: number): PinGuard {
  const current = forgive(guard, now);
  const failures = current.failures + 1;
  if (failures < MAX_FAILURES) {
    return { ...current, failures, lastFailureAt: now };
  }
  return {
    failures: 0,
    level: current.level + 1,
    lockedUntil: now + lockMs(current.level),
    lastFailureAt: now,
  };
}

/** 잠금이 풀릴 때까지 남은 시간(초). 잠겨 있지 않으면 0. */
export function lockSecondsLeft(guard: PinGuard, now: number): number {
  return Math.max(0, Math.ceil((guard.lockedUntil - now) / 1000));
}

/** 기다릴 시간을 읽기 쉽게: 25초, 2분, 4분 10초 */
export function formatWait(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes === 0) return `${rest}초`;
  return rest === 0 ? `${minutes}분` : `${minutes}분 ${rest}초`;
}
