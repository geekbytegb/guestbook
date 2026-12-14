import type { Entry, EntryDraft } from "./types.ts";

export const LIMITS = { name: 30, affiliation: 40, message: 200 } as const;

const DRAWING_PREFIX = "data:image/png;base64,";
const MAX_DRAWING_LENGTH = 2_000_000;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const ID = /^[\w-]{1,64}$/;

function truncate(value: string, max: number): string {
  // 이모지 같은 글자가 반으로 잘리지 않도록 코드 포인트 단위로 자른다.
  return Array.from(value).slice(0, max).join("");
}

/** 한 줄 입력값: 줄바꿈·제어 문자를 없애고 공백을 정리한다. */
export function cleanLine(value: string, max: number): string {
  const text = value
    // 기기마다 한글을 저장하는 방식(조합형·완성형)이 달라도 같은 글자로 다룬다.
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .replace(/\p{Cc}/gu, "")
    .trim();
  return truncate(text, max).trim();
}

/** 여러 줄 입력값: 줄바꿈은 유지하되 과한 빈 줄과 제어 문자를 정리한다. */
export function cleanMessage(value: string, max: number): string {
  const text = value
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, " ")
    .replace(/[^\P{Cc}\n]/gu, "")
    .replace(/[^\S\n]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return truncate(text, max).trim();
}

export function isValidDrawing(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_DRAWING_LENGTH &&
    value.startsWith(DRAWING_PREFIX) &&
    BASE64.test(value.slice(DRAWING_PREFIX.length))
  );
}

export function normalizeDraft(draft: EntryDraft): EntryDraft {
  return {
    name: cleanLine(draft.name, LIMITS.name),
    affiliation: cleanLine(draft.affiliation, LIMITS.affiliation),
    message: cleanMessage(draft.message, LIMITS.message),
    drawing: isValidDrawing(draft.drawing) ? draft.drawing : null,
  };
}

/** 정리된 입력값에 문제가 있으면 안내 문구를, 없으면 null 을 돌려준다. */
export function validateDraft(draft: EntryDraft): string | null {
  if (!draft.name) return "이름을 입력해 주세요.";
  return null;
}

function newId(): string {
  // randomUUID 는 https(또는 localhost)에서만 제공된다.
  // 같은 와이파이의 http 주소로 시험할 때도 저장되도록 대체 경로를 둔다.
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

/** 입장 기록을 만든다. (퇴장 시각은 비어 있다.) */
export function createEntry(
  draft: EntryDraft,
  now: number = Date.now(),
  id: string = newId(),
): Entry {
  return {
    id,
    createdAt: now,
    checkedOutAt: null,
    updatedAt: now,
    ...normalizeDraft(draft),
  };
}

export function countOnDay(entries: Entry[], day: Date): number {
  const start = new Date(
    day.getFullYear(),
    day.getMonth(),
    day.getDate(),
  ).getTime();
  const end = start + 24 * 60 * 60 * 1000;
  return entries.filter(
    (entry) => entry.createdAt >= start && entry.createdAt < end,
  ).length;
}

// ---------------------------------------------------------------- 입장·퇴장

/** 아직 퇴장하지 않은(안에 있는) 기록인지. */
export function isInside(entry: Entry): boolean {
  return entry.checkedOutAt === null;
}

export function countInside(entries: Entry[]): number {
  return entries.filter(isInside).length;
}

/** 이름 비교용 열쇠: 띄어쓰기와 대소문자 차이를 무시한다. */
export function nameKey(name: string): string {
  return cleanLine(name, LIMITS.name).replace(/\s+/g, "").toLocaleLowerCase();
}

/** 이름이 같은 기록을 모두 찾는다. (퇴장할 때 본인 기록을 찾는 데 쓴다.) */
export function findByName(entries: Entry[], name: string): Entry[] {
  const key = nameKey(name);
  if (!key) return [];
  return entries.filter((entry) => nameKey(entry.name) === key);
}

/**
 * 퇴장 시각을 적은 새 기록을 돌려준다. at 이 null 이면 퇴장을 취소한다.
 * 기기 시계가 틀어져도 퇴장이 입장보다 앞서지 않게 한다.
 *
 * now 는 이 변경이 일어난 시각이다. 수정 시각(updatedAt)은 바꿀 때마다 반드시 커진다.
 * 태블릿마다 시계가 조금씩 달라도 "나중에 바꾼 쪽이 더 새롭다"가 지켜져야
 * 여러 태블릿이 같은 기록을 주고받을 때 퇴장이 묻히지 않는다.
 */
export function withCheckout(
  entry: Entry,
  at: number | null,
  now: number = Date.now(),
): Entry {
  return {
    ...entry,
    checkedOutAt: at === null ? null : Math.max(at, entry.createdAt),
    updatedAt: Math.max(now, entry.updatedAt + 1),
  };
}

/** 머문 시간(ms). 아직 안에 있으면 now 까지의 시간. */
export function stayMs(entry: Entry, now: number): number {
  return Math.max(0, (entry.checkedOutAt ?? now) - entry.createdAt);
}

/**
 * 저장된 기록에서 퇴장 시각과 수정 시각을 읽는다.
 * 퇴장 시각이 없거나(예전 기록) 잘못된 값이면 "입장 중"으로 보고,
 * 수정 시각이 없으면 입장·퇴장 가운데 나중 시각으로 본다.
 */
export function readTimes(item: {
  createdAt: number;
  checkedOutAt?: unknown;
  updatedAt?: unknown;
}): Pick<Entry, "checkedOutAt" | "updatedAt"> {
  const { createdAt } = item;
  const valid = (raw: unknown): raw is number =>
    typeof raw === "number" && Number.isFinite(raw) && raw >= createdAt;
  const checkedOutAt = valid(item.checkedOutAt) ? item.checkedOutAt : null;
  const updatedAt = valid(item.updatedAt)
    ? item.updatedAt
    : Math.max(createdAt, checkedOutAt ?? 0);
  return { checkedOutAt, updatedAt };
}

// ---------------------------------------------------------------- 백업

export const BACKUP_APP = "geekbyte-guestbook";
export const BACKUP_VERSION = 1;

export function serializeBackup(
  entries: Entry[],
  title: string,
  now: Date = new Date(),
): string {
  return JSON.stringify(
    {
      app: BACKUP_APP,
      version: BACKUP_VERSION,
      exportedAt: now.toISOString(),
      title,
      entries,
    },
    null,
    2,
  );
}

function parseEntry(raw: unknown): Entry | null {
  if (typeof raw !== "object" || raw === null) return null;
  const item = raw as Record<string, unknown>;
  if (typeof item.id !== "string" || !ID.test(item.id)) return null;
  if (
    typeof item.createdAt !== "number" ||
    !Number.isFinite(item.createdAt) ||
    item.createdAt <= 0
  ) {
    return null;
  }
  if (typeof item.name !== "string") return null;
  if (item.drawing != null && !isValidDrawing(item.drawing)) return null;

  const draft = normalizeDraft({
    name: item.name,
    affiliation: typeof item.affiliation === "string" ? item.affiliation : "",
    message: typeof item.message === "string" ? item.message : "",
    drawing: item.drawing ?? null,
  });
  if (validateDraft(draft)) return null;
  return {
    id: item.id,
    createdAt: item.createdAt,
    ...readTimes({
      createdAt: item.createdAt,
      checkedOutAt: item.checkedOutAt,
      updatedAt: item.updatedAt,
    }),
    ...draft,
  };
}

export interface ParsedBackup {
  entries: Entry[];
  /** 형식이 잘못되었거나 파일 안에서 중복되어 건너뛴 기록 수. */
  skipped: number;
}

/** 백업 파일 내용을 검증해 읽는다. 방문록 백업이 아니면 Error 를 던진다. */
export function parseBackup(text: string): ParsedBackup {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("JSON 형식이 올바르지 않은 파일입니다.");
  }
  if (typeof data !== "object" || data === null) {
    throw new Error("방문록 백업 파일이 아닙니다.");
  }
  const backup = data as Record<string, unknown>;
  if (backup.app !== BACKUP_APP || !Array.isArray(backup.entries)) {
    throw new Error("방문록 백업 파일이 아닙니다.");
  }
  if (backup.version !== BACKUP_VERSION) {
    throw new Error("지원하지 않는 백업 버전입니다.");
  }

  const seen = new Set<string>();
  const entries: Entry[] = [];
  let skipped = 0;
  for (const raw of backup.entries) {
    const entry = parseEntry(raw);
    if (!entry || seen.has(entry.id)) {
      skipped += 1;
      continue;
    }
    seen.add(entry.id);
    entries.push(entry);
  }
  return { entries, skipped };
}

export interface ImportPlan {
  /** 저장할 기록: 새 기록과, 퇴장 시각이 새로 채워진 기존 기록. */
  toSave: Entry[];
  /** 이 기기에 없던 기록 수. */
  added: number;
  /** 이 기기에서는 입장 중이었는데 백업에 퇴장 시각이 있어 퇴장 처리된 기록 수. */
  updated: number;
}

/**
 * 백업을 불러올 때 무엇을 저장할지 정한다. (id 기준)
 * 이미 있는 기록의 내용은 덮어쓰지 않고, 비어 있던 퇴장 시각만 채운다.
 */
export function planImport(
  existing: Entry[],
  incoming: Entry[],
  now: number = Date.now(),
): ImportPlan {
  const current = new Map(existing.map((entry) => [entry.id, entry]));
  const plan: ImportPlan = { toSave: [], added: 0, updated: 0 };
  for (const entry of incoming) {
    const mine = current.get(entry.id);
    if (!mine) {
      // 불러온 기록은 이 기기의 백업에 아직 없으므로 지금 바뀐 것으로 적는다.
      plan.toSave.push({ ...entry, updatedAt: Math.max(now, entry.createdAt) });
      plan.added += 1;
    } else if (isInside(mine) && !isInside(entry)) {
      plan.toSave.push(withCheckout(mine, entry.checkedOutAt, now));
      plan.updated += 1;
    }
  }
  return plan;
}
