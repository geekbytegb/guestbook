import {
  Bytes,
  collection,
  doc,
  getDoc,
  onSnapshot,
  updateDoc,
  writeBatch,
  type Firestore,
} from "firebase/firestore";
import type { BookCipher } from "./crypto.ts";
import { parseSealed, sealedText } from "./remote.ts";
import {
  TransportError,
  type ListedEntry,
  type RemoteEntry,
  type Transport,
} from "./types.ts";

// Firebase(Firestore)를 통로로 쓰는 구현. 서버에는 연결 키로 암호화한 내용만 올린다.
//
// 서버의 자료 구조 (firestore.rules 와 맞아야 한다)
//   guestbooks/{방문록 ID}                                   관리자가 콘솔에서 만든다. open == true 일 때만 아래를 읽고 쓸 수 있다.
//   guestbooks/{방문록 ID}/access/{접근 토큰}/entries/{id}    { c: 암호문, updatedAt, hasDrawing }
//                                                            c 안에 이름·소속·한마디·입장/퇴장 시각이 들어 있다.
//   guestbooks/{방문록 ID}/access/{접근 토큰}/drawings/{id}   { c: 암호문 }  손글씨
//
// 접근 토큰은 연결 키에서만 계산할 수 있고, 방문록 ID 는 그 토큰의 해시다. (crypto.ts)
// 서버는 경로의 토큰이 방문록 ID 와 짝일 때만 받아 주므로, 방문록 ID 만 아는 사람은 암호문조차 읽거나 지울 수 없다.
//
// 암호문 밖에 두는 것은 서버 규칙과 맞추기에 꼭 필요한 값뿐이다:
//   updatedAt   뒤늦게 도착한 예전 변경이 새 변경을 덮어쓰지 못하게 서버가 견준다. (암호문에 묶여 있어 바꿔치기하면 풀리지 않는다.)
//   hasDrawing  손글씨 문서가 따로 있는지. (문서가 있다는 사실 자체가 서버에 보이므로 감출 수 없다.)

/** 기록 암호문은 이 크기의 배수로 채워, 이름·한마디의 길이가 드러나지 않게 한다. */
const ENTRY_BLOCK = 1024;

/** Firebase 의 오류를 엔진이 아는 실패로 바꾼다. 네트워크 문제는 그대로 던진다. */
function translate(error: unknown): unknown {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? error.code
      : null;
  if (code === "permission-denied") return new TransportError("denied");
  if (code === "not-found") return new TransportError("missing");
  return error;
}

async function attempt<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (error) {
    throw translate(error);
  }
}

/** 한 번 푼 암호문. 목록이 올 때마다 바뀌지 않은 기록까지 다시 풀지 않는다. */
interface Opened {
  sealed: Bytes;
  updatedAt: number;
  hasDrawing: boolean;
  entry: RemoteEntry | null;
}

export function createFirestoreTransport(
  db: Firestore,
  cipher: BookCipher,
): Transport {
  // 경로의 접근 토큰은 연결 키에서만 계산할 수 있다. 서버 규칙이 토큰과 방문록 ID 가 짝인지 확인한다.
  const root = ["guestbooks", cipher.bookId, "access", cipher.accessToken];
  const entries = collection(db, root.join("/"), "entries");
  const drawings = collection(db, root.join("/"), "drawings");

  async function sealEntry(entry: RemoteEntry): Promise<Bytes> {
    return Bytes.fromUint8Array(
      await cipher.seal(
        "entry",
        entry.id,
        entry.updatedAt,
        sealedText(entry),
        ENTRY_BLOCK,
      ),
    );
  }

  return {
    subscribe(onData, onError) {
      let active = true;
      // 암호를 푸는 동안 다음 목록이 와도 순서가 뒤바뀌지 않게 차례로 처리한다.
      let turn: Promise<void> = Promise.resolve();
      const opened = new Map<string, Opened>();

      async function open(id: string, data: unknown): Promise<Opened | null> {
        if (typeof data !== "object" || data === null) return null;
        const {
          c: sealed,
          updatedAt,
          hasDrawing,
        } = data as Record<string, unknown>;
        if (!(sealed instanceof Bytes) || typeof updatedAt !== "number") {
          return null;
        }
        const known = opened.get(id);
        if (
          known &&
          known.updatedAt === updatedAt &&
          known.hasDrawing === (hasDrawing === true) &&
          known.sealed.isEqual(sealed)
        ) {
          return known;
        }
        const text = await cipher.open(
          "entry",
          id,
          updatedAt,
          sealed.toUint8Array(),
        );
        return {
          sealed,
          updatedAt,
          hasDrawing: hasDrawing === true,
          entry:
            text === null
              ? null
              : parseSealed(id, text, updatedAt, hasDrawing === true),
        };
      }

      const stop = onSnapshot(
        entries,
        // 서버와 끊기거나 다시 이어진 것, 보낸 변경이 확인된 것도 알림을 받는다.
        { includeMetadataChanges: true },
        (snapshot) => {
          const items = snapshot.docs.map((item) => ({
            id: item.id,
            data: item.data() as unknown,
            unconfirmed: item.metadata.hasPendingWrites,
          }));
          const fromServer = !snapshot.metadata.fromCache;
          turn = turn
            .then(async () => {
              const list: ListedEntry[] = [];
              const unreadable: string[] = [];
              const next = new Map<string, Opened>();
              for (const item of items) {
                const result = await open(item.id, item.data);
                if (result) next.set(item.id, result);
                if (result?.entry) {
                  list.push({ ...result.entry, unconfirmed: item.unconfirmed });
                } else {
                  unreadable.push(item.id);
                }
              }
              opened.clear();
              for (const [id, result] of next) opened.set(id, result);
              if (active) onData(list, fromServer, unreadable);
            })
            .catch((error: unknown) => {
              console.error("서버에서 온 기록을 읽지 못했습니다.", error);
            });
        },
        (error) => {
          active = false;
          onError(error.code === "permission-denied");
        },
      );
      return () => {
        active = false;
        stop();
      };
    },

    async create(entry: RemoteEntry, drawing) {
      const batch = writeBatch(db);
      batch.set(doc(entries, entry.id), {
        c: await sealEntry(entry),
        updatedAt: entry.updatedAt,
        hasDrawing: entry.hasDrawing,
      });
      if (drawing !== null) {
        batch.set(doc(drawings, entry.id), {
          c: Bytes.fromUint8Array(
            await cipher.seal("drawing", entry.id, 0, drawing),
          ),
        });
      }
      return attempt(() => batch.commit());
    },

    async update(entry) {
      const patch = { c: await sealEntry(entry), updatedAt: entry.updatedAt };
      return attempt(() => updateDoc(doc(entries, entry.id), patch));
    },

    remove(id) {
      const batch = writeBatch(db);
      batch.delete(doc(entries, id));
      batch.delete(doc(drawings, id));
      return attempt(() => batch.commit());
    },

    async getDrawing(id) {
      const snapshot = await attempt(() => getDoc(doc(drawings, id)));
      const sealed: unknown = snapshot.data()?.c;
      if (!(sealed instanceof Bytes)) return null;
      return cipher.open("drawing", id, 0, sealed.toUint8Array());
    },
  };
}
