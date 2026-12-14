import { formatDateTime } from "./format.ts";
import type { Entry } from "./types.ts";

const HEADER = [
  "번호",
  "입장일시",
  "퇴장일시",
  "머문 시간(분)",
  "이름",
  "소속",
  "한마디",
  "손글씨",
];

function cell(value: string): string {
  // 엑셀이 수식으로 실행하지 않도록 =, +, -, @ 로 시작하는 값은 문자로 고정한다.
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  // (replaceAll 은 오래된 태블릿에 없어 정규식으로 바꾼다.)
  return `"${safe.replace(/"/g, '""')}"`;
}

/**
 * 엑셀에서 한글이 깨지지 않도록 BOM 을 붙인 CSV 를 만든다. (입장 순서대로)
 * 아직 퇴장하지 않은 기록은 퇴장일시와 머문 시간이 비어 있다.
 */
export function toCsv(entries: Entry[]): string {
  const rows = [...entries]
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((entry, index) => [
      String(index + 1),
      formatDateTime(entry.createdAt),
      entry.checkedOutAt === null ? "" : formatDateTime(entry.checkedOutAt),
      entry.checkedOutAt === null
        ? ""
        : String(Math.round((entry.checkedOutAt - entry.createdAt) / 60_000)),
      entry.name,
      entry.affiliation,
      entry.message,
      entry.drawing ? "있음" : "없음",
    ]);
  const lines = [HEADER, ...rows].map((row) => row.map(cell).join(","));
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}
