import { normalizeDraft, readTimes, validateDraft } from "../entries.ts";
import type { Entry } from "../types.ts";
import type { RemoteEntry } from "./types.ts";

/** 서버 문서 하나의 크기 제한(1MiB) 안에 들어가는 손글씨만 올린다. 더 크면 이 기기에만 둔다. */
export const MAX_REMOTE_DRAWING = 900_000;

const ID = /^[\w-]{1,64}$/;

/** 이 기록의 손글씨를 서버에 올릴 수 있는지. */
export function canUploadDrawing(entry: Entry): entry is Entry & {
  drawing: string;
} {
  return entry.drawing !== null && entry.drawing.length <= MAX_REMOTE_DRAWING;
}

export function toRemote(entry: Entry, hasDrawing: boolean): RemoteEntry {
  return {
    id: entry.id,
    name: entry.name,
    affiliation: entry.affiliation,
    message: entry.message,
    hasDrawing,
    createdAt: entry.createdAt,
    checkedOutAt: entry.checkedOutAt,
    updatedAt: entry.updatedAt,
  };
}

/** 서버에서 받은 기록을 기기에 저장할 모양으로 바꾼다. (손글씨는 나중에 따로 받는다.) */
export function fromRemote(remote: RemoteEntry): Entry {
  return {
    id: remote.id,
    name: remote.name,
    affiliation: remote.affiliation,
    message: remote.message,
    drawing: null,
    createdAt: remote.createdAt,
    checkedOutAt: remote.checkedOutAt,
    updatedAt: remote.updatedAt,
  };
}

/**
 * 암호화해서 올릴 내용. 서버에는 이 글의 암호문만 보인다.
 * (id·수정 시각은 암호문 밖에 있지만 암호문에 묶여 있어 바꿔치기할 수 없다.)
 */
export function sealedText(entry: RemoteEntry): string {
  return JSON.stringify({
    name: entry.name,
    affiliation: entry.affiliation,
    message: entry.message,
    createdAt: entry.createdAt,
    checkedOutAt: entry.checkedOutAt,
  });
}

/** 암호를 푼 글(sealedText 의 결과)을 기록으로 읽는다. 형식이 맞지 않으면 null. */
export function parseSealed(
  id: string,
  text: string,
  updatedAt: number,
  hasDrawing: boolean,
): RemoteEntry | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  return parseRemote(id, { ...data, updatedAt, hasDrawing });
}

/**
 * 서버에서 온 기록을 검증해 읽는다. 형식이 맞지 않으면 null.
 * 암호가 풀렸더라도 받은 값을 그대로 믿지 않고, 입력할 때와 같은 기준으로 다시 정리한다.
 */
export function parseRemote(id: string, data: unknown): RemoteEntry | null {
  if (!ID.test(id) || typeof data !== "object" || data === null) return null;
  const item = data as Record<string, unknown>;
  const { createdAt } = item;
  if (
    typeof createdAt !== "number" ||
    !Number.isFinite(createdAt) ||
    createdAt <= 0 ||
    typeof item.name !== "string"
  ) {
    return null;
  }
  const draft = normalizeDraft({
    name: item.name,
    affiliation: typeof item.affiliation === "string" ? item.affiliation : "",
    message: typeof item.message === "string" ? item.message : "",
    drawing: null,
  });
  if (validateDraft(draft)) return null;
  return {
    id,
    name: draft.name,
    affiliation: draft.affiliation,
    message: draft.message,
    hasDrawing: item.hasDrawing === true,
    createdAt,
    ...readTimes({
      createdAt,
      checkedOutAt: item.checkedOutAt,
      updatedAt: item.updatedAt,
    }),
  };
}
