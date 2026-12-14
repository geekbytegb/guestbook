// 연결 키: 태블릿들을 같은 시트에 묶는 비밀 값.
// 무작위 256비트 뒤에 오타 확인용 24비트를 붙여 56글자로 적는다. (56글자 × 5비트 = 280비트)
// 키는 시트의 메뉴(방문록 → 연결 키 만들기)가 만들고, 사람이 태블릿에 옮겨 적는다. (apps-script/Code.js 의 newCode)
// 태블릿은 이 값 대신 여기서 한 방향으로 계산한 토큰을 시트에 보낸다. (token.ts)

/** 헷갈리는 글자(I, L, O, U)를 뺀 32글자. apps-script/Code.js 의 ALPHABET 과 같아야 한다. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** 키에 담긴 비밀의 길이(바이트). */
export const SECRET_BYTES = 32;
const CHECK_BYTES = 3;
export const CODE_LENGTH = ((SECRET_BYTES + CHECK_BYTES) * 8) / 5;
const GROUP = 4;
/** 화면에 한 줄로 보여 주는 묶음 수. (56글자 = 7묶음 × 2줄) */
const GROUPS_PER_LINE = 7;

/** 바이트를 글자당 5비트씩 끊어 적는다. 남는 비트는 0으로 채운다. */
export function encodeBase32(bytes: Uint8Array): string {
  let text = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      text += ALPHABET[(buffer >> bits) & 31];
    }
    buffer &= (1 << bits) - 1;
  }
  if (bits > 0) text += ALPHABET[(buffer << (5 - bits)) & 31];
  return text;
}

/** encodeBase32 의 반대. 쓰지 않는 글자가 있으면 null. */
function decodeBase32(text: string): Uint8Array<ArrayBuffer> | null {
  const bytes = new Uint8Array(Math.floor((text.length * 5) / 8));
  let buffer = 0;
  let bits = 0;
  let index = 0;
  for (const char of text) {
    const value = ALPHABET.indexOf(char);
    if (value < 0) return null;
    buffer = (buffer << 5) | value;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes[index] = (buffer >> bits) & 255;
      index += 1;
      buffer &= (1 << bits) - 1;
    }
  }
  return bytes;
}

/**
 * 오타 확인용 값(CRC-24, OpenPGP 방식). 보안을 위한 것이 아니라,
 * 56글자를 손으로 옮겨 적다가 틀린 글자를 서버에 묻기 전에 알아채기 위한 것이다.
 */
export function crc24(bytes: Uint8Array): number {
  let crc = 0xb704ce;
  for (const byte of bytes) {
    crc ^= byte << 16;
    for (let bit = 0; bit < 8; bit += 1) {
      crc <<= 1;
      if (crc & 0x1000000) crc ^= 0x1864cfb;
    }
  }
  return crc & 0xffffff;
}

function seal(secret: Uint8Array): string {
  const check = crc24(secret);
  const bytes = new Uint8Array(SECRET_BYTES + CHECK_BYTES);
  bytes.set(secret);
  bytes.set([check >> 16, (check >> 8) & 255, check & 255], SECRET_BYTES);
  return encodeBase32(bytes);
}

/** 새 연결 키를 만든다. 비밀 256비트는 브라우저의 암호용 난수에서 얻는다. */
export function generateCode(
  random: (length: number) => Uint8Array = (length) =>
    crypto.getRandomValues(new Uint8Array(length)),
): string {
  return seal(random(SECRET_BYTES));
}

/**
 * 사람이 입력한 글자를 정리한다. 띄어쓰기·줄표·대소문자는 무시하고,
 * 잘못 읽기 쉬운 글자(O→0, I·L→1)는 바로잡는다.
 */
export function cleanCode(input: string): string {
  return input
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
}

export type CodeCheck =
  | { code: string }
  /** length: 글자 수가 다르다. typo: 쓰지 않는 글자가 있거나 잘못 옮겨 적었다. */
  | { code: null; problem: "length" | "typo"; length: number };

/** 입력한 연결 키가 올바른지, 아니라면 무엇이 문제인지 알려 준다. */
export function inspectCode(input: unknown): CodeCheck {
  const code = typeof input === "string" ? cleanCode(input) : "";
  if (code.length !== CODE_LENGTH) {
    return { code: null, problem: "length", length: code.length };
  }
  const bytes = decodeBase32(code);
  if (!bytes || seal(bytes.subarray(0, SECRET_BYTES)) !== code) {
    return { code: null, problem: "typo", length: code.length };
  }
  return { code };
}

/** 사람이 입력한 연결 키를 정리한다. 올바른 키가 아니면 null. */
export function normalizeCode(input: unknown): string | null {
  return inspectCode(input).code;
}

/** 연결 키에 담긴 비밀 256비트. (암호화 열쇠를 만드는 데만 쓴다.) */
export function codeSecret(code: string): Uint8Array<ArrayBuffer> {
  const bytes = inspectCode(code).code === code ? decodeBase32(code) : null;
  if (!bytes) throw new Error("올바른 연결 키가 아닙니다.");
  return bytes.slice(0, SECRET_BYTES);
}

/** 읽기 쉽게 네 글자씩 끊는다: ABCD-EFGH-JKMN-… */
export function formatCode(code: string): string {
  return (code.match(new RegExp(`.{1,${GROUP}}`, "g")) ?? []).join("-");
}

/** 화면에 띄워 둘 때는 앞 네 글자만 보여 준다: ABCD-••••-••••-… */
export function maskCode(code: string): string {
  return formatCode(
    code.slice(0, GROUP) + "•".repeat(Math.max(0, code.length - GROUP)),
  );
}

/** 긴 키를 한 줄씩 견주어 볼 수 있게 여러 줄로 나눈다. (formatCode · maskCode 의 결과를 넣는다.) */
export function codeLines(formatted: string): string[] {
  const groups = formatted.split("-");
  const lines: string[] = [];
  for (let start = 0; start < groups.length; start += GROUPS_PER_LINE) {
    lines.push(groups.slice(start, start + GROUPS_PER_LINE).join("-"));
  }
  return lines;
}
