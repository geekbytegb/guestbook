import { readTimes } from "./entries.ts";
import type { Changes, SyncRecord, SyncStore } from "./sync/types.ts";
import type { Entry } from "./types.ts";

// 방문 기록은 손글씨 이미지 때문에 용량이 커질 수 있어 IndexedDB 에 저장한다.

const DB_NAME = "geekbyte-guestbook";
const DB_VERSION = 2;
/** 방문 기록. */
const ENTRIES = "entries";
/** 기록마다 서버(다른 태블릿)와 맞춰진 상태. 태블릿을 연결했을 때만 쓴다. */
const SYNC = "sync";

let dbPromise: Promise<IDBDatabase> | null = null;

/**
 * iPadOS 14.6 의 Safari 에는 페이지를 처음 열었을 때 IndexedDB 요청이 끝나지 않는 버그가 있다.
 * indexedDB.databases() 를 답이 올 때까지 불러 주면 풀린다. 다른 브라우저에서는 바로 지나간다.
 */
function idbReady(): Promise<void> {
  if (typeof indexedDB.databases !== "function") return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setInterval(poke, 100);
    poke();

    function poke() {
      try {
        indexedDB.databases().then(done, done);
      } catch {
        done();
      }
    }

    function done() {
      clearInterval(timer);
      resolve();
    }
  });
}

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  const opening = idbReady().then(() => open());
  dbPromise = opening;
  opening.catch(() => {
    if (dbPromise === opening) dbPromise = null;
  });
  return opening;

  function forget() {
    if (dbPromise === opening) dbPromise = null;
  }

  function open(): Promise<IDBDatabase> {
    return new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        // 이전 버전에서 올라올 때는 없는 저장 칸만 새로 만든다. 기존 기록은 그대로 둔다.
        const db = request.result;
        if (!db.objectStoreNames.contains(ENTRIES)) {
          const store = db.createObjectStore(ENTRIES, { keyPath: "id" });
          store.createIndex("createdAt", "createdAt");
        }
        if (!db.objectStoreNames.contains(SYNC)) {
          db.createObjectStore(SYNC, { keyPath: "id" });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          forget();
        };
        db.onclose = forget;
        resolve(db);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () =>
        reject(new Error("다른 탭에서 방문록을 사용 중입니다."));
    });
  }
}

/**
 * 쓰기 트랜잭션이 디스크에 완전히 반영된 뒤에 resolve 한다.
 * 두 저장 칸을 한 트랜잭션으로 묶어, 기록과 그 연결 상태가 어긋난 채 남지 않게 한다.
 */
async function write(
  action: (entries: IDBObjectStore, sync: IDBObjectStore) => void,
): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([ENTRIES, SYNC], "readwrite");
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("저장이 취소되었습니다."));
    action(tx.objectStore(ENTRIES), tx.objectStore(SYNC));
  });
}

async function read<T>(
  store: string,
  action: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const request = action(
      db.transaction(store, "readonly").objectStore(store),
    );
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** 퇴장 기능이 생기기 전에 저장된 기록에는 퇴장 시각·수정 시각 칸이 없다. */
function upgrade(entry: Entry): Entry {
  return { ...entry, ...readTimes(entry) };
}

/** 최신 기록이 먼저 오도록 전체 기록을 읽는다. */
export async function listEntries(): Promise<Entry[]> {
  const entries = await read<Entry[]>(ENTRIES, (store) => store.getAll());
  return entries.map(upgrade).sort((a, b) => b.createdAt - a.createdAt);
}

export async function getEntry(id: string): Promise<Entry | null> {
  const entry = await read<Entry | undefined>(ENTRIES, (store) =>
    store.get(id),
  );
  return entry ? upgrade(entry) : null;
}

/** 기록을 저장한다. 같은 id 가 이미 있으면 새 내용으로 바꾼다. */
export function saveEntries(entries: Entry[]): Promise<void> {
  return applyChanges({ putEntries: entries });
}

export function deleteEntries(ids: string[]): Promise<void> {
  return applyChanges({ deleteEntryIds: ids });
}

/** 모든 기록과 연결 상태를 지운다. */
export function clearEntries(): Promise<void> {
  return write((entries, sync) => {
    entries.clear();
    sync.clear();
  });
}

// ---------------------------------------------------------------- 태블릿 연결

export function listSync(): Promise<SyncRecord[]> {
  return read<SyncRecord[]>(SYNC, (store) => store.getAll());
}

/** 연결 상태만 지운다. 연결 키를 바꾸거나 끊을 때 부른다. (기록은 그대로 둔다.) */
export function clearSync(): Promise<void> {
  return write((_entries, sync) => {
    sync.clear();
  });
}

/** 기록과 연결 상태의 변경을 한 번에 반영한다. */
export function applyChanges(changes: Changes): Promise<void> {
  const putEntries = changes.putEntries ?? [];
  const deleteEntryIds = changes.deleteEntryIds ?? [];
  const putSync = changes.putSync ?? [];
  const deleteSyncIds = changes.deleteSyncIds ?? [];
  if (
    putEntries.length +
      deleteEntryIds.length +
      putSync.length +
      deleteSyncIds.length ===
    0
  ) {
    return Promise.resolve();
  }
  return write((entries, sync) => {
    for (const entry of putEntries) entries.put(entry);
    for (const id of deleteEntryIds) entries.delete(id);
    for (const record of putSync) sync.put(record);
    for (const id of deleteSyncIds) sync.delete(id);
  });
}

/** 연결 엔진이 쓰는 저장소. */
export const syncStore: SyncStore = {
  listEntries,
  getEntry,
  listSync,
  apply: applyChanges,
};
