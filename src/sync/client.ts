import { sheetEndpoint } from "./config.ts";
import { createSheetTransport } from "./sheet.ts";
import { bookIdOf, sheetToken } from "./token.ts";
import type { Transport } from "./types.ts";

/** 시트가 이 시간 안에 대답하지 않으면 끊긴 것으로 본다. (스크립트는 보통 1–3초 안에 대답한다.) */
const TIMEOUT_MS = 30_000;

export async function post(body: string): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(sheetEndpoint, {
      method: "POST",
      // text/plain 으로 보내야 브라우저가 사전 확인 요청(OPTIONS)을 하지 않는다. Apps Script 는 그 요청에 답하지 못한다.
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body,
      // 이 브라우저에 로그인된 구글 계정과 무관하게, 연결 키만으로 확인받는다.
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()) as unknown;
  } finally {
    clearTimeout(timer);
  }
}

/** 이 연결 키로 시트에 닿는 통로를 만든다. 연결 키 대신, 거기서 계산한 토큰을 요청에 싣는다. */
export async function connectTransport(
  code: string,
): Promise<{ bookId: string; transport: Transport }> {
  const token = await sheetToken(code);
  return {
    bookId: await bookIdOf(token),
    transport: createSheetTransport(post, token),
  };
}
