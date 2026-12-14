import type { Entry, Settings } from "./types.ts";

const MASK = "*";

/**
 * 이름의 일부를 가린다.
 *   홍길동 → 홍*동, 김철 → 김*, 남궁민수 → 남**수, Jane Doe → J*** **e
 * 한 글자 이름은 통째로 가린다.
 */
export function maskName(name: string): string {
  const chars = Array.from(name.trim());
  if (chars.length === 0) return "";
  if (chars.length === 1) return MASK;
  if (chars.length === 2) return chars[0] + MASK;
  const middle = chars
    .slice(1, -1)
    .map((char) => (char === " " ? " " : MASK))
    .join("");
  return chars[0] + middle + chars[chars.length - 1];
}

type Visibility = Pick<Settings, "maskNames" | "showAffiliation">;

/** 방문자에게 보이는 화면(방명록·첫 화면)에 쓸 이름. */
export function publicName(entry: Entry, settings: Visibility): string {
  return settings.maskNames ? maskName(entry.name) : entry.name;
}

/** 방문자에게 보이는 화면에 쓸 소속. 숨김 설정이면 빈 문자열. */
export function publicAffiliation(entry: Entry, settings: Visibility): string {
  return settings.showAffiliation ? entry.affiliation : "";
}

/**
 * 마지막 백업 뒤에 생기거나 바뀌어(퇴장·퇴장 취소) 백업 파일과 달라진 기록 수.
 */
export function countUnsaved(
  entries: Entry[],
  lastBackupAt: number | null,
): number {
  if (lastBackupAt === null) return entries.length;
  return entries.filter((entry) => entry.updatedAt > lastBackupAt).length;
}
