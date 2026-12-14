import { codeSecret, encodeBase32 } from "./code.ts";

// 서버에 올리는 기록의 암호화. 브라우저 표준(Web Crypto)만 쓰고, 직접 만든 암호 알고리즘은 없다.
//
//   연결 키의 비밀 256비트
//     └─ HKDF-SHA-256 ─┬─ 접근 토큰   서버가 "연결 키를 가진 기기"임을 확인하는 값. 기록이 놓이는 경로의 일부가 된다.
//                      │     └─ SHA-256 ─ 방문록 ID   관리자가 서버에 등록하는 공개해도 되는 이름.
//                      └─ 기록 열쇠   AES-256-GCM. 브라우저 밖으로 꺼낼 수 없게(extractable: false) 만든다.
//
// 방문록 ID 는 접근 토큰의 해시라서, ID 만 알아서는 토큰을 만들 수 없다. 서버 규칙(firestore.rules)은
// 경로에 적힌 토큰의 해시가 방문록 ID 와 같을 때만 읽고 쓰게 하므로, ID 를 본 사람도 암호문을 받아 가거나 지울 수 없다.
//
// 서버(와 서버를 볼 수 있는 사람)는 암호문만 본다. 이름·소속·한마디·입장/퇴장 시각·손글씨는 연결 키가 있어야 풀린다.
// 양자컴퓨터에 약한 것은 공개키 방식(RSA·타원곡선)으로 열쇠를 주고받는 부분인데, 여기서는 열쇠를
// 네트워크로 주고받지 않는다. 256비트 대칭키(AES-256)와 SHA-256 은 양자컴퓨터에 대해서도 안전한 것으로 본다.
//
// 봉인한 값의 모양: [형식 번호 1바이트][IV 12바이트][암호문 + 인증 태그 16바이트]

const APP = "geekbyte-guestbook";
const FORMAT = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** 접근 토큰의 길이(비트). 5비트씩 32글자로 적는다. firestore.rules 의 정규식과 같아야 한다. */
const TOKEN_BITS = 160;
/** 방문록 ID 의 길이: SHA-256 을 16진수로 적은 앞 32글자(128비트). firestore.rules 와 같아야 한다. */
export const BOOK_ID_LENGTH = 32;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

/** 무엇을 봉인했는지. 기록과 손글씨의 암호문을 서로 바꿔 끼울 수 없게 구분한다. */
export type SealKind = "entry" | "drawing";

export interface BookCipher {
  /** 관리자가 Firebase 콘솔에 등록하는 이름. 이것만으로는 서버의 기록에 접근할 수 없다. */
  readonly bookId: string;
  /** 서버에서 기록이 놓이는 경로에 쓰는 값. 연결 키를 가진 기기만 계산할 수 있다. */
  readonly accessToken: string;
  /**
   * 글을 암호화한다. id 와 version 은 암호문에 묶여, 다른 기록의 암호문이나 예전 암호문을
   * 가져다 놓으면 풀리지 않는다. block 을 주면 그 배수 길이로 채워 글의 길이를 감춘다.
   */
  seal(
    kind: SealKind,
    id: string,
    version: number,
    text: string,
    block?: number,
  ): Promise<Uint8Array<ArrayBuffer>>;
  /** 암호를 푼다. 열쇠가 다르거나 내용이 바뀌었으면 null. (채운 공백은 글 뒤에 남아 있다.) */
  open(
    kind: SealKind,
    id: string,
    version: number,
    sealed: Uint8Array,
  ): Promise<string | null>;
}

function hkdf(purpose: string): HkdfParams {
  return {
    name: "HKDF",
    hash: "SHA-256",
    salt: encoder.encode(APP),
    info: encoder.encode(purpose),
  };
}

function importSecret(code: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", codeSecret(code), "HKDF", false, [
    "deriveBits",
    "deriveKey",
  ]);
}

async function accessTokenFrom(secret: CryptoKey): Promise<string> {
  const bits = await crypto.subtle.deriveBits(
    hkdf("v1 access token"),
    secret,
    TOKEN_BITS,
  );
  return encodeBase32(new Uint8Array(bits));
}

/** 접근 토큰의 방문록 ID. 서버 규칙도 같은 계산(SHA-256 → 16진수 앞 32글자)으로 둘이 짝인지 확인한다. */
export async function bookIdOf(accessToken: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(accessToken),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  )
    .join("")
    .slice(0, BOOK_ID_LENGTH);
}

/** 연결 키에서 방문록 ID 만 계산한다. (관리자 화면에 등록할 값을 보여 줄 때 쓴다.) */
export async function deriveBookId(code: string): Promise<string> {
  return bookIdOf(await accessTokenFrom(await importSecret(code)));
}

/** 글 뒤를 공백으로 채워 block 의 배수 길이로 만든다. */
function pad(bytes: Uint8Array<ArrayBuffer>, block: number) {
  if (block <= 0) return bytes;
  const size = Math.max(1, Math.ceil(bytes.length / block)) * block;
  const padded = new Uint8Array(size).fill(0x20);
  padded.set(bytes);
  return padded;
}

/** 연결 키로 방문록을 연다: 방문록 ID 와, 그 방문록의 기록을 암호화하고 푸는 도구를 만든다. */
export async function openBook(code: string): Promise<BookCipher> {
  const secret = await importSecret(code);
  const accessToken = await accessTokenFrom(secret);
  const bookId = await bookIdOf(accessToken);
  const key = await crypto.subtle.deriveKey(
    hkdf("v1 record key"),
    secret,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  const bind = (kind: SealKind, id: string, version: number) =>
    encoder.encode([APP, FORMAT, kind, bookId, id, version].join("|"));

  return {
    accessToken,
    bookId,

    async seal(kind, id, version, text, block = 0) {
      // IV 는 봉인할 때마다 새 난수로 정한다. (같은 열쇠로 같은 IV 를 두 번 쓰면 안 된다.)
      const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
      const body = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: bind(kind, id, version) },
        key,
        pad(encoder.encode(text), block),
      );
      const sealed = new Uint8Array(1 + IV_BYTES + body.byteLength);
      sealed[0] = FORMAT;
      sealed.set(iv, 1);
      sealed.set(new Uint8Array(body), 1 + IV_BYTES);
      return sealed;
    },

    async open(kind, id, version, sealed) {
      if (sealed.length < 1 + IV_BYTES + TAG_BYTES || sealed[0] !== FORMAT) {
        return null;
      }
      try {
        const plain = await crypto.subtle.decrypt(
          {
            name: "AES-GCM",
            iv: sealed.slice(1, 1 + IV_BYTES),
            additionalData: bind(kind, id, version),
          },
          key,
          sealed.slice(1 + IV_BYTES),
        );
        return decoder.decode(plain);
      } catch {
        // 열쇠가 다르거나, 누군가 내용을 바꿨거나, 다른 자리의 암호문이다.
        return null;
      }
    },
  };
}
