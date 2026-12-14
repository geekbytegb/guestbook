import type { PinRecord } from "./types.ts";

/** 새로 정하는 PIN 의 자릿수. */
export const PIN_LENGTH = 6;
/** 예전 버전에서 정한 PIN 의 자릿수. (열 수는 있지만, 연 뒤에 새 PIN 으로 바꾸게 한다.) */
const LEGACY_PIN_LENGTH = 4;

/** PIN 을 저장할 때 PBKDF2-HMAC-SHA-256 을 반복하는 횟수. 오래된 태블릿에서도 1~2초 안에 끝난다. */
export const PIN_ITERATIONS = 300_000;
export const MIN_PIN_ITERATIONS = 100_000;
export const MAX_PIN_ITERATIONS = 5_000_000;

// 주의: PIN 은 행사장에서 방문자가 관리자 화면을 여는 것을 막는 용도다.
// 모든 데이터가 기기 안에 있으므로 기기 자체를 가진 사람까지 막아 주지는 못한다.
// PIN 을 그대로 저장하지 않고 느린 해시로 저장하는 것은, 저장된 값에서 PIN 숫자를
// 곧바로 읽어 낼 수 없게 하기 위해서다. (같은 숫자를 다른 곳에서도 쓰는 사람이 많다.)

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

/** 예전 방식: SHA-256 한 번. */
async function legacyDigest(salt: string, pin: string): Promise<string> {
  const data = new TextEncoder().encode(`${salt}:${pin}`);
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", data)));
}

async function slowDigest(
  salt: string,
  pin: string,
  iterations: number,
): Promise<string> {
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(pin),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: fromHex(salt), iterations },
    material,
    256,
  );
  return toHex(new Uint8Array(bits));
}

/** 예전 버전에서 정한 PIN 인지. (4자리, 빠른 해시) */
export function isLegacyPin(record: PinRecord): boolean {
  return record.iterations === undefined;
}

/** 이 PIN 을 열 때 입력받을 자릿수. */
export function pinLength(record: PinRecord): number {
  return isLegacyPin(record) ? LEGACY_PIN_LENGTH : PIN_LENGTH;
}

export function isValidPin(pin: string, length: number = PIN_LENGTH): boolean {
  return new RegExp(`^\\d{${length}}$`).test(pin);
}

/** 누구나 가장 먼저 눌러 보는 PIN 인지: 같은 숫자만 반복하거나(000000), 차례로 이어지는 숫자(123456, 654321). */
export function isWeakPin(pin: string): boolean {
  if (/^(\d)\1*$/.test(pin)) return true;
  const steps = new Set<number>();
  for (let index = 1; index < pin.length; index += 1) {
    steps.add((Number(pin[index]) - Number(pin[index - 1]) + 10) % 10);
  }
  return steps.size === 1 && (steps.has(1) || steps.has(9));
}

export async function createPinRecord(
  pin: string,
  iterations: number = PIN_ITERATIONS,
): Promise<PinRecord> {
  if (!isValidPin(pin)) throw new Error("PIN 형식이 올바르지 않습니다.");
  const salt = toHex(crypto.getRandomValues(new Uint8Array(16)));
  return { salt, hash: await slowDigest(salt, pin, iterations), iterations };
}

export async function verifyPin(
  pin: string,
  record: PinRecord,
): Promise<boolean> {
  if (!isValidPin(pin, pinLength(record))) return false;
  const hash =
    record.iterations === undefined
      ? await legacyDigest(record.salt, pin)
      : await slowDigest(record.salt, pin, record.iterations);
  return hash === record.hash;
}
