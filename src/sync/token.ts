// 연결 키에서 계산하는 값들. apps-script/Code.js 의 tokenOf · storedHash 와 같은 계산이어야 한다.
//
//   연결 키 ─ SHA-256 ─ 토큰     요청마다 시트의 스크립트에 보내는 값. 이 값이 맞아야 읽고 쓸 수 있다.
//                         └─ SHA-256 ─ 스크립트가 저장해 두는 값. 이것으로는 토큰을 되찾을 수 없다.
//
// 연결 키는 무작위 256비트라서, 느린 해시(PBKDF2) 없이 SHA-256 한 번이면 충분하다.
// (느린 해시는 사람이 정한 짧은 암호를 추측하기 어렵게 만드는 데 쓴다. 관리자 PIN 과 백업 암호가 그렇다.)

const APP = "geekbyte-guestbook";

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** 시트의 스크립트에 보내는 토큰. 연결 키 자체는 태블릿 밖으로 나가지 않는다. */
export function sheetToken(code: string): Promise<string> {
  return sha256Hex(`${APP}/sheet-token/v1:${code}`);
}

/**
 * 이 태블릿이 어느 연결의 상태를 가지고 있는지 적어 두는 이름. 비밀이 아니다.
 * (연결 키나 토큰을 여러 곳에 남기지 않으려고 따로 계산한다.)
 */
export async function bookIdOf(token: string): Promise<string> {
  return (await sha256Hex(`${APP}/sheet-store/v1:${token}`)).slice(0, 32);
}
