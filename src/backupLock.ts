import { BACKUP_APP } from "./entries.ts";

// 백업 파일에 암호 걸기. 브라우저 표준(Web Crypto)만 쓴다.
//
//   암호 ─ PBKDF2-HMAC-SHA-256 (60만 번 반복, 파일마다 새 salt) ─ AES-256-GCM 열쇠 ─ 백업 내용 암호화
//
// 암호를 건 파일은 암호를 아는 사람만 열 수 있고, 내용이 한 글자라도 바뀌면 열리지 않는다.
// 얼마나 안전한지는 암호에 달려 있다: 짧거나 흔한 암호는 파일을 가진 사람이 하나씩 넣어 보며 찾아낼 수 있다.
// (반복 횟수는 그 시도를 느리게 만들 뿐, 약한 암호를 강하게 만들어 주지는 못한다.)

export const MIN_PASSWORD_LENGTH = 10;
/** 숫자만으로 된 암호는 이만큼 길어야 받는다. (숫자 10자리는 그래픽 카드 한 장으로 며칠이면 다 넣어 볼 수 있다.) */
const MIN_DIGITS_ONLY_LENGTH = 14;

/**
 * 백업 암호로 쓰기에 너무 약하면 이유를, 괜찮으면 null 을 돌려준다.
 * 파일을 손에 넣은 사람은 암호를 횟수 제한 없이 넣어 볼 수 있으므로, 화면 잠금용 PIN 보다 훨씬 길어야 한다.
 */
export function passwordProblem(password: string): string | null {
  const chars = Array.from(password.normalize("NFC"));
  if (chars.length < MIN_PASSWORD_LENGTH) {
    return `암호는 ${MIN_PASSWORD_LENGTH}자 이상으로 정해 주세요.`;
  }
  if (new Set(chars).size === 1) {
    return "같은 글자만 반복한 암호는 쓸 수 없습니다.";
  }
  if (/^\d+$/.test(password) && chars.length < MIN_DIGITS_ONLY_LENGTH) {
    return `숫자만 쓰려면 ${MIN_DIGITS_ONLY_LENGTH}자리 이상이어야 합니다. 글자를 섞으면 ${MIN_PASSWORD_LENGTH}자부터 됩니다.`;
  }
  return null;
}

const LOCK_VERSION = 1;
const KDF = "PBKDF2-SHA-256";
const CIPHER = "AES-256-GCM";
const ITERATIONS = 600_000;
/** 불러올 때 받아들이는 반복 횟수. 너무 크면 조작된 파일이 태블릿을 멈춰 세울 수 있다. */
const MIN_ITERATIONS = 100_000;
const MAX_ITERATIONS = 10_000_000;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;

const WRONG = "암호가 맞지 않거나 파일이 손상되었습니다.";

/** 암호를 건 백업 파일의 내용. */
export interface LockedBackup {
  iterations: number;
  salt: Uint8Array<ArrayBuffer>;
  iv: Uint8Array<ArrayBuffer>;
  data: Uint8Array<ArrayBuffer>;
}

function toBase64(bytes: Uint8Array): string {
  // 손글씨가 많으면 수십 MB 가 될 수 있어 조금씩 나누어 바꾼다.
  let binary = "";
  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  }
  return btoa(binary);
}

function fromBase64(value: unknown): Uint8Array<ArrayBuffer> | null {
  if (typeof value !== "string") return null;
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return null;
  }
}

/** 암호화된 내용이 이 형식·이 설정으로 잠긴 것임을 함께 확인하게 묶는다. */
function bind(iterations: number): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(
    [BACKUP_APP, "locked", LOCK_VERSION, KDF, iterations, CIPHER].join("|"),
  );
}

async function deriveKey(
  password: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
): Promise<CryptoKey> {
  // 같은 글자를 다르게 조합해 입력해도(한글 자모 등) 같은 암호로 본다.
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password.normalize("NFC")),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** 백업 내용(JSON 글)에 암호를 걸어, 파일로 저장할 글을 만든다. */
export async function lockBackup(
  json: string,
  password: string,
  iterations: number = ITERATIONS,
): Promise<string> {
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const key = await deriveKey(password, salt, iterations);
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: bind(iterations) },
    key,
    new TextEncoder().encode(json),
  );
  return JSON.stringify({
    app: BACKUP_APP,
    locked: LOCK_VERSION,
    kdf: KDF,
    iterations,
    cipher: CIPHER,
    salt: toBase64(salt),
    iv: toBase64(iv),
    data: toBase64(new Uint8Array(data)),
  });
}

/**
 * 파일 내용이 암호를 건 백업이면 읽어 돌려주고, 아니면(암호 없는 백업 등) null.
 * 암호를 건 백업이지만 이 버전이 열 수 없는 형식이면 Error 를 던진다.
 */
export function readLockedBackup(text: string): LockedBackup | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const file = raw as Record<string, unknown>;
  if (file.app !== BACKUP_APP || file.locked === undefined) return null;

  const { iterations } = file;
  const salt = fromBase64(file.salt);
  const iv = fromBase64(file.iv);
  const data = fromBase64(file.data);
  if (
    file.locked !== LOCK_VERSION ||
    file.kdf !== KDF ||
    file.cipher !== CIPHER ||
    typeof iterations !== "number" ||
    !Number.isInteger(iterations) ||
    iterations < MIN_ITERATIONS ||
    iterations > MAX_ITERATIONS ||
    salt?.length !== SALT_BYTES ||
    iv?.length !== IV_BYTES ||
    !data ||
    data.length < TAG_BYTES
  ) {
    throw new Error("이 버전에서 열 수 없는 암호 백업 파일입니다.");
  }
  return { iterations, salt, iv, data };
}

/** 암호를 건 백업을 풀어 원래 백업 내용(JSON 글)을 돌려준다. 암호가 틀리면 Error 를 던진다. */
export async function unlockBackup(
  locked: LockedBackup,
  password: string,
): Promise<string> {
  try {
    const key = await deriveKey(password, locked.salt, locked.iterations);
    const plain = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: locked.iv,
        additionalData: bind(locked.iterations),
      },
      key,
      locked.data,
    );
    return new TextDecoder("utf-8", { fatal: true }).decode(plain);
  } catch {
    throw new Error(WRONG);
  }
}
